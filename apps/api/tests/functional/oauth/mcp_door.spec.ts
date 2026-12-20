import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import env from '#start/env'
import User from '#models/user'
import db from '@adonisjs/lucid/services/db'
import { hashSecret } from '#domain/oauth/secrets'
import { FACTORY_PASSWORD } from '#database/factories/user_factory'
import { createHousehold } from '#tests/helpers/household'
import { issuePasswordResetToken } from '#services/auth/auth_tokens'
import { MCP_CALLS_PER_MINUTE_PER_GRANT } from '#mcp/http/door'
import limiter from '@adonisjs/limiter/services/main'
import {
  connect,
  mcpPost,
  ORIGIN,
  parkRequest,
  registerClient,
  RESOURCE_METADATA,
  rpc,
  rpcResult,
  tokenRequest,
  expectStatus,
} from '#tests/helpers/oauth'
import type { ApiResponse } from '@japa/api-client'

function assertChallenge(response: ApiResponse, assert: any, invalidToken = true) {
  response.assertStatus(401)
  const challenge = response.header('www-authenticate')
  assert.match(challenge, /^Bearer /)
  assert.include(challenge, `resource_metadata="${RESOURCE_METADATA}"`)
  if (invalidToken) assert.include(challenge, 'error="invalid_token"')
  assert.isUndefined(response.header('set-cookie'))
}

test.group('MCP door: Bearer tokens only', () => {
  test('test_no_token_answers_the_rfc_9728_challenge', async ({ client, assert }) => {
    const response = await mcpPost(client, rpc.initialize())

    assertChallenge(response, assert, false)
    assert.equal(response.header('cache-control'), 'no-store')
  })

  test('test_an_unknown_expired_or_refresh_token_answers_invalid_token', async ({
    client,
    assert,
  }) => {
    const { owner } = await createHousehold()
    const { tokens } = await connect(client, owner)

    assertChallenge(await mcpPost(client, rpc.initialize(), 'mm_at_unknown'), assert)
    assertChallenge(await mcpPost(client, rpc.initialize(), tokens.refresh_token), assert)
    assertChallenge(await mcpPost(client, rpc.initialize(), 'not-even-ours'), assert)

    await db
      .from('oauth_tokens')
      .where('token_hash', hashSecret(tokens.access_token))
      .update({ expires_at: DateTime.now().minus({ seconds: 1 }).toJSDate() })
    assertChallenge(await mcpPost(client, rpc.initialize(), tokens.access_token), assert)
  })

  test('test_the_session_cookie_opens_nothing_on_mcp', async ({ client, assert }) => {
    const { owner } = await createHousehold()

    const response = await client
      .post('/mcp')
      .header('accept', 'application/json, text/event-stream')
      .json(rpc.initialize())
      .actingAs(owner)

    assertChallenge(response, assert, false)
  })

  test('test_a_bearer_token_opens_nothing_under_api_v1', async ({ client }) => {
    const { owner } = await createHousehold()
    const { tokens } = await connect(client, owner)

    for (const path of ['/api/v1/auth/me', '/api/v1/accounts', '/api/v1/oauth/connections']) {
      const response = await client
        .get(path)
        .header('authorization', `Bearer ${tokens.access_token}`)
      response.assertStatus(401)
    }
  })

  test('test_a_foreign_origin_is_refused', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { tokens } = await connect(client, owner)

    const foreign = await mcpPost(client, rpc.initialize(), tokens.access_token).header(
      'origin',
      'https://evil.example'
    )
    foreign.assertStatus(403)
    foreign.assertBodyContains({ code: 'E_FORBIDDEN_ORIGIN' })

    const own = await mcpPost(client, rpc.initialize(), tokens.access_token).header(
      'origin',
      ORIGIN
    )
    own.assertStatus(200)
    assert.isUndefined(own.header('set-cookie'))
  })

  test('test_get_and_delete_are_answered_405_by_the_stateless_server', async ({ client }) => {
    const { owner } = await createHousehold()
    const { tokens } = await connect(client, owner)

    for (const method of ['get', 'delete'] as const) {
      const unauthenticated = await client[method]('/mcp')
      unauthenticated.assertStatus(401)
      const response = await client[method]('/mcp')
        .header('accept', 'text/event-stream')
        .header('authorization', `Bearer ${tokens.access_token}`)
      response.assertStatus(405)
    }
  })

  test('test_mcp_and_the_token_endpoint_never_set_a_cookie', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { tokens, clientId } = await connect(client, owner)

    const responses = [
      await mcpPost(client, rpc.initialize(), tokens.access_token),
      await tokenRequest(client, {
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: clientId,
      }),
      await tokenRequest(client, { grant_type: 'refresh_token', refresh_token: 'mm_rt_nope' }),
      await client.post('/api/oauth/revoke').form({ token: 'x' }),
      await client.get('/.well-known/oauth-authorization-server'),
      await client.get(`/api/oauth/authorize?client_id=${clientId}`).redirects(0),
    ]
    for (const response of responses) {
      assert.isUndefined(response.header('set-cookie'), String(responses.indexOf(response)))
    }
  })

  test('test_the_door_rate_limits_each_grant', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { tokens, grant } = await connect(client, owner)
    await limiter
      .use({ requests: MCP_CALLS_PER_MINUTE_PER_GRANT, duration: '1 minute' })
      .set(`mcp_grant_${grant.id}`, MCP_CALLS_PER_MINUTE_PER_GRANT, '1 minute')

    const response = await mcpPost(client, rpc.toolsList(), tokens.access_token)

    response.assertStatus(429)
    assert.isDefined(response.header('retry-after'))
  })
})

