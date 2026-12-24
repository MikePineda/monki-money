import { test } from '@japa/runner'
import Category from '#models/category'
import CategoryGroup from '#models/category_group'
import limiter from '@adonisjs/limiter/services/main'
import { categoryBySlug } from '#tests/helpers/ledger'
import { createHousehold, type TestHousehold } from '#tests/helpers/household'
import { assistantWritesOf, connectWriter } from '#tests/helpers/mcp_write'
import { NOT_FOUND_MESSAGE, WRITE_NOT_ALLOWED_MESSAGE } from '#mcp/tool_errors'

/**
 * The categories screen's writes as MCP tools: each one stores exactly what
 * its endpoint stores for the same input, refuses a read-only grant, answers
 * "Not found" for another household's ids and leaves one trace row per
 * record it changed.
 */

function home(options: { locale?: 'en' | 'es' } = {}) {
  return createHousehold({ users: 2, taxonomy: true, ...options })
}

function groupBySlug(householdId: number, slug: string) {
  return CategoryGroup.query().where('household_id', householdId).where('slug', slug).firstOrFail()
}

/** The household's categories as stored, without ids or timestamps (groups by slug). */
async function storedCategories(fixture: TestHousehold) {
  const groups = await CategoryGroup.query().where('household_id', fixture.household.id)
  const slugOf = new Map(groups.map((group) => [group.id, group.slug]))
  const rows = await Category.query()
    .where('household_id', fixture.household.id)
    .orderBy('category_group_id')
    .orderBy('sort_order')
    .orderBy('slug')
  return rows.map((row) => ({
    group: slugOf.get(row.categoryGroupId),
    slug: row.slug,
    name: row.name,
    icon: row.icon,
    isHidden: row.isHidden,
    isSystem: row.isSystem,
    sortOrder: row.sortOrder,
    createdBy: row.createdByUserId === null ? null : 'owner',
  }))
}

/** The household's category groups as stored, without ids or timestamps. */
async function storedGroups(fixture: TestHousehold) {
  const rows = await CategoryGroup.query()
    .where('household_id', fixture.household.id)
    .orderBy('sort_order')
    .orderBy('slug')
  return rows.map((row) => ({
    slug: row.slug,
    name: row.name,
    kind: row.kind,
    isHidden: row.isHidden,
    isSystem: row.isSystem,
    sortOrder: row.sortOrder,
  }))
}

/** The categories of `groupSlug`, last first (a reorder that changes something). */
async function reversedCategories(fixture: TestHousehold, groupSlug: string) {
  const group = await groupBySlug(fixture.household.id, groupSlug)
  const rows = await Category.query()
    .where('category_group_id', group.id)
    .orderBy('sort_order', 'desc')
    .orderBy('id', 'desc')
  return rows.map((row) => row.id)
}

async function reversedGroups(fixture: TestHousehold) {
  const rows = await CategoryGroup.query()
    .where('household_id', fixture.household.id)
    .orderBy('sort_order', 'desc')
    .orderBy('id', 'desc')
  return rows.map((row) => row.id)
}

