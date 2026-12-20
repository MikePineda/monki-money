import type * as z from 'zod'
import { performance } from 'node:perf_hooks'
import type { CallToolResult, McpServer, ToolCallback } from '@modelcontextprotocol/server'
import type { ToolContext } from '#mcp/tool_context'
import { toolSlots } from '#mcp/tool_slots'
import { errors as limiterErrors } from '@adonisjs/limiter'
import limiter from '@adonisjs/limiter/services/main'
import { ToolError, toToolError } from '#mcp/tool_errors'

/** The two log levels the tools use (the app logger, or a test double). */
export interface McpLogger {
  info(context: object, message: string): void
  error(context: object, message: string): void
}

/** Write-tool calls one grant may make per hour (`write_rate_limited` past it). */
export const MCP_WRITES_PER_HOUR_PER_GRANT = 60

/** `read` tools only read; `write` tools change the household's ledger. */
export type ToolAccess = 'read' | 'write'

/** The hints that differ between write tools (the others are fixed). */
export interface WriteToolHints {
  /** It may overwrite what is there (a category, split lines). Default true. */
  destructiveHint?: boolean
  /** Repeating the same call changes nothing more. Default false. */
  idempotentHint?: boolean
}

interface ToolBase<Input extends z.ZodObject, Output extends z.ZodObject> {
  name: string
  title: string
  description: string
  input: Input
  output: Output
  run(args: z.output<Input>, ctx: ToolContext): Promise<z.input<Output>>
}

/**
 * One tool: its schemas, whether it writes, and what it answers. `run`
 * returns a typed projection (an allowlist of fields, built field by
 * field); the output schema then parses it, which drops any key it does
 * not name. A `write` tool is always listed, but runs only for a grant
 * with the `write` scope and within the grant's hourly write cap.
 */
export type ToolDefinition<Input extends z.ZodObject, Output extends z.ZodObject> = ToolBase<
  Input,
  Output
> &
  ({ access: 'read'; annotations?: never } | { access: 'write'; annotations?: WriteToolHints })

export function defineTool<Input extends z.ZodObject, Output extends z.ZodObject>(
  tool: ToolDefinition<Input, Output>
): ToolDefinition<Input, Output> {
  return tool
}

/** A read tool only reads, the same arguments give the same answer, and nothing leaves the app. */
const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const

/**
 * The MCP annotations of `tool`: read tools are read-only; write tools
 * change only monkimoney (never the open world) and say per tool whether
 * they may overwrite and whether a repeat is harmless.
 */
export function toolAnnotations(tool: ToolDefinition<z.ZodObject, z.ZodObject>) {
  if (tool.access === 'read') return { ...READ_ONLY }
  return {
    readOnlyHint: false,
    destructiveHint: tool.annotations?.destructiveHint ?? true,
    idempotentHint: tool.annotations?.idempotentHint ?? false,
    openWorldHint: false,
  }
}

/**
 * Lets a write call through the scope gate, or throws what the model reads:
 * without the grant's `write` scope nothing runs and nothing is counted.
 */
function assertWriteScope(ctx: ToolContext) {
  if (!ctx.principal.scopes.includes('write')) throw ToolError.writeNotAllowed()
}

/**
 * Counts a write call against the grant's hourly cap (shared limiter
 * store, so it holds across replicas), or throws `write_rate_limited`.
 * Called inside the grant's slot, just before the work: a call refused as
 * busy never counts.
 */
async function consumeWriteCap(ctx: ToolContext) {
  try {
    await limiter
      .use({ requests: MCP_WRITES_PER_HOUR_PER_GRANT, duration: '1 hour' })
      .consume(`mcp_write_${ctx.principal.grantId}`)
  } catch (error) {
    if (error instanceof limiterErrors.E_TOO_MANY_REQUESTS) {
      throw ToolError.writeRateLimited(error.response.availableIn)
    }
    throw error
  }
}

/**
 * Registers `tool` behind the one wrapper every tool shares: a write tool
 * first passes the scope gate; then every tool waits for one of the
 * grant's slots (app/mcp/tool_slots.ts), where a write tool's call counts
 * against the write cap just before it runs; it answers the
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
      if (tool.access === 'write') assertWriteScope(ctx)
      const structuredContent = (await toolSlots.run(who.grantId, async () => {
        if (tool.access === 'write') await consumeWriteCap(ctx)
        return tool.output.parse(await tool.run(args, ctx))
      })) as Record<string, unknown>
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
      annotations: { title: tool.title, ...toolAnnotations(tool) },
    },
    // The SDK parses the arguments with `tool.input` before this runs.
    call as unknown as ToolCallback<Input>
  )
}
