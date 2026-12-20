import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import limiter from '@adonisjs/limiter/services/main'
import OauthClient from '#models/oauth_client'
import db from '@adonisjs/lucid/services/db'
import OauthAuthorizationRequest from '#models/oauth_authorization_request'
import { hashSecret } from '#domain/oauth/secrets'
import { createHousehold } from '#tests/helpers/household'
import {
  authorize,
  CLAUDE_CALLBACK,
  ORIGIN,
  expectStatus,
  parkRequest,
  registerClient,
} from '#tests/helpers/oauth'
import {
  MAX_PENDING_REQUESTS_PER_CLIENT,
  MAX_UNGRANTED_CLIENTS,
} from '#services/oauth/oauth_config'

/** The error parameters of a redirect back to the client. */
function errorRedirect(location: string) {
  const url = new URL(location)
  return {
    base: `${url.origin}${url.pathname}`,
    error: url.searchParams.get('error'),
    state: url.searchParams.get('state'),
    iss: url.searchParams.get('iss'),
    code: url.searchParams.get('code'),
  }
}

test.group('OAuth register (RFC 7591)', () => {
  test('test_a_public_client_registers_without_a_secret', async ({ client, assert }) => {
    const response = await client.post('/api/oauth/register').json({
      client_name: 'Claude',
      redirect_uris: [CLAUDE_CALLBACK, 'http://127.0.0.1/callback'],
    })

    response.assertStatus(201)
    assert.equal(response.header('cache-control'), 'no-store')
    assert.isUndefined(response.header('set-cookie'))
    const body = response.body()
    assert.notProperty(body, 'client_secret')
    assert.include(body, {
      token_endpoint_auth_method: 'none',
      scope: 'read',
      client_name: 'Claude',
    })
    assert.deepEqual(body.redirect_uris, [CLAUDE_CALLBACK, 'http://127.0.0.1/callback'])
    assert.isNumber(body.client_id_issued_at)
    const stored = await OauthClient.findByOrFail('client_id', body.client_id)
    assert.isNull(stored.lastGrantedAt)
  })

  test('test_a_client_asking_for_more_scopes_than_read_is_told_read', async ({ client }) => {
    const response = await client.post('/api/oauth/register').json({
      redirect_uris: [CLAUDE_CALLBACK],
      scope: 'read write admin',
    })

    response.assertStatus(201)
    response.assertBodyContains({ scope: 'read' })
  })

  test('test_registration_refuses_unsafe_redirect_uris ({$self})')
    .with([
      'http://example.com/callback',
      'https://example.com/callback#fragment',
      'https://user:secret@example.com/callback',
      'javascript:alert(1)',
      'not a url',
    ])
    .run(async ({ client }, uri) => {
      const response = await client.post('/api/oauth/register').json({ redirect_uris: [uri] })

      response.assertStatus(400)
      response.assertBodyContains({ error: 'invalid_redirect_uri' })
    })

  test('test_registration_needs_redirect_uris_and_a_public_client', async ({ client }) => {
    const none = await client.post('/api/oauth/register').json({ client_name: 'x' })
    none.assertStatus(400)
    none.assertBodyContains({ error: 'invalid_redirect_uri' })

    const confidential = await client.post('/api/oauth/register').json({
      redirect_uris: [CLAUDE_CALLBACK],
      token_endpoint_auth_method: 'client_secret_basic',
    })
    confidential.assertStatus(400)
    confidential.assertBodyContains({ error: 'invalid_client_metadata' })

    const implicit = await client.post('/api/oauth/register').json({
      redirect_uris: [CLAUDE_CALLBACK],
      grant_types: ['implicit'],
    })
    implicit.assertStatus(400)
    implicit.assertBodyContains({ error: 'invalid_client_metadata' })
  })

  test('test_registering_prunes_clients_nobody_approved_within_a_day', async ({
    client,
    assert,
  }) => {
    const stale = await registerClient(client)
    const granted = await registerClient(client)
    const old = DateTime.now().minus({ hours: 25 }).toJSDate()
    await db.from('oauth_clients').where('client_id', stale.client_id).update({ created_at: old })
    await db
      .from('oauth_clients')
      .where('client_id', granted.client_id)
      .update({ created_at: old, last_granted_at: old })

    await registerClient(client)

    assert.isNull(await OauthClient.findBy('client_id', stale.client_id))
    assert.isNotNull(await OauthClient.findBy('client_id', granted.client_id))
  })
  test('test_registration_refuses_redirect_uris_over_4_kb_in_total', async ({ client }) => {
    // Each URI is valid alone (under 2000 characters); together they are too much.
    const uri = (n: number) => `https://example.com/${n}/${'a'.repeat(1500)}`

    const response = await client
      .post('/api/oauth/register')
      .json({ redirect_uris: [uri(1), uri(2), uri(3)] })

    response.assertStatus(400)
    response.assertBodyContains({ error: 'invalid_redirect_uri' })
    await expectStatus(
      client.post('/api/oauth/register').json({ redirect_uris: [uri(1), uri(2)] }),
      201
    )
  })

  test('test_a_long_client_name_is_stored_cut_to_200_characters', async ({ client, assert }) => {
    const response = await client
      .post('/api/oauth/register')
      .json({ redirect_uris: [CLAUDE_CALLBACK], client_name: 'n'.repeat(5000) })

    response.assertStatus(201)
    const stored = await OauthClient.findByOrFail('client_id', response.body().client_id)
    assert.lengthOf(stored.clientName!, 200)
  })

  test('test_registration_answers_503_when_too_many_clients_await_approval_in_a_day', async ({
    client,
    assert,
  }) => {
    const row = (n: number, extra: Record<string, unknown> = {}) => ({
      client_id: `mm_client_flood_${n}`,
      client_name: null,
      redirect_uris: JSON.stringify([CLAUDE_CALLBACK]),
      last_granted_at: null,
      created_at: new Date(),
      updated_at: new Date(),
      ...extra,
    })
    const day = DateTime.now().minus({ hours: 23 }).toJSDate()
    // Approved clients and clients from before the last 24 hours do not count.
    await db
      .table('oauth_clients')
      .multiInsert([
        ...Array.from({ length: MAX_UNGRANTED_CLIENTS - 1 }, (_, n) => row(n)),
        row(-1, { last_granted_at: day }),
      ])
    await expectStatus(
      client.post('/api/oauth/register').json({ redirect_uris: [CLAUDE_CALLBACK] }),
      201
    )

    const full = await client.post('/api/oauth/register').json({ redirect_uris: [CLAUDE_CALLBACK] })

    full.assertStatus(503)
    full.assertBodyContains({ error: 'temporarily_unavailable' })
    assert.equal(full.header('cache-control'), 'no-store')
    assert.isDefined(full.header('retry-after'))
    const count = await db.from('oauth_clients').count('* as total').first()
    assert.equal(Number(count.total), MAX_UNGRANTED_CLIENTS + 1)
  })
})

