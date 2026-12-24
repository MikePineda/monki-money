import { test } from '@japa/runner'
import type User from '#models/user'
import Transaction from '#models/transaction'
import MerchantRule from '#models/merchant_rule'
import limiter from '@adonisjs/limiter/services/main'
import { categoryBySlug } from '#tests/helpers/ledger'
import { keysDeep } from '#tests/helpers/mcp'
import { createHousehold } from '#tests/helpers/household'
import { NOT_FOUND_MESSAGE, WRITE_NOT_ALLOWED_MESSAGE } from '#mcp/tool_errors'
import { TransactionFactory } from '#database/factories/transaction_factory'
import { assistantWrites, assistantWritesOf, connectWriter } from '#tests/helpers/mcp_write'

/**
 * `list_rules`, `add_rule`, `update_rule` and `apply_rule`: the app's
 * `/rules` endpoints behind the write gate, the same stored result as the
 * web for the same input, another household's rule answering "Not found"
 * and a partner's private row never touched nor shown.
 */

async function ruleHome() {
  const fixture = await createHousehold({
    users: 2,
    taxonomy: true,
    accounts: [{ name: 'Everyday' }, { name: 'Savings', kind: 'savings' }],
  })
  const [everyday] = fixture.accounts
  const [groceries, personalCare] = await Promise.all(
    ['groceries', 'personal-care'].map((slug) => categoryBySlug(fixture.household.id, slug))
  )
  const base = {
    householdId: fixture.household.id,
    accountId: everyday.id,
    createdByUserId: fixture.owner.id,
    date: '2026-10-10',
    payee: 'Sample Services',
  }
  const [waiting, alsoWaiting] = await TransactionFactory.merge({
    ...base,
    needsReview: true,
  }).createMany(2)
  const reviewed = await TransactionFactory.merge({
    ...base,
    needsReview: false,
    categoryId: groceries.id,
  }).create()
  const partnersPrivate = await TransactionFactory.merge({
    ...base,
    needsReview: true,
    description: 'Partner secret note',
    createdByUserId: fixture.member.id,
    paidByUserId: fixture.member.id,
  })
    .apply('private')
    .create()
  const other = await TransactionFactory.merge({
    ...base,
    payee: 'Corner Grocer',
    needsReview: true,
  }).create()
  return {
    ...fixture,
    everyday,
    groceries,
    personalCare,
    waiting,
    alsoWaiting,
    reviewed,
    partnersPrivate,
    other,
  }
}

type Home = Awaited<ReturnType<typeof ruleHome>>

/** `record` without `keys` (what differs between twins). */
function omit(record: Record<string, any>, keys: string[]): Record<string, any> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => !keys.includes(key)))
}
/** A rule as stored, without what differs between twins (id, timestamps). */
async function storedRule(id: number) {
  const rule = await MerchantRule.findOrFail(id)
  return omit(rule.serialize(), ['id', 'createdAt', 'updatedAt'])
}

async function rowsOf(home: Home) {
  const rows = await Transaction.query().where('household_id', home.household.id).orderBy('id')
  return rows.map((row) => ({
    id: row.id,
    categoryId: row.categoryId,
    needsReview: row.needsReview,
    payee: row.payee,
    paidByUserId: row.paidByUserId,
  }))
}

async function webRule(client: any, user: User, body: Record<string, unknown>) {
  const response = await client.post('/api/v1/rules').json(body).actingAs(user)
  response.assertStatus(201)
  return response.body().data
}

test.group('MCP: list_rules', (group) => {
  group.each.setup(() => limiter.clear())

  test('test_list_rules_shows_what_get_rules_shows_without_internal_fields', async ({
    client,
    assert,
  }) => {
    const home = await ruleHome()
    await webRule(client, home.owner, {
      matchType: 'contains',
      pattern: 'SAMPLE SERVICES',
      categoryId: home.personalCare.id,
      priority: 3,
    })
    const web = await client.get('/api/v1/rules').actingAs(home.owner)
    const { mcp } = await connectWriter(home, home.owner, ['read'])

    const data = await mcp.data('list_rules')

    assert.deepEqual(
      data.rules.map((rule: any) => [rule.id, rule.matchType, rule.pattern, rule.categoryId]),
      web.body().data.map((rule: any) => [rule.id, rule.matchType, rule.pattern, rule.categoryId])
    )
    const added = data.rules.find((rule: any) => rule.pattern === 'SAMPLE SERVICES')
    assert.equal(added.categoryName, 'Personal care')
    for (const key of ['createdByUserId', 'retargetedFromAccountId', 'householdId']) {
      assert.isFalse(keysDeep(data).has(key), key)
    }
    await mcp.close()
  })
})

