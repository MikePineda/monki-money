import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import Transaction from '#models/transaction'
import OauthClient from '#models/oauth_client'
import limiter from '@adonisjs/limiter/services/main'
import { categoryBySlug } from '#tests/helpers/ledger'
import { createHousehold } from '#tests/helpers/household'
import { connectMcp } from '#tests/helpers/mcp'
import { resolveGrantPrincipal } from '#services/oauth/grant_access'
import { withoutGlobalTransaction } from '#tests/helpers/committed'
import { assistantWrites, connectWriter } from '#tests/helpers/mcp_write'
import { CLIENT_ID_REUSED_MESSAGE } from '#mcp/tools/add_transaction'
import { NOT_FOUND_MESSAGE, WRITE_NOT_ALLOWED_MESSAGE } from '#mcp/tool_errors'
import { TransactionFactory } from '#database/factories/transaction_factory'

/**
 * `add_transaction`: POST /transactions' validator and service behind the
 * write gate, the clientId as the idempotency key, and a duplicate check
 * (the receipt-matching rule) before an expense.
 */

async function household() {
  const fixture = await createHousehold({
    users: 2,
    taxonomy: true,
    accounts: [{ name: 'Everyday' }, { name: 'Owner card', owner: 0 }],
  })
  const [everyday, ownerCard] = fixture.accounts
  const groceries = await categoryBySlug(fixture.household.id, 'groceries')
  const alcohol = await categoryBySlug(fixture.household.id, 'alcohol')
  return { ...fixture, everyday, ownerCard, groceries, alcohol }
}

type Home = Awaited<ReturnType<typeof household>>

function purchase(home: Home, overrides: Record<string, unknown> = {}) {
  return {
    clientId: randomUUID(),
    kind: 'expense',
    date: '2026-10-10',
    accountId: home.everyday.id,
    amountCents: 4_250,
    currencyCode: 'AUD',
    payee: 'Corner Grocer',
    ...overrides,
  }
}

function rowsOf(home: Home) {
  return Transaction.query().where('household_id', home.household.id).orderBy('id')
}

