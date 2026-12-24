import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import OauthGrant from '#models/oauth_grant'
import OauthToken from '#models/oauth_token'
import OauthClient from '#models/oauth_client'
import type { McpPrincipal } from '#mcp/principal'
import { sameResource } from '#domain/oauth/resource'
import GrantService from '#services/oauth/grant_service'
import { OAuthProtocolError } from '#services/oauth/oauth_error'
import { isCodeVerifier, pkceS256Matches } from '#domain/oauth/pkce'
import {
  MAX_REFRESH_RETRIES,
  OAUTH_LIFETIMES,
  oauthUrls,
  REFRESH_RETRY_SECONDS,
} from '#services/oauth/oauth_config'
import { hashSecret, newSecret, SECRET_PREFIXES } from '#domain/oauth/secrets'
import { GrantAccessDenied, knownScopes, resolveGrantPrincipal } from '#services/oauth/grant_access'

/** The token and revocation endpoints' parameters (form-encoded), as parsed. */
export interface TokenRequest {
  grant_type?: unknown
  code?: unknown
  client_id?: unknown
  redirect_uri?: unknown
  code_verifier?: unknown
  refresh_token?: unknown
  scope?: unknown
  resource?: unknown
  token?: unknown
  token_type_hint?: unknown
}

/** RFC 6749 §5.1. */
export interface TokenResponse {
  access_token: string
  token_type: 'Bearer'
  expires_in: number
  refresh_token: string
  scope: string
}

/** A verified access token: who it acts for and until when. */
export interface AuthenticatedAccess {
  principal: McpPrincipal
  clientId: string
  scopes: string[]
  /** Seconds since the epoch. */
  expiresAt: number
}

/** Why an access token does not open /mcp (for the `WWW-Authenticate` description). */
export class AccessTokenRejected extends Error {}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

const invalidGrant = (description: string) => new OAuthProtocolError('invalid_grant', description)

/**
 * The token endpoint and the access-token check of the door.
 *
 * Replays (docs/CONTRACTS.md "Retries and replays"). A code is read by its
 * hash and checked first (client, redirect URI, resource, PKCE in constant
 * time): a failed check answers `invalid_grant` and spends nothing.
 * Spending a code or a refresh token is then one conditional UPDATE
 * (`... WHERE used_at IS NULL RETURNING`) in the same transaction as the new
 * tokens, after the grant is re-read unrevoked, so two racing requests get
 * exactly one first use and a grant revoked meanwhile gets no tokens.
 *
 * - A code that was already spent is theft: `invalid_grant` and the whole
 *   grant is revoked.
 * - A refresh token spent less than REFRESH_RETRY_SECONDS ago is a retry (a
 *   lost response, two parallel refreshes): another pair, at most
 *   MAX_REFRESH_RETRIES per token, and every pair handed out keeps working
 *   (only hashes are stored, so the first answer cannot be repeated). The
 *   window counts from the first use and never moves. Over the bound:
 *   `invalid_grant`, nothing revoked. After the window it is theft.
 */
export default class TokenService {
  async exchange(params: TokenRequest): Promise<TokenResponse> {
    switch (params.grant_type) {
      case 'authorization_code':
        return this.exchangeCode(params)
      case 'refresh_token':
        return this.refresh(params)
      default:
        throw new OAuthProtocolError(
          'unsupported_grant_type',
          'grant_type must be authorization_code or refresh_token'
        )
    }
  }

