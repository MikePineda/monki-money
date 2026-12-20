import app from '@adonisjs/core/services/app'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import AdonisShieldMiddleware from '@adonisjs/shield/shield_middleware'
import { isSessionlessRoute } from '#services/http/sessionless_routes'

let sessionless: AdonisShieldMiddleware | undefined

/** Shield with the same headers but without CSRF (which needs a session and sets a cookie). */
async function sessionlessShield() {
  if (!sessionless) {
    const manager = await app.container.make('encryption')
    const encryption = manager.use()
    sessionless = new AdonisShieldMiddleware(
      { ...app.config.get('shield', {}), csrf: { enabled: false } },
      encryption
    )
  }
  return sessionless
}

/**
 * `@adonisjs/shield`'s middleware. On session-less routes (/mcp, OAuth,
 * discovery) the security headers stay but CSRF stands aside: it would
 * start a session and set the XSRF-TOKEN cookie, and those callers are not
 * browsers holding a session. Everywhere else CSRF applies as configured
 * in config/shield.ts.
 */
export default class ShieldMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const shield = isSessionlessRoute(ctx.route?.pattern)
      ? await sessionlessShield()
      : await app.container.make(AdonisShieldMiddleware)
    return shield.handle(ctx, next)
  }
}
