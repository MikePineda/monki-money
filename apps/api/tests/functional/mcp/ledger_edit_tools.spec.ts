import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import Transaction from '#models/transaction'
import MerchantRule from '#models/merchant_rule'
import limiter from '@adonisjs/limiter/services/main'
import { categoryBySlug } from '#tests/helpers/ledger'
import { createHousehold } from '#tests/helpers/household'
import { assistantWritesOf, connectWriter } from '#tests/helpers/mcp_write'
import { NOT_FOUND_MESSAGE, WRITE_NOT_ALLOWED_MESSAGE } from '#mcp/tool_errors'
import { TransactionFactory, TransferFactory } from '#database/factories/transaction_factory'
import { RENAME_TAG_LISTED_ROWS } from '#mcp/tools/rename_tag'

/**
 * The ledger edit tools on single rows and tags: `update_transaction`
 * (PATCH /transactions/:id, the edit sheet), `update_splits`
 * (PUT /transactions/:id/splits, the split editor) and `rename_tag`
 * (PATCH /tags/:tag). Each stores exactly what its endpoint stores, a
 * partner's private row is "not found" and never changes, and every change
 * leaves one trace row per transaction.
 */

async function household() {
  const fixture = await createHousehold({
    users: 2,
    taxonomy: true,
    accounts: [{ name: 'Everyday' }, { name: 'Savings', kind: 'savings' }],
  })
  const [everyday, savings] = fixture.accounts
  const [groceries, restaurants, alcohol] = await Promise.all(
    ['groceries', 'restaurants-takeaway', 'alcohol'].map((slug) =>
      categoryBySlug(fixture.household.id, slug)
    )
  )
  const base = {
    householdId: fixture.household.id,
    accountId: everyday.id,
    createdByUserId: fixture.owner.id,
    date: '2026-10-10',
    amountCents: -5_000,
    payee: 'Corner shop',
    description: null,
    categoryId: null,
  }
  const partnersPrivate = await TransactionFactory.merge({
    ...base,
    payee: 'Secret florist',
    description: 'Flowers for Alex',
    paidByUserId: fixture.member.id,
    createdByUserId: fixture.member.id,
    tags: ['trip'],
  })
    .apply('private')
    .create()
  return { fixture, everyday, savings, groceries, restaurants, alcohol, base, partnersPrivate }
}

type Fixture = Awaited<ReturnType<typeof household>>

/** Two rows with the same fields: one for the endpoint, one for the tool. */
function twins(base: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
  return TransactionFactory.merge({ ...base, ...overrides }).createMany(2)
}

/** The stored row with its lines, minus ids and timestamps. */
async function stored(id: number) {
  const row = await Transaction.query()
    .where('id', id)
    .preload('splits', (lines) => lines.orderBy('sort_order').orderBy('id'))
    .firstOrFail()
  return {
    kind: row.kind,
    date: row.date,
    amountCents: row.amountCents,
    currencyCode: row.currencyCode,
    accountId: row.accountId,
    payee: row.payee,
    description: row.description,
    categoryId: row.categoryId,
    isSplit: row.isSplit,
    paidByUserId: row.paidByUserId,
    status: row.status,
    source: row.source,
    needsReview: row.needsReview,
    tags: row.tags,
    isPrivate: row.isPrivate,
    updatedByUserId: row.updatedByUserId,
    splits: row.splits.map((line) => ({
      categoryId: line.categoryId,
      amountCents: line.amountCents,
      memo: line.memo,
    })),
  }
}

async function tracesOf(fixture: Fixture['fixture'], tool: string) {
  const rows = await assistantWritesOf(fixture)
  return rows.filter((row) => row.tool === tool)
}

/** One stored column of a row. */
async function columnOf<Key extends keyof Transaction>(id: number, key: Key) {
  const row = await Transaction.findOrFail(id)
  return row[key]
}

