import app from '@adonisjs/core/services/app'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import AdonisSessionMiddleware from '@adonisjs/session/session_middleware'
import { isSessionlessRoute } from '#services/http/sessionless_routes'

/**
 * `@adonisjs/session`'s middleware, except on session-less routes (/mcp,
 * OAuth, discovery: app/services/http/sessionless_routes.ts), where no
 * session is started, so none is read from the cookie and none is written
 * back (`ctx.session` stays undefined there).
 */
export default class SessionMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    if (isSessionlessRoute(ctx.route?.pattern)) return next()
    const session = await app.container.make(AdonisSessionMiddleware)
    return session.handle(ctx, next)
  }
}
