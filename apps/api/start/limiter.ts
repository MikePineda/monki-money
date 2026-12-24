/*
|--------------------------------------------------------------------------
| HTTP throttles
|--------------------------------------------------------------------------
|
| Route-level throttles. The auth endpoints use the stricter
| `authAttempts()` limiter directly in their controllers (failures only,
| per IP + email). Keys use `clientIp(ctx)` (CF-Connecting-IP), never a
| client-supplied X-Forwarded-For.
|
*/

import limiter from '@adonisjs/limiter/services/main'
import type { HttpContext } from '@adonisjs/core/http'
import { clientIp } from '#services/http/client_ip'
import { ipRateKey } from '#services/http/ip_rate_key'

/** The logged-in user, or the client IP for guests. */
function userOrIp(ctx: HttpContext) {
  return ctx.auth.user ? `user_${ctx.auth.user.id}` : `ip_${clientIp(ctx)}`
}

/** 300 requests per minute per logged-in user (per IP for guests). */
export const apiThrottle = limiter.define('api', (ctx) => {
  return limiter.allowRequests(300).every('1 minute').usingKey(userOrIp(ctx))
})

/** Presigned direct uploads: 30 per minute per user. */
export const uploadsThrottle = limiter.define('uploads', (ctx) => {
  return limiter.allowRequests(30).every('1 minute').usingKey(userOrIp(ctx))
})

/** Receipt scans (one vision model call each): 10 per minute per user. */
export const receiptScansThrottle = limiter.define('receipt_scans', (ctx) => {
  return limiter.allowRequests(10).every('1 minute').usingKey(userOrIp(ctx))
})

/*
 * OAuth and MCP. Many Claude users share Anthropic's egress addresses, so
 * the per-IP caps of the endpoints Claude's servers call are generous; /mcp
 * is also limited per grant once the token is verified (app/mcp/http/door.ts).
 */

/** Per client IP; an IPv6 client is keyed on its /64 (`ipRateKey`). */
const ipKey = (ctx: HttpContext) => `ip_${ipRateKey(clientIp(ctx))}`

/** Dynamic client registration: 300 per minute per IP. */
export const oauthRegisterThrottle = limiter.define('oauth_register', (ctx) => {
  return limiter.allowRequests(300).every('1 minute').usingKey(ipKey(ctx))
})

/** Token and revocation endpoints: 600 per minute per IP. */
export const oauthTokenThrottle = limiter.define('oauth_token', (ctx) => {
  return limiter.allowRequests(600).every('1 minute').usingKey(ipKey(ctx))
})

/** The authorize endpoint (a browser navigation): 120 per minute per IP. */
export const oauthAuthorizeThrottle = limiter.define('oauth_authorize', (ctx) => {
  return limiter.allowRequests(120).every('1 minute').usingKey(ipKey(ctx))
})

/** /mcp before the token is checked: 1200 per minute per IP (shared egress). */
export const mcpThrottle = limiter.define('mcp', (ctx) => {
  return limiter.allowRequests(1200).every('1 minute').usingKey(ipKey(ctx))
})
