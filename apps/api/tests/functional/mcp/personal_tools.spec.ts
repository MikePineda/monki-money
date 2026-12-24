import { test } from '@japa/runner'
import User from '#models/user'
import limiter from '@adonisjs/limiter/services/main'
import { keysDeep } from '#tests/helpers/mcp'
import { createHousehold } from '#tests/helpers/household'
import { WRITE_NOT_ALLOWED_MESSAGE } from '#mcp/tool_errors'
import { FACTORY_PASSWORD } from '#database/factories/user_factory'
import { assistantWritesOf, connectWriter } from '#tests/helpers/mcp_write'

/**
 * `update_profile` and `update_notification_settings`: the caller's own
 * `PATCH /me` (name, language, theme only: never a password or an email)
 * and `PATCH /me/notifications`, with the same stored result as the web.
 */

async function storedProfile(id: number) {
  const user = await User.findOrFail(id)
  return {
    fullName: user.fullName,
    locale: user.locale,
    theme: user.theme,
    email: user.email,
    sessionVersion: user.sessionVersion,
  }
}

async function storedSettings(client: any, user: User) {
  const response = await client.get('/api/v1/me/notifications').actingAs(user)
  response.assertStatus(200)
  return response.body().data
}

test.group('MCP: update_profile', (group) => {
  group.each.setup(() => limiter.clear())

  test('test_update_profile_stores_the_same_change_as_patch_me', async ({ client, assert }) => {
    const home = await createHousehold({ users: 2 })
    const change = { fullName: 'Robin Example', locale: 'es', theme: 'dark' }
    const web = await client.patch('/api/v1/me').json(change).actingAs(home.owner)
    web.assertStatus(200)
    const { mcp, grant } = await connectWriter(home, home.member)

    const data = await mcp.data('update_profile', change)

    const webStored = await storedProfile(home.owner.id)
    const toolStored = await storedProfile(home.member.id)
    assert.deepEqual({ ...toolStored, email: null }, { ...webStored, email: null })
    assert.deepEqual(data.changed[0].after, {
      id: home.member.id,
      fullName: 'Robin Example',
      locale: 'es',
      theme: 'dark',
    })
    assert.equal(data.changed[0].before.id, home.member.id)
    assert.isFalse(keysDeep(data).has('email'))
    assert.deepEqual(await assistantWritesOf(home, 'user'), [
      {
        target_type: 'user',
        target_id: home.member.id,
        transaction_id: null,
        tool: 'update_profile',
        action: 'updated',
        oauth_grant_id: grant.id,
      },
    ])
    await mcp.close()
  })

  test('test_update_profile_never_changes_a_password_or_an_email', async ({ assert }) => {
    const home = await createHousehold()
    const before = await storedProfile(home.owner.id)
    const { mcp } = await connectWriter(home)

    await mcp.call('update_profile', {
      fullName: 'Robin Example',
      password: 'a-brand-new-password-1',
      currentPassword: FACTORY_PASSWORD,
      email: 'someone@example.test',
    })

    const after = await storedProfile(home.owner.id)
    assert.equal(after.email, before.email)
    assert.equal(after.sessionVersion, before.sessionVersion)
    const user = await User.findOrFail(home.owner.id)
    assert.isTrue(await user.verifyPassword(FACTORY_PASSWORD))
    await mcp.close()
  })

  test('test_update_profile_changes_only_the_callers_own_profile', async ({ assert }) => {
    const home = await createHousehold({ users: 2 })
    const partner = await storedProfile(home.member.id)
    const { mcp } = await connectWriter(home)

    await mcp.data('update_profile', { theme: 'dark' })

    assert.deepEqual(await storedProfile(home.member.id), partner)
    const own = await storedProfile(home.owner.id)
    assert.equal(own.theme, 'dark')
    await mcp.close()
  })

  test('test_update_profile_without_write_scope_is_refused', async ({ assert }) => {
    const home = await createHousehold()
    const before = await storedProfile(home.owner.id)
    const { mcp } = await connectWriter(home, home.owner, ['read'])

    const answer = await mcp.call('update_profile', { theme: 'dark' })

    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.deepEqual(await storedProfile(home.owner.id), before)
    await mcp.close()
  })

  test('test_update_profile_with_the_same_values_is_skipped_unchanged', async ({ assert }) => {
    const home = await createHousehold()
    const { mcp } = await connectWriter(home)

    const data = await mcp.data('update_profile', { locale: home.owner.locale })

    assert.deepEqual(data.changed, [])
    assert.deepEqual(data.skipped, [{ id: home.owner.id, reason: 'unchanged' }])
    assert.lengthOf(await assistantWritesOf(home), 0)
    await mcp.close()
  })
})

