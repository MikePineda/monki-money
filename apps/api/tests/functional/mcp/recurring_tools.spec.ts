import { test } from '@japa/runner'
import type User from '#models/user'
import RecurringItem from '#models/recurring_item'
import limiter from '@adonisjs/limiter/services/main'
import { addDays } from '#domain/importing/iso_days'
import { keysDeep } from '#tests/helpers/mcp'
import { categoryBySlug, freezeClock } from '#tests/helpers/ledger'
import { createHousehold, type TestHousehold } from '#tests/helpers/household'
import { NOT_FOUND_MESSAGE, WRITE_NOT_ALLOWED_MESSAGE } from '#mcp/tool_errors'
import { TransactionFactory } from '#database/factories/transaction_factory'
import { assistantWritesOf, connectWriter } from '#tests/helpers/mcp_write'

/**
 * `add_recurring`, `update_recurring` and `detect_recurring`: the app's
 * `/recurring` form and detect button behind the write gate, the same
 * stored items as the web, never a merchant key in the answer.
 */

/** Friday 2026-10-16, mid-morning in Brisbane (the households' time zone). */
const NOW = '2026-10-16T09:00:00+10:00'

async function recurringHome() {
  const fixture = await createHousehold({
    users: 2,
    taxonomy: true,
    accounts: [{ name: 'Everyday' }],
  })
  const [rent, phone] = await Promise.all(
    ['rent', 'phone-internet'].map((slug) => categoryBySlug(fixture.household.id, slug))
  )
  return { ...fixture, everyday: fixture.accounts[0], rent, phone }
}

type Home = Awaited<ReturnType<typeof recurringHome>>

/** `count` payments to `payee`, `everyDays` apart, the last on `last`. */
async function payments(
  home: TestHousehold,
  options: { payee: string; last: string; everyDays: number; count: number; private?: boolean }
) {
  for (let index = 0; index < options.count; index++) {
    const factory = TransactionFactory.merge({
      householdId: home.household.id,
      accountId: home.accounts[0].id,
      payee: options.payee,
      date: addDays(options.last, -options.everyDays * (options.count - 1 - index)),
      amountCents: -50_000,
      createdByUserId: options.private ? home.member.id : home.owner.id,
      paidByUserId: options.private ? home.member.id : null,
    })
    await (options.private ? factory.apply('private') : factory).create()
  }
}

/** `record` without `keys` (what differs between twins). */
function omit(record: Record<string, any>, keys: string[]): Record<string, any> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => !keys.includes(key)))
}
/** An item as stored, without what differs between twins (ids, timestamps, household). */
async function storedItem(id: number, home: Home) {
  const item = await RecurringItem.findOrFail(id)
  const rest = omit(item.serialize(), ['id', 'createdAt', 'updatedAt', 'householdId'])
  return {
    ...rest,
    categoryId:
      rest.categoryId === home.rent.id
        ? 'rent'
        : rest.categoryId === home.phone.id
          ? 'phone'
          : rest.categoryId,
    accountId: rest.accountId === home.everyday.id ? 'everyday' : rest.accountId,
  }
}

async function webItem(client: any, user: User, body: Record<string, unknown>) {
  const response = await client.post('/api/v1/recurring').json(body).actingAs(user)
  response.assertStatus(201)
  return response.body().data
}

function itemBody(home: Home, payee = 'Phone plan') {
  return {
    payee,
    cadence: 'monthly',
    amountCents: 6_500,
    nextExpectedDate: '2026-11-02',
    categoryId: home.phone.id,
    accountId: home.everyday.id,
    paidByUserId: home.member.id,
  }
}

test.group('MCP: add_recurring', (group) => {
  group.each.setup(() => {
    limiter.clear()
    return freezeClock(NOW)
  })

  test('test_add_recurring_stores_the_same_item_as_post_recurring', async ({ client, assert }) => {
    const home = await recurringHome()
    const web = await webItem(client, home.owner, itemBody(home))
    const expected = await storedItem(web.id, home)
    await RecurringItem.query().where('id', web.id).delete()
    const { mcp, grant } = await connectWriter(home)

    const data = await mcp.data('add_recurring', itemBody(home))

    const [entry] = data.changed
    assert.isNull(entry.before)
    assert.include(entry.after, {
      payee: 'Phone plan',
      cadence: 'monthly',
      categoryName: 'Phone & internet',
      status: 'active',
      source: 'manual',
    })
    assert.equal(entry.after.amount.cents, 6_500)
    assert.isFalse(keysDeep(data).has('merchantKey'))
    assert.deepEqual(await storedItem(entry.id, home), expected)
    assert.deepEqual(await assistantWritesOf(home, 'recurring'), [
      {
        target_type: 'recurring',
        target_id: entry.id,
        transaction_id: null,
        tool: 'add_recurring',
        action: 'created',
        oauth_grant_id: grant.id,
      },
    ])
    await mcp.close()
  })

  test('test_add_recurring_without_write_scope_is_refused', async ({ assert }) => {
    const home = await recurringHome()
    const { mcp } = await connectWriter(home, home.owner, ['read'])

    const answer = await mcp.call('add_recurring', itemBody(home))

    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.lengthOf(await RecurringItem.query().where('household_id', home.household.id), 0)
    await mcp.close()
  })

  test('test_add_recurring_with_another_households_account_answers_not_found', async ({
    assert,
  }) => {
    const home = await recurringHome()
    const stranger = await recurringHome()
    const { mcp } = await connectWriter(home)

    const answer = await mcp.call('add_recurring', {
      ...itemBody(home),
      accountId: stranger.everyday.id,
    })

    assert.equal(answer.text, NOT_FOUND_MESSAGE)
    assert.lengthOf(await RecurringItem.query().where('household_id', home.household.id), 0)
    await mcp.close()
  })
})

