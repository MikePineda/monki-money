import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import OauthGrant from '#models/oauth_grant'
import db from '@adonisjs/lucid/services/db'
import { hashSecret } from '#domain/oauth/secrets'
import { createHousehold } from '#tests/helpers/household'
import { withoutGlobalTransaction } from '#tests/helpers/committed'
import {
  approve,
  CLAUDE_CALLBACK,
  connect,
  mcpPost,
  parkRequest,
  pkcePair,
  registerClient,
  RESOURCE,
  rpc,
  tokenRequest,
  expectStatus,
} from '#tests/helpers/oauth'
import { MAX_REFRESH_RETRIES, REFRESH_RETRY_SECONDS } from '#services/oauth/oauth_config'
import type { ApiClient } from '@japa/api-client'
import type User from '#models/user'

/** An approved request: its code, verifier and client, before the exchange. */
async function approvedCode(client: ApiClient, user: User) {
  const { client_id: clientId } = await registerClient(client)
  const { verifier, challenge } = pkcePair()
  const requestId = await parkRequest(client, { clientId, challenge })
  const redirect = await approve(client, user, requestId)
  const code = redirect.searchParams.get('code')!
  const exchange = (overrides: Record<string, string> = {}) =>
    tokenRequest(client, {
      grant_type: 'authorization_code',
      code,
      client_id: clientId,
      redirect_uri: CLAUDE_CALLBACK,
      code_verifier: verifier,
      ...overrides,
    })
  const grant = await OauthGrant.query()
    .where('user_id', user.id)
    .orderBy('id', 'desc')
    .firstOrFail()
  return { clientId, code, verifier, exchange, grant }
}

const refreshWith = (client: ApiClient, refreshToken: string, extra: Record<string, string> = {}) =>
  tokenRequest(client, { grant_type: 'refresh_token', refresh_token: refreshToken, ...extra })

/** Moves the first use of a refresh token `seconds` into the past. */
const usedSecondsAgo = (refreshToken: string, seconds: number) =>
  db
    .from('oauth_tokens')
    .where('token_hash', hashSecret(refreshToken))
    .update({ used_at: DateTime.now().minus({ seconds }).toJSDate() })

