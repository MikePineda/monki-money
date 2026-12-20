import { errors, type HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { mcpEnabled } from '#services/oauth/oauth_config'

/**
 * The MCP kill switch (`MCP_ENABLED=false`): /mcp, the discovery documents,
 * /api/oauth/* and the consent/connections API answer 404, as if they did
 * not exist.
 */
export default class McpEnabledMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    if (!mcpEnabled()) {
      throw new errors.E_ROUTE_NOT_FOUND([ctx.request.method(), ctx.request.url()])
    }
    return next()
  }
}
