import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import drive from '@adonisjs/drive/services/main'
import Transaction from '#models/transaction'
import MerchantRule from '#models/merchant_rule'
import limiter from '@adonisjs/limiter/services/main'
import { connectMcp } from '#tests/helpers/mcp'
import { nabFixture } from '#tests/helpers/importing'
import { nabHousehold, uploadCsv } from '#tests/helpers/imports'
import { createHousehold } from '#tests/helpers/household'
import { categoryBySlug, freezeClock } from '#tests/helpers/ledger'
import AssistantWriteLog from '#services/oauth/assistant_write_log'
import { resolveGrantPrincipal } from '#services/oauth/grant_access'
import { assistantWrites, connectWriter, silentLogger } from '#tests/helpers/mcp_write'
import { NOT_FOUND_MESSAGE, WRITE_NOT_ALLOWED_MESSAGE } from '#mcp/tool_errors'
import { TransactionFactory, TransferFactory } from '#database/factories/transaction_factory'

/**
 * `categorize_transactions` and `tag_transactions`: the app's bulk
 * categorize and bulk tags behind the write gate, all or nothing except
 * the skips they name, and a partner's private row indistinguishable from
 * a missing id.
 */

async function household() {
  const fixture = await createHousehold({
    users: 2,
    taxonomy: true,
    accounts: [{ name: 'Everyday' }, { name: 'Savings', kind: 'savings' }],
  })
  const [everyday, savings] = fixture.accounts
  const base = {
    householdId: fixture.household.id,
    accountId: everyday.id,
    createdByUserId: fixture.owner.id,
    date: '2026-10-10',
  }
  const [groceries, restaurants] = await Promise.all(
    ['groceries', 'restaurants-takeaway'].map((slug) => categoryBySlug(fixture.household.id, slug))
  )
  const [first, second] = await TransactionFactory.merge({ ...base, needsReview: true })
    .apply('imported')
    .createMany(2)
  const split = await TransactionFactory.merge(base).apply('split').create()
  const alreadyGroceries = await TransactionFactory.merge({
    ...base,
    categoryId: groceries.id,
  }).create()
  const partnersPrivate = await TransactionFactory.merge({
    ...base,
    createdByUserId: fixture.member.id,
    paidByUserId: fixture.member.id,
    tags: ['surprise'],
  })
    .apply('private')
    .create()
  const transfer = await TransferFactory.merge({
    householdId: fixture.household.id,
    fromAccountId: everyday.id,
    toAccountId: savings.id,
    date: '2026-10-11',
    amountCents: 10_000,
    createdByUserId: fixture.owner.id,
  }).create()
  const legs = await Transaction.query().where('transfer_id', transfer.id).orderBy('id')
  return {
    ...fixture,
    base,
    groceries,
    restaurants,
    first,
    second,
    split,
    alreadyGroceries,
    partnersPrivate,
    legs,
  }
}

type Home = Awaited<ReturnType<typeof household>>

async function snapshot(home: Home) {
  const rows = await Transaction.query().where('household_id', home.household.id).orderBy('id')
  return rows.map((row) => ({
    id: row.id,
    categoryId: row.categoryId,
    tags: row.tags,
    needsReview: row.needsReview,
  }))
}

/** Makes the trace fail inside the write's transaction while `run` runs. */
async function withFailingTrace(run: () => Promise<void>) {
  const original = AssistantWriteLog.record
  AssistantWriteLog.record = async () => {
    throw new Error('trace write failed')
  }
  try {
    await run()
  } finally {
    AssistantWriteLog.record = original
  }
}