test.group('MCP door: the person is resolved again on every call', () => {
  test('test_an_unverified_user_is_refused_without_losing_the_grant', async ({
    client,
    assert,
  }) => {
    const { owner } = await createHousehold()
    const { tokens, grant } = await connect(client, owner)
    owner.emailVerifiedAt = null
    await owner.save()

    assertChallenge(await mcpPost(client, rpc.toolsList(), tokens.access_token), assert)
    await grant.refresh()
    assert.isNull(grant.revokedAt)
  })

  test('test_a_member_who_left_the_household_loses_the_grant', async ({ client, assert }) => {
    const { member } = await createHousehold({ users: 2 })
    const { tokens, grant } = await connect(client, member)

    const left = await client.post('/api/v1/household/leave').actingAs(member)
    left.assertStatus(204)

    assertChallenge(await mcpPost(client, rpc.toolsList(), tokens.access_token), assert)
    await grant.refresh()
    assert.isNotNull(grant.revokedAt)
  })

  test('test_a_household_pending_deletion_is_closed_until_restored', async ({ client, assert }) => {
    const { owner, household } = await createHousehold()
    const { tokens, grant } = await connect(client, owner)
    household.status = 'pending_deletion'
    household.deletionScheduledAt = DateTime.now().plus({ days: 30 })
    await household.save()

    assertChallenge(await mcpPost(client, rpc.toolsList(), tokens.access_token), assert)
    const refresh = await tokenRequest(client, {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
    })
    refresh.assertStatus(400)

    household.status = 'active'
    household.deletionScheduledAt = null
    await household.save()
    await expectStatus(mcpPost(client, rpc.toolsList(), tokens.access_token), 200)
    await grant.refresh()
    assert.isNull(grant.revokedAt)
  })

  test('test_a_suspended_household_is_closed', async ({ client, assert }) => {
    const { owner, household } = await createHousehold()
    const { tokens } = await connect(client, owner)
    household.status = 'suspended'
    await household.save()

    assertChallenge(await mcpPost(client, rpc.toolsList(), tokens.access_token), assert)
  })

  test('test_session_version_bumps_end_the_grant ({$self})')
    .with(['logout everywhere', 'password change', 'password reset'])
    .run(async ({ client, assert }, how) => {
      const { owner } = await createHousehold()
      const { tokens, grant } = await connect(client, owner)

      if (how === 'logout everywhere') {
        await expectStatus(client.post('/api/v1/auth/logout-all').actingAs(owner), 204)
      } else if (how === 'password change') {
        const response = await client
          .patch('/api/v1/me')
          .json({ password: 'brand-new-password', currentPassword: FACTORY_PASSWORD })
          .actingAs(owner)
        response.assertStatus(200)
      } else {
        const response = await client
          .post('/api/v1/auth/password/reset')
          .json({ token: issuePasswordResetToken(owner), password: 'brand-new-password' })
          .withCsrfToken()
        response.assertStatus(200)
      }

      assertChallenge(await mcpPost(client, rpc.toolsList(), tokens.access_token), assert)
      await grant.refresh()
      assert.isNotNull(grant.revokedAt)
      const refresh = await tokenRequest(client, {
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
      })
      refresh.assertStatus(400)
    })

  test('test_a_session_version_bump_also_fails_the_refresh', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { tokens, grant } = await connect(client, owner)
    await User.query().where('id', owner.id).increment('session_version', 1)

    const refresh = await tokenRequest(client, {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
    })

    refresh.assertStatus(400)
    refresh.assertBodyContains({ error: 'invalid_grant' })
    await grant.refresh()
    assert.isNotNull(grant.revokedAt)
  })

  test('test_deleting_the_account_removes_its_grants_and_tokens', async ({ client, assert }) => {
    const { owner, member } = await createHousehold({ users: 2 })
    const { tokens, grant } = await connect(client, member)
    await connect(client, owner)

    await db.from('users').where('id', member.id).delete()

    assert.lengthOf(await db.from('oauth_grants').where('id', grant.id), 0)
    assert.lengthOf(await db.from('oauth_tokens').where('oauth_grant_id', grant.id), 0)
    assert.lengthOf(await db.from('oauth_grants').where('user_id', owner.id), 1)
    assertChallenge(await mcpPost(client, rpc.toolsList(), tokens.access_token), assert)
  })

  test('test_deleting_the_household_removes_its_grants_and_tokens', async ({ client, assert }) => {
    const { owner, household } = await createHousehold()
    const { tokens } = await connect(client, owner)
    const other = await createHousehold()
    await connect(client, other.owner)

    await db.from('households').where('id', household.id).delete()

    assert.lengthOf(await db.from('oauth_grants').where('household_id', household.id), 0)
    assert.lengthOf(await db.from('oauth_grants').where('household_id', other.household.id), 1)
    assertChallenge(await mcpPost(client, rpc.toolsList(), tokens.access_token), assert)
  })

  test('test_mcp_answers_with_the_principal_of_the_token', async ({ client, assert }) => {
    const { owner, household } = await createHousehold()
    household.currencyCode = 'NZD'
    await household.save()
    const { tokens, grant } = await connect(client, owner)

    const response = await mcpPost(client, rpc.callTool('get_overview'), tokens.access_token)

    response.assertStatus(200)
    assert.include(JSON.stringify(rpcResult(response.text()).result), 'NZD')
    await grant.refresh()
    assert.isNotNull(grant.lastUsedAt)
  })
})

