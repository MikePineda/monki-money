import { McpServer } from '@modelcontextprotocol/server'
import * as z from 'zod'
import type { McpPrincipal } from '#mcp/principal'

/**
 * Builds one fresh MCP server for one request (createMcpHandler is
 * stateless). PLACEHOLDER owned by the tools package: it registers a
 * minimal `get_overview` so the door can be tested end to end; the tools
 * package replaces this file with the real tool set and instructions.
 */
export function createMcpServer(principal: McpPrincipal): McpServer {
  const server = new McpServer({ name: 'monkimoney', version: '1.0.0' })
  server.registerTool(
    'get_overview',
    {
      title: 'Household overview',
      description: 'Placeholder overview of the household.',
      inputSchema: z.object({}),
      outputSchema: z.object({ currency: z.string() }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async () => {
      const structuredContent = { currency: principal.household.currencyCode }
      return {
        content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
        structuredContent,
      }
    }
  )
  return server
}
