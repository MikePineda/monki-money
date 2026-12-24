import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import Account from '#models/account'
import Transaction from '#models/transaction'
import MerchantRule from '#models/merchant_rule'
import limiter from '@adonisjs/limiter/services/main'
import type User from '#models/user'
import type { ApiClient } from '@japa/api-client'
import { categoryBySlug } from '#tests/helpers/ledger'
import { createHousehold, type TestHousehold } from '#tests/helpers/household'
import { resolveGrantPrincipal } from '#services/oauth/grant_access'
import { NOT_FOUND_MESSAGE, WRITE_NOT_ALLOWED_MESSAGE } from '#mcp/tool_errors'
import { connectMcp, createGrant, type McpTestClient } from '#tests/helpers/mcp'
import { TransactionFactory } from '#database/factories/transaction_factory'

/**
 * The receipt tools: `find_receipt_matches` (the scanner's "is it already
 * in the ledger?") and `save_receipt` (its breakdown saved onto that row),
 * the same services and rules as `GET /receipts/matches` and
 * `PATCH /transactions/:id`.
 */

async function household() {
  const fixture = await createHousehold({
    users: 2,
    taxonomy: true,
    accounts: [{ name: 'Everyday' }, { name: 'Savings', kind: 'savings' }],
  })
  const [groceries, alcohol, fees] = await Promise.all(
    ['groceries', 'alcohol', 'bank-fees'].map((slug) => categoryBySlug(fixture.household.id, slug))
  )
  const base = {
    householdId: fixture.household.id,
    accountId: fixture.accounts[0].id,
    createdByUserId: fixture.owner.id,
  }
  return { fixture, groceries, alcohol, fees, base }
}

/** An SDK client for `user` through a real grant with `scopes`. */
async function connectAs(fixture: TestHousehold, user: User, scopes = ['read', 'write']) {
  const grant = await createGrant(fixture, user, { scopes })
  const mcp = await connectMcp(await resolveGrantPrincipal(grant))
  return { grant, mcp }
}

/** An imported bank row of $50.00 on 3 October, no payee or category yet. */
function bankRow(base: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
  return TransactionFactory.merge({
    ...base,
    amountCents: -5_000,
    date: '2026-10-03',
    payee: null,
    categoryId: null,
    ...overrides,
  })
    .apply('imported')
    .create()
}

/** The stored row with its lines, as the database has it. */
async function stored(id: number) {
  const row = await Transaction.query()
    .where('id', id)
    .preload('splits', (lines) => lines.orderBy('sort_order'))
    .firstOrFail()
  return {
    amountCents: row.amountCents,
    accountId: row.accountId,
    date: row.date,
    bankDate: row.bankDate,
    rawDescription: row.rawDescription,
    status: row.status,
    source: row.source,
    payee: row.payee,
    categoryId: row.categoryId,
    isSplit: row.isSplit,
    needsReview: row.needsReview,
    splits: row.splits.map((line) => ({
      categoryId: line.categoryId,
      amountCents: line.amountCents,
      memo: line.memo,
    })),
  }
}

function writesOf(transactionId: number) {
  return db.from('assistant_writes').where('transaction_id', transactionId)
}

async function matchesOverHttp(client: ApiClient, user: User, query: Record<string, unknown>) {
  const response = await client.get('/api/v1/receipts/matches').qs(query).actingAs(user)
  response.assertStatus(200)
  return response.body()
}

function saveReceipt(mcp: McpTestClient, args: Record<string, unknown>) {
  return mcp.call('save_receipt', { currencyCode: 'AUD', ...args })
}

async function markSplit(row: Transaction) {
  row.merge({ isSplit: true, categoryId: null })
  await row.save()
  return row
}

