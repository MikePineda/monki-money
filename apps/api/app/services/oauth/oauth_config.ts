import env from '#start/env'
import type { McpScope } from '#mcp/principal'

/**
 * Lifetimes of what the authorization server hands out, in seconds
 * (docs/CONTRACTS.md "MCP connector").
 */
export const OAUTH_LIFETIMES = {
  /** A parked authorize request waiting on the consent screen. */
  request: 15 * 60,
  /** An authorization code. */
  code: 5 * 60,
  /** An access token (opens /mcp). */
  access: 60 * 60,
  /** A refresh token (rotated on every use). */
  refresh: 60 * 24 * 60 * 60,
} as const

/**
 * A refresh token presented again within this many seconds of its first use
 * is a retry (a lost response, two parallel refreshes), not a theft.
 */
export const REFRESH_RETRY_SECONDS = 60

/** Extra pairs the retries of one refresh token may get, however many arrive in that window. */
export const MAX_REFRESH_RETRIES = 3

/** Active grants a person may have; approving one more revokes the least recently used. */
export const MAX_GRANTS_PER_USER = 10

/** A registered client nobody approved is deleted after this many hours. */
export const UNGRANTED_CLIENT_HOURS = 24

/**
 * At most this many clients that nobody approved yet; registering one more
 * deletes the oldest (a ceiling on what anonymous callers can make the
 * database keep, whatever their IPs). Evicting rather than refusing: a flood
 * must not keep everyone else from connecting until the next day.
 */
export const MAX_UNGRANTED_CLIENTS = 5000

/** Pending (undecided, unexpired) authorize requests per client; parking one more evicts the oldest. */
export const MAX_PENDING_REQUESTS_PER_CLIENT = 20

/** Total size of a client's `redirect_uris`, serialized as JSON. */
export const MAX_REDIRECT_URIS_BYTES = 4096

/** Revoked grants are kept this many days (Settings history, audit), then deleted. */
export const REVOKED_GRANT_DAYS = 30

/**
 * Scopes every approved request gets, whatever the client asked for. `write`
 * and `import` are added only by the person (the consent switches or
 * Settings > Connections, see `grantScopes`), never by the client's `scope`
 * parameter.
 */
export const GRANTED_SCOPES: readonly McpScope[] = ['read']

/** The switches a person sets on a grant (both off unless said). */
export interface ScopeSwitches {
  write?: boolean
  import?: boolean
}

/**
 * A grant's scopes: `read`, plus `write` and `import` when the person
 * switched them on, always in MCP_SCOPES order.
 */
export function grantScopes(switches: ScopeSwitches = {}): McpScope[] {
  return [
    'read',
    ...(switches.write === true ? (['write'] as const) : []),
    ...(switches.import === true ? (['import'] as const) : []),
  ]
}

/**
 * Scopes advertised in the discovery documents: `read` only, although
 * MCP_SCOPES knows `write` and `import`. Both are permissions the person
 * switches on in monkimoney, not something a client requests: advertising
 * them makes clients ask for them, and some run authorization again when
 * the token comes back without them. /mcp never answers 403 `insufficient_scope`, so there is no
 * step-up to advertise.
 */
export const SUPPORTED_SCOPES: string[] = ['read']

/** The kill switch (`MCP_ENABLED`, default on). */
export function mcpEnabled(): boolean {
  return env.get('MCP_ENABLED') ?? true
}

/**
 * Every public URL of the authorization server and the MCP resource, from
 * `APP_URL` (domains never live in code). The issuer is the bare origin.
 */
export function oauthUrls() {
  const origin = new URL(env.get('APP_URL')).origin
  return {
    origin,
    issuer: origin,
    resource: `${origin}/mcp`,
    resourceMetadata: `${origin}/.well-known/oauth-protected-resource/mcp`,
    authorize: `${origin}/api/oauth/authorize`,
    token: `${origin}/api/oauth/token`,
    register: `${origin}/api/oauth/register`,
    revoke: `${origin}/api/oauth/revoke`,
    consent: `${origin}/connect`,
  }
}
