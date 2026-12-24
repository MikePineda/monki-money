import { test } from '@japa/runner'
import SavingsGoal from '#models/savings_goal'
import GoalContribution from '#models/goal_contribution'
import { freezeClock } from '#tests/helpers/ledger'
import { createHousehold } from '#tests/helpers/household'
import { assistantWritesOf, connectWriter, silentLogger } from '#tests/helpers/mcp_write'
import { NOT_FOUND_MESSAGE, WRITE_NOT_ALLOWED_MESSAGE } from '#mcp/tool_errors'
import { GOAL_TRACKS_ACCOUNT_MESSAGE, GOAL_UNCHANGED, SAME_POSITION } from '#mcp/tools/goal_tools'

/**
 * `add_goal`, `update_goal`, `reorder_goals` and `add_goal_contribution`:
 * the goals endpoints' validators and service behind the write gate, the
 * same stored result as the app, another household's goal answering
 * "Not found", and one trace row per goal or contribution written.
 */

/** Mid-October 2026 in Brisbane. */
const NOW = '2026-10-15T09:00:00+10:00'

/** Goals named `names`, in that order (one at a time: the test transaction takes one query at once). */
async function goals(home: Home, names: string[], overrides: Partial<SavingsGoal> = {}) {
  const created: SavingsGoal[] = []
  for (const [sortOrder, name] of names.entries()) {
    created.push(await goal(home, { name, sortOrder, ...overrides }))
  }
  return created
}

async function household() {
  const fixture = await createHousehold({
    users: 2,
    accounts: [{ name: 'Savings', kind: 'savings' }],
  })
  return { ...fixture, savings: fixture.accounts[0] }
}

type Home = Awaited<ReturnType<typeof household>>

function goal(home: Home, overrides: Partial<SavingsGoal> = {}) {
  return SavingsGoal.create({
    householdId: home.household.id,
    name: 'Sofa',
    targetCents: 300_000,
    startingCents: 10_000,
    sortOrder: 0,
    createdByUserId: home.owner.id,
    ...overrides,
  })
}

/** What a person set on a goal, without what tells two goals apart. */
async function stored(goalId: number) {
  const row = await SavingsGoal.findOrFail(goalId)
  return without(row.serialize(), ['id', 'sortOrder', 'createdAt', 'updatedAt'])
}

/** `row` without the `keys` that tell two records apart. */
function without(row: Record<string, unknown>, keys: string[]) {
  return Object.fromEntries(Object.entries(row).filter(([key]) => !keys.includes(key)))
}

/** One field of the record as stored now. */
async function field<Key extends keyof SavingsGoal>(id: number, key: Key) {
  const row = await SavingsGoal.findOrFail(id)
  return row[key]
}

