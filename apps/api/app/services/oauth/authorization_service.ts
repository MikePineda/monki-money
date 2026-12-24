import { DateTime } from 'luxon'
import type User from '#models/user'
import { inject } from '@adonisjs/core'
import db from '@adonisjs/lucid/services/db'
import type Household from '#models/household'
import OauthGrant from '#models/oauth_grant'
import OauthClient from '#models/oauth_client'
import { sameResource } from '#domain/oauth/resource'
import { isCodeChallenge } from '#domain/oauth/pkce'
import GrantService from '#services/oauth/grant_service'
import OauthPruner from '#services/oauth/oauth_pruner'
import { hashSecret, newSecret } from '#domain/oauth/secrets'
import OauthAuthorizationRequest from '#models/oauth_authorization_request'
import {
  clientTrust,
  redirectUriMatches,
  withQuery,
  type ClientTrust,
} from '#domain/oauth/redirect_uri'
import {
  GRANTED_SCOPES,
  grantScopes,
  MAX_PENDING_REQUESTS_PER_CLIENT,
  OAUTH_LIFETIMES,
  oauthUrls,
  type ScopeSwitches,
} from '#services/oauth/oauth_config'
import {
  OAuthInvalidClient,
  OAuthInvalidRedirectUri,
  OAuthInvalidRequest,
  OAuthRequestNotFound,
  NoHousehold,
} from '#exceptions/errors'

/** The query of `GET /api/oauth/authorize`, as strings (anything else is ignored). */
export interface AuthorizeQuery {
  response_type?: unknown
  client_id?: unknown
  redirect_uri?: unknown
  code_challenge?: unknown
  code_challenge_method?: unknown
  state?: unknown
  scope?: unknown
  resource?: unknown
}

/** What the consent screen shows about a pending request. */
export interface PendingRequestView {
  clientName: string | null
  displayName: string
  trust: ClientTrust
  redirectHost: string
  scopes: string[]
  expiresAt: DateTime
}

const MAX_STATE_LENGTH = 1000

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/**
 * The authorization code flow up to the code (OAuth 2.1 with PKCE S256,
 * RFC 8707 resource, RFC 9207 `iss`):
 *
 * 1. `park`: `GET /api/oauth/authorize` checks the client and the redirect
 *    URI FIRST (a bad one never redirects: 400), then the rest (errors go
 *    back to the client's redirect URI with `error`, `state` and `iss`, but
 *    only to Claude or a program on this device: an unknown client gets a
 *    400 too), and parks the request for 15 minutes behind an opaque request id that only
 *    the browser sees (`/connect?request=`). Parking prunes the OAuth tables
 *    and keeps at most MAX_PENDING_REQUESTS_PER_CLIENT pending per client.
 * 2. `pending`: the consent screen reads it (any logged-in person who holds
 *    the id; it is bound to nobody yet).
 * 3. `approve` / `deny`: one conditional UPDATE decides it, so two racing
 *    decisions get exactly one winner. Approving binds it to the person and
 *    their household, creates the grant (stamped with the person's
 *    `session_version`) and a 5-minute code.
 *
 * Every miss (unknown, expired, decided) is the same 404.
 */
@inject()
export default class AuthorizationService {
  constructor(
    protected grants: GrantService,
    protected pruner: OauthPruner
  ) {}

  /** The URL the browser goes to next: the consent screen, or the client with an error. */
  async park(query: AuthorizeQuery): Promise<string> {
    const clientId = text(query.client_id)
    const client = clientId ? await OauthClient.findBy('client_id', clientId) : null
    if (!client) throw new OAuthInvalidClient()

    const redirectUri = text(query.redirect_uri)
    if (!redirectUri || !redirectUriMatches(client.redirectUris, redirectUri)) {
      throw new OAuthInvalidRedirectUri()
    }

    const urls = oauthUrls()
    const state = text(query.state)
    // Anyone can register a client, so an unknown one never gets a redirect
    // before a person has seen its host and decided: we would be an open one.
    const vouched = clientTrust(redirectUri, null).trust !== 'unknown'
    const longState = state !== undefined && state.length > MAX_STATE_LENGTH
    const fail = (error: string, description: string) => {
      if (!vouched) throw new OAuthInvalidRequest()
      return withQuery(redirectUri, {
        error,
        error_description: description,
        // Not echoed back when it is what is wrong.
        state: longState ? undefined : state,
        iss: urls.issuer,
      })
    }

    if (longState) return fail('invalid_request', 'state is too long')
    if (query.response_type !== 'code') {
      return fail('unsupported_response_type', 'Only response_type=code is supported')
    }
    if (!isCodeChallenge(query.code_challenge)) {
      return fail('invalid_request', 'PKCE is required: send code_challenge with method S256')
    }
    if (query.code_challenge_method !== 'S256') {
      return fail('invalid_request', 'Only code_challenge_method=S256 is supported')
    }
    const resource = text(query.resource)
    if (query.resource !== undefined && (!resource || !sameResource(resource, urls.resource))) {
      return fail('invalid_target', `resource must be ${urls.resource}`)
    }

    const now = DateTime.now()
    await this.pruner.prune(now)
    const requestId = newSecret('request')
    await OauthAuthorizationRequest.create({
      requestHash: hashSecret(requestId),
      oauthClientId: client.id,
      redirectUri,
      state: state ?? null,
      codeChallenge: query.code_challenge,
      scopes: [...GRANTED_SCOPES],
      resource: resource ?? null,
      expiresAt: now.plus({ seconds: OAUTH_LIFETIMES.request }),
    })
    await this.evictOldestPending(client.id, now)

    return withQuery(urls.consent, { request: requestId })
  }

