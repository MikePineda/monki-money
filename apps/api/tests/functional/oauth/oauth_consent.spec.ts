import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import OauthGrant from '#models/oauth_grant'
import db from '@adonisjs/lucid/services/db'
import { hashSecret } from '#domain/oauth/secrets'
import { UserFactory } from '#database/factories/user_factory'
import { createHousehold } from '#tests/helpers/household'
import { untilSomeoneWaitsOnALock, withoutGlobalTransaction } from '#tests/helpers/committed'
import OauthAuthorizationRequest from '#models/oauth_authorization_request'
import {
  approve,
  CLAUDE_CALLBACK,
  expectStatus,
  ORIGIN,
  parkRequest,
  registerClient,
} from '#tests/helpers/oauth'
import type { ApiClient } from '@japa/api-client'

async function parked(client: ApiClient, redirectUri = CLAUDE_CALLBACK, clientName = 'Claude') {
  const { client_id: clientId } = await registerClient(client, {
    redirect_uris: [redirectUri],
    client_name: clientName,
  })
  return parkRequest(client, { clientId, redirectUri })
}

test.group('OAuth consent: reading a request', () => {
  test('test_the_consent_screen_judges_the_client_by_its_redirect_host ({$self})')
    .with([
      {
        name: 'claude.ai',
        uri: CLAUDE_CALLBACK,
        clientName: 'Anything',
        expected: { displayName: 'Claude', trust: 'known', redirectHost: 'claude.ai' },
      },
      {
        name: 'claude.com',
        uri: 'https://claude.com/api/mcp/auth_callback',
        clientName: 'Anything',
        expected: { displayName: 'Claude', trust: 'known', redirectHost: 'claude.com' },
      },
      {
        name: 'another address on claude.ai',
        uri: 'https://claude.ai/somewhere/else',
        clientName: 'Claude',
        expected: { displayName: 'claude.ai', trust: 'unknown', redirectHost: 'claude.ai' },
      },
      {
        name: 'loopback',
        uri: 'http://127.0.0.1:6274/oauth/callback',
        clientName: 'MCP Inspector',
        expected: { displayName: 'MCP Inspector', trust: 'local', redirectHost: '127.0.0.1' },
      },
      {
        name: 'anything else',
        uri: 'https://tools.example.com/callback',
        clientName: 'Claude',
        expected: {
          displayName: 'tools.example.com',
          trust: 'unknown',
          redirectHost: 'tools.example.com',
        },
      },
    ])
    .run(async ({ client, assert }, entry) => {
      const { owner } = await createHousehold()
      const requestId = await parked(client, entry.uri, entry.clientName)

      const response = await client.get(`/api/v1/oauth/requests/${requestId}`).actingAs(owner)

      response.assertStatus(200)
      response.assertBodyContains({
        data: { ...entry.expected, clientName: entry.clientName, scopes: ['read'] },
      })
      const expiresAt = DateTime.fromISO(response.body().data.expiresAt)
      assert.closeTo(expiresAt.diffNow('minutes').minutes, 15, 0.5)
    })

  test('test_reading_needs_a_login', async ({ client }) => {
    const requestId = await parked(client)

    const response = await client.get(`/api/v1/oauth/requests/${requestId}`)

    response.assertStatus(401)
  })

  test('test_every_miss_is_the_same_404', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const expired = await parked(client)
    await db
      .from('oauth_authorization_requests')
      .where('request_hash', hashSecret(expired))
      .update({ expires_at: DateTime.now().minus({ seconds: 1 }).toJSDate() })
    const approved = await parked(client)
    await approve(client, owner, approved)
    const denied = await parked(client)
    await expectStatus(client.post(`/api/v1/oauth/requests/${denied}/deny`).actingAs(owner), 200)

    for (const requestId of ['mm_rq_unknown', 'anything', expired, approved, denied]) {
      for (const action of ['show', 'approve', 'deny'] as const) {
        const url = `/api/v1/oauth/requests/${requestId}${action === 'show' ? '' : `/${action}`}`
        const response = await (action === 'show' ? client.get(url) : client.post(url)).actingAs(
          owner
        )
        response.assertStatus(404)
        assert.equal(response.body().code, 'E_OAUTH_REQUEST_NOT_FOUND', `${action} ${requestId}`)
      }
    }
  })

  test('test_a_partner_cannot_read_or_take_a_request_someone_else_approved', async ({
    client,
    assert,
  }) => {
    const { owner, member, household } = await createHousehold({ users: 2 })
    const requestId = await parked(client)
    await approve(client, owner, requestId)

    const read = await client.get(`/api/v1/oauth/requests/${requestId}`).actingAs(member)
    const take = await client.post(`/api/v1/oauth/requests/${requestId}/approve`).actingAs(member)

    read.assertStatus(404)
    take.assertStatus(404)
    const grants = await OauthGrant.query().where('household_id', household.id)
    assert.lengthOf(grants, 1)
    assert.equal(grants[0].userId, owner.id)
  })
})