test.group('MCP: find_receipt_matches', (group) => {
  group.each.setup(() => limiter.clear())

  test('test_find_receipt_matches_gives_the_same_rows_as_the_matches_endpoint', async ({
    client,
    assert,
  }) => {
    const { fixture, base, groceries } = await household()
    const exact = await bankRow(base)
    const surcharged = await bankRow(base, { amountCents: -5_100, date: '2026-10-04' })
    const handTyped = await TransactionFactory.merge({
      ...base,
      amountCents: -5_000,
      date: '2026-10-01',
      categoryId: groceries.id,
    }).create()
    await markSplit(await bankRow(base, { date: '2026-10-02' }))
    await TransactionFactory.merge({ ...base, amountCents: -5_000, date: '2026-10-03' })
      .apply('transfer')
      .create()
    const { mcp } = await connectAs(fixture, fixture.owner, ['read'])
    const input = { totalCents: 5_000, date: '2026-10-03', currencyCode: 'AUD' }

    const tool = await mcp.data('find_receipt_matches', input)
    const http = await matchesOverHttp(client, fixture.owner, input)

    const ids = tool.matches.map((match: any) => match.transaction.id)
    assert.deepEqual(
      ids,
      http.data.map((row: any) => row.id)
    )
    assert.deepEqual(ids, [exact.id, handTyped.id, surcharged.id])
    assert.equal(tool.bankThrough, http.meta.bankThrough)
    assert.equal(tool.bankThrough, '2026-10-04')
    assert.equal(tool.alreadySplit, http.meta.alreadySplit)
    assert.isTrue(tool.alreadySplit)
    assert.equal(tool.matches[0].transaction.amount.cents, -5_000)
    await mcp.close()
  })

  test('test_find_receipt_matches_says_how_far_a_surcharged_row_is_above_the_total', async ({
    assert,
  }) => {
    const { fixture, base } = await household()
    const surcharged = await bankRow(base, { amountCents: -10_300 })
    const { mcp } = await connectAs(fixture, fixture.owner, ['read'])

    const data = await mcp.data('find_receipt_matches', {
      totalCents: 10_000,
      date: '2026-10-03',
      currencyCode: 'aud',
    })

    assert.deepEqual(
      data.matches.map((match: any) => ({
        id: match.transaction.id,
        canTakeBreakdown: match.canTakeBreakdown,
        problem: match.problem,
        overByCents: match.overByCents,
      })),
      [{ id: surcharged.id, canTakeBreakdown: true, problem: null, overByCents: 300 }]
    )
    await mcp.close()
  })

  test('test_find_receipt_matches_never_offers_split_transfer_payslip_or_other_currency_rows', async ({
    client,
    assert,
  }) => {
    const { fixture, base, groceries } = await household()
    const [everyday, savings] = fixture.accounts
    const eligible = await bankRow(base)
    await markSplit(await bankRow(base))
    await TransactionFactory.merge({ ...base, amountCents: -5_000, date: '2026-10-03' })
      .apply('transfer')
      .create()
    const payslip = await client
      .post('/api/v1/payslips')
      .json({
        accountId: everyday.id,
        date: '2026-10-03',
        grossCents: 100_000,
        deductions: [{ categoryId: groceries.id, amountCents: 5_000 }],
        toAccountId: savings.id,
      })
      .actingAs(fixture.owner)
    payslip.assertStatus(201)
    const usd = await Account.findOrFail(savings.id)
    usd.currencyCode = 'USD'
    await usd.save()
    await bankRow({ ...base, accountId: usd.id }, { currencyCode: 'USD' })
    const { mcp } = await connectAs(fixture, fixture.owner, ['read'])

    const data = await mcp.data('find_receipt_matches', {
      totalCents: 5_000,
      date: '2026-10-03',
      currencyCode: 'AUD',
    })

    assert.deepEqual(
      data.matches.map((match: any) => [match.transaction.id, match.problem]),
      [[eligible.id, null]]
    )
    assert.isTrue(data.matches[0].canTakeBreakdown)
    // The split one probably took this receipt already: "nothing matched" would be false.
    assert.isTrue(data.alreadySplit)
    await mcp.close()
  })

  test('test_find_receipt_matches_never_reveals_the_partners_private_rows', async ({
    client,
    assert,
  }) => {
    const { fixture, base } = await household()
    const partners = {
      ...base,
      paidByUserId: fixture.member.id,
      createdByUserId: fixture.member.id,
    }
    // The partner's private purchase is the only row that fits; their
    // private split row and private bank row would change the meta.
    await TransactionFactory.merge({
      ...partners,
      amountCents: -5_000,
      date: '2026-10-03',
      payee: 'Secret Jeweller',
    })
      .apply('private')
      .create()
    await TransactionFactory.merge({ ...partners, amountCents: -5_000, date: '2026-10-04' })
      .apply('private')
      .apply('split')
      .create()
    await TransactionFactory.merge({ ...partners, amountCents: -9_999, date: '2026-10-09' })
      .apply('imported')
      .apply('private')
      .create()
    const { mcp } = await connectAs(fixture, fixture.owner, ['read'])
    const input = { totalCents: 5_000, date: '2026-10-03', currencyCode: 'AUD' }

    const answer = await mcp.call('find_receipt_matches', input)
    const http = await matchesOverHttp(client, fixture.owner, input)

    assert.isFalse(answer.isError)
    assert.deepEqual(answer.data, { matches: [], bankThrough: null, alreadySplit: false })
    assert.deepEqual(http.data, [])
    assert.notInclude(answer.text, 'Secret Jeweller')
    assert.notInclude(answer.text, 'private')

    // The partner finds their own row.
    const theirs = await connectAs(fixture, fixture.member, ['read'])
    const own = await theirs.mcp.data('find_receipt_matches', input)
    assert.lengthOf(own.matches, 1)
    assert.isFalse(own.matches[0].transaction.isMasked)
    await theirs.mcp.close()
    await mcp.close()
  })

  test('test_find_receipt_matches_validates_like_the_endpoint', async ({ assert }) => {
    const { fixture } = await household()
    const { mcp } = await connectAs(fixture, fixture.owner, ['read'])

    const valid = { totalCents: 1_000, date: '2026-10-03', currencyCode: 'AUD' }
    for (const wrong of [{ totalCents: 0 }, { currencyCode: '' }, { currencyCode: 'AU' }]) {
      const answer = await mcp.call('find_receipt_matches', { ...valid, ...wrong })
      assert.isTrue(answer.isError, JSON.stringify(wrong))
    }
    await mcp.close()
  })
})

