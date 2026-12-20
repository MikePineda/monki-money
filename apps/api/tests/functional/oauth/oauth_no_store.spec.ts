import { test } from '@japa/runner'
import type { ApiResponse } from '@japa/api-client'
import { createHousehold } from '#tests/helpers/household'
import { connect, parkRequest, registerClient, tokenRequest } from '#tests/helpers/oauth'

/** Nobody (browser, proxy, CDN) may keep a response that can carry a code or a token. */
function assertNoStore(response: ApiResponse, label: string, assert: any) {
  assert.equal(response.header('cache-control'), 'no-store', label)
  assert.equal(response.header('pragma'), 'no-cache', label)
}

test.group('OAuth responses are never stored', () => {
  test('test_every_approve_and_deny_response_is_no_store_errors_included', async ({
    client,
    assert,
  }) => {
    const { owner } = await createHousehold()
    const { client_id: clientId } = await registerClient(client)
    const approveUrl = (id: string) => `/api/v1/oauth/requests/${encodeURIComponent(id)}/approve`
    const denyUrl = (id: string) => `/api/v1/oauth/requests/${encodeURIComponent(id)}/deny`

    const toApprove = await parkRequest(client, { clientId })
    const approved = await client.post(approveUrl(toApprove)).actingAs(owner)
    approved.assertStatus(200)
    assertNoStore(approved, 'approve 200', assert)

    const toDeny = await parkRequest(client, { clientId })
    const denied = await client.post(denyUrl(toDeny)).actingAs(owner)
    denied.assertStatus(200)
    assertNoStore(denied, 'deny 200', assert)

    const approveMiss = await client.post(approveUrl('mm_rq_missing')).actingAs(owner)
    approveMiss.assertStatus(404)
    assertNoStore(approveMiss, 'approve 404', assert)

    const denyMiss = await client.post(denyUrl('mm_rq_missing')).actingAs(owner)
    denyMiss.assertStatus(404)
    assertNoStore(denyMiss, 'deny 404', assert)

    // Refused before the controller (no session, no CSRF token).
    const guest = await client.post(denyUrl(toApprove))
    assert.oneOf(guest.status(), [401, 403])
    assertNoStore(guest, 'deny as a guest', assert)
  })

  test('test_every_register_token_and_revoke_response_is_no_store_errors_included', async ({
    client,
    assert,
  }) => {
    const { owner } = await createHousehold()

    const registered = await client
      .post('/api/oauth/register')
      .json({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] })
    registered.assertStatus(201)
    assertNoStore(registered, 'register 201', assert)

    const refused = await client.post('/api/oauth/register').json({ redirect_uris: [] })
    refused.assertStatus(400)
    assertNoStore(refused, 'register 400', assert)

    const malformed = await client
      .post('/api/oauth/register')
      .type('application/json')
      .unsafeJson('{not json')
    assert.isAtLeast(malformed.status(), 400)
    assertNoStore(malformed, 'register malformed body', assert)

    const { tokens, clientId } = await connect(client, owner)
    const refreshed = await tokenRequest(client, {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: clientId,
    })
    refreshed.assertStatus(200)
    assertNoStore(refreshed, 'token 200', assert)

    const badGrant = await tokenRequest(client, { grant_type: 'password' })
    badGrant.assertStatus(400)
    assertNoStore(badGrant, 'token 400', assert)

    const revoked = await client.post('/api/oauth/revoke').form({ token: 'mm_rt_unknown' })
    revoked.assertStatus(200)
    assertNoStore(revoked, 'revoke 200', assert)
  })
})