test.group('MCP: update_recurring', (group) => {
  group.each.setup(() => {
    limiter.clear()
    return freezeClock(NOW)
  })

  test('test_update_recurring_stores_the_same_change_as_patch_recurring', async ({
    client,
    assert,
  }) => {
    const home = await recurringHome()
    const first = await webItem(client, home.owner, itemBody(home, 'Phone plan'))
    const second = await webItem(
      client,
      home.owner,
      itemBody(home, 'Phone plan'.replace('Phone', 'Mobile'))
    )
    const change = { amountCents: 7_000, status: 'paused', paidByUserId: null }
    const web = await client
      .patch(`/api/v1/recurring/${first.id}`)
      .json(change)
      .actingAs(home.owner)
    web.assertStatus(200)
    const { mcp, grant } = await connectWriter(home)

    const data = await mcp.data('update_recurring', { recurringId: second.id, ...change })

    const pick = async (id: number) => omit(await storedItem(id, home), ['payee', 'merchantKey'])
    assert.deepEqual(await pick(second.id), await pick(first.id))
    const [entry] = data.changed
    assert.deepEqual(
      [entry.id, entry.before.status, entry.after.status, entry.after.amount.cents],
      [second.id, 'active', 'paused', 7_000]
    )
    assert.isNull(entry.after.paidByUserId)
    assert.deepEqual(await assistantWritesOf(home, 'recurring'), [
      {
        target_type: 'recurring',
        target_id: second.id,
        transaction_id: null,
        tool: 'update_recurring',
        action: 'updated',
        oauth_grant_id: grant.id,
      },
    ])
    await mcp.close()
  })

  test('test_update_recurring_with_the_same_values_is_skipped_unchanged', async ({
    client,
    assert,
  }) => {
    const home = await recurringHome()
    const item = await webItem(client, home.owner, itemBody(home))
    const { mcp } = await connectWriter(home)

    const data = await mcp.data('update_recurring', { recurringId: item.id, amountCents: 6_500 })

    assert.deepEqual(data.changed, [])
    assert.deepEqual(data.skipped, [{ id: item.id, reason: 'unchanged' }])
    assert.lengthOf(await assistantWritesOf(home), 0)
    await mcp.close()
  })

  test('test_update_recurring_with_the_same_values_leaves_the_item_unedited', async ({
    client,
    assert,
  }) => {
    const home = await recurringHome()
    const item = await webItem(client, home.owner, itemBody(home))
    // As detection left it: no field edited by a person yet.
    const detected = await RecurringItem.findOrFail(item.id)
    await detected.merge({ editedFields: [] }).save()
    const { mcp } = await connectWriter(home)

    const data = await mcp.data('update_recurring', {
      recurringId: item.id,
      amountCents: 6_500,
      status: 'active',
    })

    assert.deepEqual(data.skipped, [{ id: item.id, reason: 'unchanged' }])
    // Nothing was saved: detection still owns every field of the item.
    const stored = await RecurringItem.findOrFail(item.id)
    assert.deepEqual(stored.editedFields, [])
    assert.lengthOf(await assistantWritesOf(home), 0)
    await mcp.close()
  })

  test('test_update_recurring_of_another_household_answers_not_found', async ({
    client,
    assert,
  }) => {
    const home = await recurringHome()
    const stranger = await recurringHome()
    const theirs = await webItem(client, stranger.owner, itemBody(stranger))
    const before = await storedItem(theirs.id, stranger)
    const { mcp } = await connectWriter(home)

    const answer = await mcp.call('update_recurring', { recurringId: theirs.id, status: 'paused' })

    assert.equal(answer.text, NOT_FOUND_MESSAGE)
    assert.deepEqual(await storedItem(theirs.id, stranger), before)
    await mcp.close()
  })

  test('test_update_recurring_without_write_scope_is_refused', async ({ client, assert }) => {
    const home = await recurringHome()
    const item = await webItem(client, home.owner, itemBody(home))
    const before = await storedItem(item.id, home)
    const { mcp } = await connectWriter(home, home.owner, ['read'])

    const answer = await mcp.call('update_recurring', { recurringId: item.id, status: 'paused' })

    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.deepEqual(await storedItem(item.id, home), before)
    await mcp.close()
  })
})

