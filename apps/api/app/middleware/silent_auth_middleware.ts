import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { isSessionlessRoute } from '#services/http/sessionless_routes'

/**
 * Silent auth middleware can be used as a global middleware to silent check
 * if the user is logged-in or not.
 *
 * The request continues as usual, even when the user is not logged-in.
 * Session-less routes (/mcp, OAuth, discovery) have no session to check.
 */
export default class SilentAuthMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    if (!isSessionlessRoute(ctx.route?.pattern)) await ctx.auth.check()

    return next()
  }
}