test.group('MCP: add_rule', (group) => {
  group.each.setup(() => limiter.clear())

  test('test_add_rule_stores_the_same_rule_as_post_rules', async ({ client, assert }) => {
    const home = await ruleHome()
    const body = {
      matchType: 'merchant' as const,
      pattern: 'Sample Services 123',
      categoryId: home.personalCare.id,
      payeeOverride: 'Sample',
      paidByUserId: home.member.id,
      priority: 7,
    }
    const web = await webRule(client, home.owner, body)
    const expected = await storedRule(web.id)
    await MerchantRule.query().where('id', web.id).delete()
    const { mcp, grant } = await connectWriter(home)

    const data = await mcp.data('add_rule', body)

    assert.lengthOf(data.changed, 1)
    assert.isNull(data.changed[0].before)
    assert.include(data.changed[0].after, {
      matchType: 'merchant',
      pattern: 'sample services',
      categoryId: home.personalCare.id,
      origin: 'user',
    })
    assert.deepEqual(await storedRule(data.changed[0].id), expected)
    assert.deepEqual(await assistantWritesOf(home, 'merchant_rule'), [
      {
        target_type: 'merchant_rule',
        target_id: data.changed[0].id,
        transaction_id: null,
        tool: 'add_rule',
        action: 'created',
        oauth_grant_id: grant.id,
      },
    ])
    await mcp.close()
  })

  test('test_add_rule_without_write_scope_is_refused_and_stores_nothing', async ({ assert }) => {
    const home = await ruleHome()
    const before = await MerchantRule.query().where('household_id', home.household.id)
    const { mcp } = await connectWriter(home, home.owner, ['read'])

    const answer = await mcp.call('add_rule', {
      matchType: 'contains',
      pattern: 'SAMPLE',
      categoryId: home.personalCare.id,
    })

    assert.isTrue(answer.isError)
    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.lengthOf(
      await MerchantRule.query().where('household_id', home.household.id),
      before.length
    )
    assert.lengthOf(await assistantWritesOf(home), 0)
    await mcp.close()
  })

  test('test_add_rule_with_another_households_category_answers_not_found', async ({ assert }) => {
    const home = await ruleHome()
    const stranger = await ruleHome()
    const before = await MerchantRule.query().where('household_id', home.household.id)
    const { mcp } = await connectWriter(home)

    const answer = await mcp.call('add_rule', {
      matchType: 'contains',
      pattern: 'SAMPLE',
      categoryId: stranger.personalCare.id,
    })

    assert.isTrue(answer.isError)
    assert.equal(answer.text, NOT_FOUND_MESSAGE)
    assert.lengthOf(
      await MerchantRule.query().where('household_id', home.household.id),
      before.length
    )
    await mcp.close()
  })

  test('test_add_rule_twice_is_refused_as_taken_and_adds_one_rule', async ({ assert }) => {
    const home = await ruleHome()
    const { mcp } = await connectWriter(home)
    const body = { matchType: 'contains', pattern: 'SAMPLE', categoryId: home.personalCare.id }

    await mcp.data('add_rule', body)
    const again = await mcp.call('add_rule', body)

    assert.isTrue(again.isError)
    assert.include(again.text, 'pattern')
    assert.lengthOf(
      await MerchantRule.query()
        .where('household_id', home.household.id)
        .where('pattern', 'SAMPLE'),
      1
    )
    assert.lengthOf(await assistantWritesOf(home, 'merchant_rule'), 1)
    await mcp.close()
  })
})