test.group('MCP: add_transaction', (group) => {
  group.each.setup(() => limiter.clear())

  test('test_add_transaction_without_write_scope_is_refused_and_adds_nothing', async ({
    assert,
  }) => {
    const home = await household()
    const { mcp } = await connectWriter(home, home.owner, ['read'])

    const answer = await mcp.call('add_transaction', purchase(home))

    assert.isTrue(answer.isError)
    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.lengthOf(await rowsOf(home), 0)
    await mcp.close()
  })

  test('test_add_transaction_with_write_adds_the_expense_and_records_the_trace', async ({
    assert,
  }) => {
    const home = await household()
    const { mcp, grant } = await connectWriter(home)

    const data = await mcp.data(
      'add_transaction',
      purchase(home, { categoryId: home.groceries.id, note: 'Weekly shop', tags: ['weekly'] })
    )

    const [row] = await rowsOf(home)
    assert.isTrue(data.added)
    assert.lengthOf(data.changed, 1)
    assert.isNull(data.changed[0].before)
    assert.include(data.changed[0].after, { id: row.id, categoryId: home.groceries.id })
    assert.equal(data.transaction.amount.cents, -4_250)
    assert.include(row.serialize(), {
      amountCents: -4_250,
      kind: 'expense',
      source: 'manual',
      status: 'cleared',
      description: 'Weekly shop',
      createdByUserId: home.owner.id,
    })
    assert.deepEqual(row.tags, ['weekly'])
    assert.deepEqual(await assistantWrites(home), [
      {
        transaction_id: row.id,
        tool: 'add_transaction',
        action: 'created',
        oauth_grant_id: grant.id,
      },
    ])
    await mcp.close()
  })

  test('test_add_transaction_is_refused_after_write_is_switched_off_mid_way', async ({
    assert,
  }) => {
    const home = await household()
    const { mcp, grant } = await connectWriter(home)
    await mcp.data('add_transaction', purchase(home))
    await mcp.close()

    grant.scopes = ['read']
    await grant.save()
    const next = await connectMcp(await resolveGrantPrincipal(grant))
    const answer = await next.call('add_transaction', purchase(home, { amountCents: 999 }))

    assert.isTrue(answer.isError)
    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.lengthOf(await rowsOf(home), 1)
    await next.close()
  })

  test('test_add_transaction_retry_with_the_same_client_id_returns_the_first_row', async ({
    assert,
  }) => {
    const home = await household()
    const { mcp } = await connectWriter(home)
    const args = purchase(home)

    const first = await mcp.data('add_transaction', args)
    const again = await mcp.data('add_transaction', { ...args, payee: 'Changed on retry' })

    assert.isFalse(again.added)
    assert.lengthOf(again.changed, 0)
    assert.equal(again.transaction.id, first.transaction.id)
    assert.equal(again.transaction.payee, 'Corner Grocer')
    assert.lengthOf(await rowsOf(home), 1)
    assert.lengthOf(await assistantWrites(home), 1)
    await mcp.close()
  })

  test('test_client_id_reused_for_another_amount_date_or_account_is_refused', async ({
    assert,
  }) => {
    const home = await household()
    const { mcp } = await connectWriter(home)
    const args = purchase(home)
    await mcp.data('add_transaction', args)

    for (const other of [
      { amountCents: 4_251 },
      { date: '2026-10-11' },
      { accountId: home.ownerCard.id },
      { kind: 'income' },
    ]) {
      const answer = await mcp.call('add_transaction', { ...args, ...other })

      assert.isTrue(answer.isError, JSON.stringify(other))
      assert.equal(answer.text, CLIENT_ID_REUSED_MESSAGE)
    }
    assert.lengthOf(await rowsOf(home), 1)
    assert.lengthOf(await assistantWrites(home), 1)
    await mcp.close()
  })

  test('test_add_transaction_asks_for_the_charged_amount_and_the_account', async ({ assert }) => {
    const home = await household()
    const { mcp } = await connectWriter(home)

    const { tools } = await mcp.client.listTools()
    const description = tools.find((tool) => tool.name === 'add_transaction')?.description ?? ''

    assert.include(description, 'amount actually charged, card surcharge included')
    assert.include(description, 'Confirm the account with the person')
    assert.include(description, 'arrives as a second row')
    await mcp.close()
  })

  test('test_two_concurrent_calls_with_the_same_client_id_add_one_row', async ({
    assert,
    cleanup,
  }) => {
    const committed = await withoutGlobalTransaction(cleanup)
    const home = committed.track(await createHousehold({ accounts: [{ name: 'Everyday' }] }))
    const { mcp, grant } = await connectWriter(home)
    try {
      const args = purchase({ everyday: home.accounts[0] } as Home)
      const answers = await Promise.all([
        mcp.data('add_transaction', args),
        mcp.data('add_transaction', args),
        mcp.data('add_transaction', args),
      ])

      const rows = await Transaction.query().where('household_id', home.household.id)
      assert.lengthOf(rows, 1)
      assert.deepEqual(
        answers.map((answer) => answer.transaction.id),
        [rows[0].id, rows[0].id, rows[0].id]
      )
      assert.lengthOf(
        answers.filter((answer) => answer.added),
        1
      )
      assert.lengthOf(await assistantWrites(home), 1)
    } finally {
      await mcp.close()
      await grant.delete()
      await OauthClient.query().where('id', grant.oauthClientId).delete()
    }
  })

  test('test_add_transaction_splits_off_by_n_cents_say_by_how_many', async ({ assert }) => {
    const home = await household()
    const { mcp } = await connectWriter(home)
    const split = (first: number, second: number) =>
      purchase(home, {
        amountCents: 5_000,
        splits: [
          { categoryId: home.groceries.id, amountCents: first },
          { categoryId: home.alcohol.id, amountCents: second },
        ],
      })

    const short = await mcp.call('add_transaction', split(3_000, 1_850))
    const over = await mcp.call('add_transaction', split(3_000, 2_075))

    assert.isTrue(short.isError)
    assert.include(short.text, 'short of')
    assert.include(short.text, 'by 150 cents')
    assert.isTrue(over.isError)
    assert.include(over.text, 'go over')
    assert.include(over.text, 'by 75 cents')
    assert.lengthOf(await rowsOf(home), 0)

    const exact = await mcp.data('add_transaction', split(3_000, 2_000))
    assert.isTrue(exact.added)
    assert.deepEqual(
      exact.transaction.splits.map((line: any) => line.amount.cents),
      [-3_000, -2_000]
    )
    await mcp.close()
  })

  test('test_add_transaction_in_another_currency_than_the_account_is_refused', async ({
    assert,
  }) => {
    const home = await household()
    const { mcp } = await connectWriter(home)

    const answer = await mcp.call('add_transaction', purchase(home, { currencyCode: 'USD' }))

    assert.isTrue(answer.isError)
    assert.include(answer.text, 'is in AUD, not USD')
    assert.lengthOf(await rowsOf(home), 0)
    await mcp.close()
  })

  test('test_add_transaction_with_another_households_account_answers_not_found', async ({
    assert,
  }) => {
    const home = await household()
    const other = await createHousehold({ accounts: [{}] })
    const { mcp } = await connectWriter(home)

    const foreign = await mcp.call(
      'add_transaction',
      purchase(home, { accountId: other.accounts[0].id })
    )
    const missing = await mcp.call('add_transaction', purchase(home, { accountId: 99_999_999 }))

    assert.equal(foreign.text, NOT_FOUND_MESSAGE)
    assert.equal(missing.text, NOT_FOUND_MESSAGE)
    assert.lengthOf(await rowsOf(home), 0)
    await mcp.close()
  })

  test('test_probable_duplicate_is_returned_and_nothing_is_added_until_confirmed', async ({
    assert,
  }) => {
    const home = await household()
    const bankRow = await TransactionFactory.merge({
      householdId: home.household.id,
      accountId: home.everyday.id,
      createdByUserId: home.owner.id,
      date: '2026-10-08',
      amountCents: -4_300,
      payee: 'CORNER GROCER 1234',
    })
      .apply('imported')
      .create()
    const { mcp } = await connectWriter(home)
    const args = purchase(home)

    const first = await mcp.data('add_transaction', args)

    assert.isFalse(first.added)
    assert.isNull(first.transaction)
    assert.lengthOf(first.changed, 0)
    assert.deepEqual(
      first.duplicateOf.map((row: any) => row.id),
      [bankRow.id]
    )
    assert.include(first.message, 'confirmedNotDuplicate')
    assert.lengthOf(await rowsOf(home), 1)
    assert.lengthOf(await assistantWrites(home), 0)

    const confirmed = await mcp.data('add_transaction', { ...args, confirmedNotDuplicate: true })

    assert.isTrue(confirmed.added)
    assert.lengthOf(await rowsOf(home), 2)
    await mcp.close()
  })

  test('test_expense_already_split_by_a_saved_receipt_is_returned_as_the_duplicate', async ({
    assert,
  }) => {
    const home = await household()
    const bankRow = await TransactionFactory.merge({
      householdId: home.household.id,
      accountId: home.everyday.id,
      createdByUserId: home.owner.id,
      date: '2026-10-10',
      amountCents: -4_250,
      payee: null,
      categoryId: null,
    })
      .apply('imported')
      .create()
    const { mcp } = await connectWriter(home)
    await mcp.data('save_receipt', {
      transactionId: bankRow.id,
      currencyCode: 'AUD',
      lines: [
        { categoryId: home.groceries.id, amountCents: 3_000 },
        { categoryId: home.alcohol.id, amountCents: 1_250 },
      ],
    })
    await bankRow.refresh()
    assert.isTrue(bankRow.isSplit)

    // The same receipt sent again as a new purchase.
    const data = await mcp.data('add_transaction', purchase(home))

    assert.isFalse(data.added)
    assert.deepEqual(
      data.duplicateOf.map((row: any) => row.id),
      [bankRow.id]
    )
    assert.lengthOf(await rowsOf(home), 1)
    await mcp.close()
  })

  test('test_client_id_replay_comes_before_the_duplicate_check', async ({ assert }) => {
    const home = await household()
    const { mcp } = await connectWriter(home)
    const args = purchase(home)
    const first = await mcp.data('add_transaction', args)

    // The row just added matches its own retry: still the replay, not a duplicate.
    const again = await mcp.data('add_transaction', args)

    assert.equal(again.transaction.id, first.transaction.id)
    assert.lengthOf(again.duplicateOf, 0)
    assert.lengthOf(await rowsOf(home), 1)
    await mcp.close()
  })

  test('test_partner_private_row_is_never_returned_as_a_duplicate', async ({ assert }) => {
    const home = await household()
    await TransactionFactory.merge({
      householdId: home.household.id,
      accountId: home.everyday.id,
      createdByUserId: home.member.id,
      paidByUserId: home.member.id,
      date: '2026-10-10',
      amountCents: -4_250,
      payee: 'Secret gift',
    })
      .apply('private')
      .create()
    const { mcp } = await connectWriter(home)

    const data = await mcp.data('add_transaction', purchase(home))

    assert.isTrue(data.added)
    assert.lengthOf(data.duplicateOf, 0)
    assert.notInclude(JSON.stringify(data), 'Secret gift')
    await mcp.close()
  })

  test('test_income_is_added_without_a_duplicate_check', async ({ assert }) => {
    const home = await household()
    await TransactionFactory.merge({
      householdId: home.household.id,
      accountId: home.everyday.id,
      createdByUserId: home.owner.id,
      date: '2026-10-10',
      amountCents: -4_250,
    }).create()
    const { mcp } = await connectWriter(home)

    const data = await mcp.data('add_transaction', purchase(home, { kind: 'income' }))

    assert.isTrue(data.added)
    assert.equal(data.transaction.amount.cents, 4_250)
    await mcp.close()
  })

  test('test_add_transaction_stores_the_same_row_as_post_transactions', async ({
    assert,
    client,
  }) => {
    const home = await household()
    const { mcp } = await connectWriter(home)
    const common = {
      kind: 'expense',
      date: '2026-10-10',
      accountId: home.ownerCard.id,
      amountCents: 1_999,
      payee: 'Bookshop',
      tags: ['gifts'],
    }

    const viaTool = await mcp.data('add_transaction', {
      ...common,
      clientId: randomUUID(),
      currencyCode: 'AUD',
      note: 'Novel',
      fromReceipt: true,
      confirmedNotDuplicate: true,
    })
    const viaApi = await client
      .post('/api/v1/transactions')
      .json({ ...common, clientId: randomUUID(), description: 'Novel', source: 'receipt' })
      .actingAs(home.owner)
    viaApi.assertStatus(201)

    const stored = async (id: number) => {
      const row = await Transaction.findOrFail(id)
      const fields: Record<string, unknown> = row.serialize()
      for (const key of ['id', 'clientId', 'createdAt', 'updatedAt']) delete fields[key]
      return fields
    }
    const tool = await stored(viaTool.transaction.id)
    assert.deepEqual(tool, await stored(viaApi.body().data.id))
    // The app's defaults: the account owner pays, cleared, the receipt source.
    assert.include(tool, { paidByUserId: home.owner.id, status: 'cleared', source: 'receipt' })
    await mcp.close()
  })
})
