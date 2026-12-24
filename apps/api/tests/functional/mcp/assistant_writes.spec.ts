import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import Transaction from '#models/transaction'
import limiter from '@adonisjs/limiter/services/main'
import { toolContext } from '#mcp/tool_context'
import { changedRow, writeOutput } from '#mcp/write_output'
import { createGrant } from '#tests/helpers/mcp'
import * as z from 'zod'
import { ToolError, WRITE_NOT_ALLOWED_MESSAGE } from '#mcp/tool_errors'
import GrantService from '#services/oauth/grant_service'
import { changedEntity, entityWriteOutput } from '#mcp/entity_write'
import { assistantWrites, assistantWritesOf } from '#tests/helpers/mcp_write'
import { ASSISTANT_WRITE_TARGET_TYPES } from '#models/assistant_write'
import { CategoryFactory, CategoryGroupFactory } from '#database/factories/category_factory'
import { createHousehold, type TestHousehold } from '#tests/helpers/household'
import AssistantWriteLog from '#services/oauth/assistant_write_log'
import { resolveGrantPrincipal } from '#services/oauth/grant_access'
import { countQueries } from '#tests/helpers/queries'
import { TransactionFactory } from '#database/factories/transaction_factory'
import { transactionProjector, transactionSchema, viewerOf } from '#mcp/transaction_projection'

async function household() {
  const fixture = await createHousehold({ users: 2, accounts: [{ name: 'Everyday' }] })
  const base = {
    householdId: fixture.household.id,
    accountId: fixture.accounts[0].id,
    createdByUserId: fixture.owner.id,
  }
  return { fixture, base }
}

/** Records `action` by `tool` on `ids` through a write grant of `user`. */
async function recordWrite(
  fixture: TestHousehold,
  ids: number[],
  options: {
    user?: TestHousehold['owner']
    action?: 'created' | 'updated'
    tool?: string
    redirectUri?: string
  } = {}
) {
  const grant = await createGrant(fixture, options.user ?? fixture.owner, {
    scopes: ['read', 'write'],
    redirectUri: options.redirectUri,
  })
  const principal = await resolveGrantPrincipal(grant)
  await db.transaction((trx) =>
    AssistantWriteLog.record(trx, {
      principal,
      tool: options.tool ?? 'add_transaction',
      action: options.action ?? 'created',
      transactionIds: ids,
    })
  )
  return { grant, principal }
}