test.group('MCP: update_rule', (group) => {
  group.each.setup(() => limiter.clear())

  test('test_update_rule_stores_the_same_change_as_patch_rules', async ({ client, assert }) => {
    const home = await ruleHome()
    const first = await webRule(client, home.owner, {
      matchType: 'contains',
      pattern: 'FIRST',
      categoryId: home.groceries.id,
    })
    const second = await webRule(client, home.owner, {
      matchType: 'contains',
      pattern: 'SECOND',
      categoryId: home.groceries.id,
    })
    const change = { categoryId: home.personalCare.id, priority: 4, payeeOverride: 'Sample' }
    const web = await client.patch(`/api/v1/rules/${first.id}`).json(change).actingAs(home.owner)
    web.assertStatus(200)
    const { mcp, grant } = await connectWriter(home)

    const data = await mcp.data('update_rule', { ruleId: second.id, ...change })

    assert.deepEqual(
      omit(await storedRule(second.id), ['pattern']),
      omit(await storedRule(first.id), ['pattern'])
    )
    assert.deepEqual(
      data.changed.map((entry: any) => [
        entry.id,
        entry.before.categoryId,
        entry.after.categoryId,
        entry.after.priority,
      ]),
      [[second.id, home.groceries.id, home.personalCare.id, 4]]
    )
    assert.deepEqual(await assistantWritesOf(home, 'merchant_rule'), [
      {
        target_type: 'merchant_rule',
        target_id: second.id,
        transaction_id: null,
        tool: 'update_rule',
        action: 'updated',
        oauth_grant_id: grant.id,
      },
    ])
    await mcp.close()
  })

  test('test_update_rule_with_the_same_values_is_skipped_unchanged_without_a_trace', async ({
    client,
    assert,
  }) => {
    const home = await ruleHome()
    const rule = await webRule(client, home.owner, {
      matchType: 'contains',
      pattern: 'SAME',
      categoryId: home.groceries.id,
    })
    const { mcp } = await connectWriter(home)

    const data = await mcp.data('update_rule', { ruleId: rule.id, categoryId: home.groceries.id })

    assert.deepEqual(data.changed, [])
    assert.deepEqual(data.skipped, [{ id: rule.id, reason: 'unchanged' }])
    assert.lengthOf(await assistantWritesOf(home), 0)
    await mcp.close()
  })

  test('test_update_rule_of_another_household_answers_not_found', async ({ client, assert }) => {
    const home = await ruleHome()
    const stranger = await ruleHome()
    const theirs = await webRule(client, stranger.owner, {
      matchType: 'contains',
      pattern: 'THEIRS',
      categoryId: stranger.groceries.id,
    })
    const before = await storedRule(theirs.id)
    const { mcp } = await connectWriter(home)

    const answer = await mcp.call('update_rule', { ruleId: theirs.id, priority: 9 })

    assert.equal(answer.text, NOT_FOUND_MESSAGE)
    assert.deepEqual(await storedRule(theirs.id), before)
    await mcp.close()
  })

  test('test_update_rule_without_write_scope_is_refused', async ({ client, assert }) => {
    const home = await ruleHome()
    const rule = await webRule(client, home.owner, {
      matchType: 'contains',
      pattern: 'READ',
      categoryId: home.groceries.id,
    })
    const before = await storedRule(rule.id)
    const { mcp } = await connectWriter(home, home.owner, ['read'])

    const answer = await mcp.call('update_rule', { ruleId: rule.id, priority: 9 })

    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.deepEqual(await storedRule(rule.id), before)
    await mcp.close()
  })
})

