/**
 * Redirect URI rules of the authorization server (OAuth 2.1, RFC 8252):
 *
 * - registration: https on any host, or http on a loopback host
 *   (127.0.0.1, [::1], localhost); never a fragment or userinfo, at most
 *   2000 characters;
 * - authorize: the exact registered string, except loopback URIs, which
 *   match on any port (native apps pick a free port at run time);
 * - consent: the evidence of who the client is is the redirect URI, never
 *   the name it registered with (a client names itself): only Claude's own
 *   callbacks are Claude, anything else remote is shown as its host, and
 *   only a loopback client keeps its own name.
 */

export type RedirectUriProblem = 'invalid' | 'scheme' | 'insecure' | 'fragment' | 'userinfo'

export type ClientTrust = 'known' | 'local' | 'unknown'

const MAX_LENGTH = 2000

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost'])

/**
 * The exact callbacks that prove the client is Claude. Not the hosts: other
 * addresses on them (a page that forwards, another port) prove nothing.
 */
const KNOWN_CALLBACKS = new Map([
  ['https://claude.ai/api/mcp/auth_callback', 'Claude'],
  ['https://claude.com/api/mcp/auth_callback', 'Claude'],
])

function parse(value: string): URL | null {
  if (value.length > MAX_LENGTH || !URL.canParse(value)) return null
  return new URL(value)
}

export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname)
}

/** Why a redirect URI cannot be registered, or null when it can. */
export function redirectUriProblem(value: string): RedirectUriProblem | null {
  const url = parse(value)
  if (!url) return 'invalid'
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'scheme'
  if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) return 'insecure'
  if (url.hash || value.includes('#')) return 'fragment'
  if (url.username || url.password || value.includes('@')) return 'userinfo'
  return null
}

/** Whether the URI presented at authorize is one of the client's registered ones. */
export function redirectUriMatches(registered: readonly string[], presented: string): boolean {
  if (redirectUriProblem(presented) !== null) return false
  if (registered.includes(presented)) return true

  const url = new URL(presented)
  if (url.protocol !== 'http:' || !isLoopbackHost(url.hostname)) return false
  return registered.some((candidate) => {
    const known = parse(candidate)
    if (!known || known.protocol !== 'http:' || known.hostname !== url.hostname) return false
    return (
      known.pathname === url.pathname &&
      known.search === url.search &&
      presented.startsWith(`http://${url.host}`) &&
      candidate.startsWith(`http://${known.host}`)
    )
  })
}

/** Who the consent screen says is asking, judged by the redirect URI. */
export function clientTrust(
  redirectUri: string,
  clientName: string | null
): { trust: ClientTrust; host: string; displayName: string } {
  const { hostname, host } = new URL(redirectUri)
  const known = KNOWN_CALLBACKS.get(redirectUri)
  if (known) return { trust: 'known', host, displayName: known }
  // A program on this device may name itself; a remote host may not (a
  // self-chosen "Claude" on any other host would be a spoof).
  if (isLoopbackHost(hostname)) {
    return { trust: 'local', host: hostname, displayName: clientName?.trim() || hostname }
  }
  return { trust: 'unknown', host, displayName: host }
}

/** `uri` with `params` appended to its query (undefined values skipped). */
export function withQuery(uri: string, params: Record<string, string | undefined | null>) {
  const url = new URL(uri)
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) url.searchParams.append(key, value)
  }
  return url.toString()
}