  /**
   * Keeps the newest MAX_PENDING_REQUESTS_PER_CLIENT undecided, unexpired
   * requests of a client and deletes the rest (their ids then answer 404):
   * a client id is public, so whoever knows one could otherwise park rows
   * without end. Evicting rather than refusing keeps a fresh authorize
   * working for the real person, who only ever needs the last one.
   */
  protected async evictOldestPending(clientId: number, now: DateTime) {
    await db
      .from('oauth_authorization_requests')
      .whereIn('id', (query) =>
        query
          .from('oauth_authorization_requests')
          .select('id')
          .where('oauth_client_id', clientId)
          .whereNull('decided_at')
          .where('expires_at', '>', now.toJSDate())
          .orderBy('created_at', 'desc')
          .orderBy('id', 'desc')
          .offset(MAX_PENDING_REQUESTS_PER_CLIENT)
      )
      .delete()
  }

  /** The undecided, unexpired request behind `requestId`, or 404. */
  async pending(requestId: string): Promise<PendingRequestView> {
    const request = await OauthAuthorizationRequest.query()
      .where('request_hash', hashSecret(requestId))
      .whereNull('decided_at')
      .where('expires_at', '>', DateTime.now().toJSDate())
      .preload('oauthClient')
      .first()
    if (!request) throw new OAuthRequestNotFound()

    const { trust, host, displayName } = clientTrust(
      request.redirectUri,
      request.oauthClient.clientName
    )
    return {
      clientName: request.oauthClient.clientName,
      displayName,
      trust,
      redirectHost: host,
      scopes: request.scopes,
      expiresAt: request.expiresAt,
    }
  }

  /**
   * The person approves: the request becomes theirs, a grant is created for
   * their current household and the client gets a one-time code. The grant
   * gets `write` and `import` only when the person switched them on
   * (`options`); what the client asked for in `scope` never adds them.
   */
  async approve(
    requestId: string,
    user: User,
    household: Household,
    options: ScopeSwitches = {}
  ): Promise<string> {
    const code = newSecret('code')
    const now = DateTime.now()

    const redirectUrl = await db.transaction(async (trx) => {
      const [decided] = await trx
        .from('oauth_authorization_requests')
        .where('request_hash', hashSecret(requestId))
        .whereNull('decided_at')
        .where('expires_at', '>', now.toJSDate())
        .update(
          {
            decision: 'approved',
            decided_at: now.toJSDate(),
            user_id: user.id,
            code_hash: hashSecret(code),
            code_expires_at: now.plus({ seconds: OAUTH_LIFETIMES.code }).toJSDate(),
            updated_at: now.toJSDate(),
          },
          ['id', 'oauth_client_id', 'redirect_uri', 'state']
        )
      if (!decided) throw new OAuthRequestNotFound()
      // Still a member, and until this commits: leaving waits on this row
      // and then revokes the new grant too (HouseholdService.leave).
      const member = await trx
        .from('household_members')
        .where('household_id', household.id)
        .where('user_id', user.id)
        .forShare()
        .select('id')
        .first()
      if (!member) throw new NoHousehold()

      const grant = await OauthGrant.create(
        {
          userId: user.id,
          householdId: household.id,
          oauthClientId: decided.oauth_client_id,
          redirectUri: decided.redirect_uri,
          scopes: grantScopes(options),
          sessionVersion: user.sessionVersion,
          lastUsedAt: null,
          revokedAt: null,
        },
        { client: trx }
      )
      await trx
        .from('oauth_authorization_requests')
        .where('id', decided.id)
        .update({ oauth_grant_id: grant.id })
      await trx
        .from('oauth_clients')
        .where('id', decided.oauth_client_id)
        .update({ last_granted_at: now.toJSDate(), updated_at: now.toJSDate() })
      await this.grants.enforceCap(user.id, grant.id, trx)

      return withQuery(decided.redirect_uri, {
        code,
        state: decided.state,
        iss: oauthUrls().issuer,
      })
    })

    await this.pruner.prune(now)
    return redirectUrl
  }

  /** The person says no: the client gets `access_denied`. */
  async deny(requestId: string): Promise<string> {
    const now = DateTime.now()
    const [decided] = await db
      .from('oauth_authorization_requests')
      .where('request_hash', hashSecret(requestId))
      .whereNull('decided_at')
      .where('expires_at', '>', now.toJSDate())
      .update({ decision: 'denied', decided_at: now.toJSDate(), updated_at: now.toJSDate() }, [
        'redirect_uri',
        'state',
      ])
    if (!decided) throw new OAuthRequestNotFound()

    return withQuery(decided.redirect_uri, {
      error: 'access_denied',
      error_description: 'The person declined the connection',
      state: decided.state,
      iss: oauthUrls().issuer,
    })
  }
}