test.group('MCP: add_category', (group) => {
  group.each.setup(() => limiter.clear())

  test('test_add_category_stores_what_the_web_create_stores', async ({ client, assert }) => {
    const web = await home()
    const tool = await home()
    const webGroup = await groupBySlug(web.household.id, 'food')
    const toolGroup = await groupBySlug(tool.household.id, 'food')
    const body = { name: 'Bakery', icon: 'bread', isHidden: false }

    const response = await client
      .post('/api/v1/categories')
      .json({ ...body, categoryGroupId: webGroup.id })
      .actingAs(web.owner)
    response.assertStatus(201)
    const { mcp } = await connectWriter(tool)
    const answer = await mcp.data('add_category', { ...body, categoryGroupId: toolGroup.id })

    assert.deepEqual(await storedCategories(tool), await storedCategories(web))
    assert.lengthOf(answer.changed, 1)
    assert.isNull(answer.changed[0].before)
    assert.deepInclude(answer.changed[0].after, {
      name: 'Bakery',
      groupId: toolGroup.id,
      icon: 'bread',
      isHidden: false,
    })
    assert.deepEqual(answer.skipped, [])
    assert.notProperty(answer.changed[0].after, 'slug')
    await mcp.close()
  })

  test('test_add_category_without_write_scope_is_refused_and_adds_nothing', async ({ assert }) => {
    const fixture = await home()
    const food = await groupBySlug(fixture.household.id, 'food')
    const before = await storedCategories(fixture)
    const { mcp } = await connectWriter(fixture, fixture.owner, ['read'])

    const answer = await mcp.call('add_category', { categoryGroupId: food.id, name: 'Bakery' })

    assert.isTrue(answer.isError)
    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.deepEqual(await storedCategories(fixture), before)
    await mcp.close()
  })

  test('test_add_category_into_another_households_group_answers_not_found', async ({ assert }) => {
    const fixture = await home()
    const other = await home()
    const theirs = await groupBySlug(other.household.id, 'food')
    const before = await storedCategories(other)
    const { mcp } = await connectWriter(fixture)

    const answer = await mcp.call('add_category', { categoryGroupId: theirs.id, name: 'Bakery' })

    assert.equal(answer.text, NOT_FOUND_MESSAGE)
    assert.deepEqual(await storedCategories(other), before)
    assert.deepEqual(await assistantWritesOf(fixture), [])
    await mcp.close()
  })

  test('test_add_category_answers_the_validator_message_for_a_bad_name', async ({ assert }) => {
    const fixture = await home()
    const food = await groupBySlug(fixture.household.id, 'food')
    const { mcp } = await connectWriter(fixture)

    const answer = await mcp.call('add_category', {
      categoryGroupId: food.id,
      name: 'x'.repeat(81),
    })

    assert.isTrue(answer.isError)
    assert.match(answer.text, /^Invalid input: /)
    await mcp.close()
  })

  test('test_add_category_traces_the_created_category', async ({ assert }) => {
    const fixture = await home()
    const food = await groupBySlug(fixture.household.id, 'food')
    const { grant, mcp } = await connectWriter(fixture, fixture.member)

    const answer = await mcp.data('add_category', { categoryGroupId: food.id, name: 'Bakery' })

    assert.deepEqual(await assistantWritesOf(fixture), [
      {
        target_type: 'category',
        target_id: answer.changed[0].id,
        transaction_id: null,
        tool: 'add_category',
        action: 'created',
        oauth_grant_id: grant.id,
      },
    ])
    await mcp.close()
  })
})

test.group('MCP: update_category', (group) => {
  group.each.setup(() => limiter.clear())

  test('test_update_category_stores_what_the_web_patch_stores', async ({ client, assert }) => {
    const web = await home()
    const tool = await home()
    const edit = async (fixture: TestHousehold) => ({
      category: await categoryBySlug(fixture.household.id, 'groceries'),
      group: await groupBySlug(fixture.household.id, 'leisure'),
    })
    const w = await edit(web)
    const t = await edit(tool)
    const body = { name: 'Food shop', icon: 'basket', isHidden: true }

    const response = await client
      .patch(`/api/v1/categories/${w.category.id}`)
      .json({ ...body, categoryGroupId: w.group.id })
      .actingAs(web.owner)
    response.assertStatus(200)
    const { mcp } = await connectWriter(tool)
    const answer = await mcp.data('update_category', {
      ...body,
      categoryId: t.category.id,
      categoryGroupId: t.group.id,
    })

    assert.deepEqual(await storedCategories(tool), await storedCategories(web))
    assert.deepInclude(answer.changed[0].before, { name: 'Groceries', isHidden: false })
    assert.deepInclude(answer.changed[0].after, {
      id: t.category.id,
      name: 'Food shop',
      groupId: t.group.id,
      icon: 'basket',
      isHidden: true,
    })
    await mcp.close()
  })

  test('test_update_category_without_write_scope_is_refused_and_changes_nothing', async ({
    assert,
  }) => {
    const fixture = await home()
    const groceries = await categoryBySlug(fixture.household.id, 'groceries')
    const before = await storedCategories(fixture)
    const { mcp } = await connectWriter(fixture, fixture.owner, ['read'])

    const answer = await mcp.call('update_category', { categoryId: groceries.id, isHidden: true })

    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.deepEqual(await storedCategories(fixture), before)
    await mcp.close()
  })

  test('test_update_category_of_another_household_answers_not_found', async ({ assert }) => {
    const fixture = await home()
    const other = await home()
    const theirs = await categoryBySlug(other.household.id, 'groceries')
    const theirGroup = await groupBySlug(other.household.id, 'leisure')
    const mine = await categoryBySlug(fixture.household.id, 'groceries')
    const before = { mine: await storedCategories(fixture), theirs: await storedCategories(other) }
    const { mcp } = await connectWriter(fixture)

    const foreign = await mcp.call('update_category', { categoryId: theirs.id, name: 'Mine' })
    const missing = await mcp.call('update_category', { categoryId: 999_999, name: 'Mine' })
    const intoTheirGroup = await mcp.call('update_category', {
      categoryId: mine.id,
      categoryGroupId: theirGroup.id,
    })

    assert.equal(foreign.text, NOT_FOUND_MESSAGE)
    assert.equal(missing.text, NOT_FOUND_MESSAGE)
    assert.equal(intoTheirGroup.text, NOT_FOUND_MESSAGE)
    assert.deepEqual(
      { mine: await storedCategories(fixture), theirs: await storedCategories(other) },
      before
    )
    assert.deepEqual(await assistantWritesOf(fixture), [])
    await mcp.close()
  })

  test('test_update_category_names_a_system_category_in_the_readers_language', async ({
    assert,
  }) => {
    const fixture = await home({ locale: 'es' })
    const groceries = await categoryBySlug(fixture.household.id, 'groceries')
    const { mcp } = await connectWriter(fixture)

    const answer = await mcp.data('update_category', { categoryId: groceries.id, isHidden: true })

    assert.equal(answer.changed[0].before.name, 'Supermercado')
    assert.deepInclude(answer.changed[0].after, { name: 'Supermercado', isHidden: true })
    await groceries.refresh()
    assert.isTrue(groceries.isSystem)
    await mcp.close()
  })

  test('test_update_category_that_changes_nothing_is_skipped_and_not_traced', async ({
    assert,
  }) => {
    const fixture = await home()
    const groceries = await categoryBySlug(fixture.household.id, 'groceries')
    const { mcp } = await connectWriter(fixture)

    const answer = await mcp.data('update_category', { categoryId: groceries.id, isHidden: false })
    const empty = await mcp.call('update_category', { categoryId: groceries.id })

    assert.deepEqual(answer.changed, [])
    assert.deepEqual(answer.skipped, [{ id: groceries.id, reason: 'unchanged' }])
    assert.match(empty.text, /^Invalid input: /)
    assert.deepEqual(await assistantWritesOf(fixture), [])
    await mcp.close()
  })

  test('test_update_category_traces_the_changed_category', async ({ assert }) => {
    const fixture = await home()
    const groceries = await categoryBySlug(fixture.household.id, 'groceries')
    const { grant, mcp } = await connectWriter(fixture)

    await mcp.data('update_category', { categoryId: groceries.id, name: 'Food shop' })

    assert.deepEqual(await assistantWritesOf(fixture), [
      {
        target_type: 'category',
        target_id: groceries.id,
        transaction_id: null,
        tool: 'update_category',
        action: 'updated',
        oauth_grant_id: grant.id,
      },
    ])
    await mcp.close()
  })
})

