import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import OauthGrant from '#models/oauth_grant'
import OauthToken from '#models/oauth_token'
import OauthClient from '#models/oauth_client'
import type { McpPrincipal } from '#mcp/principal'
import { sameResource } from '#domain/oauth/resource'
import GrantService from '#services/oauth/grant_service'
import { OAuthProtocolError } from '#services/oauth/oauth_error'
import { isCodeVerifier, pkceS256Matches } from '#domain/oauth/pkce'
import { OAUTH_LIFETIMES, oauthUrls } from '#services/oauth/oauth_config'
import { hashSecret, newSecret, SECRET_PREFIXES } from '#domain/oauth/secrets'
import { GrantAccessDenied, resolveGrantPrincipal } from '#services/oauth/grant_access'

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
 * Replays (docs/CONTRACTS.md "Retries and replays"): strict OAuth 2.1. A
 * code works once; a refresh token works once and is rotated. Spending is
 * one conditional UPDATE (`... WHERE used_at IS NULL RETURNING`), so two
 * racing requests get exactly one success. Presenting a code or a refresh
 * token that was already spent is treated as theft: `invalid_grant` and the
 * whole grant is revoked. No grace window: only hashes are stored, so a
 * retry could only be answered with new tokens, which is what rotation is
 * there to prevent; a client that lost a response reconnects.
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

    const now = DateTime.now()
    const codeHash = hashSecret(code)
    // Committed on its own: a failed check below still burns the code.
    const [spent] = await db
      .from('oauth_authorization_requests')
      .where('code_hash', codeHash)
      .whereNull('code_used_at')
      .update({ code_used_at: now.toJSDate(), updated_at: now.toJSDate() }, [
        'oauth_client_id',
        'oauth_grant_id',
        'redirect_uri',
        'code_challenge',
        'code_expires_at',
        'resource',
      ])

    if (!spent) {
      const replayed = await db
        .from('oauth_authorization_requests')
        .where('code_hash', codeHash)
        .whereNotNull('code_used_at')
        .select('oauth_grant_id')
        .first()
      if (replayed?.oauth_grant_id) await GrantService.revoke(replayed.oauth_grant_id)
      throw invalidGrant('The code is invalid, expired or was already used')
    }

    if (spent.oauth_client_id !== client.id)
      throw invalidGrant('The code belongs to another client')
    if (new Date(spent.code_expires_at) <= now.toJSDate()) throw invalidGrant('The code expired')
    const redirectUri = text(params.redirect_uri)
    if (redirectUri !== undefined && redirectUri !== spent.redirect_uri) {
      throw invalidGrant('redirect_uri does not match the authorization request')
    }
    if (!isCodeVerifier(verifier) || !pkceS256Matches(verifier, spent.code_challenge)) {
      throw invalidGrant('code_verifier does not match the code_challenge')
    }
    this.assertResource(params.resource)

    const grant = spent.oauth_grant_id ? await OauthGrant.find(spent.oauth_grant_id) : null
    if (!grant) throw invalidGrant('The authorization was revoked')
    await this.principalOrInvalidGrant(grant)

    return this.issue(grant)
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

    const now = DateTime.now()
    const [spent] = await db
      .from('oauth_tokens')
      .where('id', known.id)
      .whereNull('used_at')
      .where('expires_at', '>', now.toJSDate())
      .update({ used_at: now.toJSDate() }, ['id'])
    if (!spent) {
      if (known.usedAt || (await this.wasSpent(known.id))) {
        await GrantService.revoke(known.oauthGrantId)
        throw invalidGrant('The refresh token was already used')
      }
      throw invalidGrant('The refresh token expired')
    }

    await this.principalOrInvalidGrant(known.oauthGrant)
    return this.issue(known.oauthGrant)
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
      scopes: [...known.oauthGrant.scopes],
      expiresAt: Math.floor(known.expiresAt.toSeconds()),
    }
  }

  protected async wasSpent(tokenId: number) {
    const row = await db.from('oauth_tokens').where('id', tokenId).select('used_at').first()
    return Boolean(row?.used_at)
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

  /** A new access + refresh token pair for the grant. */
  protected async issue(grant: OauthGrant): Promise<TokenResponse> {
    const accessToken = newSecret('access')
    const refreshToken = newSecret('refresh')
    const now = DateTime.now()

    await OauthToken.createMany([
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
    ])

    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: OAUTH_LIFETIMES.access,
      refresh_token: refreshToken,
      scope: grant.scopes.join(' '),
    }
  }
}
