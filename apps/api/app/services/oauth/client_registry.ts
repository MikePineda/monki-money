import { randomBytes } from 'node:crypto'
import OauthClient from '#models/oauth_client'
import { OAuthProtocolError } from '#services/oauth/oauth_error'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import {
  GRANTED_SCOPES,
  MAX_REDIRECT_URIS_BYTES,
  MAX_UNGRANTED_CLIENTS,
  UNGRANTED_CLIENT_HOURS,
} from '#services/oauth/oauth_config'
import { redirectUriProblem } from '#domain/oauth/redirect_uri'

/** At most this many redirect URIs per client (and MAX_REDIRECT_URIS_BYTES in total). */
const MAX_REDIRECT_URIS = 10

const CLIENT_NAME_MAX = 200

const SUPPORTED_GRANT_TYPES = ['authorization_code', 'refresh_token']

/** The registration request (RFC 7591 §2) as the body parser hands it over. */
export interface RegistrationRequest {
  redirect_uris?: unknown
  client_name?: unknown
  token_endpoint_auth_method?: unknown
  grant_types?: unknown
  response_types?: unknown
  scope?: unknown
}

/** The registration response (RFC 7591 §3.2.1). */
export interface RegistrationResponse {
  client_id: string
  client_id_issued_at: number
  client_name?: string
  redirect_uris: string[]
  grant_types: string[]
  response_types: string[]
  token_endpoint_auth_method: 'none'
  scope: string
}

function stringList(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) return null
  return value as string[]
}

/**
 * Dynamic client registration (RFC 7591), public clients only: no secret,
 * `token_endpoint_auth_method: none`. Redirect URIs follow
 * app/domain/oauth/redirect_uri.ts. A client may ask for any scope: it is
 * never tied to what it registered with (the grant decides, today `read`),
 * so a later `write` does not need the connector added again.
 */
export default class ClientRegistry {
  async register(body: RegistrationRequest): Promise<RegistrationResponse> {
    const redirectUris = stringList(body.redirect_uris)
    if (!redirectUris || redirectUris.length === 0) {
      throw new OAuthProtocolError(
        'invalid_redirect_uri',
        'redirect_uris must list at least one URI'
      )
    }
    if (redirectUris.length > MAX_REDIRECT_URIS) {
      throw new OAuthProtocolError('invalid_redirect_uri', 'Too many redirect_uris')
    }
    if (Buffer.byteLength(JSON.stringify(redirectUris)) > MAX_REDIRECT_URIS_BYTES) {
      throw new OAuthProtocolError(
        'invalid_redirect_uri',
        `redirect_uris may total at most ${MAX_REDIRECT_URIS_BYTES} bytes`
      )
    }
    for (const uri of redirectUris) {
      const problem = redirectUriProblem(uri)
      if (problem) {
        throw new OAuthProtocolError(
          'invalid_redirect_uri',
          `Redirect URI refused (${problem}): use https, or http on a loopback host, without fragment or userinfo`
        )
      }
    }

    const method = body.token_endpoint_auth_method
    if (method !== undefined && method !== null && method !== 'none') {
      throw new OAuthProtocolError(
        'invalid_client_metadata',
        'Only public clients are supported: token_endpoint_auth_method must be none'
      )
    }
    const grantTypes = body.grant_types === undefined ? null : stringList(body.grant_types)
    if (
      body.grant_types !== undefined &&
      (!grantTypes || grantTypes.some((type) => !SUPPORTED_GRANT_TYPES.includes(type)))
    ) {
      throw new OAuthProtocolError(
        'invalid_client_metadata',
        'grant_types may only contain authorization_code and refresh_token'
      )
    }
    const responseTypes = body.response_types === undefined ? null : stringList(body.response_types)
    if (
      body.response_types !== undefined &&
      (!responseTypes || responseTypes.some((t) => t !== 'code'))
    ) {
      throw new OAuthProtocolError(
        'invalid_client_metadata',
        'response_types may only contain code'
      )
    }
    const rawName = body.client_name
    if (rawName !== undefined && rawName !== null && typeof rawName !== 'string') {
      throw new OAuthProtocolError('invalid_client_metadata', 'client_name must be a string')
    }
    const clientName =
      typeof rawName === 'string' && rawName.trim()
        ? rawName.trim().slice(0, CLIENT_NAME_MAX)
        : null

    await this.assertRoomForAnotherClient()

    const client = await OauthClient.create({
      clientId: `mm_client_${randomBytes(18).toString('base64url')}`,
      clientName,
      redirectUris,
      lastGrantedAt: null,
    })

    return {
      client_id: client.clientId,
      client_id_issued_at: Math.floor(client.createdAt.toSeconds()),
      ...(clientName ? { client_name: clientName } : {}),
      redirect_uris: redirectUris,
      grant_types: SUPPORTED_GRANT_TYPES,
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: GRANTED_SCOPES.join(' '),
    }
  }

  /**
   * A global ceiling on clients registered in the last
   * UNGRANTED_CLIENT_HOURS that nobody approved: per-IP limits stay
   * generous (Claude users share egress addresses), so this is what bounds
   * the rows anonymous callers can create. Pruning deletes them after that
   * window, so the door reopens by itself.
   */
  protected async assertRoomForAnotherClient() {
    const since = DateTime.now().minus({ hours: UNGRANTED_CLIENT_HOURS }).toJSDate()
    const row: { total: string | number } | null = await db
      .from('oauth_clients')
      .whereNull('last_granted_at')
      .where('created_at', '>=', since)
      .count('* as total')
      .first()
    if (Number(row?.total ?? 0) >= MAX_UNGRANTED_CLIENTS) {
      throw new OAuthProtocolError(
        'temporarily_unavailable',
        'Too many clients are waiting for approval; try again later',
        60 * 60
      )
    }
  }
}
