import { test } from '@japa/runner'
import { createHousehold } from '#tests/helpers/household'
import { connect, expectStatus, mcpPost, rpc } from '#tests/helpers/oauth'

test.group('OAuth connections (Settings)', () => {
  test('test_the_person_lists_only_their_own_active_connections', async ({ client, assert }) => {
    const { owner, member } = await createHousehold({ users: 2 })
    const claude = await connect(client, owner)
    await connect(client, owner, {
      redirectUri: 'http://127.0.0.1/callback',
      clientName: 'Inspector',
    })
    await connect(client, member)
    const revoked = await connect(client, owner)
    await client.delete(`/api/v1/oauth/connections/${revoked.grant.id}`).actingAs(owner)

    const response = await client.get('/api/v1/oauth/connections').actingAs(owner)

    response.assertStatus(200)
    const data = response.body().data
    assert.lengthOf(data, 2)
    assert.deepInclude(data[0], { displayName: 'Inspector', trust: 'local', host: '127.0.0.1' })
    assert.deepInclude(data[1], {
      id: claude.grant.id,
      displayName: 'Claude',
      trust: 'known',
      host: 'claude.ai',
      scopes: ['read'],
    })
    assert.isString(data[1].createdAt)
    assert.property(data[1], 'lastUsedAt')
    // Never a token or a hash.
    const text = JSON.stringify(data)
    assert.notInclude(text, claude.tokens.access_token)
    assert.notMatch(text, /[0-9a-f]{64}/)
  })

  test('test_an_unknown_host_is_listed_by_its_host_never_by_the_name_it_picked', async ({
    client,
    assert,
  }) => {
    const { owner } = await createHousehold()
    await connect(client, owner, {
      redirectUri: 'https://tools.example.com/callback',
      clientName: 'Claude',
    })

    const response = await client.get('/api/v1/oauth/connections').actingAs(owner)

    response.assertStatus(200)
    assert.deepInclude(response.body().data[0], {
      displayName: 'tools.example.com',
      trust: 'unknown',
      host: 'tools.example.com',
    })
  })

  test('test_revoking_a_connection_ends_its_tokens', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { tokens, grant } = await connect(client, owner)

    const response = await client.delete(`/api/v1/oauth/connections/${grant.id}`).actingAs(owner)

    response.assertStatus(204)
    await grant.refresh()
    assert.isNotNull(grant.revokedAt)
    await expectStatus(mcpPost(client, rpc.toolsList(), tokens.access_token), 401)
    // A second revoke is a miss.
    await expectStatus(client.delete(`/api/v1/oauth/connections/${grant.id}`).actingAs(owner), 404)
  })

  test('test_a_partners_connection_is_404', async ({ client, assert }) => {
    const { owner, member } = await createHousehold({ users: 2 })
    const { grant, tokens } = await connect(client, owner)

    const response = await client.delete(`/api/v1/oauth/connections/${grant.id}`).actingAs(member)

    response.assertStatus(404)
    response.assertBodyContains({ code: 'E_OAUTH_CONNECTION_NOT_FOUND' })
    await grant.refresh()
    assert.isNull(grant.revokedAt)
    await expectStatus(mcpPost(client, rpc.toolsList(), tokens.access_token), 200)
  })

  test('test_connections_need_a_login', async ({ client }) => {
    await expectStatus(client.get('/api/v1/oauth/connections'), 401)
  })
})