test.group('MCP kill switch', (group) => {
  group.each.teardown(() => {
    env.set('MCP_ENABLED', true)
  })

  test('test_with_mcp_disabled_everything_mcp_answers_404', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { tokens, clientId, grant } = await connect(client, owner)
    const requestId = await parkRequest(client, { clientId })

    env.set('MCP_ENABLED', false)

    const responses = [
      await mcpPost(client, rpc.initialize(), tokens.access_token),
      await client.get('/mcp'),
      await client.get('/.well-known/oauth-protected-resource/mcp'),
      await client.get('/.well-known/oauth-protected-resource'),
      await client.get('/.well-known/oauth-authorization-server'),
      await client.get(`/api/oauth/authorize?client_id=${clientId}`).redirects(0),
      await client.post('/api/oauth/register').json({ redirect_uris: ['https://claude.ai/cb'] }),
      await tokenRequest(client, {
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
      }),
      await client.post('/api/oauth/revoke').form({ token: tokens.access_token }),
      await client.get(`/api/v1/oauth/requests/${requestId}`).actingAs(owner),
      await client.post(`/api/v1/oauth/requests/${requestId}/approve`).actingAs(owner),
      await client.post(`/api/v1/oauth/requests/${requestId}/deny`).actingAs(owner),
      await client.get('/api/v1/oauth/connections').actingAs(owner),
      await client.delete(`/api/v1/oauth/connections/${grant.id}`).actingAs(owner),
    ]
    for (const response of responses) {
      assert.equal(response.status(), 404, String(responses.indexOf(response)))
    }
    await grant.refresh()
    assert.isNull(grant.revokedAt, 'nothing was revoked while the switch was off')

    const config = await client.get('/api/v1/config')
    config.assertBodyContains({ data: { mcpEnabled: false } })

    env.set('MCP_ENABLED', true)
    await expectStatus(mcpPost(client, rpc.initialize(), tokens.access_token), 200)
    const back = await client.get('/api/v1/config')
    back.assertBodyContains({ data: { mcpEnabled: true } })
  })

  test('test_registration_still_answers_with_the_switch_on', async ({ client }) => {
    await registerClient(client)
  })
})