  protected async exchangeCode(params: TokenRequest): Promise<TokenResponse> {
    const code = text(params.code)
    const clientId = text(params.client_id)
    const verifier = text(params.code_verifier)
    if (!code) throw new OAuthProtocolError('invalid_request', 'code is required')
    if (!clientId) throw new OAuthProtocolError('invalid_request', 'client_id is required')
    if (!verifier) throw new OAuthProtocolError('invalid_request', 'code_verifier is required')

    const client = await OauthClient.findBy('client_id', clientId)
    if (!client) throw new OAuthProtocolError('invalid_client', 'Unknown client')

    this.assertResource(params.resource)
    const redirectUri = text(params.redirect_uri)

    // Read first, spend last: a presenter that fails a check (another
    // client, another redirect URI, a wrong verifier) changes nothing, so
    // seeing a code is not enough to burn it or to revoke its grant.
    const codeHash = hashSecret(code)
    const row = await db
      .from('oauth_authorization_requests')
      .where('code_hash', codeHash)
      .select(
        'id',
        'oauth_client_id',
        'oauth_grant_id',
        'redirect_uri',
        'code_challenge',
        'code_expires_at',
        'code_used_at'
      )
      .first()
    if (!row) throw invalidGrant('The code is invalid, expired or was already used')
    if (row.oauth_client_id !== client.id) throw invalidGrant('The code belongs to another client')
    if (redirectUri !== undefined && redirectUri !== row.redirect_uri) {
      throw invalidGrant('redirect_uri does not match the authorization request')
    }
    if (!isCodeVerifier(verifier) || !pkceS256Matches(verifier, row.code_challenge)) {
      throw invalidGrant('code_verifier does not match the code_challenge')
    }

    const replay = async () => {
      if (row.oauth_grant_id) await GrantService.revoke(row.oauth_grant_id)
      return invalidGrant('The code is invalid, expired or was already used')
    }
    if (row.code_used_at) throw await replay()
    const now = DateTime.now()
    if (new Date(row.code_expires_at) <= now.toJSDate()) throw invalidGrant('The code expired')

    const grant = row.oauth_grant_id ? await OauthGrant.find(row.oauth_grant_id) : null
    if (!grant) throw invalidGrant('The authorization was revoked')
    await this.principalOrInvalidGrant(grant)

    const issued = await db.transaction(async (trx) => {
      const [spent] = await trx
        .from('oauth_authorization_requests')
        .where('id', row.id)
        .whereNull('code_used_at')
        .where('code_expires_at', '>', now.toJSDate())
        .update({ code_used_at: now.toJSDate(), updated_at: now.toJSDate() }, ['id'])
      // Lost the race to a concurrent exchange of the same code: a replay.
      if (!spent) return null
      const scopes = await this.assertGrantLive(grant.id, trx)
      return this.issue(grant, scopes, trx)
    })
    if (!issued) throw await replay()
    return issued
  }

  protected async refresh(params: TokenRequest): Promise<TokenResponse> {
    const refreshToken = text(params.refresh_token)
    if (!refreshToken) throw new OAuthProtocolError('invalid_request', 'refresh_token is required')
    const clientId = text(params.client_id)

    const tokenHash = hashSecret(refreshToken)
    const known = await OauthToken.query()
      .where('token_hash', tokenHash)
      .where('kind', 'refresh')
      .preload('oauthGrant', (grant) => grant.preload('oauthClient'))
      .first()
    if (!known) throw invalidGrant('The refresh token is invalid')
    if (clientId !== undefined && clientId !== known.oauthGrant.oauthClient.clientId) {
      throw invalidGrant('The refresh token belongs to another client')
    }
    this.assertResource(params.resource)

    // The grant as it is now, not as it was preloaded (a concurrent replay
    // may have revoked it).
    const grant = await OauthGrant.find(known.oauthGrantId)
    if (!grant) throw invalidGrant('The authorization was revoked')
    await this.principalOrInvalidGrant(grant)

    const now = DateTime.now()
    const retriesSince = now.minus({ seconds: REFRESH_RETRY_SECONDS }).toJSDate()
    const issued = await db.transaction(async (trx) => {
      const unexpired = () =>
        trx.from('oauth_tokens').where('id', known.id).where('expires_at', '>', now.toJSDate())
      const [spent] = await unexpired()
        .whereNull('used_at')
        .update({ used_at: now.toJSDate() }, ['id'])
      if (!spent) {
        // Lost a race or the answer of the first use: a retry, while it is fresh.
        const [retried] = await unexpired()
          .where('used_at', '>=', retriesSince)
          .where('retry_count', '<', MAX_REFRESH_RETRIES)
          .update({ retry_count: trx.raw('retry_count + 1') }, ['id'])
        if (!retried) return null
      }
      const scopes = await this.assertGrantLive(grant.id, trx)
      return this.issue(grant, scopes, trx)
    })
    if (issued) return issued

    await known.refresh()
    if (!known.usedAt) throw invalidGrant('The refresh token expired')
    if (known.usedAt.toJSDate() < retriesSince) await GrantService.revoke(known.oauthGrantId)
    throw invalidGrant('The refresh token was already used')
  }

  /** RFC 7009: revokes the grant behind an access or refresh token; silent on anything else. */
  async revoke(params: TokenRequest): Promise<void> {
    const token = text(params.token)
    if (!token) return
    const known = await OauthToken.query()
      .where('token_hash', hashSecret(token))
      .preload('oauthGrant', (grant) => grant.preload('oauthClient'))
      .first()
    if (!known) return
    const clientId = text(params.client_id)
    if (clientId !== undefined && clientId !== known.oauthGrant.oauthClient.clientId) return
    await GrantService.revoke(known.oauthGrantId)
  }

