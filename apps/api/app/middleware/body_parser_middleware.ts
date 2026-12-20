import app from '@adonisjs/core/services/app'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import bodyParserConfig from '#config/bodyparser'
import AdonisBodyParserMiddleware from '@adonisjs/core/bodyparser_middleware'
import { isSessionlessRoute } from '#services/http/sessionless_routes'

/** Largest body /mcp, /api/oauth/* and the discovery routes read (a tool call is under 1 KB). */
const MACHINE_BODY_LIMIT = '64kb'

/** The configured parser with small limits, and multipart bodies never written to disk. */
const machineBodyParser = new AdonisBodyParserMiddleware({
  ...bodyParserConfig,
  json: { ...bodyParserConfig.json, limit: MACHINE_BODY_LIMIT },
  form: { ...bodyParserConfig.form, limit: MACHINE_BODY_LIMIT },
  raw: { ...bodyParserConfig.raw, limit: MACHINE_BODY_LIMIT },
  multipart: { ...bodyParserConfig.multipart, autoProcess: false },
})

/**
 * The framework's body parser (config/bodyparser.ts), with a 64 KB limit on
 * the session-less routes: anyone can call them, and the parser reads the
 * body before anything checks who is asking. Over it, 413.
 */
export default class BodyParserMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const parser = isSessionlessRoute(ctx.route?.pattern)
      ? machineBodyParser
      : await app.container.make(AdonisBodyParserMiddleware)
    return parser.handle(ctx, next)
  }
}
