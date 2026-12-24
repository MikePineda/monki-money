import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import Payslip from '#models/payslip'
import Transfer from '#models/transfer'
import Transaction from '#models/transaction'
import limiter from '@adonisjs/limiter/services/main'
import { categoryBySlug } from '#tests/helpers/ledger'
import { createHousehold } from '#tests/helpers/household'
import { assistantWritesOf, connectWriter } from '#tests/helpers/mcp_write'
import { NOT_FOUND_MESSAGE, WRITE_NOT_ALLOWED_MESSAGE } from '#mcp/tool_errors'
import { TransactionFactory, TransferFactory } from '#database/factories/transaction_factory'

/**
 * The transfer and payslip tools: `add_transfer` (POST /transfers),
 * `update_transfer` (PATCH /transfers/:id), `add_payslip` (POST /payslips)
 * and `find_payslip_candidates` (GET /payslips/candidates). Each stores
 * exactly what its endpoint stores, between the household's own accounts
 * only, and traces every ledger row it writes.
 */

async function household() {
  const fixture = await createHousehold({
    users: 2,
    taxonomy: true,
    accounts: [
      { name: 'Everyday' },
      { name: 'Savings', kind: 'savings' },
      { name: 'Payroll wallet', kind: 'wallet', owner: 0 },
    ],
  })
  const [everyday, savings, wallet] = fixture.accounts
  const [taxes, fees] = await Promise.all(
    ['taxes', 'bank-fees'].map((slug) => categoryBySlug(fixture.household.id, slug))
  )
  return { fixture, everyday, savings, wallet, taxes, fees }
}

type Fixture = Awaited<ReturnType<typeof household>>

/** A transfer and its legs as stored, minus ids and timestamps. */
async function storedTransfer(id: number) {
  const transfer = await Transfer.findOrFail(id)
  const legs = await Transaction.query().where('transfer_id', id).orderBy('amount_cents')
  return {
    date: transfer.date,
    amountCents: transfer.amountCents,
    fromAccountId: transfer.fromAccountId,
    toAccountId: transfer.toAccountId,
    memo: transfer.memo,
    updatedByUserId: transfer.updatedByUserId,
    legs: legs.map((leg) => ({
      accountId: leg.accountId,
      kind: leg.kind,
      date: leg.date,
      amountCents: leg.amountCents,
      currencyCode: leg.currencyCode,
      description: leg.description,
      paidByUserId: leg.paidByUserId,
      status: leg.status,
      source: leg.source,
      tags: leg.tags,
      isPrivate: leg.isPrivate,
    })),
  }
}

async function transferOf(fixture: Fixture, amountCents = 10_000, memo: string | null = null) {
  return TransferFactory.merge({
    householdId: fixture.fixture.household.id,
    fromAccountId: fixture.everyday.id,
    toAccountId: fixture.savings.id,
    date: '2026-10-13',
    amountCents,
    memo,
    createdByUserId: fixture.fixture.owner.id,
  }).create()
}

async function legIds(transferId: number) {
  const legs = await Transaction.query()
    .where('transfer_id', transferId)
    .orderBy('amount_cents')
    .orderBy('id')
  return legs.map((leg) => leg.id)
}

async function tracesOf(fixture: Fixture, tool: string) {
  const rows = await assistantWritesOf(fixture.fixture)
  return rows.filter((row) => row.tool === tool)
}

async function transferAmount(id: number) {
  const transfer = await Transfer.findOrFail(id)
  return transfer.amountCents
}