test.group('OAuth token: authorization code', () => {
  test('test_the_code_is_stored_only_as_its_hash_and_works_once', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { code, exchange } = await approvedCode(client, owner)
    const row = await db
      .from('oauth_authorization_requests')
      .where('code_hash', hashSecret(code))
      .first()
    assert.notInclude(JSON.stringify(row), code)

    await expectStatus(exchange(), 200)
    const tokens = await db.from('oauth_tokens').select('token_hash')
    assert.lengthOf(tokens, 2)
  })

  test('test_a_replayed_code_fails_and_revokes_the_grant', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { exchange, grant } = await approvedCode(client, owner)
    const first = await exchange()
    first.assertStatus(200)

    const replay = await exchange()

    replay.assertStatus(400)
    replay.assertBodyContains({ error: 'invalid_grant' })
    assert.equal(replay.header('cache-control'), 'no-store')
    await grant.refresh()
    assert.isNotNull(grant.revokedAt)
    await expectStatus(mcpPost(client, rpc.toolsList(), first.body().access_token), 401)
  })

  test('test_a_wrong_verifier_does_not_burn_the_code', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { code, exchange, grant } = await approvedCode(client, owner)

    const wrong = await exchange({ code_verifier: pkcePair().verifier })
    wrong.assertStatus(400)
    wrong.assertBodyContains({ error: 'invalid_grant' })
    const row = await db
      .from('oauth_authorization_requests')
      .where('code_hash', hashSecret(code))
      .first()
    assert.isNull(row.code_used_at)

    // The legitimate exchange still works and the grant survives.
    await expectStatus(exchange(), 200)
    await grant.refresh()
    assert.isNull(grant.revokedAt)
  })

  test('test_another_client_redirect_uri_or_resource_does_not_burn_the_code', async ({
    client,
    assert,
  }) => {
    const { owner } = await createHousehold()
    const other = await registerClient(client)
    const { exchange, grant } = await approvedCode(client, owner)

    await expectStatus(exchange({ client_id: other.client_id }), 400)
    await expectStatus(exchange({ redirect_uri: 'https://claude.ai/elsewhere' }), 400)
    await expectStatus(exchange({ resource: 'https://other.example/mcp' }), 400)

    await expectStatus(exchange(), 200)
    await grant.refresh()
    assert.isNull(grant.revokedAt)
  })

  test('test_a_replay_with_a_wrong_verifier_does_not_revoke_the_grant', async ({
    client,
    assert,
  }) => {
    const { owner } = await createHousehold()
    const { exchange, grant } = await approvedCode(client, owner)
    await expectStatus(exchange(), 200)

    // Seeing a spent code is not enough to end someone's connection.
    await expectStatus(exchange({ code_verifier: pkcePair().verifier }), 400)

    await grant.refresh()
    assert.isNull(grant.revokedAt)
  })

  test('test_a_code_of_a_revoked_grant_mints_no_tokens', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { exchange, grant } = await approvedCode(client, owner)
    await db.from('oauth_grants').where('id', grant.id).update({ revoked_at: new Date() })

    const response = await exchange()

    response.assertStatus(400)
    response.assertBodyContains({ error: 'invalid_grant' })
    const tokens = await db.from('oauth_tokens').where('oauth_grant_id', grant.id)
    assert.lengthOf(tokens, 0)
  })

  test('test_an_expired_code_fails', async ({ client }) => {
    const { owner } = await createHousehold()
    const { code, exchange } = await approvedCode(client, owner)
    await db
      .from('oauth_authorization_requests')
      .where('code_hash', hashSecret(code))
      .update({ code_expires_at: DateTime.now().minus({ seconds: 1 }).toJSDate() })

    const response = await exchange()

    response.assertStatus(400)
    response.assertBodyContains({ error: 'invalid_grant' })
  })

  test('test_the_code_belongs_to_its_client_and_redirect_uri', async ({ client }) => {
    const { owner } = await createHousehold()
    const other = await registerClient(client)
    const first = await approvedCode(client, owner)
    const otherClient = await first.exchange({ client_id: other.client_id })
    otherClient.assertStatus(400)
    otherClient.assertBodyContains({ error: 'invalid_grant' })

    const second = await approvedCode(client, owner)
    const otherRedirect = await second.exchange({ redirect_uri: 'https://claude.ai/elsewhere' })
    otherRedirect.assertStatus(400)
  })

  test('test_required_parameters_and_unknown_clients_are_refused', async ({ client }) => {
    const { owner } = await createHousehold()
    const { exchange } = await approvedCode(client, owner)

    await expectStatus(exchange({ code_verifier: '' }), 400)
    const unknown = await exchange({ client_id: 'mm_client_unknown' })
    unknown.assertStatus(401)
    unknown.assertBodyContains({ error: 'invalid_client' })
    const grantType = await tokenRequest(client, { grant_type: 'password' })
    grantType.assertStatus(400)
    grantType.assertBodyContains({ error: 'unsupported_grant_type' })
  })

  test('test_another_resource_at_the_token_endpoint_is_invalid_target', async ({ client }) => {
    const { owner } = await createHousehold()
    const { exchange } = await approvedCode(client, owner)

    const response = await exchange({ resource: 'https://other.example/mcp' })

    response.assertStatus(400)
    response.assertBodyContains({ error: 'invalid_target' })
  })

  test('test_two_concurrent_exchanges_of_one_code_give_exactly_one_success', async ({
    client,
    assert,
    cleanup,
  }) => {
    const committed = await withoutGlobalTransaction(cleanup)
    const fixture = committed.track(await createHousehold())
    const { exchange } = await approvedCode(client, fixture.owner)
    cleanup(async () => {
      await db.from('oauth_clients').delete()
    })

    const responses = await Promise.all([exchange(), exchange()])

    assert.sameMembers(
      responses.map((response) => response.status()),
      [200, 400]
    )
  })
})

