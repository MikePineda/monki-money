import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

/**
 * Routes whose responses can carry an authorization code or a token (or
 * belong to the exchange that does): nobody may keep any of their
 * responses, errors included (RFC 6749 §5.1, OAuth 2.1 §4.1.2).
 */
export const NO_STORE_ROUTES: ReadonlySet<string> = new Set([
  'oauth_server.authorize',
  'oauth_server.token',
  'oauth_server.register',
  'oauth_server.revoke',
  'oauth.requests.approve',
  'oauth.requests.deny',
])

/**
 * Sets `Cache-Control: no-store` and `Pragma: no-cache` before anything
 * else runs on those routes (first in the router stack, before the body
 * parser), so a body-parser failure, a throttle, the kill switch, an auth
 * or household refusal and the controller's own answer all carry it.
 * Decided on the matched route's name, never on the raw URL.
 */
export default class NoStoreMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    if (ctx.route?.name && NO_STORE_ROUTES.has(ctx.route.name)) {
      ctx.response.header('Cache-Control', 'no-store')
      ctx.response.header('Pragma', 'no-cache')
    }
    return next()
  }
}