test.group('MCP: categorize_transactions', (group) => {
  group.each.setup(() => limiter.clear())

  test('test_categorize_without_write_scope_is_refused_and_changes_nothing', async ({ assert }) => {
    const home = await household()
    const before = await snapshot(home)
    const { mcp } = await connectWriter(home, home.owner, ['read'])

    const answer = await mcp.call('categorize_transactions', {
      transactionIds: [home.first.id],
      categoryId: home.groceries.id,
    })

    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.deepEqual(await snapshot(home), before)
    await mcp.close()
  })

  test('test_categorize_with_write_sets_the_category_and_records_updates', async ({ assert }) => {
    const home = await household()
    const { mcp, grant } = await connectWriter(home)

    const data = await mcp.data('categorize_transactions', {
      transactionIds: [home.first.id, home.second.id],
      categoryId: home.groceries.id,
    })

    assert.deepEqual(
      data.changed.map((entry: any) => [
        entry.transactionId,
        entry.before.categoryId,
        entry.after.categoryId,
        entry.after.needsReview,
      ]),
      [
        [home.first.id, null, home.groceries.id, false],
        [home.second.id, null, home.groceries.id, false],
      ]
    )
    assert.deepEqual(data.skipped, [])
    assert.deepEqual(await assistantWrites(home), [
      {
        transaction_id: home.first.id,
        tool: 'categorize_transactions',
        action: 'updated',
        oauth_grant_id: grant.id,
      },
      {
        transaction_id: home.second.id,
        tool: 'categorize_transactions',
        action: 'updated',
        oauth_grant_id: grant.id,
      },
    ])
    await mcp.close()
  })

  test('test_categorize_is_refused_after_write_is_switched_off_mid_way', async ({ assert }) => {
    const home = await household()
    const { mcp, grant } = await connectWriter(home)
    await mcp.data('categorize_transactions', {
      transactionIds: [home.first.id],
      categoryId: home.groceries.id,
    })
    await mcp.close()

    grant.scopes = ['read']
    await grant.save()
    const next = await connectMcp(await resolveGrantPrincipal(grant))
    const answer = await next.call('categorize_transactions', {
      transactionIds: [home.second.id],
      categoryId: home.groceries.id,
    })

    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    await home.second.refresh()
    assert.isNull(home.second.categoryId)
    await next.close()
  })

  test('test_categorize_51_ids_is_refused', async ({ assert }) => {
    const home = await household()
    const { mcp } = await connectWriter(home)
    const ids = Array.from({ length: 51 }, (_, index) => home.first.id + index)

    const answer = await mcp.call('categorize_transactions', {
      transactionIds: ids,
      categoryId: home.groceries.id,
    })

    assert.isTrue(answer.isError)
    await home.first.refresh()
    assert.isNull(home.first.categoryId)
    await mcp.close()
  })

  test('test_categorize_other_household_and_partner_private_ids_answer_like_a_missing_id', async ({
    assert,
  }) => {
    const home = await household()
    const other = await createHousehold({ accounts: [{}] })
    const foreign = await TransactionFactory.merge({
      householdId: other.household.id,
      accountId: other.accounts[0].id,
    }).create()
    const before = await snapshot(home)
    const { mcp } = await connectWriter(home)
    const attempt = (id: number) =>
      mcp.call('categorize_transactions', {
        transactionIds: [home.first.id, id],
        categoryId: home.groceries.id,
      })

    const answers = [
      await attempt(foreign.id),
      await attempt(home.partnersPrivate.id),
      await attempt(99_999_999),
    ]

    for (const answer of answers) {
      assert.isTrue(answer.isError)
      assert.equal(answer.text, NOT_FOUND_MESSAGE)
    }
    assert.deepEqual(await snapshot(home), before, 'nothing changed, not even the valid row')
    assert.lengthOf(await assistantWrites(home), 0)
    await mcp.close()
  })

  test('test_categorize_with_another_households_category_answers_not_found', async ({ assert }) => {
    const home = await household()
    const other = await createHousehold({ taxonomy: true })
    const theirs = await categoryBySlug(other.household.id, 'groceries')
    const { mcp } = await connectWriter(home)

    const answer = await mcp.call('categorize_transactions', {
      transactionIds: [home.first.id],
      categoryId: theirs.id,
    })

    assert.equal(answer.text, NOT_FOUND_MESSAGE)
    await mcp.close()
  })

  test('test_categorize_skips_transfer_legs_split_rows_and_unchanged_rows', async ({ assert }) => {
    const home = await household()
    const { mcp } = await connectWriter(home)

    const data = await mcp.data('categorize_transactions', {
      transactionIds: [home.first.id, home.legs[0].id, home.split.id, home.alreadyGroceries.id],
      categoryId: home.groceries.id,
    })

    assert.deepEqual(
      data.changed.map((entry: any) => entry.transactionId),
      [home.first.id]
    )
    assert.deepEqual(data.skipped, [
      { transactionId: home.legs[0].id, reason: 'transfer_leg' },
      { transactionId: home.split.id, reason: 'split' },
      { transactionId: home.alreadyGroceries.id, reason: 'unchanged' },
    ])
    const traced = await assistantWrites(home)
    assert.deepEqual(
      traced.map((row) => row.transaction_id),
      [home.first.id]
    )

    const again = await mcp.data('categorize_transactions', {
      transactionIds: [home.first.id],
      categoryId: home.groceries.id,
    })
    assert.deepEqual(again.changed, [])
    assert.deepEqual(again.skipped, [{ transactionId: home.first.id, reason: 'unchanged' }])
    await mcp.close()
  })

  test('test_categorize_gives_the_same_rows_as_the_bulk_categorize_endpoint', async ({
    assert,
    client,
  }) => {
    const home = await household()
    const [apiFirst, apiSecond] = await TransactionFactory.merge({
      ...home.base,
      needsReview: true,
    })
      .apply('imported')
      .createMany(2)
    const { mcp } = await connectWriter(home)

    await mcp.data('categorize_transactions', {
      transactionIds: [home.first.id, home.second.id],
      categoryId: home.restaurants.id,
    })
    const viaApi = await client
      .post('/api/v1/transactions/bulk-categorize')
      .json({ ids: [apiFirst.id, apiSecond.id], categoryId: home.restaurants.id })
      .actingAs(home.owner)
    viaApi.assertStatus(200)

    const fields = async (id: number) => {
      const row = await Transaction.findOrFail(id)
      return [row.categoryId, row.needsReview, row.updatedByUserId]
    }
    assert.deepEqual(await fields(home.first.id), await fields(apiFirst.id))
    assert.deepEqual(await fields(home.second.id), await fields(apiSecond.id))
    assert.deepEqual(await fields(home.first.id), [home.restaurants.id, false, home.owner.id])
    await mcp.close()
  })

  test('test_categorize_changes_nothing_when_the_write_fails_part_way', async ({ assert }) => {
    const home = await household()
    const before = await snapshot(home)
    const { mcp } = await connectWriter(home, home.owner, undefined, { logger: silentLogger })

    await withFailingTrace(async () => {
      const answer = await mcp.call('categorize_transactions', {
        transactionIds: [home.first.id, home.second.id],
        categoryId: home.groceries.id,
      })
      assert.isTrue(answer.isError)
    })

    assert.deepEqual(await snapshot(home), before)
    await mcp.close()
  })
})