test.group('MCP: reorder_categories', (group) => {
  group.each.setup(() => limiter.clear())

  test('test_reorder_categories_stores_what_the_web_reorder_stores', async ({ client, assert }) => {
    const web = await home()
    const tool = await home()

    const response = await client
      .put('/api/v1/categories/reorder')
      .json({ ids: await reversedCategories(web, 'housing') })
      .actingAs(web.owner)
    response.assertStatus(204)
    const { mcp } = await connectWriter(tool)
    const ids = await reversedCategories(tool, 'housing')
    const answer = await mcp.data('reorder_categories', { categoryIds: ids })

    assert.deepEqual(await storedCategories(tool), await storedCategories(web))
    const moved = answer.changed.map((entry: any) => entry.id)
    const kept = answer.skipped.map((entry: any) => entry.id)
    assert.sameMembers([...moved, ...kept], ids)
    assert.isAbove(moved.length, 0)
    for (const entry of answer.changed) {
      assert.equal(entry.after.position, ids.indexOf(entry.id))
      assert.notEqual(entry.before.position, entry.after.position)
    }
    await mcp.close()
  })

  test('test_reorder_categories_without_write_scope_is_refused', async ({ assert }) => {
    const fixture = await home()
    const before = await storedCategories(fixture)
    const { mcp } = await connectWriter(fixture, fixture.owner, ['read'])

    const answer = await mcp.call('reorder_categories', {
      categoryIds: await reversedCategories(fixture, 'housing'),
    })

    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.deepEqual(await storedCategories(fixture), before)
    await mcp.close()
  })

  test('test_reorder_categories_with_another_households_id_answers_not_found', async ({
    assert,
  }) => {
    const fixture = await home()
    const other = await home()
    const theirs = await categoryBySlug(other.household.id, 'groceries')
    const before = await storedCategories(fixture)
    const { mcp } = await connectWriter(fixture)

    const answer = await mcp.call('reorder_categories', {
      categoryIds: [...(await reversedCategories(fixture, 'housing')), theirs.id],
    })

    assert.equal(answer.text, NOT_FOUND_MESSAGE)
    assert.deepEqual(await storedCategories(fixture), before)
    assert.deepEqual(await assistantWritesOf(fixture), [])
    await mcp.close()
  })

  test('test_reorder_categories_traces_only_the_categories_that_moved', async ({ assert }) => {
    const fixture = await home()
    const { grant, mcp } = await connectWriter(fixture)
    const ids = await reversedCategories(fixture, 'housing')

    const first = await mcp.data('reorder_categories', { categoryIds: ids })
    const again = await mcp.data('reorder_categories', { categoryIds: ids })

    assert.deepEqual(again.changed, [])
    assert.lengthOf(again.skipped, ids.length)
    const traces = await assistantWritesOf(fixture)
    assert.sameMembers(
      traces.map((row) => row.target_id),
      first.changed.map((entry: any) => entry.id)
    )
    for (const row of traces) {
      assert.deepInclude(row, {
        target_type: 'category',
        transaction_id: null,
        tool: 'reorder_categories',
        action: 'updated',
        oauth_grant_id: grant.id,
      })
    }
    await mcp.close()
  })
})

