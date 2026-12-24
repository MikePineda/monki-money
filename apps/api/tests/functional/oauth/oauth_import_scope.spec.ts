import { test } from '@japa/runner'
import type User from '#models/user'
import OauthGrant from '#models/oauth_grant'
import type { ApiClient } from '@japa/api-client'
import TokenService from '#services/oauth/token_service'
import { createHousehold } from '#tests/helpers/household'
import { connect, expectStatus, parkRequest, registerClient } from '#tests/helpers/oauth'

/**
 * The `import` scope: its own switch on the consent screen and in Settings
 * > Connections, independent of `write`, never asked for by a client.
 */

function patchConnection(client: ApiClient, user: User, id: number, body: unknown) {
  return client
    .patch(`/api/v1/oauth/connections/${id}`)
    .json(body as Record<string, unknown>)
    .actingAs(user)
}

async function principalScopes(accessToken: string) {
  const access = await new TokenService().authenticate(accessToken)
  return [...access.principal.scopes]
}

test.group('OAuth import scope: approving', () => {
  test('test_approving_with_import_on_grants_read_and_import_without_write', async ({
    client,
    assert,
  }) => {
    const { owner } = await createHousehold()
    const { grant, tokens } = await connect(client, owner, { import: true })

    assert.deepEqual(grant.scopes, ['read', 'import'])
    assert.equal(tokens.scope, 'read import')
    assert.deepEqual(await principalScopes(tokens.access_token), ['read', 'import'])
  })

  test('test_approving_with_both_switches_keeps_a_stable_scope_order', async ({
    client,
    assert,
  }) => {
    const { owner } = await createHousehold()
    const { grant } = await connect(client, owner, { import: true, write: true })

    assert.deepEqual(grant.scopes, ['read', 'write', 'import'])
    const listed = await client.get('/api/v1/oauth/connections').actingAs(owner)
    assert.deepEqual(listed.body().data[0].scopes, ['read', 'write', 'import'])
  })

  test('test_a_client_asking_for_import_in_scope_still_gets_read_only', async ({
    client,
    assert,
  }) => {
    const { owner } = await createHousehold()
    const { grant, tokens } = await connect(client, owner, { scope: 'read import' })

    assert.deepEqual(grant.scopes, ['read'])
    assert.equal(tokens.scope, 'read')
  })

  test('test_the_import_switch_must_be_a_real_boolean ({$self})')
    .with(['true', 1, 'yes'])
    .run(async ({ client, assert }, value) => {
      const { owner } = await createHousehold()
      const { client_id: clientId } = await registerClient(client)
      const requestId = await parkRequest(client, { clientId })

      const response = await client
        .post(`/api/v1/oauth/requests/${requestId}/approve`)
        .json({ import: value })
        .actingAs(owner)

      response.assertStatus(422)
      assert.lengthOf(await OauthGrant.all(), 0)
    })
})

test.group('OAuth import scope: Settings switch', () => {
  test('test_switching_import_alone_keeps_write_as_it_was', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { grant, tokens } = await connect(client, owner, { write: true })

    const on = await patchConnection(client, owner, grant.id, { import: true })
    on.assertStatus(200)
    assert.deepEqual(on.body().data.scopes, ['read', 'write', 'import'])
    assert.deepEqual(await principalScopes(tokens.access_token), ['read', 'write', 'import'])

    const off = await patchConnection(client, owner, grant.id, { import: false })
    off.assertStatus(200)
    assert.deepEqual(off.body().data.scopes, ['read', 'write'])

    const writeOff = await patchConnection(client, owner, grant.id, { write: false })
    writeOff.assertStatus(200)
    assert.deepEqual(writeOff.body().data.scopes, ['read'])
  })

  test('test_an_old_client_sending_only_write_keeps_import_on', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { grant } = await connect(client, owner, { import: true })

    const response = await patchConnection(client, owner, grant.id, { write: true })

    response.assertStatus(200)
    assert.deepEqual(response.body().data.scopes, ['read', 'write', 'import'])
  })

  test('test_both_switches_in_one_request', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { grant } = await connect(client, owner)

    const response = await patchConnection(client, owner, grant.id, { write: true, import: true })

    response.assertStatus(200)
    assert.deepEqual(response.body().data.scopes, ['read', 'write', 'import'])
  })

  test('test_an_empty_body_is_422_and_changes_nothing', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { grant } = await connect(client, owner, { write: true })

    const response = await patchConnection(client, owner, grant.id, {})

    response.assertStatus(422)
    await grant.refresh()
    assert.deepEqual(grant.scopes, ['read', 'write'])
  })

  test('test_the_settings_import_switch_must_be_a_real_boolean ({$self})')
    .with(['true', 1, null])
    .run(async ({ client, assert }, value) => {
      const { owner } = await createHousehold()
      const { grant } = await connect(client, owner)

      const response = await patchConnection(client, owner, grant.id, { import: value })

      response.assertStatus(422)
      await grant.refresh()
      assert.deepEqual(grant.scopes, ['read'])
    })

  test('test_a_partners_revoked_or_missing_connection_is_404', async ({ client, assert }) => {
    const { owner, member } = await createHousehold({ users: 2 })
    const { grant } = await connect(client, owner)
    const { grant: revoked } = await connect(client, owner)
    await expectStatus(
      client.delete(`/api/v1/oauth/connections/${revoked.id}`).actingAs(owner),
      204
    )

    for (const [user, id] of [
      [member, grant.id],
      [owner, revoked.id],
      [owner, 999_999_999],
    ] as const) {
      const response = await patchConnection(client, user, id, { import: true })
      response.assertStatus(404)
      response.assertBodyContains({ code: 'E_OAUTH_CONNECTION_NOT_FOUND' })
    }
    await grant.refresh()
    assert.deepEqual(grant.scopes, ['read'])
  })
})