test.group('OAuth consent: deciding', () => {
  test('test_approving_binds_the_request_to_the_person_and_their_household', async ({
    client,
    assert,
  }) => {
    const { member, household } = await createHousehold({ users: 2 })
    const requestId = await parked(client)
    const before = await OauthAuthorizationRequest.findByOrFail(
      'request_hash',
      hashSecret(requestId)
    )
    assert.isNull(before.userId)

    await approve(client, member, requestId)

    await before.refresh()
    assert.equal(before.userId, member.id)
    assert.equal(before.decision, 'approved')
    const grant = await OauthGrant.findOrFail(before.oauthGrantId)
    assert.include(grant.serialize(), {
      userId: member.id,
      householdId: household.id,
      sessionVersion: member.sessionVersion,
      redirectUri: CLAUDE_CALLBACK,
    })
    assert.deepEqual(grant.scopes, ['read'])
    assert.isNotNull(before.codeExpiresAt)
    assert.closeTo(before.codeExpiresAt!.diffNow('minutes').minutes, 5, 0.5)
  })

  test('test_denying_sends_access_denied_back_with_state_and_iss', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const requestId = await parked(client)

    const response = await client.post(`/api/v1/oauth/requests/${requestId}/deny`).actingAs(owner)

    response.assertStatus(200)
    const redirect = new URL(response.body().data.redirectUrl)
    assert.equal(`${redirect.origin}${redirect.pathname}`, CLAUDE_CALLBACK)
    assert.equal(redirect.searchParams.get('error'), 'access_denied')
    assert.equal(redirect.searchParams.get('state'), 'state-123')
    assert.equal(redirect.searchParams.get('iss'), ORIGIN)
    assert.isNull(redirect.searchParams.get('code'))
    assert.lengthOf(await OauthGrant.all(), 0)
  })

  test('test_approving_needs_a_verified_email', async ({ client }) => {
    const { household } = await createHousehold()
    const unverified = await UserFactory.apply('unverified')
      .merge({ currentHouseholdId: household.id })
      .create()
    const requestId = await parked(client)

    const response = await client
      .post(`/api/v1/oauth/requests/${requestId}/approve`)
      .actingAs(unverified)

    response.assertStatus(403)
    response.assertBodyContains({ code: 'E_EMAIL_NOT_VERIFIED' })
    // Still pending: the person can verify and come back.
    await expectStatus(client.get(`/api/v1/oauth/requests/${requestId}`).actingAs(unverified), 200)
  })

  test('test_approving_needs_an_active_household', async ({ client }) => {
    const homeless = await UserFactory.create()
    const requestId = await parked(client)
    const noHousehold = await client
      .post(`/api/v1/oauth/requests/${requestId}/approve`)
      .actingAs(homeless)
    noHousehold.assertStatus(403)
    noHousehold.assertBodyContains({ code: 'E_NO_HOUSEHOLD' })

    const { owner, household } = await createHousehold()
    household.status = 'pending_deletion'
    household.deletionScheduledAt = DateTime.now().plus({ days: 30 })
    await household.save()
    const pending = await client.post(`/api/v1/oauth/requests/${requestId}/approve`).actingAs(owner)
    pending.assertStatus(403)
    pending.assertBodyContains({ code: 'E_HOUSEHOLD_PENDING_DELETION' })
  })

  test('test_approve_and_deny_still_need_the_csrf_token', async ({ client }) => {
    const { owner } = await createHousehold()
    const requestId = await parked(client)

    for (const action of ['approve', 'deny']) {
      const response = await client
        .post(`/api/v1/oauth/requests/${requestId}/${action}`)
        .loginAs(owner)
        .withSession({ sv: owner.sessionVersion })

      response.assertStatus(403)
      response.assertBodyContains({ code: 'E_BAD_CSRF_TOKEN' })
    }
  })

  test('test_two_concurrent_approvals_give_exactly_one_success', async ({
    client,
    assert,
    cleanup,
  }) => {
    const committed = await withoutGlobalTransaction(cleanup)
    const fixture = committed.track(await createHousehold({ users: 2 }))
    cleanup(async () => {
      await db.from('oauth_clients').delete()
    })
    const requestId = await parked(client)
    const approveAs = (user: typeof fixture.owner) =>
      client.post(`/api/v1/oauth/requests/${requestId}/approve`).actingAs(user)

    const responses = await Promise.all([approveAs(fixture.owner), approveAs(fixture.member)])

    assert.sameMembers(
      responses.map((response) => response.status()),
      [200, 404]
    )
    const grants = await OauthGrant.query().whereIn('user_id', [
      fixture.owner.id,
      fixture.member.id,
    ])
    assert.lengthOf(grants, 1)
  })

  test('test_approving_while_leaving_the_household_makes_no_grant', async ({
    client,
    assert,
    cleanup,
  }) => {
    const committed = await withoutGlobalTransaction(cleanup)
    const fixture = committed.track(await createHousehold({ users: 2 }))
    cleanup(async () => {
      await db.from('oauth_clients').delete()
    })
    const requestId = await parked(client)

    // The person is leaving: their membership is gone, not committed yet.
    const trx = await db.transaction()
    cleanup(async () => {
      if (!trx.isCompleted) await trx.rollback()
    })
    await trx.from('household_members').where('user_id', fixture.member.id).delete()
    const approving = client
      .post(`/api/v1/oauth/requests/${requestId}/approve`)
      .actingAs(fixture.member)
      .then((response) => response)
    await untilSomeoneWaitsOnALock()
    await trx.commit()

    const response = await approving
    response.assertStatus(403)
    response.assertBodyContains({ code: 'E_NO_HOUSEHOLD' })
    assert.lengthOf(await OauthGrant.query().where('user_id', fixture.member.id), 0)
  })

  test('test_an_eleventh_grant_revokes_the_least_recently_used', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    for (let index = 0; index < 10; index++) await approve(client, owner, await parked(client))
    const grants = await OauthGrant.query().where('user_id', owner.id).orderBy('id')
    // The second oldest was used long ago, the oldest recently.
    await db
      .from('oauth_grants')
      .where('id', grants[0].id)
      .update({ last_used_at: DateTime.now().toJSDate() })
    await db
      .from('oauth_grants')
      .where('id', grants[1].id)
      .update({ created_at: DateTime.now().minus({ days: 30 }).toJSDate() })

    await approve(client, owner, await parked(client))

    const active = await OauthGrant.query().where('user_id', owner.id).whereNull('revoked_at')
    assert.lengthOf(active, 10)
    const revoked = await OauthGrant.query().where('user_id', owner.id).whereNotNull('revoked_at')
    assert.deepEqual(
      revoked.map((grant) => grant.id),
      [grants[1].id]
    )
  })

  test('test_approving_prunes_requests_whose_windows_are_over', async ({ client, assert }) => {
    const { owner } = await createHousehold()
    const stale = await parked(client)
    await db
      .from('oauth_authorization_requests')
      .where('request_hash', hashSecret(stale))
      .update({ expires_at: DateTime.now().minus({ minutes: 1 }).toJSDate() })

    await approve(client, owner, await parked(client))

    assert.isNull(await OauthAuthorizationRequest.findBy('request_hash', hashSecret(stale)))
  })
})