test.group('MCP: apply_rule', (group) => {
  group.each.setup(() => limiter.clear())

  test('test_apply_rule_changes_the_same_rows_as_post_rules_apply', async ({ client, assert }) => {
    const webHome = await ruleHome()
    const toolHome = await ruleHome()
    const body = (home: Home) => ({
      matchType: 'contains',
      pattern: 'SAMPLE SERVICES',
      categoryId: home.personalCare.id,
      payeeOverride: 'Sample',
    })
    const webRuleRow = await webRule(client, webHome.owner, body(webHome))
    const toolRule = await webRule(client, toolHome.owner, body(toolHome))
    const web = await client.post(`/api/v1/rules/${webRuleRow.id}/apply`).actingAs(webHome.owner)
    web.assertStatus(200)
    const { mcp, grant } = await connectWriter(toolHome)

    const data = await mcp.data('apply_rule', { ruleId: toolRule.id })

    assert.equal(data.updated, web.body().data.updated)
    assert.equal(data.updated, 2)
    // The same rows changed the same way (categories by slug: two households).
    const shape = async (home: Home) => {
      const rows = await rowsOf(home)
      return rows.map((row) => ({
        ...row,
        id: undefined,
        categoryId:
          row.categoryId === home.personalCare.id
            ? 'personal-care'
            : row.categoryId === home.groceries.id
              ? 'groceries'
              : row.categoryId,
        paidByUserId: row.paidByUserId === home.member.id ? 'member' : row.paidByUserId,
      }))
    }
    assert.deepEqual(await shape(toolHome), await shape(webHome))
    assert.deepEqual(
      data.changed.map((entry: any) => [
        entry.transactionId,
        entry.before.categoryId,
        entry.before.needsReview,
        entry.after.categoryId,
        entry.after.needsReview,
        entry.after.payee,
      ]),
      [
        [toolHome.waiting.id, null, true, toolHome.personalCare.id, false, 'Sample'],
        [toolHome.alsoWaiting.id, null, true, toolHome.personalCare.id, false, 'Sample'],
      ]
    )
    assert.deepEqual(await assistantWrites(toolHome), [
      {
        transaction_id: toolHome.waiting.id,
        tool: 'apply_rule',
        action: 'updated',
        oauth_grant_id: grant.id,
      },
      {
        transaction_id: toolHome.alsoWaiting.id,
        tool: 'apply_rule',
        action: 'updated',
        oauth_grant_id: grant.id,
      },
    ])
    await mcp.close()
  })

  test('test_apply_rule_never_touches_nor_shows_a_partners_private_row', async ({
    client,
    assert,
  }) => {
    const home = await ruleHome()
    const rule = await webRule(client, home.owner, {
      matchType: 'contains',
      pattern: 'SAMPLE SERVICES',
      categoryId: home.personalCare.id,
    })
    const { mcp } = await connectWriter(home)

    const answer = await mcp.call('apply_rule', { ruleId: rule.id })

    assert.isFalse(answer.isError, answer.text)
    await home.partnersPrivate.refresh()
    assert.isTrue(home.partnersPrivate.needsReview)
    assert.isNull(home.partnersPrivate.categoryId)
    assert.notInclude(answer.text, 'Partner secret note')
    assert.notInclude(
      answer.data.changed.map((entry: any) => entry.transactionId),
      home.partnersPrivate.id
    )
    await mcp.close()
  })

  test('test_apply_rule_of_another_household_answers_not_found_and_changes_nothing', async ({
    client,
    assert,
  }) => {
    const home = await ruleHome()
    const stranger = await ruleHome()
    const theirs = await webRule(client, stranger.owner, {
      matchType: 'contains',
      pattern: 'SAMPLE SERVICES',
      categoryId: stranger.personalCare.id,
    })
    const before = await rowsOf(stranger)
    const { mcp } = await connectWriter(home)

    const answer = await mcp.call('apply_rule', { ruleId: theirs.id })

    assert.equal(answer.text, NOT_FOUND_MESSAGE)
    assert.deepEqual(await rowsOf(stranger), before)
    await mcp.close()
  })

  test('test_apply_rule_without_write_scope_is_refused_and_changes_nothing', async ({
    client,
    assert,
  }) => {
    const home = await ruleHome()
    const rule = await webRule(client, home.owner, {
      matchType: 'contains',
      pattern: 'SAMPLE SERVICES',
      categoryId: home.personalCare.id,
    })
    const before = await rowsOf(home)
    const { mcp } = await connectWriter(home, home.owner, ['read'])

    const answer = await mcp.call('apply_rule', { ruleId: rule.id })

    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.deepEqual(await rowsOf(home), before)
    assert.lengthOf(await assistantWrites(home), 0)
    await mcp.close()
  })
})