test.group('MCP: add_transfer', (group) => {
  group.each.setup(() => limiter.clear())

  test('test_add_transfer_stores_what_the_transfers_endpoint_stores', async ({
    client,
    assert,
  }) => {
    const side = await household()
    const body = {
      fromAccountId: side.everyday.id,
      toAccountId: side.savings.id,
      date: '2026-10-14',
      amountCents: 25_000,
      memo: 'Holiday fund',
      tags: ['trip'],
    }
    const response = await client
      .post('/api/v1/transfers')
      .json({ ...body, clientId: randomUUID() })
      .actingAs(side.fixture.owner)
    response.assertStatus(201)
    const { mcp, grant } = await connectWriter(side.fixture)

    const answer = await mcp.data('add_transfer', { ...body, clientId: randomUUID() })

    assert.isTrue(answer.added)
    assert.deepEqual(
      await storedTransfer(answer.transferId),
      await storedTransfer(response.body().data.id)
    )
    assert.lengthOf(answer.changed, 2)
    assert.isNull(answer.changed[0].before)
    assert.equal(answer.changed[0].after.amount.cents, -25_000)
    assert.equal(answer.changed[1].after.amount.cents, 25_000)
    const ids = await legIds(answer.transferId)
    assert.deepEqual(
      await tracesOf(side, 'add_transfer'),
      ids.map((id) => ({
        target_type: 'transaction',
        target_id: id,
        transaction_id: id,
        tool: 'add_transfer',
        action: 'created',
        oauth_grant_id: grant.id,
      }))
    )
    await mcp.close()
  })

  test('test_add_transfer_retry_with_the_same_client_id_adds_nothing', async ({ assert }) => {
    const side = await household()
    const { mcp } = await connectWriter(side.fixture)
    const args = {
      clientId: randomUUID(),
      fromAccountId: side.everyday.id,
      toAccountId: side.savings.id,
      date: '2026-10-14',
      amountCents: 5_000,
    }

    const first = await mcp.data('add_transfer', args)
    const again = await mcp.data('add_transfer', args)
    const changed = await mcp.call('add_transfer', { ...args, amountCents: 6_000 })

    assert.isFalse(again.added)
    assert.equal(again.transferId, first.transferId)
    assert.deepEqual(again.changed, [])
    assert.isTrue(changed.isError)
    assert.include(changed.text, 'clientId already added a transfer')
    assert.lengthOf(await Transfer.query().where('household_id', side.fixture.household.id), 1)
    assert.lengthOf(await tracesOf(side, 'add_transfer'), 2)
    await mcp.close()
  })

  test('test_add_transfer_to_another_households_account_is_not_found', async ({ assert }) => {
    const side = await household()
    const other = await household()
    const { mcp } = await connectWriter(side.fixture)

    const answer = await mcp.call('add_transfer', {
      clientId: randomUUID(),
      fromAccountId: side.everyday.id,
      toAccountId: other.savings.id,
      date: '2026-10-14',
      amountCents: 5_000,
    })

    assert.isTrue(answer.isError)
    assert.equal(answer.text, NOT_FOUND_MESSAGE)
    assert.lengthOf(await Transfer.query().where('household_id', side.fixture.household.id), 0)
    await mcp.close()
  })

  test('test_add_transfer_with_read_scope_adds_nothing', async ({ assert }) => {
    const side = await household()
    const { mcp } = await connectWriter(side.fixture, side.fixture.owner, ['read'])

    const answer = await mcp.call('add_transfer', {
      clientId: randomUUID(),
      fromAccountId: side.everyday.id,
      toAccountId: side.savings.id,
      date: '2026-10-14',
      amountCents: 5_000,
    })

    assert.isTrue(answer.isError)
    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.lengthOf(await Transfer.query().where('household_id', side.fixture.household.id), 0)
    await mcp.close()
  })
})