test.group('MCP: update_transaction', (group) => {
  group.each.setup(() => limiter.clear())

  test('test_update_transaction_stores_what_the_edit_endpoint_stores', async ({
    client,
    assert,
  }) => {
    const { fixture, savings, groceries, base } = await household()
    const [viaApi, viaTool] = await twins(base, { needsReview: true })
    const change = {
      date: '2026-10-09',
      amountCents: 6_250,
      kind: 'expense',
      accountId: savings.id,
      categoryId: groceries.id,
      payee: 'Market',
      tags: ['weekly', 'food'],
      isPrivate: true,
      paidByUserId: fixture.owner.id,
      status: 'cleared',
    }
    const response = await client
      .patch(`/api/v1/transactions/${viaApi.id}`)
      .json({ ...change, description: 'Fruit and veg' })
      .actingAs(fixture.owner)
    response.assertStatus(200)
    const { mcp, grant } = await connectWriter(fixture)

    const answer = await mcp.data('update_transaction', {
      transactionId: viaTool.id,
      ...change,
      note: 'Fruit and veg',
    })

    assert.deepEqual(await stored(viaTool.id), await stored(viaApi.id))
    assert.lengthOf(answer.changed, 1)
    assert.equal(answer.changed[0].before.payee, 'Corner shop')
    assert.equal(answer.changed[0].after.payee, 'Market')
    assert.equal(answer.changed[0].after.amount.cents, -6_250)
    assert.deepEqual(answer.skipped, [])
    assert.deepEqual(await tracesOf(fixture, 'update_transaction'), [
      {
        target_type: 'transaction',
        target_id: viaTool.id,
        transaction_id: viaTool.id,
        tool: 'update_transaction',
        action: 'updated',
        oauth_grant_id: grant.id,
      },
    ])
    await mcp.close()
  })

  test('test_update_transaction_never_learns_a_merchant_rule', async ({ assert }) => {
    const { fixture, groceries, base } = await household()
    const row = await TransactionFactory.merge(base).create()
    const rules = () => MerchantRule.query().where('household_id', fixture.household.id)
    const { length: seeded } = await rules()
    const { mcp } = await connectWriter(fixture)

    await mcp.data('update_transaction', { transactionId: row.id, categoryId: groceries.id })

    assert.lengthOf(await rules(), seeded)
    await mcp.close()
  })

  test('test_update_transaction_with_read_scope_changes_nothing', async ({ assert }) => {
    const { fixture, base } = await household()
    const row = await TransactionFactory.merge(base).create()
    const before = await stored(row.id)
    const { mcp } = await connectWriter(fixture, fixture.owner, ['read'])

    const answer = await mcp.call('update_transaction', { transactionId: row.id, payee: 'X' })

    assert.isTrue(answer.isError)
    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.deepEqual(await stored(row.id), before)
    await mcp.close()
  })

  test('test_update_transaction_on_another_household_row_is_not_found', async ({ assert }) => {
    const { fixture } = await household()
    const other = await household()
    const foreign = await TransactionFactory.merge(other.base).create()
    const before = await stored(foreign.id)
    const { mcp } = await connectWriter(fixture)

    const answer = await mcp.call('update_transaction', { transactionId: foreign.id, payee: 'X' })

    assert.isTrue(answer.isError)
    assert.equal(answer.text, NOT_FOUND_MESSAGE)
    assert.deepEqual(await stored(foreign.id), before)
    await mcp.close()
  })

  test('test_update_transaction_on_partners_private_row_is_not_found_and_leaks_nothing', async ({
    assert,
  }) => {
    const { fixture, partnersPrivate } = await household()
    const before = await stored(partnersPrivate.id)
    const { mcp } = await connectWriter(fixture)

    const answer = await mcp.call('update_transaction', {
      transactionId: partnersPrivate.id,
      payee: 'Changed',
    })

    assert.isTrue(answer.isError)
    assert.equal(answer.text, NOT_FOUND_MESSAGE)
    assert.notInclude(answer.text, 'florist')
    assert.deepEqual(await stored(partnersPrivate.id), before)
    assert.lengthOf(await tracesOf(fixture, 'update_transaction'), 0)
    await mcp.close()
  })

  test('test_update_transaction_on_a_transfer_leg_points_at_update_transfer', async ({
    assert,
  }) => {
    const { fixture, everyday, savings } = await household()
    const transfer = await TransferFactory.merge({
      householdId: fixture.household.id,
      fromAccountId: everyday.id,
      toAccountId: savings.id,
      amountCents: 10_000,
    }).create()
    const leg = await Transaction.query().where('transfer_id', transfer.id).firstOrFail()
    const { mcp } = await connectWriter(fixture)

    const answer = await mcp.call('update_transaction', { transactionId: leg.id, note: 'X' })

    assert.isTrue(answer.isError)
    assert.include(answer.text, 'update_transfer')
    assert.isNull(await columnOf(leg.id, 'description'))
    await mcp.close()
  })

  test('test_update_transaction_that_changes_nothing_is_skipped_without_trace', async ({
    assert,
  }) => {
    const { fixture, base } = await household()
    const row = await TransactionFactory.merge(base).create()
    const before = await stored(row.id)
    const { mcp } = await connectWriter(fixture)

    const answer = await mcp.data('update_transaction', {
      transactionId: row.id,
      payee: 'Corner shop',
    })

    assert.deepEqual(answer.changed, [])
    assert.deepEqual(answer.skipped, [{ transactionId: row.id, reason: 'unchanged' }])
    assert.deepEqual(await stored(row.id), before)
    assert.lengthOf(await tracesOf(fixture, 'update_transaction'), 0)
    await mcp.close()
  })

  test('test_update_transaction_keeps_a_payslip_lines_amount', async ({ client, assert }) => {
    const { fixture, everyday, savings, alcohol } = await household()
    const taxes = await categoryBySlug(fixture.household.id, 'taxes')
    const payslip = await client
      .post('/api/v1/payslips')
      .json({
        accountId: savings.id,
        date: '2026-09-30',
        grossCents: 100_000,
        deductions: [{ categoryId: taxes.id, amountCents: 20_000 }],
        toAccountId: everyday.id,
      })
      .actingAs(fixture.owner)
    payslip.assertStatus(201)
    const tax = await Transaction.query()
      .where('payslip_id', payslip.body().data.id)
      .where('kind', 'expense')
      .firstOrFail()
    const { mcp } = await connectWriter(fixture)

    const answer = await mcp.call('update_transaction', {
      transactionId: tax.id,
      amountCents: 1_000,
    })
    const recategorised = await mcp.data('update_transaction', {
      transactionId: tax.id,
      categoryId: alcohol.id,
    })

    assert.isTrue(answer.isError)
    assert.include(answer.text, 'payslip')
    assert.equal(await columnOf(tax.id, 'amountCents'), -20_000)
    assert.equal(recategorised.changed[0].after.categoryId, alcohol.id)
    await mcp.close()
  })

  test('test_update_transaction_refuses_a_category_on_a_split_row', async ({ assert }) => {
    const { fixture, groceries, base } = await household()
    const row = await TransactionFactory.merge(base).apply('split').create()
    const { mcp } = await connectWriter(fixture)

    const answer = await mcp.call('update_transaction', {
      transactionId: row.id,
      categoryId: groceries.id,
    })

    assert.isTrue(answer.isError)
    assert.include(answer.text, 'update_splits')
    assert.isTrue(await columnOf(row.id, 'isSplit'))
    await mcp.close()
  })

  test('test_update_transaction_answers_the_endpoints_validation_message', async ({ assert }) => {
    const { fixture, base } = await household()
    const row = await TransactionFactory.merge(base).create()
    const { mcp } = await connectWriter(fixture)

    const empty = await mcp.call('update_transaction', { transactionId: row.id })
    const sameAccountCategory = await mcp.call('update_transaction', {
      transactionId: row.id,
      categoryId: 999_999,
    })

    assert.isTrue(empty.isError)
    assert.include(empty.text, 'at least one field')
    assert.isTrue(sameAccountCategory.isError)
    assert.equal(sameAccountCategory.text, NOT_FOUND_MESSAGE)
    await mcp.close()
  })
})