test.group('MCP: assistant writes trace', (group) => {
  group.each.setup(() => limiter.clear())

  test('test_record_writes_one_row_per_transaction_with_the_trusted_connection_name', async ({
    assert,
  }) => {
    const { fixture, base } = await household()
    const [first, second] = await TransactionFactory.merge(base).createMany(2)

    const { grant } = await recordWrite(fixture, [first.id, second.id, first.id], {
      tool: 'categorize_transactions',
      action: 'updated',
    })

    const rows = await db.from('assistant_writes').orderBy('transaction_id')
    assert.lengthOf(rows, 2)
    for (const [index, row] of rows.entries()) {
      assert.include(row, {
        household_id: fixture.household.id,
        transaction_id: [first.id, second.id][index],
        oauth_grant_id: grant.id,
        client_name: 'Claude',
        tool: 'categorize_transactions',
        action: 'updated',
      })
      assert.isNotNull(row.created_at)
    }
  })

  test('test_record_names_an_unknown_client_by_its_host_never_its_own_name', async ({ assert }) => {
    const { fixture, base } = await household()
    const row = await TransactionFactory.merge(base).create()
    const grant = await createGrant(fixture, fixture.owner, {
      scopes: ['read', 'write'],
      redirectUri: 'https://connector.example/callback',
      clientName: 'Claude',
    })

    await db.transaction(async (trx) =>
      AssistantWriteLog.record(trx, {
        principal: await resolveGrantPrincipal(grant),
        tool: 'add_transaction',
        action: 'created',
        transactionIds: [row.id],
      })
    )

    const trace = await db.from('assistant_writes').where('transaction_id', row.id).firstOrFail()
    assert.equal(trace.client_name, 'connector.example')
  })

  test('test_record_cuts_a_connection_name_longer_than_200_characters', async ({ assert }) => {
    const { fixture, base } = await household()
    const row = await TransactionFactory.merge(base).create()
    // A host near the DNS limit plus a port: the name an unknown client gets.
    const host = `${['a', 'b', 'c', 'd'].map((letter) => letter.repeat(60)).join('.')}.example`
    const grant = await createGrant(fixture, fixture.owner, {
      scopes: ['read', 'write'],
      redirectUri: `https://${host}:8443/callback`,
    })

    await db.transaction(async (trx) =>
      AssistantWriteLog.record(trx, {
        principal: await resolveGrantPrincipal(grant),
        tool: 'add_transaction',
        action: 'created',
        transactionIds: [row.id],
      })
    )

    const trace = await db.from('assistant_writes').where('transaction_id', row.id).firstOrFail()
    assert.lengthOf(trace.client_name, 200)
    assert.equal(trace.client_name, `${host}:8443`.slice(0, 200))
  })

  test('test_record_rolls_back_with_the_callers_transaction', async ({ assert }) => {
    const { fixture, base } = await household()
    const row = await TransactionFactory.merge(base).create()
    const grant = await createGrant(fixture, fixture.owner, { scopes: ['read', 'write'] })
    const principal = await resolveGrantPrincipal(grant)

    await assert.rejects(() =>
      db.transaction(async (trx) => {
        await AssistantWriteLog.record(trx, {
          principal,
          tool: 'add_transaction',
          action: 'created',
          transactionIds: [row.id],
        })
        throw new Error('the change failed')
      })
    )

    assert.lengthOf(await db.from('assistant_writes'), 0)
  })

  test('test_transaction_detail_says_which_assistant_added_it', async ({ client, assert }) => {
    const { fixture, base } = await household()
    const [added, updated, typed] = await TransactionFactory.merge(base).createMany(3)
    await recordWrite(fixture, [added.id])
    await recordWrite(fixture, [updated.id], { action: 'updated', tool: 'tag_transactions' })

    const addedWith = async (id: number) => {
      const response = await client.get(`/api/v1/transactions/${id}`).actingAs(fixture.owner)
      response.assertStatus(200)
      return response.body().data.addedWith
    }

    assert.equal(await addedWith(added.id), 'Claude')
    // Changing a row does not make it "added with" the assistant.
    assert.isNull(await addedWith(updated.id))
    assert.isNull(await addedWith(typed.id))

    // The edit answer keeps it (the movement detail shows that answer).
    const patched = await client
      .patch(`/api/v1/transactions/${added.id}`)
      .json({ payee: 'Corner shop' })
      .actingAs(fixture.owner)
    patched.assertStatus(200)
    assert.equal(patched.body().data.addedWith, 'Claude')
  })

  test('test_transaction_detail_says_which_assistant_changed_it_last', async ({
    client,
    assert,
  }) => {
    const { fixture, base } = await household()
    const [changed, added, typed] = await TransactionFactory.merge(base).createMany(3)
    const updated = { action: 'updated', tool: 'categorize_transactions' } as const
    await recordWrite(fixture, [changed.id], updated)
    await recordWrite(fixture, [changed.id], {
      ...updated,
      redirectUri: 'https://connector.example/callback',
    })
    const latest = await db
      .from('assistant_writes')
      .where('client_name', 'connector.example')
      .firstOrFail()
    await recordWrite(fixture, [added.id])
    await recordWrite(fixture, [added.id], updated)

    const detail = async (id: number) => {
      // The partner sees the trace of a shared row too.
      const response = await client.get(`/api/v1/transactions/${id}`).actingAs(fixture.member)
      response.assertStatus(200)
      return response.body().data
    }

    const { addedWith, changedWith } = await detail(changed.id)
    assert.isNull(addedWith)
    assert.deepEqual(changedWith, {
      name: 'connector.example',
      at: latest.created_at.toISOString(),
    })
    // Added by an assistant: that is the line the detail shows, so no second one.
    assert.include(await detail(added.id), { addedWith: 'Claude', changedWith: null })
    assert.include(await detail(typed.id), { addedWith: null, changedWith: null })
  })

  test('test_partners_private_row_never_says_an_assistant_changed_it', async ({
    client,
    assert,
  }) => {
    const { fixture, base } = await household()
    const secret = await TransactionFactory.merge({
      ...base,
      paidByUserId: fixture.member.id,
      createdByUserId: fixture.member.id,
    })
      .apply('private')
      .create()
    await recordWrite(fixture, [secret.id], { user: fixture.member, action: 'updated' })

    const changedWith = async (path: string, user: TestHousehold['owner']) => {
      const response = await client.get(path).actingAs(user)
      const { data } = response.body()
      return (Array.isArray(data) ? data[0] : data).changedWith
    }

    for (const path of [`/api/v1/transactions/${secret.id}`, '/api/v1/transactions']) {
      assert.isNull(await changedWith(path, fixture.owner), path)
      const own = await changedWith(path, fixture.member)
      assert.equal(own?.name, 'Claude', path)
    }
  })

  test('test_partners_private_row_never_says_who_added_it', async ({ client, assert }) => {
    const { fixture, base } = await household()
    const secret = await TransactionFactory.merge({
      ...base,
      paidByUserId: fixture.member.id,
      createdByUserId: fixture.member.id,
    })
      .apply('private')
      .create()
    await recordWrite(fixture, [secret.id], { user: fixture.member })

    const asOwner = await client.get(`/api/v1/transactions/${secret.id}`).actingAs(fixture.owner)
    const asMember = await client.get(`/api/v1/transactions/${secret.id}`).actingAs(fixture.member)

    assert.isTrue(asOwner.body().data.isMasked)
    assert.isNull(asOwner.body().data.addedWith)
    assert.equal(asMember.body().data.addedWith, 'Claude')
  })

  test('test_transaction_list_carries_added_with_for_the_page', async ({ client, assert }) => {
    const { fixture, base } = await household()
    const rows = await TransactionFactory.merge(base).createMany(3)
    await recordWrite(fixture, [rows[0].id, rows[2].id])

    const response = await client.get('/api/v1/transactions').actingAs(fixture.owner)

    response.assertStatus(200)
    const byId = new Map(
      response
        .body()
        .data.map((row: { id: number; addedWith: string | null }) => [row.id, row.addedWith])
    )
    assert.deepEqual(
      rows.map((row) => byId.get(row.id)),
      ['Claude', null, 'Claude']
    )
  })

  test('test_transaction_list_carries_changed_with_without_a_query_per_row', async ({
    client,
    assert,
  }) => {
    const { fixture, base } = await household()
    const updated = { action: 'updated', tool: 'tag_transactions' } as const
    const list = async () => {
      const response = await client.get('/api/v1/transactions').actingAs(fixture.owner)
      response.assertStatus(200)
      return new Map<number, string | null>(
        response
          .body()
          .data.map((row: { id: number; changedWith: { name: string } | null }) => [
            row.id,
            row.changedWith?.name ?? null,
          ])
      )
    }
    const [first] = await TransactionFactory.merge(base).createMany(1)
    await recordWrite(fixture, [first.id], updated)
    const oneRow = await countQueries(list)

    const more = await TransactionFactory.merge(base).createMany(3)
    await recordWrite(fixture, [more[0].id, more[1].id], updated)
    await recordWrite(fixture, [more[1].id], {
      ...updated,
      redirectUri: 'https://connector.example/callback',
    })
    let names = new Map<number, string | null>()
    const fourRows = await countQueries(async () => (names = await list()))

    assert.deepEqual(
      [first, ...more].map((row) => names.get(row.id)),
      ['Claude', 'Claude', 'connector.example', null]
    )
    assert.equal(fourRows, oneRow)
  })

  test('test_export_says_which_assistant_added_each_transaction', async ({ client, assert }) => {
    const { fixture, base } = await household()
    const [added, typed] = await TransactionFactory.merge(base).createMany(2)
    const secret = await TransactionFactory.merge({
      ...base,
      paidByUserId: fixture.member.id,
      createdByUserId: fixture.member.id,
    })
      .apply('private')
      .create()
    await recordWrite(fixture, [added.id])
    await recordWrite(fixture, [secret.id], { user: fixture.member })

    const response = await client.get('/api/v1/household/export').actingAs(fixture.owner)

    response.assertStatus(200)
    const exported = new Map(
      response
        .body()
        .transactions.map((row: { id: number; addedWith: string | null }) => [
          row.id,
          row.addedWith,
        ])
    )
    assert.equal(exported.get(added.id), 'Claude')
    assert.isNull(exported.get(typed.id))
    assert.isNull(exported.get(secret.id))
  })

  test('test_deleting_the_household_removes_its_trace', async ({ assert }) => {
    const { fixture, base } = await household()
    const other = await household()
    const row = await TransactionFactory.merge(base).create()
    const elsewhere = await TransactionFactory.merge(other.base).create()
    await recordWrite(fixture, [row.id])
    await recordWrite(other.fixture, [elsewhere.id])

    await db.from('households').where('id', fixture.household.id).delete()

    assert.lengthOf(
      await db.from('assistant_writes').where('household_id', fixture.household.id),
      0
    )
    assert.lengthOf(
      await db.from('assistant_writes').where('household_id', other.fixture.household.id),
      1
    )
  })

  test('test_deleting_the_account_is_not_blocked_and_unlinks_its_grant', async ({ assert }) => {
    const { fixture, base } = await household()
    const row = await TransactionFactory.merge({
      ...base,
      createdByUserId: fixture.member.id,
    }).create()
    const { grant } = await recordWrite(fixture, [row.id], { user: fixture.member })

    await db.from('users').where('id', fixture.member.id).delete()

    assert.lengthOf(await db.from('oauth_grants').where('id', grant.id), 0)
    // The household's row stays, and so does the name it was added with.
    const trace = await db.from('assistant_writes').where('transaction_id', row.id).firstOrFail()
    assert.isNull(trace.oauth_grant_id)
    assert.equal(trace.client_name, 'Claude')
  })

  test('test_deleting_a_transaction_removes_its_trace', async ({ client, assert }) => {
    const { fixture, base } = await household()
    const [gone, kept] = await TransactionFactory.merge(base).createMany(2)
    await recordWrite(fixture, [gone.id, kept.id])

    const response = await client.delete(`/api/v1/transactions/${gone.id}`).actingAs(fixture.owner)

    response.assertStatus(204)
    assert.lengthOf(await db.from('assistant_writes').where('transaction_id', gone.id), 0)
    assert.lengthOf(await db.from('assistant_writes').where('transaction_id', kept.id), 1)
  })

  test('test_write_output_rows_are_the_search_projection_and_masked_for_the_partner', async ({
    assert,
  }) => {
    const { fixture, base } = await household()
    const mine = await TransactionFactory.merge({ ...base, payee: 'Bakery' }).create()
    const secret = await TransactionFactory.merge({
      ...base,
      payee: 'Jeweller',
      paidByUserId: fixture.member.id,
      createdByUserId: fixture.member.id,
    })
      .apply('private')
      .create()
    const grant = await createGrant(fixture, fixture.owner, { scopes: ['read', 'write'] })
    const ctx = toolContext(await resolveGrantPrincipal(grant))
    const rows = await Transaction.query()
      .whereIn('id', [mine.id, secret.id])
      .preload('splits')
      .orderBy('id')

    const project = await transactionProjector(ctx)
    const viewer = await viewerOf(ctx, rows)
    const [after, masked] = rows.map((row) => project(row, viewer))
    const output = writeOutput.parse({
      changed: [changedRow(null, after)],
      skipped: [{ transactionId: secret.id, reason: 'private' }],
    })

    assert.deepEqual(Object.keys(output.changed[0].after), Object.keys(transactionSchema.shape))
    assert.include(output.changed[0], { transactionId: mine.id, before: null })
    assert.equal(output.changed[0].after.payee, 'Bakery')
    assert.equal(output.changed[0].after.accountName, 'Everyday')
    assert.include(masked, { isMasked: true, payee: null, description: null, categoryId: null })
  })
  test('test_record_targets_writes_one_row_per_target_without_a_transaction', async ({
    assert,
  }) => {
    const { fixture } = await household()
    const grant = await createGrant(fixture, fixture.owner, { scopes: ['read', 'write'] })
    const principal = await resolveGrantPrincipal(grant)

    await db.transaction(async (trx) => {
      await AssistantWriteLog.recordTargets(trx, {
        principal,
        tool: 'update_goal',
        action: 'updated',
        targetType: 'goal',
        targetIds: [7, 3, 7],
      })
      // An empty list writes nothing (and does not need the grant).
      await AssistantWriteLog.recordTargets(trx, {
        principal,
        tool: 'update_goal',
        action: 'updated',
        targetType: 'goal',
        targetIds: [],
      })
    })

    assert.deepEqual(await assistantWritesOf(fixture), [
      {
        target_type: 'goal',
        target_id: 7,
        transaction_id: null,
        tool: 'update_goal',
        action: 'updated',
        oauth_grant_id: grant.id,
      },
      {
        target_type: 'goal',
        target_id: 3,
        transaction_id: null,
        tool: 'update_goal',
        action: 'updated',
        oauth_grant_id: grant.id,
      },
    ])
    const rows = await db.from('assistant_writes').where('household_id', fixture.household.id)
    for (const row of rows) assert.equal(row.client_name, 'Claude')
    assert.lengthOf(await assistantWritesOf(fixture, 'category'), 0)
  })

  test('test_record_targets_refuses_and_rolls_back_once_writing_is_switched_off', async ({
    assert,
  }) => {
    const { fixture } = await household()
    const grant = await createGrant(fixture, fixture.owner, { scopes: ['read', 'write'] })
    const principal = await resolveGrantPrincipal(grant)
    const categoryGroup = await CategoryGroupFactory.merge({
      householdId: fixture.household.id,
    }).create()
    // The call was let through, then the person switched writing off.
    await new GrantService().setScopes(fixture.owner, grant.id, { write: false })

    let refusal: unknown
    try {
      await db.transaction(async (trx) => {
        const category = await CategoryFactory.merge({
          householdId: fixture.household.id,
          categoryGroupId: categoryGroup.id,
          name: 'Assistant made',
        })
          .client(trx)
          .create()
        await AssistantWriteLog.recordTargets(trx, {
          principal,
          tool: 'create_category',
          action: 'created',
          targetType: 'category',
          targetIds: [category.id],
        })
      })
    } catch (error) {
      refusal = error
    }

    assert.instanceOf(refusal, ToolError)
    assert.equal((refusal as ToolError).message, WRITE_NOT_ALLOWED_MESSAGE)
    assert.lengthOf(await db.from('categories').where('name', 'Assistant made'), 0)
    assert.lengthOf(await assistantWritesOf(fixture), 0)
  })

  test('test_record_still_writes_transaction_rows_with_their_target', async ({ assert }) => {
    const { fixture, base } = await household()
    const row = await TransactionFactory.merge(base).create()

    const { grant } = await recordWrite(fixture, [row.id, row.id])

    assert.deepEqual(await assistantWritesOf(fixture, 'transaction'), [
      {
        target_type: 'transaction',
        target_id: row.id,
        transaction_id: row.id,
        tool: 'add_transaction',
        action: 'created',
        oauth_grant_id: grant.id,
      },
    ])
    // The older helper reads the same row.
    assert.deepEqual(await assistantWrites(fixture), [
      {
        transaction_id: row.id,
        tool: 'add_transaction',
        action: 'created',
        oauth_grant_id: grant.id,
      },
    ])
  })

  test('test_an_insert_without_target_columns_is_a_transaction_trace', async ({ assert }) => {
    const { fixture, base } = await household()
    const row = await TransactionFactory.merge(base).create()

    // What the older app version, running side by side during a deploy, inserts.
    await db.table('assistant_writes').insert({
      household_id: fixture.household.id,
      transaction_id: row.id,
      oauth_grant_id: null,
      client_name: 'Claude',
      tool: 'add_transaction',
      action: 'created',
      created_at: new Date(),
    })

    const [trace] = await assistantWritesOf(fixture)
    assert.include(trace, { target_type: 'transaction', transaction_id: row.id })
  })

  test('test_a_transaction_target_without_transaction_id_is_refused_by_the_database', async ({
    assert,
  }) => {
    const { fixture } = await household()
    const insert = (values: Record<string, unknown>) =>
      db.transaction((trx) =>
        trx.table('assistant_writes').insert({
          household_id: fixture.household.id,
          client_name: 'Claude',
          tool: 'add_transaction',
          action: 'created',
          created_at: new Date(),
          ...values,
        })
      )

    await assert.rejects(
      () => insert({ target_type: 'transaction', target_id: 1 }),
      /assistant_writes_transaction_target/
    )
    await assert.rejects(
      () => insert({ target_type: 'budget', target_id: 1 }),
      /assistant_writes_target_type_known/
    )
    assert.lengthOf(await assistantWritesOf(fixture), 0)
  })

  test('test_every_target_type_the_model_lists_is_accepted_by_the_database', async ({ assert }) => {
    const { fixture } = await household()
    const grant = await createGrant(fixture, fixture.owner, { scopes: ['read', 'write'] })
    const principal = await resolveGrantPrincipal(grant)

    await db.transaction(async (trx) => {
      for (const targetType of ASSISTANT_WRITE_TARGET_TYPES) {
        if (targetType === 'transaction') continue
        await AssistantWriteLog.recordTargets(trx, {
          principal,
          tool: 'some_tool',
          action: 'updated',
          targetType,
          targetIds: [1],
        })
      }
    })

    assert.lengthOf(await assistantWritesOf(fixture), ASSISTANT_WRITE_TARGET_TYPES.length - 1)
  })

  test('test_non_transaction_traces_never_reach_the_transaction_detail', async ({
    client,
    assert,
  }) => {
    const { fixture, base } = await household()
    const row = await TransactionFactory.merge(base).create()
    const grant = await createGrant(fixture, fixture.owner, { scopes: ['read', 'write'] })
    const principal = await resolveGrantPrincipal(grant)
    // A goal trace whose id happens to equal the transaction's.
    await db.transaction((trx) =>
      AssistantWriteLog.recordTargets(trx, {
        principal,
        tool: 'create_goal',
        action: 'created',
        targetType: 'goal',
        targetIds: [row.id],
      })
    )

    const response = await client.get(`/api/v1/transactions/${row.id}`).actingAs(fixture.owner)

    response.assertStatus(200)
    assert.include(response.body().data, { addedWith: null, changedWith: null })
  })

  test('test_entity_write_output_keeps_only_the_projection_fields', ({ assert }) => {
    const goal = z.object({ id: z.number(), name: z.string() })
    const output = entityWriteOutput(goal, { goalCount: z.number() })
    const before = { id: 4, name: 'Trip', ownerEmail: 'someone@example.test' }
    const after = { id: 4, name: 'Big trip', ownerEmail: 'someone@example.test' }

    const parsed = output.parse({
      changed: [changedEntity(before, after), changedEntity(null, { id: 5, name: 'Car' })],
      skipped: [{ id: 6, reason: 'unchanged', extra: 'dropped' }],
      message: 'Updated 1 goal, created 1.',
      goalCount: 2,
      secret: 'dropped',
    })

    assert.deepEqual(parsed, {
      changed: [
        { id: 4, before: { id: 4, name: 'Trip' }, after: { id: 4, name: 'Big trip' } },
        { id: 5, before: null, after: { id: 5, name: 'Car' } },
      ],
      skipped: [{ id: 6, reason: 'unchanged' }],
      message: 'Updated 1 goal, created 1.',
      goalCount: 2,
    })
    // Without extra fields the shape is the three shared keys.
    assert.deepEqual(Object.keys(entityWriteOutput(goal).shape), ['changed', 'skipped', 'message'])
  })
})