  /**
   * The door's check of a Bearer token: an unexpired access token (never a
   * refresh token) of an unrevoked grant whose person still resolves
   * (resolveGrantPrincipal). Stamps the grant's `last_used_at` (at most
   * once a minute).
   */
  async authenticate(token: string): Promise<AuthenticatedAccess> {
    if (!token.startsWith(SECRET_PREFIXES.access)) {
      throw new AccessTokenRejected('Not an access token')
    }
    const known = await OauthToken.query()
      .where('token_hash', hashSecret(token))
      .where('kind', 'access')
      .preload('oauthGrant', (grant) => grant.preload('oauthClient'))
      .first()
    if (!known) throw new AccessTokenRejected('Unknown access token')
    if (known.expiresAt <= DateTime.now()) throw new AccessTokenRejected('The access token expired')

    let principal: McpPrincipal
    try {
      principal = await resolveGrantPrincipal(known.oauthGrant)
    } catch (error) {
      if (error instanceof GrantAccessDenied) throw new AccessTokenRejected(error.reason)
      throw error
    }

    const now = DateTime.now()
    await db
      .from('oauth_grants')
      .where('id', known.oauthGrant.id)
      .where((query) =>
        query
          .whereNull('last_used_at')
          .orWhere('last_used_at', '<', now.minus({ minutes: 1 }).toJSDate())
      )
      .update({ last_used_at: now.toJSDate() })

    return {
      principal,
      clientId: known.oauthGrant.oauthClient.clientId,
      // The grant row read just now, never a copy kept with the token.
      scopes: [...principal.scopes],
      expiresAt: Math.floor(known.expiresAt.toSeconds()),
    }
  }

  protected assertResource(value: unknown) {
    if (value === undefined || value === null) return
    const resource = oauthUrls().resource
    if (typeof value !== 'string' || !sameResource(value, resource)) {
      throw new OAuthProtocolError('invalid_target', `resource must be ${resource}`)
    }
  }

  protected async principalOrInvalidGrant(grant: OauthGrant) {
    try {
      return await resolveGrantPrincipal(grant)
    } catch (error) {
      if (error instanceof GrantAccessDenied) {
        throw invalidGrant(`The authorization no longer applies (${error.reason})`)
      }
      throw error
    }
  }

  /**
   * Inside the spend's transaction: the grant is still unrevoked, and stays
   * so until the tokens are committed (FOR SHARE blocks a concurrent
   * revoke, which then ends the new tokens too). Throwing rolls the spend
   * back: a code or refresh token of a revoked grant opens nothing anyway.
   * Answers the grant's scopes as they are now (the Settings switch may
   * have changed them since the grant was first read).
   */
  protected async assertGrantLive(
    grantId: number,
    trx: TransactionClientContract
  ): Promise<string[]> {
    const live = await trx
      .from('oauth_grants')
      .where('id', grantId)
      .whereNull('revoked_at')
      .forShare()
      .select('id', 'scopes')
      .first()
    if (!live) throw invalidGrant('The authorization was revoked')
    return knownScopes(live.scopes as string[])
  }

  /**
   * A new access + refresh token pair for the grant, in the spend's
   * transaction. `scope` is informative: /mcp reads the grant's scopes again
   * on every call.
   */
  protected async issue(
    grant: OauthGrant,
    scopes: string[],
    trx: TransactionClientContract
  ): Promise<TokenResponse> {
    const accessToken = newSecret('access')
    const refreshToken = newSecret('refresh')
    const now = DateTime.now()

    await OauthToken.createMany(
      [
        {
          oauthGrantId: grant.id,
          kind: 'access',
          tokenHash: hashSecret(accessToken),
          expiresAt: now.plus({ seconds: OAUTH_LIFETIMES.access }),
          usedAt: null,
        },
        {
          oauthGrantId: grant.id,
          kind: 'refresh',
          tokenHash: hashSecret(refreshToken),
          expiresAt: now.plus({ seconds: OAUTH_LIFETIMES.refresh }),
          usedAt: null,
        },
      ],
      { client: trx }
    )

    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: OAUTH_LIFETIMES.access,
      refresh_token: refreshToken,
      scope: scopes.join(' '),
    }
  }
}