test.group('MCP: update_transfer', (group) => {
  group.each.setup(() => limiter.clear())

  test('test_update_transfer_stores_what_the_transfer_endpoint_stores', async ({
    client,
    assert,
  }) => {
    const side = await household()
    const viaApi = await transferOf(side)
    const viaTool = await transferOf(side)
    const change = {
      toAccountId: side.wallet.id,
      date: '2026-10-12',
      amountCents: 12_000,
      memo: 'Topped up',
      tags: ['saving'],
    }
    const response = await client
      .patch(`/api/v1/transfers/${viaApi.id}`)
      .json(change)
      .actingAs(side.fixture.owner)
    response.assertStatus(200)
    const { mcp, grant } = await connectWriter(side.fixture)

    const answer = await mcp.data('update_transfer', { transferId: viaTool.id, ...change })

    assert.deepEqual(await storedTransfer(viaTool.id), await storedTransfer(viaApi.id))
    assert.equal(answer.transferId, viaTool.id)
    assert.lengthOf(answer.changed, 2)
    assert.equal(answer.changed[0].before.amount.cents, -10_000)
    assert.equal(answer.changed[0].after.amount.cents, -12_000)
    assert.equal(answer.changed[1].after.accountId, side.wallet.id)
    const ids = await legIds(viaTool.id)
    const traces = await tracesOf(side, 'update_transfer')
    assert.deepEqual(
      traces.map((row) => [row.transaction_id, row.action, row.oauth_grant_id]),
      ids.map((id) => [id, 'updated', grant.id])
    )
    await mcp.close()
  })

  test('test_update_transfer_that_changes_nothing_is_skipped_without_trace', async ({ assert }) => {
    const side = await household()
    const transfer = await transferOf(side, 10_000, 'Same')
    const before = await storedTransfer(transfer.id)
    const { mcp } = await connectWriter(side.fixture)

    const answer = await mcp.data('update_transfer', {
      transferId: transfer.id,
      amountCents: 10_000,
      memo: 'Same',
    })

    const ids = await legIds(transfer.id)
    assert.deepEqual(answer.changed, [])
    assert.deepEqual(
      answer.skipped,
      ids.map((id) => ({ transactionId: id, reason: 'unchanged' }))
    )
    assert.deepEqual(await storedTransfer(transfer.id), before)
    assert.lengthOf(await tracesOf(side, 'update_transfer'), 0)
    await mcp.close()
  })

  test('test_update_transfer_of_another_household_or_with_partners_private_leg_is_not_found', async ({
    assert,
  }) => {
    const side = await household()
    const other = await household()
    const foreign = await transferOf(other)
    const privateTransfer = await TransactionFactory.merge({
      householdId: side.fixture.household.id,
      accountId: side.everyday.id,
      amountCents: -7_000,
      date: '2026-10-11',
      description: 'Secret savings',
      paidByUserId: side.fixture.member.id,
      createdByUserId: side.fixture.member.id,
    })
      .apply('transfer')
      .apply('private')
      .create()
    const before = await storedTransfer(privateTransfer.transferId!)
    const { mcp } = await connectWriter(side.fixture)

    const answers = [
      await mcp.call('update_transfer', { transferId: foreign.id, amountCents: 1 }),
      await mcp.call('update_transfer', {
        transferId: privateTransfer.transferId!,
        amountCents: 1,
      }),
    ]

    for (const answer of answers) {
      assert.isTrue(answer.isError)
      assert.equal(answer.text, NOT_FOUND_MESSAGE)
    }
    assert.equal(await transferAmount(foreign.id), 10_000)
    assert.deepEqual(await storedTransfer(privateTransfer.transferId!), before)
    await mcp.close()
  })

  test('test_update_transfer_with_read_scope_changes_nothing', async ({ assert }) => {
    const side = await household()
    const transfer = await transferOf(side)
    const { mcp } = await connectWriter(side.fixture, side.fixture.owner, ['read'])

    const answer = await mcp.call('update_transfer', { transferId: transfer.id, amountCents: 1 })

    assert.isTrue(answer.isError)
    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.equal(await transferAmount(transfer.id), 10_000)
    await mcp.close()
  })

  test('test_update_transfer_keeps_a_payslips_net', async ({ client, assert }) => {
    const side = await household()
    const payslip = await client
      .post('/api/v1/payslips')
      .json({
        accountId: side.wallet.id,
        date: '2026-09-30',
        grossCents: 100_000,
        deductions: [{ categoryId: side.taxes.id, amountCents: 20_000 }],
        toAccountId: side.everyday.id,
      })
      .actingAs(side.fixture.owner)
    payslip.assertStatus(201)
    const transferId = payslip.body().data.transferId
    const { mcp } = await connectWriter(side.fixture)

    const answer = await mcp.call('update_transfer', { transferId, amountCents: 1_000 })

    assert.isTrue(answer.isError)
    assert.include(answer.text, "payslip's net")
    assert.equal(await transferAmount(transferId), 80_000)
    await mcp.close()
  })
})