test.group('MCP: add_category_group', (group) => {
  group.each.setup(() => limiter.clear())

  test('test_add_category_group_stores_what_the_web_create_stores', async ({ client, assert }) => {
    const web = await home()
    const tool = await home()
    const body = { name: 'Side hustle', kind: 'income' }

    const response = await client.post('/api/v1/category-groups').json(body).actingAs(web.owner)
    response.assertStatus(201)
    const { mcp } = await connectWriter(tool)
    const answer = await mcp.data('add_category_group', body)

    assert.deepEqual(await storedGroups(tool), await storedGroups(web))
    assert.isNull(answer.changed[0].before)
    assert.deepInclude(answer.changed[0].after, {
      name: 'Side hustle',
      kind: 'income',
      isHidden: false,
    })
    assert.notProperty(answer.changed[0].after, 'slug')
    await mcp.close()
  })

  test('test_add_category_group_without_write_scope_is_refused', async ({ assert }) => {
    const fixture = await home()
    const before = await storedGroups(fixture)
    const { mcp } = await connectWriter(fixture, fixture.owner, ['read'])

    const answer = await mcp.call('add_category_group', { name: 'Side hustle' })

    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.deepEqual(await storedGroups(fixture), before)
    await mcp.close()
  })

  test('test_add_category_group_traces_the_created_group', async ({ assert }) => {
    const fixture = await home()
    const { grant, mcp } = await connectWriter(fixture)

    const answer = await mcp.data('add_category_group', { name: 'Side hustle' })

    assert.equal(answer.changed[0].after.kind, 'expense')
    assert.deepEqual(await assistantWritesOf(fixture), [
      {
        target_type: 'category_group',
        target_id: answer.changed[0].id,
        transaction_id: null,
        tool: 'add_category_group',
        action: 'created',
        oauth_grant_id: grant.id,
      },
    ])
    await mcp.close()
  })
})