test.group('MCP: update_splits', (group) => {
  group.each.setup(() => limiter.clear())

  test('test_update_splits_stores_what_the_splits_endpoint_stores', async ({ client, assert }) => {
    const { fixture, groceries, alcohol, base } = await household()
    const [viaApi, viaTool] = await twins(base, { needsReview: true })
    const splits = [
      { categoryId: groceries.id, amountCents: 3_500, memo: 'Food' },
      { categoryId: alcohol.id, amountCents: 1_500, memo: null },
    ]
    const response = await client
      .put(`/api/v1/transactions/${viaApi.id}/splits`)
      .json({ splits })
      .actingAs(fixture.owner)
    response.assertStatus(200)
    const { mcp, grant } = await connectWriter(fixture)

    const answer = await mcp.data('update_splits', { transactionId: viaTool.id, splits })

    assert.deepEqual(await stored(viaTool.id), await stored(viaApi.id))
    assert.isFalse(answer.changed[0].before.isSplit)
    assert.isTrue(answer.changed[0].after.isSplit)
    assert.deepEqual(
      answer.changed[0].after.splits.map((line: any) => line.amount.cents),
      [-3_500, -1_500]
    )
    assert.deepEqual(await tracesOf(fixture, 'update_splits'), [
      {
        target_type: 'transaction',
        target_id: viaTool.id,
        transaction_id: viaTool.id,
        tool: 'update_splits',
        action: 'updated',
        oauth_grant_id: grant.id,
      },
    ])
    await mcp.close()
  })

  test('test_update_splits_with_no_lines_joins_the_row_like_the_endpoint', async ({
    client,
    assert,
  }) => {
    const { fixture, groceries, base } = await household()
    const [viaApi, viaTool] = await TransactionFactory.merge(base).apply('split').createMany(2)
    const response = await client
      .put(`/api/v1/transactions/${viaApi.id}/splits`)
      .json({ splits: [], categoryId: groceries.id })
      .actingAs(fixture.owner)
    response.assertStatus(200)
    const { mcp } = await connectWriter(fixture)

    const answer = await mcp.data('update_splits', {
      transactionId: viaTool.id,
      splits: [],
      categoryId: groceries.id,
    })

    const { splits: apiLines, ...apiRow } = await stored(viaApi.id)
    const { splits: toolLines, ...toolRow } = await stored(viaTool.id)
    assert.deepEqual(toolRow, apiRow)
    assert.deepEqual(toolLines, [])
    assert.deepEqual(apiLines, [])
    assert.equal(answer.changed[0].after.categoryId, groceries.id)
    await mcp.close()
  })

  test('test_update_splits_says_by_how_many_cents_the_lines_miss', async ({ assert }) => {
    const { fixture, groceries, alcohol, base } = await household()
    const row = await TransactionFactory.merge(base).create()
    const { mcp } = await connectWriter(fixture)

    const answer = await mcp.call('update_splits', {
      transactionId: row.id,
      splits: [
        { categoryId: groceries.id, amountCents: 3_000 },
        { categoryId: alcohol.id, amountCents: 1_500 },
      ],
    })

    assert.isTrue(answer.isError)
    assert.include(answer.text, 'are short of')
    assert.include(answer.text, 'by 500 cents')
    assert.isFalse(await columnOf(row.id, 'isSplit'))
    await mcp.close()
  })

  test('test_update_splits_with_read_scope_changes_nothing', async ({ assert }) => {
    const { fixture, groceries, alcohol, base } = await household()
    const row = await TransactionFactory.merge(base).create()
    const { mcp } = await connectWriter(fixture, fixture.owner, ['read'])

    const answer = await mcp.call('update_splits', {
      transactionId: row.id,
      splits: [
        { categoryId: groceries.id, amountCents: 2_500 },
        { categoryId: alcohol.id, amountCents: 2_500 },
      ],
    })

    assert.isTrue(answer.isError)
    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.isFalse(await columnOf(row.id, 'isSplit'))
    await mcp.close()
  })

  test('test_update_splits_on_another_household_or_partners_private_row_is_not_found', async ({
    assert,
  }) => {
    const { fixture, partnersPrivate, groceries, alcohol } = await household()
    const other = await household()
    const foreign = await TransactionFactory.merge(other.base).create()
    const { mcp } = await connectWriter(fixture)
    const splits = [
      { categoryId: groceries.id, amountCents: 2_500 },
      { categoryId: alcohol.id, amountCents: 2_500 },
    ]

    const answers = [
      await mcp.call('update_splits', { transactionId: foreign.id, splits }),
      await mcp.call('update_splits', { transactionId: partnersPrivate.id, splits }),
    ]

    for (const answer of answers) {
      assert.isTrue(answer.isError)
      assert.equal(answer.text, NOT_FOUND_MESSAGE)
    }
    assert.isFalse(await columnOf(foreign.id, 'isSplit'))
    assert.isFalse(await columnOf(partnersPrivate.id, 'isSplit'))
    assert.lengthOf(await tracesOf(fixture, 'update_splits'), 0)
    await mcp.close()
  })

  test('test_update_splits_with_the_same_lines_again_is_skipped_without_trace', async ({
    assert,
  }) => {
    const { fixture, groceries, alcohol, base } = await household()
    const row = await TransactionFactory.merge(base).create()
    const { mcp } = await connectWriter(fixture)
    const args = {
      transactionId: row.id,
      splits: [
        { categoryId: groceries.id, amountCents: 2_500 },
        { categoryId: alcohol.id, amountCents: 2_500 },
      ],
    }

    await mcp.data('update_splits', args)
    const again = await mcp.data('update_splits', args)

    assert.deepEqual(again.changed, [])
    assert.deepEqual(again.skipped, [{ transactionId: row.id, reason: 'unchanged' }])
    assert.lengthOf(await tracesOf(fixture, 'update_splits'), 1)
    await mcp.close()
  })
})

