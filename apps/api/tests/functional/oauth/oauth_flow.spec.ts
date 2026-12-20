import { test } from '@japa/runner'
import OauthGrant from '#models/oauth_grant'
import { createHousehold } from '#tests/helpers/household'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import {
  approve,
  CLAUDE_CALLBACK,
  connect,
  mcpPost,
  ORIGIN,
  parkRequest,
  pkcePair,
  registerClient,
  RESOURCE,
  RESOURCE_METADATA,
  SERVER_MCP_URL,
  rpc,
  rpcResult,
  tokenRequest,
  expectStatus,
} from '#tests/helpers/oauth'

test.group('MCP connector: discovery', () => {
  test('test_protected_resource_metadata_points_at_this_authorization_server', async ({
    client,
    assert,
  }) => {
    for (const path of [
      '/.well-known/oauth-protected-resource/mcp',
      '/.well-known/oauth-protected-resource',
    ]) {
      const response = await client.get(path)

      response.assertStatus(200)
      assert.include(response.header('content-type'), 'application/json')
      response.assertBodyContains({
        resource: RESOURCE,
        authorization_servers: [ORIGIN],
        scopes_supported: ['read'],
        bearer_methods_supported: ['header'],
      })
      assert.isUndefined(response.header('set-cookie'), path)
    }
  })

  test('test_authorization_server_metadata_follows_rfc_8414', async ({ client, assert }) => {
    const response = await client.get('/.well-known/oauth-authorization-server')

    response.assertStatus(200)
    assert.deepInclude(response.body(), {
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/api/oauth/authorize`,
      token_endpoint: `${ORIGIN}/api/oauth/token`,
      registration_endpoint: `${ORIGIN}/api/oauth/register`,
      revocation_endpoint: `${ORIGIN}/api/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['read'],
      authorization_response_iss_parameter_supported: true,
    })
    assert.isUndefined(response.header('set-cookie'))
    assert.equal(response.header('cache-control'), 'no-store')
  })

  test('test_an_unknown_well_known_path_is_not_the_oauth_json', async ({ client }) => {
    const response = await client.get('/.well-known/openid-configuration')
    response.assertStatus(404)
  })
})