test.group('OAuth authorize', (group) => {
  group.each.setup(() => limiter.clear())

  test('test_a_client_keeps_at_most_20_pending_requests_and_the_oldest_is_evicted', async ({
    client,
    assert,
  }) => {
    const { owner } = await createHousehold()
    const { client_id: clientId } = await registerClient(client)
    const ids: string[] = []
    for (let n = 0; n <= MAX_PENDING_REQUESTS_PER_CLIENT; n++) {
      ids.push(await parkRequest(client, { clientId }))
    }

    const stored = await OauthClient.findByOrFail('client_id', clientId)
    const pending = await db
      .from('oauth_authorization_requests')
      .where('oauth_client_id', stored.id)
      .count('* as total')
      .first()
    assert.equal(Number(pending.total), MAX_PENDING_REQUESTS_PER_CLIENT)
    await expectStatus(client.get(`/api/v1/oauth/requests/${ids[0]}`).actingAs(owner), 404)
    await expectStatus(client.get(`/api/v1/oauth/requests/${ids.at(-1)}`).actingAs(owner), 200)
  })

  test('test_authorize_prunes_expired_requests', async ({ client, assert }) => {
    const { client_id: clientId } = await registerClient(client)
    const expired = await parkRequest(client, { clientId })
    await db
      .from('oauth_authorization_requests')
      .where('request_hash', hashSecret(expired))
      .update({ expires_at: DateTime.now().minus({ minutes: 1 }).toJSDate() })

    await parkRequest(client, { clientId })

    assert.isNull(await OauthAuthorizationRequest.findBy('request_hash', hashSecret(expired)))
  })

  test('test_authorize_parks_the_request_and_sends_the_browser_to_the_consent_screen', async ({
    client,
    assert,
  }) => {
    const { client_id: clientId } = await registerClient(client)

    const response = await authorize(client, { clientId, scope: 'read write' })

    response.assertStatus(302)
    assert.isUndefined(response.header('set-cookie'))
    const location = new URL(response.header('location')!)
    assert.equal(`${location.origin}${location.pathname}`, `${ORIGIN}/connect`)
    // Only the request id: none of the authorize parameters is forwarded.
    assert.deepEqual([...location.searchParams.keys()], ['request'])
    const requestId = location.searchParams.get('request')!
    const parked = await OauthAuthorizationRequest.findByOrFail(
      'request_hash',
      hashSecret(requestId)
    )
    assert.deepEqual(parked.scopes, ['read'])
    assert.isNull(parked.userId)
    assert.equal(parked.state, 'state-123')
    // Only the hash is stored.
    const raw = await db.from('oauth_authorization_requests').where('id', parked.id).first()
    assert.notInclude(JSON.stringify(raw), requestId)
    assert.closeTo(parked.expiresAt.diffNow('minutes').minutes, 15, 0.5)
  })

  test('test_an_unknown_or_missing_client_never_redirects', async ({ client, assert }) => {
    for (const clientId of ['mm_client_nope', '']) {
      const response = await authorize(client, { clientId })

      response.assertStatus(400)
      assert.isUndefined(response.header('location'))
      response.assertBodyContains({ code: 'E_OAUTH_INVALID_CLIENT' })
    }
  })

  test('test_an_unregistered_redirect_uri_never_redirects', async ({ client, assert }) => {
    const { client_id: clientId } = await registerClient(client)

    for (const redirectUri of [
      'https://evil.example/callback',
      `${CLAUDE_CALLBACK}/extra`,
      `${CLAUDE_CALLBACK}#fragment`,
      'https://user@claude.ai/api/mcp/auth_callback',
      '',
    ]) {
      const response = await authorize(client, { clientId, redirectUri })

      response.assertStatus(400)
      assert.isUndefined(response.header('location'), redirectUri)
      response.assertBodyContains({ code: 'E_OAUTH_INVALID_REDIRECT_URI' })
    }
  })

  test('test_a_loopback_redirect_uri_matches_on_any_port', async ({ client }) => {
    const { client_id: clientId } = await registerClient(client, {
      redirect_uris: ['http://127.0.0.1/callback'],
    })

    await parkRequest(client, { clientId, redirectUri: 'http://127.0.0.1:49152/callback' })
    const otherPath = await authorize(client, {
      clientId,
      redirectUri: 'http://127.0.0.1:49152/other',
    })
    otherPath.assertStatus(400)
  })

  test('test_other_errors_go_back_to_the_client_with_state_and_iss ({$self})')
    .with([
      { name: 'missing PKCE', params: { challenge: null }, error: 'invalid_request' },
      { name: 'plain PKCE', params: { method: 'plain' }, error: 'invalid_request' },
      { name: 'PKCE without method', params: { method: null }, error: 'invalid_request' },
      {
        name: 'implicit flow',
        params: { responseType: 'token' },
        error: 'unsupported_response_type',
      },
      {
        name: 'another resource',
        params: { resource: 'https://other.example/mcp' },
        error: 'invalid_target',
      },
    ])
    .run(async ({ client, assert }, entry) => {
      const { client_id: clientId } = await registerClient(client)

      const response = await authorize(client, { clientId, ...entry.params })

      response.assertStatus(302)
      const keys = [...new URL(response.header('location')!).searchParams.keys()]
      assert.sameMembers(keys, ['error', 'error_description', 'state', 'iss'])
      assert.deepEqual(errorRedirect(response.header('location')!), {
        base: CLAUDE_CALLBACK,
        error: entry.error,
        state: 'state-123',
        iss: ORIGIN,
        code: null,
      })
      assert.lengthOf(await OauthAuthorizationRequest.all(), 0)
    })

  test('test_an_overlong_state_is_refused_without_being_echoed', async ({ client, assert }) => {
    const { client_id: clientId } = await registerClient(client)

    const response = await authorize(client, { clientId, state: 's'.repeat(1001) })

    response.assertStatus(302)
    assert.deepEqual(errorRedirect(response.header('location')!), {
      base: CLAUDE_CALLBACK,
      error: 'invalid_request',
      state: null,
      iss: ORIGIN,
      code: null,
    })
  })

  test('test_the_resource_may_carry_one_trailing_slash_or_be_left_out', async ({ client }) => {
    const { client_id: clientId } = await registerClient(client)

    await parkRequest(client, { clientId, resource: `${ORIGIN}/mcp/` })
    await parkRequest(client, { clientId, resource: null })
  })
})