test.group('MCP: rename_tag', (group) => {
  group.each.setup(() => limiter.clear())

  test('test_rename_tag_stores_what_the_tag_endpoint_stores', async ({ client, assert }) => {
    const viaApi = await household()
    const viaTool = await household()
    for (const side of [viaApi, viaTool]) {
      await TransactionFactory.merge({ ...side.base, tags: ['trip', 'food'] }).create()
      await TransactionFactory.merge({ ...side.base, tags: ['trip', 'holiday'] }).create()
    }
    const response = await client
      .patch('/api/v1/tags/trip')
      .json({ name: 'holiday' })
      .actingAs(viaApi.fixture.owner)
    response.assertStatus(200)
    const { mcp, grant } = await connectWriter(viaTool.fixture)

    const answer = await mcp.data('rename_tag', { tag: 'trip', name: 'holiday' })

    const tagsOf = async (side: Fixture) => {
      const rows = await Transaction.query()
        .where('household_id', side.fixture.household.id)
        .whereNot('id', side.partnersPrivate.id)
        .orderBy('id')
      return rows.map((row) => row.tags)
    }
    assert.deepEqual(await tagsOf(viaTool), await tagsOf(viaApi))
    assert.deepEqual(await tagsOf(viaTool), [['holiday', 'food'], ['holiday']])
    assert.equal(answer.tag, response.body().data.tag)
    assert.equal(answer.updated, response.body().data.updated)
    assert.lengthOf(answer.changed, 2)
    assert.deepEqual(answer.changed[0].before.tags, ['trip', 'food'])
    const traces = await tracesOf(viaTool.fixture, 'rename_tag')
    assert.lengthOf(traces, 2)
    assert.isTrue(
      traces.every((row) => row.action === 'updated' && row.oauth_grant_id === grant.id)
    )
    await mcp.close()
  })

  test('test_rename_tag_never_touches_or_shows_the_partners_private_row', async ({ assert }) => {
    const { fixture, base, partnersPrivate } = await household()
    const mine = await TransactionFactory.merge({ ...base, tags: ['trip'] }).create()
    const { mcp } = await connectWriter(fixture)

    const answer = await mcp.data('rename_tag', { tag: 'trip', name: 'getaway' })

    assert.deepEqual(await columnOf(partnersPrivate.id, 'tags'), ['trip'])
    assert.deepEqual(await columnOf(mine.id, 'tags'), ['getaway'])
    assert.equal(answer.updated, 1)
    assert.deepEqual(
      answer.changed.map((row: any) => row.transactionId),
      [mine.id]
    )
    assert.notInclude(JSON.stringify(answer), 'florist')
    const traces = await tracesOf(fixture, 'rename_tag')
    const traced = traces.map((row) => row.transaction_id)
    assert.deepEqual(traced, [mine.id])
    await mcp.close()
  })

  test('test_rename_tag_only_the_partner_carries_is_not_found', async ({ assert }) => {
    const { fixture, partnersPrivate } = await household()
    const other = await household()
    await TransactionFactory.merge({ ...other.base, tags: ['elsewhere'] }).create()
    const { mcp } = await connectWriter(fixture)

    const answers = [
      await mcp.call('rename_tag', { tag: 'trip', name: 'x' }),
      await mcp.call('rename_tag', { tag: 'elsewhere', name: 'x' }),
    ]

    for (const answer of answers) {
      assert.isTrue(answer.isError)
      assert.equal(answer.text, NOT_FOUND_MESSAGE)
    }
    assert.deepEqual(await columnOf(partnersPrivate.id, 'tags'), ['trip'])
    await mcp.close()
  })

  test('test_rename_tag_with_read_scope_changes_nothing', async ({ assert }) => {
    const { fixture, base } = await household()
    const row = await TransactionFactory.merge({ ...base, tags: ['food'] }).create()
    const { mcp } = await connectWriter(fixture, fixture.owner, ['read'])

    const answer = await mcp.call('rename_tag', { tag: 'food', name: 'groceries' })

    assert.isTrue(answer.isError)
    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.deepEqual(await columnOf(row.id, 'tags'), ['food'])
    await mcp.close()
  })

  test('test_rename_tag_traces_every_row_but_lists_at_most_fifty', async ({ assert }) => {
    const { fixture, base } = await household()
    await TransactionFactory.merge({ ...base, tags: ['bulk'] }).createMany(
      RENAME_TAG_LISTED_ROWS + 2
    )
    const { mcp } = await connectWriter(fixture)

    const answer = await mcp.data('rename_tag', { tag: 'bulk', name: 'many' })

    assert.equal(answer.updated, RENAME_TAG_LISTED_ROWS + 2)
    assert.lengthOf(answer.changed, RENAME_TAG_LISTED_ROWS)
    const traces = await db
      .from('assistant_writes')
      .where('household_id', fixture.household.id)
      .where('tool', 'rename_tag')
      .count('* as total')
    assert.equal(Number(traces[0].total), RENAME_TAG_LISTED_ROWS + 2)
    await mcp.close()
  })
})
