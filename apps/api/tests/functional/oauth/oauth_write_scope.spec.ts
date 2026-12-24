import { test } from '@japa/runner'
import OauthGrant from '#models/oauth_grant'
import { MCP_SCOPES } from '#mcp/principal'
import TokenService from '#services/oauth/token_service'
import { createHousehold } from '#tests/helpers/household'
import OauthAuthorizationRequest from '#models/oauth_authorization_request'
import { hashSecret } from '#domain/oauth/secrets'
import {
  connect,
  expectStatus,
  mcpPost,
  parkRequest,
  registerClient,
  rpc,
  tokenRequest,
} from '#tests/helpers/oauth'
import type { ApiClient } from '@japa/api-client'
import type User from '#models/user'

/** PATCH /oauth/connections/:id as `user`. */
function patchConnection(client: ApiClient, user: User, id: number, body: unknown) {
  return client
    .patch(`/api/v1/oauth/connections/${id}`)
    .json(body as Record<string, unknown>)
    .actingAs(user)
}

/** The scopes /mcp would act with for `accessToken`, resolved now. */
async function principalScopes(accessToken: string) {
  const access = await new TokenService().authenticate(accessToken)
  return [...access.principal.scopes]
}

test.group('OAuth write scope: approving', () => {
  test('test_approving_without_the_switch_grants_read_only', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { grant, tokens } = await connect(client, owner)

    assert.deepEqual(grant.scopes, ['read'])
    assert.equal(tokens.scope, 'read')
    assert.deepEqual(await principalScopes(tokens.access_token), ['read'])
  })

  test('test_approving_with_write_off_grants_read_only', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { grant, tokens } = await connect(client, owner, { write: false })

    assert.deepEqual(grant.scopes, ['read'])
    assert.equal(tokens.scope, 'read')
  })

  test('test_approving_with_write_on_grants_read_and_write', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { grant, tokens } = await connect(client, owner, { write: true })

    assert.deepEqual(grant.scopes, ['read', 'write'])
    assert.equal(tokens.scope, 'read write')
    assert.deepEqual(await principalScopes(tokens.access_token), ['read', 'write'])
  })

  test('test_a_client_asking_for_write_in_scope_still_gets_read_only', async ({
    client,
    assert,
  }) => {
    const { owner } = await createHousehold()
    const { grant, tokens } = await connect(client, owner, { scope: 'read write' })

    assert.deepEqual(grant.scopes, ['read'])
    assert.equal(tokens.scope, 'read')
    assert.deepEqual(await principalScopes(tokens.access_token), ['read'])
  })

  test('test_the_switch_must_be_a_real_boolean ({$self})')
    .with(['true', 1, 'yes'])
    .run(async ({ client, assert }, write) => {
      const { owner } = await createHousehold()
      const { client_id: clientId } = await registerClient(client)
      const requestId = await parkRequest(client, { clientId })

      const response = await client
        .post(`/api/v1/oauth/requests/${requestId}/approve`)
        .json({ write })
        .actingAs(owner)

      response.assertStatus(422)
      assert.lengthOf(await OauthGrant.all(), 0)
      // Nothing decided: the person can still approve properly.
      const request = await OauthAuthorizationRequest.findByOrFail(
        'request_hash',
        hashSecret(requestId)
      )
      assert.isNull(request.decidedAt)
    })
})