test.group('MCP connector: the whole OAuth dance', () => {
  test('test_register_authorize_consent_token_mcp_refresh_revoke', async ({ client, assert }) => {
    const { owner, household } = await createHousehold()

    // 1. Dynamic client registration.
    const registered = await registerClient(client)
    assert.match(registered.client_id, /^mm_client_/)

    // 2. Authorize parks the request and sends the browser to the consent screen.
    const { verifier, challenge } = pkcePair()
    const requestId = await parkRequest(client, {
      clientId: registered.client_id,
      challenge,
      state: 'xyz-state',
    })
    assert.match(requestId, /^mm_rq_/)

    // 3. The consent screen reads it.
    const pending = await client.get(`/api/v1/oauth/requests/${requestId}`).actingAs(owner)
    pending.assertStatus(200)
    pending.assertBodyContains({
      data: { displayName: 'Claude', trust: 'known', redirectHost: 'claude.ai', scopes: ['read'] },
    })

    // 4. Approve: code, state and iss go back to the client.
    const redirect = await approve(client, owner, requestId)
    assert.equal(`${redirect.origin}${redirect.pathname}`, CLAUDE_CALLBACK)
    assert.equal(redirect.searchParams.get('state'), 'xyz-state')
    assert.equal(redirect.searchParams.get('iss'), ORIGIN)
    const code = redirect.searchParams.get('code')!
    assert.match(code, /^mm_ac_/)

    // 5. Exchange the code (PKCE).
    const exchanged = await tokenRequest(client, {
      grant_type: 'authorization_code',
      code,
      client_id: registered.client_id,
      redirect_uri: CLAUDE_CALLBACK,
      code_verifier: verifier,
      resource: RESOURCE,
    })
    exchanged.assertStatus(200)
    assert.equal(exchanged.header('cache-control'), 'no-store')
    assert.isUndefined(exchanged.header('set-cookie'))
    const tokens = exchanged.body()
    assert.match(tokens.access_token, /^mm_at_/)
    assert.match(tokens.refresh_token, /^mm_rt_/)
    assert.include(tokens, { token_type: 'Bearer', expires_in: 3600, scope: 'read' })
    const grant = await OauthGrant.query().where('user_id', owner.id).firstOrFail()
    assert.include(grant.serialize(), { householdId: household.id, sessionVersion: 1 })

    // 6. /mcp: initialize, tools/list, tools/call.
    const init = await mcpPost(client, rpc.initialize(), tokens.access_token)
    init.assertStatus(200)
    assert.equal(init.header('cache-control'), 'no-store')
    assert.isUndefined(init.header('set-cookie'))
    assert.equal(rpcResult(init.text()).result.serverInfo.name, 'monkimoney')

    const list = await mcpPost(client, rpc.toolsList(), tokens.access_token)
    list.assertStatus(200)
    const names = rpcResult(list.text()).result.tools.map((tool: { name: string }) => tool.name)
    assert.include(names, 'get_overview')

    const call = await mcpPost(client, rpc.callTool('get_overview'), tokens.access_token)
    call.assertStatus(200)
    const result = rpcResult(call.text()).result
    assert.notOk(result.isError)
    assert.isObject(result.structuredContent)

    // 7. Refresh rotates both tokens; the old access token still works until it expires.
    const refreshed = await tokenRequest(client, {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: registered.client_id,
    })
    refreshed.assertStatus(200)
    const rotated = refreshed.body()
    assert.notEqual(rotated.access_token, tokens.access_token)
    assert.notEqual(rotated.refresh_token, tokens.refresh_token)
    await expectStatus(mcpPost(client, rpc.toolsList(), rotated.access_token), 200)

    // 8. Revoke (RFC 7009) ends the grant: every token stops working.
    const revoked = await client
      .post('/api/oauth/revoke')
      .form({ token: rotated.refresh_token, token_type_hint: 'refresh_token' })
    revoked.assertStatus(200)
    assert.isUndefined(revoked.header('set-cookie'))
    await grant.refresh()
    assert.isNotNull(grant.revokedAt)

    const after = await mcpPost(client, rpc.toolsList(), rotated.access_token)
    after.assertStatus(401)
    assert.include(after.header('www-authenticate'), 'error="invalid_token"')
    assert.include(after.header('www-authenticate'), `resource_metadata="${RESOURCE_METADATA}"`)
  })
})

test.group('MCP connector: the real SDK client', () => {
  for (const mode of ['legacy', 'auto'] as const) {
    test(`test_the_sdk_client_lists_and_calls_tools_over_streamable_http (${mode})`, async ({
      client,
      assert,
    }) => {
      const { owner } = await createHousehold()
      const { tokens } = await connect(client, owner)

      const mcp = new Client(
        { name: 'japa-sdk', version: '1.0.0' },
        { versionNegotiation: { mode } }
      )
      const transport = new StreamableHTTPClientTransport(new URL(SERVER_MCP_URL), {
        requestInit: { headers: { Authorization: `Bearer ${tokens.access_token}` } },
      })
      await mcp.connect(transport)
      try {
        const { tools } = await mcp.listTools()
        assert.include(
          tools.map((tool) => tool.name),
          'get_overview'
        )
        const result = await mcp.callTool({ name: 'get_overview', arguments: {} })
        assert.notOk(result.isError)
        assert.isObject(result.structuredContent)
      } finally {
        await mcp.close()
      }
    })
  }

  test('test_the_sdk_client_without_a_token_gets_the_challenge', async ({ assert }) => {
    const mcp = new Client({ name: 'japa-sdk', version: '1.0.0' })
    const transport = new StreamableHTTPClientTransport(new URL(SERVER_MCP_URL))
    await assert.rejects(() => mcp.connect(transport))
  })
})