test.group('MCP: update_notification_settings', (group) => {
  group.each.setup(() => limiter.clear())

  test('test_update_notification_settings_stores_the_same_as_patch_me_notifications', async ({
    client,
    assert,
  }) => {
    const home = await createHousehold({ users: 2 })
    const change = {
      dailyReminder: true,
      reminderTime: '20:30',
      reminderWeekdays: [5, 1, 3],
      goalReached: false,
    }
    const web = await client.patch('/api/v1/me/notifications').json(change).actingAs(home.owner)
    web.assertStatus(200)
    const { mcp, grant } = await connectWriter(home, home.member)

    const data = await mcp.data('update_notification_settings', change)

    const expected = await storedSettings(client, home.owner)
    assert.deepEqual(await storedSettings(client, home.member), expected)
    assert.deepEqual(data.changed[0].after, { id: home.member.id, ...expected })
    assert.equal(data.changed[0].before.dailyReminder, false)
    assert.deepEqual(await assistantWritesOf(home, 'notification_settings'), [
      {
        target_type: 'notification_settings',
        target_id: home.member.id,
        transaction_id: null,
        tool: 'update_notification_settings',
        action: 'updated',
        oauth_grant_id: grant.id,
      },
    ])
    await mcp.close()
  })

  test('test_update_notification_settings_refuses_what_the_endpoint_refuses', async ({
    client,
    assert,
  }) => {
    const home = await createHousehold()
    const before = await storedSettings(client, home.owner)
    const { mcp } = await connectWriter(home)

    const answer = await mcp.call('update_notification_settings', { reminderTime: '23:45' })

    assert.isTrue(answer.isError)
    assert.include(answer.text, 'Invalid input')
    assert.include(answer.text, '00:00 to 23:30')
    assert.deepEqual(await storedSettings(client, home.owner), before)
    await mcp.close()
  })

  test('test_update_notification_settings_changes_only_the_callers_own', async ({
    client,
    assert,
  }) => {
    const home = await createHousehold({ users: 2 })
    const partner = await storedSettings(client, home.member)
    const { mcp } = await connectWriter(home)

    await mcp.data('update_notification_settings', { summaryReady: false })

    assert.deepEqual(await storedSettings(client, home.member), partner)
    const own = await storedSettings(client, home.owner)
    assert.isFalse(own.summaryReady)
    await mcp.close()
  })

  test('test_update_notification_settings_without_write_scope_is_refused', async ({
    client,
    assert,
  }) => {
    const home = await createHousehold()
    const before = await storedSettings(client, home.owner)
    const { mcp } = await connectWriter(home, home.owner, ['read'])

    const answer = await mcp.call('update_notification_settings', { dailyReminder: true })

    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.deepEqual(await storedSettings(client, home.owner), before)
    await mcp.close()
  })

  test('test_update_notification_settings_with_the_same_values_is_skipped_unchanged', async ({
    client,
    assert,
  }) => {
    const home = await createHousehold()
    const current = await storedSettings(client, home.owner)
    const { mcp } = await connectWriter(home)

    const data = await mcp.data('update_notification_settings', {
      summaryReady: current.summaryReady,
    })

    assert.deepEqual(data.changed, [])
    assert.deepEqual(data.skipped, [{ id: home.owner.id, reason: 'unchanged' }])
    assert.lengthOf(await assistantWritesOf(home), 0)
    await mcp.close()
  })
})