test.group('MCP: add_payslip', (group) => {
  group.each.setup(() => limiter.clear())

  /** A payslip and its rows as stored, minus ids and timestamps. */
  async function storedPayslip(id: number) {
    const payslip = await Payslip.findOrFail(id)
    const lines = await Transaction.query().where('payslip_id', id).orderBy('id')
    return {
      accountId: payslip.accountId,
      userId: payslip.userId,
      date: payslip.date,
      grossCents: payslip.grossCents,
      netCents: payslip.netCents,
      memo: payslip.memo,
      transfer: await storedTransfer(payslip.transferId!),
      lines: lines.map((line) => ({
        kind: line.kind,
        accountId: line.accountId,
        amountCents: line.amountCents,
        categoryId: line.categoryId,
        description: line.description,
        paidByUserId: line.paidByUserId,
        isPrivate: line.isPrivate,
      })),
    }
  }

  test('test_add_payslip_stores_what_the_payslips_endpoint_stores', async ({ client, assert }) => {
    const side = await household()
    const body = {
      accountId: side.wallet.id,
      date: '2026-09-30',
      grossCents: 500_000,
      deductions: [
        { categoryId: side.taxes.id, amountCents: 125_000, memo: 'PAYG' },
        { categoryId: side.fees.id, amountCents: 5_000 },
      ],
      toAccountId: side.everyday.id,
      memo: 'September invoice',
    }
    const response = await client
      .post('/api/v1/payslips')
      .json({ ...body, clientId: randomUUID() })
      .actingAs(side.fixture.owner)
    response.assertStatus(201)
    const { mcp, grant } = await connectWriter(side.fixture)

    const answer = await mcp.data('add_payslip', { ...body, clientId: randomUUID() })

    assert.isTrue(answer.added)
    assert.deepEqual(
      await storedPayslip(answer.payslip.id),
      await storedPayslip(response.body().data.id)
    )
    assert.equal(answer.payslip.net.cents, 370_000)
    assert.equal(answer.payslip.deductions.cents, 130_000)
    assert.lengthOf(answer.payslip.lines, 3)
    // The gross and two deductions, then both legs of the net's new transfer.
    assert.lengthOf(answer.changed, 5)
    const traces = await tracesOf(side, 'add_payslip')
    assert.deepEqual(
      traces.filter((row) => row.target_type === 'payslip'),
      [
        {
          target_type: 'payslip',
          target_id: answer.payslip.id,
          transaction_id: null,
          tool: 'add_payslip',
          action: 'created',
          oauth_grant_id: grant.id,
        },
      ]
    )
    const rows = await Transaction.query()
      .where('payslip_id', answer.payslip.id)
      .orWhere('transfer_id', answer.payslip.transferId)
    assert.sameMembers(
      traces.filter((row) => row.target_type === 'transaction').map((row) => row.transaction_id),
      rows.map((row) => row.id)
    )
    assert.isTrue(
      traces.every((row) => row.action === 'created'),
      'every row it wrote is created'
    )
    await mcp.close()
  })

  test('test_add_payslip_links_a_candidate_transfer_and_traces_its_legs_updated', async ({
    assert,
  }) => {
    const side = await household()
    const net = await TransferFactory.merge({
      householdId: side.fixture.household.id,
      fromAccountId: side.wallet.id,
      toAccountId: side.everyday.id,
      date: '2026-09-30',
      amountCents: 80_000,
      memo: 'Pay run',
    }).create()
    const { mcp } = await connectWriter(side.fixture)
    const args = {
      clientId: randomUUID(),
      accountId: side.wallet.id,
      date: '2026-09-30',
      grossCents: 100_000,
      deductions: [{ categoryId: side.taxes.id, amountCents: 20_000 }],
      transferId: net.id,
    }

    const candidates = await mcp.data('find_payslip_candidates', { accountId: side.wallet.id })
    const mismatch = await mcp.call('add_payslip', {
      ...args,
      clientId: randomUUID(),
      deductions: [{ categoryId: side.taxes.id, amountCents: 19_000 }],
    })
    const answer = await mcp.data('add_payslip', args)
    const retry = await mcp.data('add_payslip', args)

    assert.deepEqual(
      candidates.candidates.map((candidate: any) => candidate.transferId),
      [net.id]
    )
    assert.isTrue(mismatch.isError)
    assert.include(mismatch.text, '1000 cents apart')
    assert.equal(answer.payslip.transferId, net.id)
    assert.lengthOf(answer.changed, 2)
    assert.isFalse(retry.added)
    assert.equal(retry.payslip.id, answer.payslip.id)
    assert.lengthOf(await Payslip.query().where('household_id', side.fixture.household.id), 1)
    const traces = await tracesOf(side, 'add_payslip')
    const updated = traces
      .filter((row) => row.action === 'updated')
      .map((row) => row.transaction_id)
    assert.sameMembers(updated, await legIds(net.id))
    await mcp.close()
  })

  test('test_add_payslip_in_another_households_account_is_not_found', async ({ assert }) => {
    const side = await household()
    const other = await household()
    const { mcp } = await connectWriter(side.fixture)

    const answer = await mcp.call('add_payslip', {
      clientId: randomUUID(),
      accountId: other.wallet.id,
      date: '2026-09-30',
      grossCents: 100_000,
      deductions: [],
      toAccountId: side.everyday.id,
    })
    const candidates = await mcp.call('find_payslip_candidates', { accountId: other.wallet.id })

    assert.isTrue(answer.isError)
    assert.equal(answer.text, NOT_FOUND_MESSAGE)
    assert.isTrue(candidates.isError)
    assert.equal(candidates.text, NOT_FOUND_MESSAGE)
    assert.lengthOf(await Payslip.query().where('household_id', other.fixture.household.id), 0)
    await mcp.close()
  })

  test('test_add_payslip_with_read_scope_adds_nothing', async ({ assert }) => {
    const side = await household()
    const { mcp } = await connectWriter(side.fixture, side.fixture.owner, ['read'])

    const answer = await mcp.call('add_payslip', {
      clientId: randomUUID(),
      accountId: side.wallet.id,
      date: '2026-09-30',
      grossCents: 100_000,
      deductions: [],
      toAccountId: side.everyday.id,
    })

    assert.isTrue(answer.isError)
    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.lengthOf(await Payslip.query().where('household_id', side.fixture.household.id), 0)
    await mcp.close()
  })

  test('test_find_payslip_candidates_matches_the_endpoint_and_withholds_a_private_memo', async ({
    client,
    assert,
  }) => {
    const side = await household()
    await TransferFactory.merge({
      householdId: side.fixture.household.id,
      fromAccountId: side.wallet.id,
      toAccountId: side.everyday.id,
      date: '2026-09-15',
      amountCents: 40_000,
      memo: 'Mid month',
    }).create()
    const secret = await TransactionFactory.merge({
      householdId: side.fixture.household.id,
      accountId: side.wallet.id,
      amountCents: -30_000,
      date: '2026-09-20',
      paidByUserId: side.fixture.member.id,
      createdByUserId: side.fixture.member.id,
    })
      .apply('transfer')
      .apply('private')
      .create()
    const transfer = await Transfer.findOrFail(secret.transferId!)
    transfer.memo = 'Secret stash'
    await transfer.save()
    const { mcp } = await connectWriter(side.fixture, side.fixture.owner, ['read'])

    const answer = await mcp.data('find_payslip_candidates', { accountId: side.wallet.id })
    const response = await client
      .get('/api/v1/payslips/candidates')
      .qs({ accountId: side.wallet.id })
      .actingAs(side.fixture.owner)
    response.assertStatus(200)

    assert.deepEqual(
      answer.candidates.map((candidate: any) => [candidate.transferId, candidate.amount.cents]),
      response.body().data.map((candidate: any) => [candidate.transferId, candidate.amountCents])
    )
    assert.deepEqual(
      answer.candidates.map((candidate: any) => candidate.memo),
      [null, 'Mid month']
    )
    assert.notInclude(JSON.stringify(answer), 'Secret')
    await mcp.close()
  })
})