test.group('MCP: save_receipt', (group) => {
  group.each.setup(() => limiter.clear())

  test('test_save_receipt_without_write_scope_is_refused_and_changes_nothing', async ({
    assert,
  }) => {
    const { fixture, base, groceries } = await household()
    const row = await bankRow(base)
    const before = await stored(row.id)
    const { mcp } = await connectAs(fixture, fixture.owner, ['read'])

    const answer = await saveReceipt(mcp, {
      transactionId: row.id,
      lines: [{ categoryId: groceries.id, amountCents: 5_000 }],
    })

    assert.isTrue(answer.isError)
    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.deepEqual(await stored(row.id), before)
    await mcp.close()
  })

  test('test_save_receipt_turns_the_lines_into_splits_and_keeps_the_bank_row', async ({
    assert,
  }) => {
    const { fixture, base, groceries, alcohol } = await household()
    const row = await bankRow(base, { categoryId: groceries.id })
    const before = await stored(row.id)
    const { mcp, grant } = await connectAs(fixture, fixture.owner)

    const data = await mcp.data('save_receipt', {
      transactionId: row.id,
      currencyCode: 'AUD',
      payee: 'Synthetic Grocer',
      lines: [
        { categoryId: groceries.id, amountCents: 3_200, memo: 'Bread + milk' },
        { categoryId: alcohol.id, amountCents: 1_800, memo: 'Wine' },
      ],
    })

    assert.deepEqual(await stored(row.id), {
      ...before,
      payee: 'Synthetic Grocer',
      categoryId: null,
      isSplit: true,
      needsReview: false,
      splits: [
        { categoryId: groceries.id, amountCents: -3_200, memo: 'Bread + milk' },
        { categoryId: alcohol.id, amountCents: -1_800, memo: 'Wine' },
      ],
    })
    assert.deepEqual(data.skipped, [])
    assert.lengthOf(data.changed, 1)
    const [change] = data.changed
    assert.equal(change.transactionId, row.id)
    assert.isFalse(change.before.isSplit)
    assert.equal(change.before.categoryId, groceries.id)
    assert.deepEqual(change.before.splits, [])
    assert.isTrue(change.after.isSplit)
    assert.equal(change.after.payee, 'Synthetic Grocer')
    assert.deepEqual(
      change.after.splits.map((line: any) => [line.categoryId, line.amount.cents, line.memo]),
      [
        [groceries.id, -3_200, 'Bread + milk'],
        [alcohol.id, -1_800, 'Wine'],
      ]
    )
    const writes = await writesOf(row.id)
    assert.lengthOf(writes, 1)
    assert.include(writes[0], {
      household_id: fixture.household.id,
      oauth_grant_id: grant.id,
      tool: 'save_receipt',
      action: 'updated',
      client_name: 'Claude',
    })
    await mcp.close()
  })

  test('test_save_receipt_is_refused_once_the_grant_loses_write_between_two_calls', async ({
    assert,
  }) => {
    const { fixture, base, groceries } = await household()
    const first = await bankRow(base)
    const second = await bankRow(base)
    const { mcp, grant } = await connectAs(fixture, fixture.owner)
    const lines = [{ categoryId: groceries.id, amountCents: 5_000 }]
    const firstCall = await saveReceipt(mcp, { transactionId: first.id, lines })
    assert.isFalse(firstCall.isError)
    await mcp.close()

    grant.scopes = ['read']
    await grant.save()
    // The door resolves the principal again on every /mcp call.
    const next = await connectMcp(await resolveGrantPrincipal(grant))
    const answer = await saveReceipt(next, { transactionId: second.id, lines })

    assert.isTrue(answer.isError)
    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.include(await stored(second.id), { categoryId: null })
    await next.close()
  })

  test('test_save_receipt_puts_what_the_lines_leave_on_one_extra_line', async ({ assert }) => {
    const { fixture, base, groceries, alcohol, fees } = await household()
    const row = await bankRow(base)
    const { mcp } = await connectAs(fixture, fixture.owner)

    const answer = await saveReceipt(mcp, {
      transactionId: row.id,
      otherCategoryId: fees.id,
      lines: [
        { categoryId: groceries.id, amountCents: 3_000, memo: 'Bread' },
        { categoryId: alcohol.id, amountCents: 1_800 },
      ],
    })

    assert.isFalse(answer.isError, answer.text)
    const after = await stored(row.id)
    assert.deepEqual(after.splits, [
      { categoryId: groceries.id, amountCents: -3_000, memo: 'Bread' },
      { categoryId: alcohol.id, amountCents: -1_800, memo: null },
      { categoryId: fees.id, amountCents: -200, memo: 'Other on this receipt' },
    ])
    assert.equal(after.amountCents, -5_000)
    await mcp.close()
  })

  test('test_save_receipt_refuses_lines_over_the_amount_with_the_difference', async ({
    assert,
  }) => {
    const { fixture, base, groceries } = await household()
    const row = await bankRow(base)
    const before = await stored(row.id)
    const { mcp } = await connectAs(fixture, fixture.owner)

    const answer = await saveReceipt(mcp, {
      transactionId: row.id,
      lines: [
        { categoryId: groceries.id, amountCents: 4_000 },
        { categoryId: groceries.id, amountCents: 1_250 },
      ],
    })

    assert.isTrue(answer.isError)
    assert.include(answer.text, '250 cents more than')
    assert.include(answer.text, '5000 cents')
    assert.deepEqual(await stored(row.id), before)
    assert.lengthOf(await writesOf(row.id), 0)
    await mcp.close()
  })

  test('test_save_receipt_without_other_category_says_how_many_cents_are_left', async ({
    assert,
  }) => {
    const { fixture, base, groceries } = await household()
    const row = await bankRow(base)
    const before = await stored(row.id)
    const { mcp } = await connectAs(fixture, fixture.owner)

    const answer = await saveReceipt(mcp, {
      transactionId: row.id,
      lines: [{ categoryId: groceries.id, amountCents: 4_800 }],
    })

    assert.isTrue(answer.isError)
    assert.include(answer.text, 'leave 200 cents')
    assert.include(answer.text, 'otherCategoryId')
    assert.deepEqual(await stored(row.id), before)
    await mcp.close()
  })

  test('test_save_receipt_with_one_resulting_line_sets_the_category_and_a_hold_keeps_its_review_flag', async ({
    assert,
  }) => {
    const { fixture, base, groceries } = await household()
    const posted = await bankRow(base)
    const hold = await TransactionFactory.merge({
      ...base,
      amountCents: -5_000,
      date: '2026-10-03',
      payee: 'Grocer',
      categoryId: null,
    })
      .apply('imported')
      .apply('pending')
      .create()
    assert.isTrue(hold.needsReview)
    const { mcp } = await connectAs(fixture, fixture.owner)
    const lines = [{ categoryId: groceries.id, amountCents: 5_000, memo: 'Weekly shop' }]

    await mcp.data('save_receipt', { transactionId: posted.id, currencyCode: 'AUD', lines })
    await mcp.data('save_receipt', {
      transactionId: hold.id,
      currencyCode: 'AUD',
      payee: 'Ignored Payee',
      lines,
    })

    const plain = await stored(posted.id)
    assert.include(plain, { categoryId: groceries.id, isSplit: false, needsReview: false })
    assert.deepEqual(plain.splits, [])
    // A hold's flag can mean "the bank dropped it": a category does not answer that.
    assert.include(await stored(hold.id), {
      categoryId: groceries.id,
      isSplit: false,
      needsReview: true,
      status: 'pending',
      // The payee is set only when the row has none.
      payee: 'Grocer',
    })
    await mcp.close()
  })

  test('test_save_receipt_refuses_another_currency_without_converting', async ({ assert }) => {
    const { fixture, base, groceries } = await household()
    const row = await bankRow(base)
    const before = await stored(row.id)
    const { mcp } = await connectAs(fixture, fixture.owner)

    const answer = await saveReceipt(mcp, {
      transactionId: row.id,
      currencyCode: 'usd',
      lines: [{ categoryId: groceries.id, amountCents: 5_000 }],
    })

    assert.isTrue(answer.isError)
    assert.include(answer.text, 'USD')
    assert.include(answer.text, 'AUD')
    assert.include(answer.text, 'converted')
    assert.deepEqual(await stored(row.id), before)
    await mcp.close()
  })

  test('test_save_receipt_needs_a_three_letter_currency_code', async ({ assert }) => {
    const { fixture, base, groceries } = await household()
    const row = await bankRow(base)
    const before = await stored(row.id)
    const { mcp } = await connectAs(fixture, fixture.owner)

    for (const currencyCode of ['', '   ', 'AU', 'AUDS', '$']) {
      const answer = await saveReceipt(mcp, {
        transactionId: row.id,
        currencyCode,
        lines: [{ categoryId: groceries.id, amountCents: 5_000 }],
      })
      assert.isTrue(answer.isError, `"${currencyCode}"`)
    }
    assert.deepEqual(await stored(row.id), before)
    await mcp.close()
  })

  test('test_save_receipt_refuses_split_transfer_payslip_and_income_rows_with_a_plain_reason', async ({
    client,
    assert,
  }) => {
    const { fixture, base, groceries, alcohol } = await household()
    const [everyday, savings] = fixture.accounts
    const split = await client
      .post('/api/v1/transactions')
      .json({
        kind: 'expense',
        accountId: everyday.id,
        date: '2026-10-03',
        amountCents: 5_000,
        splits: [
          { categoryId: groceries.id, amountCents: 2_500 },
          { categoryId: alcohol.id, amountCents: 2_500 },
        ],
      })
      .actingAs(fixture.owner)
    split.assertStatus(201)
    const transfer = await TransactionFactory.merge({
      ...base,
      amountCents: -5_000,
      date: '2026-10-03',
    })
      .apply('transfer')
      .create()
    const payslip = await client
      .post('/api/v1/payslips')
      .json({
        accountId: everyday.id,
        date: '2026-10-03',
        grossCents: 100_000,
        deductions: [{ categoryId: groceries.id, amountCents: 5_000 }],
        toAccountId: savings.id,
      })
      .actingAs(fixture.owner)
    payslip.assertStatus(201)
    const payslipLine = await Transaction.query()
      .where('payslip_id', payslip.body().data.id)
      .where('kind', 'expense')
      .firstOrFail()
    const income = await TransactionFactory.merge({
      ...base,
      amountCents: 5_000,
      date: '2026-10-03',
    })
      .apply('income')
      .create()
    const { mcp } = await connectAs(fixture, fixture.owner)
    const lines = [
      { categoryId: groceries.id, amountCents: 3_000 },
      { categoryId: alcohol.id, amountCents: 2_000 },
    ]

    const reasons: Record<string, string> = {}
    for (const [name, id] of [
      ['split', split.body().data.id as number],
      ['transfer', transfer.id],
      ['payslip', payslipLine.id],
      ['income', income.id],
    ] as const) {
      const before = await stored(id)
      const answer = await saveReceipt(mcp, { transactionId: id, lines })
      assert.isTrue(answer.isError, name)
      assert.deepEqual(await stored(id), before, name)
      assert.lengthOf(await writesOf(id), 0, name)
      reasons[name] = answer.text
    }

    assert.include(reasons.split, 'already split')
    assert.include(reasons.transfer, 'transfer')
    assert.include(reasons.payslip, 'payslip')
    assert.include(reasons.income, 'not an expense')
    await mcp.close()
  })

  test('test_save_receipt_answers_not_found_alike_for_a_partners_private_row_a_missing_id_and_another_household', async ({
    assert,
  }) => {
    const { fixture, base, groceries } = await household()
    const partners = await bankRow(base, {
      paidByUserId: fixture.member.id,
      createdByUserId: fixture.member.id,
      isPrivate: true,
    })
    const elsewhere = await household()
    const foreign = await bankRow(elsewhere.base)
    const latest = await Transaction.query().orderBy('id', 'desc').firstOrFail()
    const missing = latest.id + 1_000
    const { mcp } = await connectAs(fixture, fixture.owner)
    const lines = [{ categoryId: groceries.id, amountCents: 5_000 }]

    for (const id of [partners.id, missing, foreign.id]) {
      const answer = await saveReceipt(mcp, { transactionId: id, lines })
      assert.isTrue(answer.isError)
      assert.equal(answer.text, NOT_FOUND_MESSAGE)
    }
    assert.include(await stored(partners.id), { isSplit: false, categoryId: null })
    assert.include(await stored(foreign.id), { categoryId: null })
    await mcp.close()
  })

  test('test_save_receipt_retried_with_the_same_lines_changes_nothing_more', async ({ assert }) => {
    const { fixture, base, groceries, alcohol, fees } = await household()
    const row = await bankRow(base)
    const { mcp } = await connectAs(fixture, fixture.owner)
    const args = {
      transactionId: row.id,
      otherCategoryId: fees.id,
      payee: 'Synthetic Grocer',
      lines: [
        { categoryId: groceries.id, amountCents: 3_000, memo: 'Bread' },
        { categoryId: alcohol.id, amountCents: 1_800, memo: 'Wine' },
      ],
    }

    const first = await saveReceipt(mcp, args)
    const once = await stored(row.id)
    const second = await saveReceipt(mcp, args)

    assert.isFalse(first.isError, first.text)
    // The retry finds the same breakdown stored: a no-op, not an error.
    assert.isFalse(second.isError, second.text)
    assert.deepEqual(second.data.changed, [])
    assert.deepEqual(second.data.skipped, [
      { transactionId: row.id, reason: 'It already has this breakdown: nothing changed.' },
    ])
    assert.deepEqual(await stored(row.id), once)
    assert.lengthOf(await writesOf(row.id), 1)

    // Other lines on the now split row: the already-split refusal.
    const other = await saveReceipt(mcp, {
      ...args,
      lines: [{ categoryId: groceries.id, amountCents: 4_800, memo: 'Bread' }],
    })
    assert.isTrue(other.isError)
    assert.include(other.text, 'already split')
    assert.deepEqual(await stored(row.id), once)
    await mcp.close()
  })

  test('test_save_receipt_retried_with_one_resulting_line_changes_nothing_more', async ({
    assert,
  }) => {
    const { fixture, base, groceries } = await household()
    const posted = await bankRow(base)
    const hold = await bankRow(base, { payee: 'Grocer' }).then(async (row) => {
      row.merge({ status: 'pending' })
      return row.save()
    })
    const { mcp } = await connectAs(fixture, fixture.owner)
    const lines = [{ categoryId: groceries.id, amountCents: 5_000, memo: 'Weekly shop' }]

    for (const row of [posted, hold]) {
      const args = { transactionId: row.id, payee: 'Synthetic Grocer', lines }
      const first = await saveReceipt(mcp, args)
      const once = await Transaction.findOrFail(row.id)
      const second = await saveReceipt(mcp, args)

      assert.isFalse(first.isError, first.text)
      assert.isFalse(second.isError, second.text)
      assert.deepEqual(second.data.changed, [])
      assert.deepEqual(second.data.skipped, [
        { transactionId: row.id, reason: 'It already has this breakdown: nothing changed.' },
      ])
      const after = await Transaction.findOrFail(row.id)
      assert.deepEqual(after.serialize(), once.serialize())
      assert.lengthOf(await writesOf(row.id), 1)
    }
    await mcp.close()
  })

  test('test_save_receipt_with_the_rows_own_category_still_clears_its_review_flag', async ({
    assert,
  }) => {
    const { fixture, base, groceries } = await household()
    const row = await bankRow(base, { categoryId: groceries.id })
    assert.isTrue(row.needsReview)
    const { mcp } = await connectAs(fixture, fixture.owner)

    const answer = await saveReceipt(mcp, {
      transactionId: row.id,
      lines: [{ categoryId: groceries.id, amountCents: 5_000 }],
    })

    assert.isFalse(answer.isError, answer.text)
    assert.lengthOf(answer.data.changed, 1)
    assert.include(await stored(row.id), { categoryId: groceries.id, needsReview: false })
    await mcp.close()
  })

  test('test_save_receipt_leaves_the_row_as_patch_transactions_does_with_the_same_body', async ({
    client,
    assert,
  }) => {
    const { fixture, base, groceries, alcohol, fees } = await household()
    const viaTool = await bankRow(base)
    const viaHttp = await bankRow(base)
    const { mcp } = await connectAs(fixture, fixture.owner)

    await mcp.data('save_receipt', {
      transactionId: viaTool.id,
      currencyCode: 'AUD',
      otherCategoryId: fees.id,
      payee: 'Synthetic Grocer',
      lines: [
        { categoryId: groceries.id, amountCents: 3_000, memo: 'Bread' },
        { categoryId: alcohol.id, amountCents: 1_800, memo: 'Wine' },
      ],
    })
    const patched = await client
      .patch(`/api/v1/transactions/${viaHttp.id}`)
      .json({
        payee: 'Synthetic Grocer',
        splits: [
          { categoryId: groceries.id, amountCents: 3_000, memo: 'Bread' },
          { categoryId: alcohol.id, amountCents: 1_800, memo: 'Wine' },
          { categoryId: fees.id, amountCents: 200, memo: 'Other on this receipt' },
        ],
      })
      .actingAs(fixture.owner)
    patched.assertStatus(200)

    // The bank descriptions differ by a random reference; everything else matches.
    const tool = await stored(viaTool.id)
    const http = await stored(viaHttp.id)
    assert.deepEqual({ ...tool, rawDescription: null }, { ...http, rawDescription: null })
    await mcp.close()
  })

  test('test_save_receipt_never_learns_a_merchant_rule', async ({ assert }) => {
    const { fixture, base, groceries } = await household()
    const rulesBefore = await MerchantRule.query().where('household_id', fixture.household.id)
    const row = await bankRow(base, { payee: 'Synthetic Grocer' })
    const second = await bankRow(base, { payee: 'Synthetic Grocer' })
    const { mcp } = await connectAs(fixture, fixture.owner)

    await mcp.data('save_receipt', {
      transactionId: row.id,
      currencyCode: 'AUD',
      lines: [{ categoryId: groceries.id, amountCents: 5_000 }],
    })
    await mcp.data('save_receipt', {
      transactionId: second.id,
      currencyCode: 'AUD',
      lines: [
        { categoryId: groceries.id, amountCents: 2_500 },
        { categoryId: groceries.id, amountCents: 2_500 },
      ],
    })

    const rulesAfter = await MerchantRule.query().where('household_id', fixture.household.id)
    assert.deepEqual(
      rulesAfter.map((rule) => rule.serialize()),
      rulesBefore.map((rule) => rule.serialize())
    )
    await mcp.close()
  })

  test('test_save_receipt_leaves_nothing_partial_when_the_trace_fails', async ({ assert }) => {
    const { fixture, base, groceries, alcohol } = await household()
    const row = await bankRow(base)
    const before = await stored(row.id)
    const grant = await createGrant(fixture, fixture.owner, { scopes: ['read', 'write'] })
    const principal = await resolveGrantPrincipal(grant)
    // A grant id with no row: the trace cannot be written, so the change must not stay.
    const mcp = await connectMcp({ ...principal, grantId: grant.id + 1_000_000 })

    const answer = await saveReceipt(mcp, {
      transactionId: row.id,
      lines: [
        { categoryId: groceries.id, amountCents: 2_500 },
        { categoryId: alcohol.id, amountCents: 2_500 },
      ],
    })

    assert.isTrue(answer.isError)
    assert.deepEqual(await stored(row.id), before)
    assert.lengthOf(await writesOf(row.id), 0)
    await mcp.close()
  })

  test('test_save_receipt_answers_not_found_for_a_category_of_another_household', async ({
    assert,
  }) => {
    const { fixture, base, groceries } = await household()
    const elsewhere = await household()
    const row = await bankRow(base)
    const before = await stored(row.id)
    const { mcp } = await connectAs(fixture, fixture.owner)

    const answer = await saveReceipt(mcp, {
      transactionId: row.id,
      lines: [
        { categoryId: groceries.id, amountCents: 2_500 },
        { categoryId: elsewhere.alcohol.id, amountCents: 2_500 },
      ],
    })

    assert.isTrue(answer.isError)
    assert.equal(answer.text, NOT_FOUND_MESSAGE)
    assert.deepEqual(await stored(row.id), before)
    await mcp.close()
  })
})
