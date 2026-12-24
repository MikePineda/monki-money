import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import Transaction from '#models/transaction'
import db from '@adonisjs/lucid/services/db'
import limiter from '@adonisjs/limiter/services/main'
import { categoryBySlug } from '#tests/helpers/ledger'
import GrantService from '#services/oauth/grant_service'
import { createHousehold } from '#tests/helpers/household'
import { WRITE_NOT_ALLOWED_MESSAGE } from '#mcp/tool_errors'
import { resolveGrantPrincipal } from '#services/oauth/grant_access'
import AssistantWriteLog from '#services/oauth/assistant_write_log'
import { assistantWrites, connectWriter } from '#tests/helpers/mcp_write'
import { TransactionFactory } from '#database/factories/transaction_factory'
import { untilSomeoneWaitsOnALock, withoutGlobalTransaction } from '#tests/helpers/committed'

/**
 * The permission is read again inside the write's own transaction: a write
 * that waited on a lock while the person switched the permission off (or
 * disconnected) changes nothing. Real connections, so the locks are real.
 */

type Cleanup = Parameters<typeof withoutGlobalTransaction>[0]

async function committedHome(cleanup: Cleanup) {
  const committed = await withoutGlobalTransaction(cleanup)
  const home = committed.track(await createHousehold({ taxonomy: true, accounts: [{}] }))
  const row = await TransactionFactory.merge({
    householdId: home.household.id,
    accountId: home.accounts[0].id,
    createdByUserId: home.owner.id,
    amountCents: -1_000,
  }).create()
  const groceries = await categoryBySlug(home.household.id, 'groceries')
  const { mcp, grant } = await connectWriter(home)
  cleanup(async () => {
    await mcp.close()
    await db.from('oauth_clients').where('id', grant.oauthClientId).delete()
  })
  return { home, row, groceries, mcp, grant }
}

/** A transaction the test commits; rolled back when the test fails before that. */
async function heldTransaction(cleanup: Cleanup) {
  const trx = await db.transaction()
  cleanup(async () => {
    if (!trx.isCompleted) await trx.rollback()
  })
  return trx
}

type Scene = Awaited<ReturnType<typeof committedHome>>

/** Each write tool's call, and the row another transaction holds while it waits. */
const WRITES: Array<{
  tool: string
  table: 'transactions' | 'accounts'
  args(scene: Scene): Record<string, unknown>
}> = [
  {
    tool: 'add_transaction',
    table: 'accounts',
    args: ({ home }) => ({
      clientId: randomUUID(),
      kind: 'income',
      date: '2026-10-10',
      accountId: home.accounts[0].id,
      amountCents: 500,
      currencyCode: 'AUD',
    }),
  },
  {
    tool: 'save_receipt',
    table: 'transactions',
    args: ({ row, groceries }) => ({
      transactionId: row.id,
      currencyCode: 'AUD',
      lines: [{ categoryId: groceries.id, amountCents: 1_000 }],
    }),
  },
  {
    tool: 'categorize_transactions',
    table: 'transactions',
    args: ({ row, groceries }) => ({ transactionIds: [row.id], categoryId: groceries.id }),
  },
  {
    tool: 'tag_transactions',
    table: 'transactions',
    args: ({ row }) => ({ transactionIds: [row.id], add: ['trip'] }),
  },
]

const ENDINGS = {
  switched_off: (scene: Scene) =>
    new GrantService().setScopes(scene.home.owner, scene.grant.id, { write: false }),
  disconnected: (scene: Scene) =>
    new GrantService().revokeConnection(scene.home.owner, scene.grant.id),
}

test.group('MCP: the permission is read again when the write commits', (group) => {
  group.each.setup(() => limiter.clear())

  for (const { tool, table, args } of WRITES) {
    for (const [ending, end] of Object.entries(ENDINGS)) {
      test(`test_${tool}_waiting_on_a_lock_while_${ending}_changes_nothing`, async ({
        assert,
        cleanup,
      }) => {
        const scene = await committedHome(cleanup)
        const { home, row, mcp } = scene

        const other = await heldTransaction(cleanup)
        await other
          .from(table)
          .where('id', table === 'accounts' ? home.accounts[0].id : row.id)
          .forUpdate()
        const call = mcp.call(tool, args(scene))
        await untilSomeoneWaitsOnALock()
        // The write holds nothing on the grant while it waits, so this does not wait.
        await end(scene)
        await other.commit()
        const answer = await call

        assert.isTrue(answer.isError)
        assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
        const rows = await Transaction.query().where('household_id', home.household.id)
        assert.lengthOf(rows, 1)
        assert.include(rows[0].serialize(), { categoryId: null, isSplit: false })
        assert.deepEqual(rows[0].tags, [])
        assert.lengthOf(await assistantWrites(home), 0)
      })
    }
  }

  test('test_switching_off_waits_for_a_write_that_is_committing', async ({ assert, cleanup }) => {
    const scene = await committedHome(cleanup)
    const { home, row, grant } = scene
    const principal = await resolveGrantPrincipal(grant)

    const writing = await heldTransaction(cleanup)
    await AssistantWriteLog.record(writing, {
      principal,
      tool: 'tag_transactions',
      action: 'updated',
      transactionIds: [row.id],
    })
    let switchedOff = false
    const ending = ENDINGS.switched_off(scene).then(() => (switchedOff = true))
    await untilSomeoneWaitsOnALock()
    assert.isFalse(switchedOff)
    await writing.commit()
    await ending

    // Once "off" is answered, every write has already landed or never will.
    assert.lengthOf(await assistantWrites(home), 1)
  })
})