test.group('MCP: goal write tools', (group) => {
  group.each.setup(() => freezeClock(NOW))

  test('test_add_goal_stores_the_same_goal_as_the_web_create', async ({ client, assert }) => {
    const home = await household()
    const body = {
      name: 'Trip',
      targetCents: 800_000,
      targetDate: '2027-09-30',
      startingCents: 50_000,
      monthlyContributionCents: 40_000,
      userId: home.member.id,
    }
    const web = await client.post('/api/v1/goals').json(body).actingAs(home.owner)
    web.assertStatus(201)
    const { mcp, grant } = await connectWriter(home)

    const data = await mcp.data('add_goal', body)

    const [created] = data.changed
    assert.isNull(created.before)
    assert.include(created.after, { name: 'Trip', userId: home.member.id, status: 'active' })
    assert.equal(created.after.target.cents, 800_000)
    assert.deepEqual(await stored(created.id), await stored(web.body().data.id))
    assert.deepEqual(await assistantWritesOf(home, 'goal'), [
      {
        target_type: 'goal',
        target_id: created.id,
        transaction_id: null,
        tool: 'add_goal',
        action: 'created',
        oauth_grant_id: grant.id,
      },
    ])
    await mcp.close()
  })

  test('test_add_goal_with_read_scope_adds_nothing', async ({ assert }) => {
    const home = await household()
    const { mcp } = await connectWriter(home, home.owner, ['read'], { logger: silentLogger })

    const answer = await mcp.call('add_goal', { name: 'Trip', targetCents: 1000 })

    assert.isTrue(answer.isError)
    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.lengthOf(await SavingsGoal.query().where('household_id', home.household.id), 0)
    await mcp.close()
  })

  test('test_add_goal_validates_like_the_endpoint_and_refuses_another_households_account', async ({
    assert,
  }) => {
    const home = await household()
    const other = await household()
    const { mcp } = await connectWriter(home, home.owner, ['read', 'write'], {
      logger: silentLogger,
    })

    const foreign = await mcp.call('add_goal', {
      name: 'Trip',
      targetCents: 1000,
      accountId: other.savings.id,
    })
    const blank = await mcp.call('add_goal', { name: '   ', targetCents: 1000 })

    assert.equal(foreign.text, NOT_FOUND_MESSAGE)
    assert.isTrue(blank.isError)
    assert.include(blank.text, 'Invalid input')
    assert.lengthOf(await SavingsGoal.query().where('household_id', home.household.id), 0)
    await mcp.close()
  })

  test('test_update_goal_stores_the_same_change_as_the_web_edit', async ({ client, assert }) => {
    const home = await household()
    const viaWeb = await goal(home)
    const viaTool = await goal(home)
    const patch = {
      name: 'New sofa',
      targetCents: 350_000,
      targetDate: '2027-03-31',
      monthlyContributionCents: null,
      accountId: home.savings.id,
      status: 'reached',
    }
    const web = await client.patch(`/api/v1/goals/${viaWeb.id}`).json(patch).actingAs(home.owner)
    web.assertStatus(200)
    const { mcp, grant } = await connectWriter(home)

    const data = await mcp.data('update_goal', { goalId: viaTool.id, ...patch })

    assert.deepEqual(await stored(viaTool.id), await stored(viaWeb.id))
    const [changed] = data.changed
    assert.include(changed.before, { name: 'Sofa', status: 'active', accountId: null })
    assert.include(changed.after, { name: 'New sofa', status: 'reached' })
    assert.isNotNull(changed.after.reachedAt)
    assert.isNotNull(changed.after.projection, 'the goal shape of list_goals')
    assert.deepEqual(await assistantWritesOf(home, 'goal'), [
      {
        target_type: 'goal',
        target_id: viaTool.id,
        transaction_id: null,
        tool: 'update_goal',
        action: 'updated',
        oauth_grant_id: grant.id,
      },
    ])
    await mcp.close()
  })

  test('test_update_goal_that_changes_nothing_is_skipped_and_not_traced', async ({ assert }) => {
    const home = await household()
    const sofa = await goal(home)
    const { mcp } = await connectWriter(home)

    const data = await mcp.data('update_goal', { goalId: sofa.id, name: 'Sofa' })

    assert.deepEqual(data.changed, [])
    assert.deepEqual(data.skipped, [{ id: sofa.id, reason: GOAL_UNCHANGED }])
    assert.lengthOf(await assistantWritesOf(home), 0)
    await mcp.close()
  })

  test('test_update_goal_of_another_household_answers_not_found', async ({ assert }) => {
    const home = await household()
    const other = await household()
    const theirs = await goal(other)
    const { mcp } = await connectWriter(home, home.owner, ['read', 'write'], {
      logger: silentLogger,
    })

    const answer = await mcp.call('update_goal', { goalId: theirs.id, name: 'Mine now' })
    const missing = await mcp.call('update_goal', { goalId: 2_000_000_000, name: 'Mine now' })

    assert.equal(answer.text, NOT_FOUND_MESSAGE)
    assert.equal(missing.text, NOT_FOUND_MESSAGE)
    assert.equal(await field(theirs.id, 'name'), 'Sofa')
    assert.lengthOf(await assistantWritesOf(other), 0)
    await mcp.close()
  })

  test('test_update_goal_with_read_scope_changes_nothing', async ({ assert }) => {
    const home = await household()
    const sofa = await goal(home)
    const { mcp } = await connectWriter(home, home.owner, ['read'], { logger: silentLogger })

    const answer = await mcp.call('update_goal', { goalId: sofa.id, name: 'Other' })

    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.equal(await field(sofa.id, 'name'), 'Sofa')
    await mcp.close()
  })

  test('test_update_goal_of_the_partner_works_like_the_web_and_shows_no_more_of_them', async ({
    assert,
  }) => {
    const home = await household()
    const theirs = await goal(home, { userId: home.member.id })
    const { mcp } = await connectWriter(home)

    const answer = await mcp.call('update_goal', { goalId: theirs.id, targetCents: 400_000 })

    assert.isFalse(answer.isError)
    assert.equal(await field(theirs.id, 'targetCents'), 400_000)
    assert.equal(answer.data.changed[0].after.userId, home.member.id)
    assert.notInclude(answer.text, home.member.email)
    await mcp.close()
  })

  test('test_reorder_goals_stores_the_same_order_as_the_web_reorder', async ({
    client,
    assert,
  }) => {
    const web = await household()
    const tool = await household()
    const [webA, webB, webC] = await goals(web, ['A', 'B', 'C'])
    const [toolA, toolB, toolC] = await goals(tool, ['A', 'B', 'C'])
    const response = await client
      .put('/api/v1/goals/reorder')
      .json({ ids: [webC.id, webA.id, webB.id] })
      .actingAs(web.owner)
    response.assertStatus(204)
    const { mcp, grant } = await connectWriter(tool)

    const data = await mcp.data('reorder_goals', { goalIds: [toolC.id, toolA.id, toolB.id] })

    const order = async (home: Home) =>
      SavingsGoal.query()
        .where('household_id', home.household.id)
        .orderBy('sort_order')
        .then((rows) => rows.map((row) => [row.name, row.sortOrder]))
    assert.deepEqual(await order(tool), await order(web))
    assert.deepEqual(
      data.changed.map((entry: any) => [
        entry.after.name,
        entry.before.position,
        entry.after.position,
      ]),
      [
        ['C', 2, 0],
        ['A', 0, 1],
        ['B', 1, 2],
      ]
    )
    assert.deepEqual(data.skipped, [])
    const writes = await assistantWritesOf(tool, 'goal')
    assert.sameMembers(
      writes.map((row) => row.target_id),
      [toolA.id, toolB.id, toolC.id]
    )
    assert.isTrue(
      writes.every((row) => row.action === 'updated' && row.oauth_grant_id === grant.id)
    )
    await mcp.close()
  })

  test('test_reorder_goals_skips_goals_already_in_place', async ({ assert }) => {
    const home = await household()
    const [a, b] = await goals(home, ['A', 'B'])
    const { mcp } = await connectWriter(home)

    const data = await mcp.data('reorder_goals', { goalIds: [a.id, b.id] })

    assert.deepEqual(data.changed, [])
    assert.deepEqual(data.skipped, [
      { id: a.id, reason: SAME_POSITION },
      { id: b.id, reason: SAME_POSITION },
    ])
    assert.lengthOf(await assistantWritesOf(home), 0)
    await mcp.close()
  })

  test('test_reorder_goals_with_another_households_goal_answers_not_found_and_moves_nothing', async ({
    assert,
  }) => {
    const home = await household()
    const other = await household()
    const [a, b] = await goals(home, ['A', 'B'])
    const theirs = await goal(other, { sortOrder: 5 })
    const { mcp } = await connectWriter(home, home.owner, ['read', 'write'], {
      logger: silentLogger,
    })

    const answer = await mcp.call('reorder_goals', { goalIds: [b.id, theirs.id, a.id] })

    assert.equal(answer.text, NOT_FOUND_MESSAGE)
    assert.equal(await field(a.id, 'sortOrder'), 0)
    assert.equal(await field(theirs.id, 'sortOrder'), 5)
    assert.lengthOf(await assistantWritesOf(home), 0)
    await mcp.close()
  })

  test('test_add_goal_contribution_stores_the_same_entry_as_the_web', async ({
    client,
    assert,
  }) => {
    const home = await household()
    const viaWeb = await goal(home)
    const viaTool = await goal(home)
    const body = { amountCents: -2_500, date: '2026-10-14', memo: 'Took some out' }
    const web = await client
      .post(`/api/v1/goals/${viaWeb.id}/contributions`)
      .json(body)
      .actingAs(home.owner)
    web.assertStatus(201)
    const { mcp, grant } = await connectWriter(home)

    const data = await mcp.data('add_goal_contribution', { goalId: viaTool.id, ...body })

    const entry = async (goalId: number) => {
      const row = await GoalContribution.query().where('goal_id', goalId).firstOrFail()
      return without(row.serialize(), ['id', 'goalId', 'createdAt'])
    }
    assert.deepEqual(await entry(viaTool.id), await entry(viaWeb.id))
    const [created] = data.changed
    assert.isNull(created.before)
    assert.include(created.after, {
      goalId: viaTool.id,
      userId: home.owner.id,
      date: '2026-10-14',
      memo: 'Took some out',
    })
    assert.equal(created.after.amount.cents, -2_500)
    assert.equal(data.goal.id, viaTool.id)
    assert.equal(data.goal.projection.saved.cents, 7_500, 'starting 10,000 less 2,500')
    assert.deepEqual(await assistantWritesOf(home, 'goal_contribution'), [
      {
        target_type: 'goal_contribution',
        target_id: created.id,
        transaction_id: null,
        tool: 'add_goal_contribution',
        action: 'created',
        oauth_grant_id: grant.id,
      },
    ])
    await mcp.close()
  })

  test('test_add_goal_contribution_refuses_like_the_web', async ({ assert }) => {
    const home = await household()
    const other = await household()
    const tracked = await goal(home, { accountId: home.savings.id })
    const plain = await goal(home)
    const theirs = await goal(other)
    const { mcp } = await connectWriter(home, home.owner, ['read', 'write'], {
      logger: silentLogger,
    })
    const reader = await connectWriter(home, home.owner, ['read'], { logger: silentLogger })
    const entry = { amountCents: 1_000, date: '2026-10-14' }

    const onTracked = await mcp.call('add_goal_contribution', { goalId: tracked.id, ...entry })
    const onTheirs = await mcp.call('add_goal_contribution', { goalId: theirs.id, ...entry })
    const future = await mcp.call('add_goal_contribution', {
      goalId: plain.id,
      amountCents: 1_000,
      date: '2026-10-16',
    })
    const readOnly = await reader.mcp.call('add_goal_contribution', { goalId: plain.id, ...entry })

    assert.equal(onTracked.text, GOAL_TRACKS_ACCOUNT_MESSAGE)
    assert.equal(onTheirs.text, NOT_FOUND_MESSAGE)
    assert.equal(future.text, 'Invalid input: date (future).')
    assert.equal(readOnly.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.lengthOf(await GoalContribution.all(), 0)
    assert.lengthOf(await assistantWritesOf(home), 0)
    await mcp.close()
    await reader.mcp.close()
  })
})