test.group('MCP: detect_recurring', (group) => {
  group.each.setup(() => {
    limiter.clear()
    return freezeClock(NOW)
  })

  test('test_detect_recurring_finds_the_same_items_as_post_recurring_detect', async ({
    client,
    assert,
  }) => {
    const webHome = await recurringHome()
    const toolHome = await recurringHome()
    for (const home of [webHome, toolHome]) {
      await payments(home, {
        payee: 'Harbour Lettings',
        last: '2026-10-13',
        everyDays: 7,
        count: 4,
      })
    }
    const web = await client.post('/api/v1/recurring/detect').actingAs(webHome.owner)
    web.assertStatus(200)
    const { mcp, grant } = await connectWriter(toolHome)

    const data = await mcp.data('detect_recurring')

    assert.deepEqual({ created: data.created, updated: data.updated }, web.body().data)
    assert.equal(data.created, 1)
    const webItems = await RecurringItem.query().where('household_id', webHome.household.id)
    const toolItems = await RecurringItem.query().where('household_id', toolHome.household.id)
    assert.deepEqual(
      await Promise.all(toolItems.map((item) => storedItem(item.id, toolHome))),
      await Promise.all(webItems.map((item) => storedItem(item.id, webHome)))
    )
    assert.deepEqual(
      data.changed.map((entry: any) => [entry.id, entry.before, entry.after.payee]),
      [[toolItems[0].id, null, 'Harbour Lettings']]
    )
    assert.isFalse(keysDeep(data).has('merchantKey'))
    assert.deepEqual(await assistantWritesOf(toolHome, 'recurring'), [
      {
        target_type: 'recurring',
        target_id: toolItems[0].id,
        transaction_id: null,
        tool: 'detect_recurring',
        action: 'created',
        oauth_grant_id: grant.id,
      },
    ])

    // A second run right after changes nothing and traces nothing.
    const again = await mcp.data('detect_recurring')
    assert.deepEqual([again.created, again.updated, again.changed], [0, 0, []])
    assert.lengthOf(await assistantWritesOf(toolHome), 1)
    await mcp.close()
  })

  test('test_detect_recurring_traces_updated_items_with_before_and_after', async ({ assert }) => {
    const home = await recurringHome()
    await payments(home, { payee: 'Harbour Lettings', last: '2026-10-06', everyDays: 7, count: 4 })
    const { mcp } = await connectWriter(home)
    await mcp.data('detect_recurring')
    await payments(home, { payee: 'Harbour Lettings', last: '2026-10-13', everyDays: 7, count: 1 })

    const data = await mcp.data('detect_recurring')

    assert.equal(data.updated, 1)
    const [entry] = data.changed
    assert.deepEqual(
      [entry.before.lastPaidDate, entry.after.lastPaidDate, entry.after.occurrences],
      ['2026-10-06', '2026-10-13', 5]
    )
    const traces = await assistantWritesOf(home, 'recurring')
    assert.deepEqual(
      traces.map((row) => [row.target_id, row.action]),
      [
        [entry.id, 'created'],
        [entry.id, 'updated'],
      ]
    )
    await mcp.close()
  })

  test('test_detect_recurring_never_reads_a_partners_private_payments', async ({ assert }) => {
    const home = await recurringHome()
    await payments(home, {
      payee: 'Secret Club',
      last: '2026-10-13',
      everyDays: 7,
      count: 4,
      private: true,
    })
    const { mcp } = await connectWriter(home)

    const answer = await mcp.call('detect_recurring')

    assert.isFalse(answer.isError, answer.text)
    assert.equal(answer.data.created, 0)
    assert.notInclude(answer.text, 'Secret Club')
    assert.lengthOf(await RecurringItem.query().where('household_id', home.household.id), 0)
    await mcp.close()
  })

  test('test_detect_recurring_without_write_scope_is_refused', async ({ assert }) => {
    const home = await recurringHome()
    await payments(home, { payee: 'Harbour Lettings', last: '2026-10-13', everyDays: 7, count: 4 })
    const { mcp } = await connectWriter(home, home.owner, ['read'])

    const answer = await mcp.call('detect_recurring')

    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.lengthOf(await RecurringItem.query().where('household_id', home.household.id), 0)
    await mcp.close()
  })
})