test.group('OAuth write scope: Settings switch', () => {
  test('test_switching_write_on_and_off_answers_the_connection_row', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { grant } = await connect(client, owner)

    const on = await patchConnection(client, owner, grant.id, { write: true })
    on.assertStatus(200)
    assert.deepInclude(on.body().data, {
      id: grant.id,
      displayName: 'Claude',
      trust: 'known',
      host: 'claude.ai',
      scopes: ['read', 'write'],
    })
    assert.isString(on.body().data.createdAt)
    assert.property(on.body().data, 'lastUsedAt')
    await grant.refresh()
    assert.deepEqual(grant.scopes, ['read', 'write'])

    const off = await patchConnection(client, owner, grant.id, { write: false })
    off.assertStatus(200)
    assert.deepEqual(off.body().data.scopes, ['read'])
    await grant.refresh()
    assert.deepEqual(grant.scopes, ['read'])

    const listed = await client.get('/api/v1/oauth/connections').actingAs(owner)
    assert.deepEqual(listed.body().data[0].scopes, ['read'])
  })

  test('test_the_switch_takes_effect_on_the_very_next_mcp_call', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { grant, tokens } = await connect(client, owner)
    assert.deepEqual(await principalScopes(tokens.access_token), ['read'])

    await expectStatus(patchConnection(client, owner, grant.id, { write: true }), 200)
    // Same access token, no refresh: the principal reads the grant as it is now.
    assert.deepEqual(await principalScopes(tokens.access_token), ['read', 'write'])

    await expectStatus(patchConnection(client, owner, grant.id, { write: false }), 200)
    assert.deepEqual(await principalScopes(tokens.access_token), ['read'])
    await expectStatus(mcpPost(client, rpc.toolsList(), tokens.access_token), 200)
  })

  test('test_the_token_endpoint_answers_the_grants_current_scopes', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { grant, tokens } = await connect(client, owner)
    await expectStatus(patchConnection(client, owner, grant.id, { write: true }), 200)

    const refreshed = await tokenRequest(client, {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
    })

    refreshed.assertStatus(200)
    assert.equal(refreshed.body().scope, 'read write')

    await expectStatus(patchConnection(client, owner, grant.id, { write: false }), 200)
    const again = await tokenRequest(client, {
      grant_type: 'refresh_token',
      refresh_token: refreshed.body().refresh_token,
      scope: 'read write',
    })
    again.assertStatus(200)
    assert.equal(again.body().scope, 'read')
  })

  test('test_a_grant_holding_an_unknown_scope_never_passes_it_on', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { grant, tokens } = await connect(client, owner, { write: true })
    grant.scopes = ['read', 'write', 'admin']
    await grant.save()

    assert.deepEqual(await principalScopes(tokens.access_token), ['read', 'write'])
  })

  test('test_a_partners_connection_is_404', async ({ client, assert }) => {
    const { owner, member } = await createHousehold({ users: 2 })
    const { grant } = await connect(client, owner)

    const response = await patchConnection(client, member, grant.id, { write: true })

    response.assertStatus(404)
    response.assertBodyContains({ code: 'E_OAUTH_CONNECTION_NOT_FOUND' })
    await grant.refresh()
    assert.deepEqual(grant.scopes, ['read'])
  })

  test('test_another_households_connection_is_404', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const other = await createHousehold()
    const { grant } = await connect(client, other.owner)

    const response = await patchConnection(client, owner, grant.id, { write: true })

    response.assertStatus(404)
    response.assertBodyContains({ code: 'E_OAUTH_CONNECTION_NOT_FOUND' })
    await grant.refresh()
    assert.deepEqual(grant.scopes, ['read'])
  })

  test('test_a_revoked_or_missing_connection_is_404', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { grant } = await connect(client, owner)
    await expectStatus(client.delete(`/api/v1/oauth/connections/${grant.id}`).actingAs(owner), 204)

    const revoked = await patchConnection(client, owner, grant.id, { write: true })
    const missing = await patchConnection(client, owner, 999_999_999, { write: true })

    revoked.assertStatus(404)
    revoked.assertBodyContains({ code: 'E_OAUTH_CONNECTION_NOT_FOUND' })
    missing.assertStatus(404)
    missing.assertBodyContains({ code: 'E_OAUTH_CONNECTION_NOT_FOUND' })
    await grant.refresh()
    assert.deepEqual(grant.scopes, ['read'])
  })

  test('test_the_settings_switch_must_be_a_real_boolean ({$self})')
    .with([undefined, 'true', 1, null])
    .run(async ({ client, assert }, write) => {
      const { owner } = await createHousehold()
      const { grant } = await connect(client, owner)

      const response = await patchConnection(client, owner, grant.id, { write })

      response.assertStatus(422)
      await grant.refresh()
      assert.deepEqual(grant.scopes, ['read'])
    })
})

test.group('OAuth write scope: discovery', () => {
  test('test_discovery_advertises_read_only_although_write_and_import_exist', async ({
    client,
    assert,
  }) => {
    assert.deepEqual([...MCP_SCOPES], ['read', 'write', 'import'])
    for (const path of [
      '/.well-known/oauth-authorization-server',
      '/.well-known/oauth-protected-resource/mcp',
      '/.well-known/oauth-protected-resource',
    ]) {
      const response = await client.get(path)
      response.assertStatus(200)
      assert.deepEqual(response.body().scopes_supported, ['read'], path)
    }
  })

  test('test_registration_still_answers_read', async ({ client, assert }) => {
    const registered = await registerClient(client, { scope: 'read write' })
    assert.equal((registered as unknown as { scope: string }).scope, 'read')
  })
})