test.group('MCP: update_category_group', (group) => {
  group.each.setup(() => limiter.clear())

  test('test_update_category_group_stores_what_the_web_patch_stores', async ({
    client,
    assert,
  }) => {
    const web = await home()
    const tool = await home()
    const webGroup = await groupBySlug(web.household.id, 'leisure')
    const toolGroup = await groupBySlug(tool.household.id, 'leisure')
    const body = { name: 'Fun', isHidden: true }

    const response = await client
      .patch(`/api/v1/category-groups/${webGroup.id}`)
      .json(body)
      .actingAs(web.owner)
    response.assertStatus(200)
    const { mcp } = await connectWriter(tool)
    const answer = await mcp.data('update_category_group', { ...body, groupId: toolGroup.id })

    assert.deepEqual(await storedGroups(tool), await storedGroups(web))
    assert.deepInclude(answer.changed[0].before, { name: 'Leisure', isHidden: false })
    assert.deepInclude(answer.changed[0].after, { id: toolGroup.id, name: 'Fun', isHidden: true })
    await mcp.close()
  })

  test('test_update_category_group_without_write_scope_is_refused', async ({ assert }) => {
    const fixture = await home()
    const lifestyle = await groupBySlug(fixture.household.id, 'leisure')
    const before = await storedGroups(fixture)
    const { mcp } = await connectWriter(fixture, fixture.owner, ['read'])

    const answer = await mcp.call('update_category_group', { groupId: lifestyle.id, name: 'Fun' })

    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.deepEqual(await storedGroups(fixture), before)
    await mcp.close()
  })

  test('test_update_category_group_of_another_household_answers_not_found', async ({ assert }) => {
    const fixture = await home()
    const other = await home()
    const theirs = await groupBySlug(other.household.id, 'leisure')
    const before = await storedGroups(other)
    const { mcp } = await connectWriter(fixture)

    const answer = await mcp.call('update_category_group', { groupId: theirs.id, name: 'Mine' })

    assert.equal(answer.text, NOT_FOUND_MESSAGE)
    assert.deepEqual(await storedGroups(other), before)
    assert.deepEqual(await assistantWritesOf(fixture), [])
    await mcp.close()
  })

  test('test_update_category_group_names_a_system_group_in_the_readers_language', async ({
    assert,
  }) => {
    const fixture = await home({ locale: 'es' })
    const housing = await groupBySlug(fixture.household.id, 'housing')
    const { mcp } = await connectWriter(fixture)

    const answer = await mcp.data('update_category_group', { groupId: housing.id, isHidden: true })

    assert.deepInclude(answer.changed[0].after, { name: 'Vivienda', isHidden: true })
    await mcp.close()
  })

  test('test_update_category_group_traces_the_changed_group', async ({ assert }) => {
    const fixture = await home()
    const lifestyle = await groupBySlug(fixture.household.id, 'leisure')
    const { grant, mcp } = await connectWriter(fixture)

    await mcp.data('update_category_group', { groupId: lifestyle.id, name: 'Fun' })
    const again = await mcp.data('update_category_group', { groupId: lifestyle.id, name: 'Fun' })

    assert.deepEqual(again.skipped, [{ id: lifestyle.id, reason: 'unchanged' }])
    assert.deepEqual(await assistantWritesOf(fixture), [
      {
        target_type: 'category_group',
        target_id: lifestyle.id,
        transaction_id: null,
        tool: 'update_category_group',
        action: 'updated',
        oauth_grant_id: grant.id,
      },
    ])
    await mcp.close()
  })
})

test.group('MCP: reorder_category_groups', (group) => {
  group.each.setup(() => limiter.clear())

  test('test_reorder_category_groups_stores_what_the_web_reorder_stores', async ({
    client,
    assert,
  }) => {
    const web = await home()
    const tool = await home()

    const response = await client
      .put('/api/v1/category-groups/reorder')
      .json({ ids: await reversedGroups(web) })
      .actingAs(web.owner)
    response.assertStatus(204)
    const { mcp } = await connectWriter(tool)
    const ids = await reversedGroups(tool)
    const answer = await mcp.data('reorder_category_groups', { groupIds: ids })

    assert.deepEqual(await storedGroups(tool), await storedGroups(web))
    assert.isAbove(answer.changed.length, 0)
    for (const entry of answer.changed) {
      assert.equal(entry.after.position, ids.indexOf(entry.id))
    }
    await mcp.close()
  })

  test('test_reorder_category_groups_without_write_scope_is_refused', async ({ assert }) => {
    const fixture = await home()
    const before = await storedGroups(fixture)
    const { mcp } = await connectWriter(fixture, fixture.owner, ['read'])

    const answer = await mcp.call('reorder_category_groups', {
      groupIds: await reversedGroups(fixture),
    })

    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.deepEqual(await storedGroups(fixture), before)
    await mcp.close()
  })

  test('test_reorder_category_groups_with_another_households_id_answers_not_found', async ({
    assert,
  }) => {
    const fixture = await home()
    const other = await home()
    const theirs = await groupBySlug(other.household.id, 'leisure')
    const before = await storedGroups(fixture)
    const { mcp } = await connectWriter(fixture)

    const answer = await mcp.call('reorder_category_groups', {
      groupIds: [...(await reversedGroups(fixture)), theirs.id],
    })

    assert.equal(answer.text, NOT_FOUND_MESSAGE)
    assert.deepEqual(await storedGroups(fixture), before)
    assert.deepEqual(await assistantWritesOf(fixture), [])
    await mcp.close()
  })

  test('test_reorder_category_groups_traces_the_groups_that_moved', async ({ assert }) => {
    const fixture = await home()
    const { grant, mcp } = await connectWriter(fixture)

    const answer = await mcp.data('reorder_category_groups', {
      groupIds: await reversedGroups(fixture),
    })

    const traces = await assistantWritesOf(fixture, 'category_group')
    assert.sameMembers(
      traces.map((row) => row.target_id),
      answer.changed.map((entry: any) => entry.id)
    )
    assert.isTrue(
      traces.every(
        (row) =>
          row.tool === 'reorder_category_groups' &&
          row.action === 'updated' &&
          row.oauth_grant_id === grant.id
      )
    )
    await mcp.close()
  })
})