test.group('MCP: tag_transactions', (group) => {
  group.each.setup(() => limiter.clear())

  test('test_tag_without_write_scope_is_refused_and_changes_nothing', async ({ assert }) => {
    const home = await household()
    const before = await snapshot(home)
    const { mcp } = await connectWriter(home, home.owner, ['read'])

    const answer = await mcp.call('tag_transactions', {
      transactionIds: [home.first.id],
      add: ['trip'],
    })

    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.deepEqual(await snapshot(home), before)
    await mcp.close()
  })

  test('test_tag_with_write_adds_and_removes_tags_and_records_updates', async ({ assert }) => {
    const home = await household()
    home.first.tags = ['old', 'keep']
    await home.first.save()
    const { mcp } = await connectWriter(home)

    const data = await mcp.data('tag_transactions', {
      transactionIds: [home.first.id, home.second.id],
      add: ['Trip 2026'],
      remove: ['old'],
    })

    assert.deepEqual(
      data.changed.map((entry: any) => [entry.transactionId, entry.before.tags, entry.after.tags]),
      [
        [home.first.id, ['old', 'keep'], ['keep', 'Trip 2026']],
        [home.second.id, [], ['Trip 2026']],
      ]
    )
    const traced = await assistantWrites(home)
    assert.deepEqual(
      traced.map((row) => [row.transaction_id, row.tool, row.action]),
      [
        [home.first.id, 'tag_transactions', 'updated'],
        [home.second.id, 'tag_transactions', 'updated'],
      ]
    )
    await mcp.close()
  })

  test('test_tag_is_refused_after_write_is_switched_off_mid_way', async ({ assert }) => {
    const home = await household()
    const { mcp, grant } = await connectWriter(home)
    await mcp.data('tag_transactions', { transactionIds: [home.first.id], add: ['trip'] })
    await mcp.close()

    grant.scopes = ['read']
    await grant.save()
    const next = await connectMcp(await resolveGrantPrincipal(grant))
    const answer = await next.call('tag_transactions', {
      transactionIds: [home.second.id],
      add: ['trip'],
    })

    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    await home.second.refresh()
    assert.deepEqual(home.second.tags, [])
    await next.close()
  })

  test('test_tag_51_ids_is_refused', async ({ assert }) => {
    const home = await household()
    const { mcp } = await connectWriter(home)
    const ids = Array.from({ length: 51 }, (_, index) => home.first.id + index)

    const answer = await mcp.call('tag_transactions', { transactionIds: ids, add: ['trip'] })

    assert.isTrue(answer.isError)
    await home.first.refresh()
    assert.deepEqual(home.first.tags, [])
    await mcp.close()
  })

  test('test_tag_needs_something_to_add_or_remove', async ({ assert }) => {
    const home = await household()
    const { mcp } = await connectWriter(home)

    const answer = await mcp.call('tag_transactions', { transactionIds: [home.first.id], add: [] })

    assert.isTrue(answer.isError)
    assert.include(answer.text, 'Invalid input')
    await mcp.close()
  })

  test('test_tag_other_household_and_partner_private_ids_answer_like_a_missing_id', async ({
    assert,
  }) => {
    const home = await household()
    const other = await createHousehold({ accounts: [{}] })
    const foreign = await TransactionFactory.merge({
      householdId: other.household.id,
      accountId: other.accounts[0].id,
    }).create()
    const before = await snapshot(home)
    const { mcp } = await connectWriter(home)
    const attempt = (id: number) =>
      mcp.call('tag_transactions', { transactionIds: [home.first.id, id], remove: ['surprise'] })

    const answers = [
      await attempt(foreign.id),
      await attempt(home.partnersPrivate.id),
      await attempt(99_999_999),
    ]

    for (const answer of answers) {
      assert.isTrue(answer.isError)
      assert.equal(answer.text, NOT_FOUND_MESSAGE)
    }
    assert.deepEqual(await snapshot(home), before)
    await mcp.close()
  })

  test('test_tag_skips_unchanged_rows_and_rows_that_would_pass_20_tags', async ({ assert }) => {
    const home = await household()
    home.second.tags = ['trip']
    await home.second.save()
    home.alreadyGroceries.tags = Array.from({ length: 20 }, (_, index) => `tag-${index}`)
    await home.alreadyGroceries.save()
    const { mcp } = await connectWriter(home)

    const data = await mcp.data('tag_transactions', {
      transactionIds: [home.first.id, home.second.id, home.alreadyGroceries.id],
      add: ['trip'],
    })

    assert.deepEqual(
      data.changed.map((entry: any) => entry.transactionId),
      [home.first.id]
    )
    assert.deepEqual(data.skipped, [
      { transactionId: home.second.id, reason: 'unchanged' },
      { transactionId: home.alreadyGroceries.id, reason: 'too_many_tags' },
    ])
    await mcp.close()
  })

  test('test_tag_on_a_transfer_leg_changes_both_legs', async ({ assert }) => {
    const home = await household()
    const { mcp } = await connectWriter(home)

    const data = await mcp.data('tag_transactions', {
      transactionIds: [home.legs[0].id],
      add: ['savings-plan'],
    })

    assert.sameMembers(
      data.changed.map((entry: any) => entry.transactionId),
      home.legs.map((leg) => leg.id)
    )
    for (const leg of home.legs) {
      await leg.refresh()
      assert.deepEqual(leg.tags, ['savings-plan'])
    }
    assert.lengthOf(await assistantWrites(home), 2)
    await mcp.close()
  })

  test('test_tag_gives_the_same_rows_as_the_bulk_tags_endpoint', async ({ assert, client }) => {
    const home = await household()
    const [apiFirst, apiSecond] = await TransactionFactory.merge(home.base).createMany(2)
    for (const row of [home.first, apiFirst]) {
      row.tags = ['old']
      await row.save()
    }
    const { mcp } = await connectWriter(home)
    const change = { add: ['  Beach trip ', 'food'], remove: ['old'] }

    await mcp.data('tag_transactions', {
      transactionIds: [home.first.id, home.second.id],
      ...change,
    })
    const viaApi = await client
      .post('/api/v1/transactions/bulk-tags')
      .json({ ids: [apiFirst.id, apiSecond.id], ...change })
      .actingAs(home.owner)
    viaApi.assertStatus(200)

    const fields = async (id: number) => {
      const row = await Transaction.findOrFail(id)
      return [row.tags, row.updatedByUserId]
    }
    assert.deepEqual(await fields(home.first.id), await fields(apiFirst.id))
    assert.deepEqual(await fields(home.second.id), await fields(apiSecond.id))
    assert.deepEqual(await fields(home.first.id), [['Beach trip', 'food'], home.owner.id])
    await mcp.close()
  })

  test('test_tag_changes_nothing_when_the_write_fails_part_way', async ({ assert }) => {
    const home = await household()
    const before = await snapshot(home)
    const { mcp } = await connectWriter(home, home.owner, undefined, { logger: silentLogger })

    await withFailingTrace(async () => {
      const answer = await mcp.call('tag_transactions', {
        transactionIds: [home.first.id, home.second.id],
        add: ['trip'],
      })
      assert.isTrue(answer.isError)
    })

    assert.deepEqual(await snapshot(home), before)
    await mcp.close()
  })
})

