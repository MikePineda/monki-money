import type * as z from 'zod'
import { performance } from 'node:perf_hooks'
import type { CallToolResult, McpServer, ToolCallback } from '@modelcontextprotocol/server'
import type { ToolContext } from '#mcp/tool_context'
import { toolSlots } from '#mcp/tool_slots'
import { toToolError } from '#mcp/tool_errors'

/** The two log levels the tools use (the app logger, or a test double). */
export interface McpLogger {
  info(context: object, message: string): void
  error(context: object, message: string): void
}

/**
 * One read-only tool: its schemas and what it answers. `run` returns a
 * typed projection (an allowlist of fields, built field by field); the
 * output schema then parses it, which drops any key it does not name.
 */
export interface ToolDefinition<Input extends z.ZodObject, Output extends z.ZodObject> {
  name: string
  title: string
  description: string
  input: Input
  output: Output
  run(args: z.output<Input>, ctx: ToolContext): Promise<z.input<Output>>
}

export function defineTool<Input extends z.ZodObject, Output extends z.ZodObject>(
  tool: ToolDefinition<Input, Output>
): ToolDefinition<Input, Output> {
  return tool
}

/** Every tool only reads, the same arguments give the same answer, and nothing leaves the app. */
const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const

/**
 * Registers `tool` behind the one wrapper every tool shares: it waits for one
 * of the grant's slots (app/mcp/tool_slots.ts), answers the
 * structured content plus the same JSON as text, maps failures to a short
 * message (`isError`), and logs each call (who, which tool, how long, the
 * outcome), never its arguments or its answer.
 */
export function registerTool<Input extends z.ZodObject, Output extends z.ZodObject>(
  server: McpServer,
  ctx: ToolContext,
  logger: McpLogger,
  tool: ToolDefinition<Input, Output>
) {
  const call = async (args: z.output<Input>): Promise<CallToolResult> => {
    const started = performance.now()
    const who = {
      tool: tool.name,
      userId: ctx.principal.user.id,
      householdId: ctx.principal.household.id,
      grantId: ctx.principal.grantId,
    }
    const durationMs = () => Math.round(performance.now() - started)

    try {
      const structuredContent = (await toolSlots.run(who.grantId, async () =>
        tool.output.parse(await tool.run(args, ctx))
      )) as Record<string, unknown>
      logger.info({ mcp: { ...who, durationMs: durationMs(), outcome: 'ok' } }, 'mcp tool call')
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(structuredContent) }],
        structuredContent,
      }
    } catch (error) {
      const failure = toToolError(error)
      if (failure.code === 'internal') {
        logger.error({ mcp: who, err: error }, 'mcp tool failed')
      }
      logger.info(
        {
          mcp: { ...who, durationMs: durationMs(), outcome: 'error', errorCode: failure.code },
        },
        'mcp tool call'
      )
      return { isError: true, content: [{ type: 'text' as const, text: failure.message }] }
    }
  }

  server.registerTool(
    tool.name,
    {
      title: tool.title,
      description: tool.description,
      inputSchema: tool.input,
      outputSchema: tool.output,
      annotations: { title: tool.title, ...READ_ONLY },
    },
    // The SDK parses the arguments with `tool.input` before this runs.
    call as unknown as ToolCallback<Input>
  )
}