test.group('OAuth token: refresh', () => {
  test('test_a_refresh_token_works_once_and_rotates', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { clientId, tokens } = await connect(client, owner)

    const refreshed = await tokenRequest(client, {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: clientId,
      resource: RESOURCE,
    })

    refreshed.assertStatus(200)
    const row = await db
      .from('oauth_tokens')
      .where('token_hash', hashSecret(tokens.refresh_token))
      .first()
    assert.isNotNull(row.used_at)
  })

  test('test_a_refresh_retried_within_a_minute_gets_another_pair_and_both_pairs_work', async ({
    client,
    assert,
  }) => {
    const { owner } = await createHousehold()
    const { tokens, grant, clientId } = await connect(client, owner)
    const first = await refreshWith(client, tokens.refresh_token, { client_id: clientId })
    first.assertStatus(200)
    await usedSecondsAgo(tokens.refresh_token, REFRESH_RETRY_SECONDS - 5)

    const retry = await refreshWith(client, tokens.refresh_token, { client_id: clientId })

    retry.assertStatus(200)
    assert.notEqual(retry.body().refresh_token, first.body().refresh_token)
    await grant.refresh()
    assert.isNull(grant.revokedAt)
    for (const pair of [first.body(), retry.body()]) {
      await expectStatus(mcpPost(client, rpc.toolsList(), pair.access_token), 200)
      await expectStatus(refreshWith(client, pair.refresh_token), 200)
    }
  })

  test('test_a_refresh_token_replayed_after_a_minute_fails_and_revokes_the_grant', async ({
    client,
    assert,
  }) => {
    const { owner } = await createHousehold()
    const { tokens, grant } = await connect(client, owner)
    const first = await refreshWith(client, tokens.refresh_token)
    first.assertStatus(200)
    await usedSecondsAgo(tokens.refresh_token, REFRESH_RETRY_SECONDS + 1)

    const replay = await refreshWith(client, tokens.refresh_token)

    replay.assertStatus(400)
    replay.assertBodyContains({ error: 'invalid_grant' })
    await grant.refresh()
    assert.isNotNull(grant.revokedAt)
    // The rotated pair dies with the grant.
    await expectStatus(refreshWith(client, first.body().refresh_token), 400)
    await expectStatus(mcpPost(client, rpc.toolsList(), first.body().access_token), 401)
  })

  test('test_a_retry_does_not_extend_the_window', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { tokens } = await connect(client, owner)
    await expectStatus(refreshWith(client, tokens.refresh_token), 200)
    await usedSecondsAgo(tokens.refresh_token, 30)
    const firstUse = () =>
      db.from('oauth_tokens').where('token_hash', hashSecret(tokens.refresh_token)).first()
    const before = await firstUse()

    await expectStatus(refreshWith(client, tokens.refresh_token), 200)

    const after = await firstUse()
    assert.deepEqual(after.used_at, before.used_at)
  })

  test('test_one_old_refresh_token_gives_a_bounded_number_of_extra_pairs', async ({
    client,
    assert,
  }) => {
    const { owner } = await createHousehold()
    const { tokens, grant } = await connect(client, owner)
    const first = await refreshWith(client, tokens.refresh_token)
    first.assertStatus(200)
    for (let n = 0; n < MAX_REFRESH_RETRIES; n++) {
      await expectStatus(refreshWith(client, tokens.refresh_token), 200)
    }

    const oneTooMany = await refreshWith(client, tokens.refresh_token)

    oneTooMany.assertStatus(400)
    oneTooMany.assertBodyContains({ error: 'invalid_grant' })
    // Refused, not punished: the pairs already handed out keep working.
    await grant.refresh()
    assert.isNull(grant.revokedAt)
    await expectStatus(refreshWith(client, first.body().refresh_token), 200)
  })

  test('test_a_retry_by_another_client_or_for_a_revoked_grant_gets_nothing', async ({
    client,
    assert,
  }) => {
    const { owner } = await createHousehold()
    const { tokens, grant } = await connect(client, owner)
    const other = await registerClient(client)
    await expectStatus(refreshWith(client, tokens.refresh_token), 200)

    await expectStatus(
      refreshWith(client, tokens.refresh_token, { client_id: other.client_id }),
      400
    )
    await grant.refresh()
    assert.isNull(grant.revokedAt)

    await db.from('oauth_grants').where('id', grant.id).update({ revoked_at: new Date() })
    await expectStatus(refreshWith(client, tokens.refresh_token), 400)
    assert.lengthOf(await db.from('oauth_tokens').where('oauth_grant_id', grant.id), 4)
  })

  test('test_an_expired_refresh_token_fails_without_revoking', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { tokens, grant } = await connect(client, owner)
    await db
      .from('oauth_tokens')
      .where('token_hash', hashSecret(tokens.refresh_token))
      .update({ expires_at: DateTime.now().minus({ seconds: 1 }).toJSDate() })

    const response = await tokenRequest(client, {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
    })

    response.assertStatus(400)
    response.assertBodyContains({ error: 'invalid_grant' })
    await grant.refresh()
    assert.isNull(grant.revokedAt)
  })

  test('test_an_access_token_or_another_clients_id_never_refreshes', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { tokens, grant } = await connect(client, owner)
    const other = await registerClient(client)

    const access = await tokenRequest(client, {
      grant_type: 'refresh_token',
      refresh_token: tokens.access_token,
    })
    access.assertStatus(400)
    const otherClient = await tokenRequest(client, {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: other.client_id,
    })
    otherClient.assertStatus(400)

    // Neither attempt spent the real refresh token.
    const legit = await tokenRequest(client, {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
    })
    legit.assertStatus(200)
    await grant.refresh()
    assert.isNull(grant.revokedAt)
  })

  test('test_a_refresh_asking_for_more_than_read_gets_read', async ({ client }) => {
    const { owner } = await createHousehold()
    const { tokens } = await connect(client, owner)

    const response = await tokenRequest(client, {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      scope: 'read write',
    })

    response.assertStatus(200)
    response.assertBodyContains({ scope: 'read' })
  })

  test('test_parallel_refreshes_all_keep_the_connection_up_to_the_bound', async ({
    client,
    assert,
    cleanup,
  }) => {
    const committed = await withoutGlobalTransaction(cleanup)
    const fixture = committed.track(await createHousehold())
    cleanup(async () => {
      await db.from('oauth_clients').delete()
    })
    const { tokens, grant } = await connect(client, fixture.owner)
    const allowed = 1 + MAX_REFRESH_RETRIES

    const responses = await Promise.all(
      Array.from({ length: allowed + 3 }, () => refreshWith(client, tokens.refresh_token))
    )

    const won = responses.filter((response) => response.status() === 200)
    assert.lengthOf(won, allowed)
    assert.lengthOf(
      responses.filter((response) => response.status() === 400),
      3
    )
    assert.equal(new Set(won.map((response) => response.body().refresh_token)).size, allowed)
    await grant.refresh()
    assert.isNull(grant.revokedAt)
    for (const response of won) {
      await expectStatus(mcpPost(client, rpc.toolsList(), response.body().access_token), 200)
    }
  })
})

test.group('OAuth revoke (RFC 7009)', () => {
  test('test_revoke_answers_200_whatever_the_token', async ({ client }) => {
    for (const form of [{ token: 'mm_rt_unknown' }, { token: '' }, {}]) {
      const response = await client.post('/api/oauth/revoke').form(form)
      response.assertStatus(200)
    }
  })

  test('test_revoking_an_access_token_revokes_the_grant', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { tokens, grant } = await connect(client, owner)

    const response = await client.post('/api/oauth/revoke').form({ token: tokens.access_token })

    response.assertStatus(200)
    await grant.refresh()
    assert.isNotNull(grant.revokedAt)
    const refresh = await tokenRequest(client, {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
    })
    refresh.assertStatus(400)
  })

  test('test_another_clients_id_does_not_revoke', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const { tokens, grant } = await connect(client, owner)
    const other = await registerClient(client)

    const response = await client
      .post('/api/oauth/revoke')
      .form({ token: tokens.access_token, client_id: other.client_id })

    response.assertStatus(200)

    await grant.refresh()
    assert.isNull(grant.revokedAt)
  })
})