test.group('MCP: write tools never learn merchant rules', (group) => {
  group.each.setup(() => {
    drive.fake()
    const restoreClock = freezeClock('2026-10-15T09:00:00+10:00')
    limiter.clear()
    return () => {
      drive.restore()
      restoreClock()
    }
  })

  test('test_categorize_through_the_tool_learns_no_rule_while_apply_to_future_would', async ({
    assert,
    client,
  }) => {
    const home = await nabHousehold()
    const upload = await uploadCsv(client, home.owner, nabFixture('sample.csv'))
    await client.post(`/api/v1/imports/${upload.body().data[0].id}/confirm`).actingAs(home.owner)
    const personalCare = await categoryBySlug(home.household.id, 'personal-care')
    const merchantRows = await Transaction.query()
      .where('account_id', home.everyday.id)
      .where('raw_description', 'like', 'V1111 02/09 SAMPLE SERVICES%')
    assert.isNotEmpty(merchantRows)
    const rules = () =>
      MerchantRule.query()
        .where('household_id', home.household.id)
        .orderBy('id')
        .then((found) => found.map((rule) => rule.serialize()))
    const rulesBefore = await rules()
    const { mcp } = await connectWriter(home)

    const data = await mcp.data('categorize_transactions', {
      transactionIds: merchantRows.map((row) => row.id),
      categoryId: personalCare.id,
    })

    assert.lengthOf(data.changed, merchantRows.length)
    assert.deepEqual(await rules(), rulesBefore, 'the tool created or changed no rule')

    // The app's own path with "apply to future" does learn one.
    const learned = await client
      .patch(`/api/v1/transactions/${merchantRows[0].id}`)
      .json({ categoryId: personalCare.id, applyToFuture: true })
      .actingAs(home.owner)
    learned.assertStatus(200)
    assert.notDeepEqual(await rules(), rulesBefore)
    await mcp.close()
  })

  test('test_no_write_tool_learns_a_merchant_rule', async ({ assert, client }) => {
    const home = await nabHousehold()
    const upload = await uploadCsv(client, home.owner, nabFixture('sample.csv'))
    await client.post(`/api/v1/imports/${upload.body().data[0].id}/confirm`).actingAs(home.owner)
    const personalCare = await categoryBySlug(home.household.id, 'personal-care')
    const misc = await categoryBySlug(home.household.id, 'misc')
    const merchant = await Transaction.query()
      .where('account_id', home.everyday.id)
      .where('raw_description', 'like', 'V1111 02/09 SAMPLE SERVICES%')
      .firstOrFail()
    const rules = () =>
      MerchantRule.query()
        .where('household_id', home.household.id)
        .orderBy('id')
        .then((found) => found.map((rule) => rule.serialize()))
    const rulesBefore = await rules()
    const { mcp } = await connectWriter(home)

    // Every write tool, each giving the merchant a category or a tag.
    const categorized = await mcp.data('categorize_transactions', {
      transactionIds: [merchant.id],
      categoryId: misc.id,
    })
    const saved = await mcp.data('save_receipt', {
      transactionId: merchant.id,
      currencyCode: 'AUD',
      lines: [{ categoryId: personalCare.id, amountCents: Math.abs(merchant.amountCents) }],
    })
    const tagged = await mcp.data('tag_transactions', {
      transactionIds: [merchant.id],
      add: ['self-care'],
    })
    const added = await mcp.data('add_transaction', {
      clientId: randomUUID(),
      kind: 'expense',
      date: '2026-10-14',
      accountId: home.everyday.id,
      amountCents: 4_200,
      currencyCode: 'AUD',
      payee: merchant.payee ?? 'Sample Services',
      categoryId: personalCare.id,
      confirmedNotDuplicate: true,
    })

    assert.lengthOf(categorized.changed, 1)
    assert.lengthOf(saved.changed, 1)
    assert.lengthOf(tagged.changed, 1)
    assert.isTrue(added.added)
    assert.deepEqual(await rules(), rulesBefore, 'no tool created or changed a rule')
    await mcp.close()
  })
})
