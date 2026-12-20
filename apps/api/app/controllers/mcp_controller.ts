import type { HttpContext } from '@adonisjs/core/http'
import { serveMcp } from '#mcp/http/door'

/**
 * `/mcp`, the remote MCP endpoint (POST; GET and DELETE are answered by the
 * SDK's stateless serving). Bearer access tokens only: see app/mcp/http/door.ts.
 */
export default class McpController {
  async handle(ctx: HttpContext) {
    return serveMcp(ctx)
  }
}
