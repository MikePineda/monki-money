import * as z from 'zod'
import { test } from '@japa/runner'
import limiter from '@adonisjs/limiter/services/main'
import { McpServer } from '@modelcontextprotocol/server'
import type { McpPrincipal } from '#mcp/principal'
import { toolContext } from '#mcp/tool_context'
import { createHousehold } from '#tests/helpers/household'
import { resolveGrantPrincipal } from '#services/oauth/grant_access'
import { connectServer, createGrant, type McpTestClient } from '#tests/helpers/mcp'
import { ToolError, WRITE_NOT_ALLOWED_MESSAGE } from '#mcp/tool_errors'
import { MAX_RUNNING_PER_GRANT, MAX_WAITING_PER_GRANT, toolSlots } from '#mcp/tool_slots'
import { writeOutput, writeOutputSchema } from '#mcp/write_output'
import {
  defineTool,
  MCP_WRITES_PER_HOUR_PER_GRANT,
  registerTool,
  toolAnnotations,
  type McpLogger,
} from '#mcp/tool'

/** Records every log line (the wrapper logs each call's outcome). */
function recordingLogger() {
  const lines: Array<{ context: any; message: string }> = []
  const logger: McpLogger = {
    info: (context, message) => lines.push({ context, message }),
    error: (context, message) => lines.push({ context, message }),
  }
  return { logger, lines }
}

/**
 * A write tool that exists only in this spec (never registered in
 * production): counts its runs and changes nothing.
 */
function fakeWriteTool() {
  const runs = { count: 0 }
  const tool = defineTool({
    name: 'fake_write',
    title: 'Fake write',
    description: 'A test-only write tool that changes nothing at all.',
    access: 'write',
    annotations: { destructiveHint: false, idempotentHint: true },
    input: z.object({}),
    output: writeOutput,
    async run() {
      runs.count++
      return { changed: [], skipped: [] }
    },
  })
  return { tool, runs }
}

/** A fresh server with only the fake write tool, for `principal`. */
async function connectFake(principal: McpPrincipal, logger?: McpLogger) {
  const { tool, runs } = fakeWriteTool()
  const server = new McpServer({ name: 'monkimoney-test', version: '1.0.0' })
  registerTool(server, toolContext(principal), logger ?? recordingLogger().logger, tool)
  return { mcp: await connectServer(server), runs }
}

async function grantPrincipal(scopes: string[]) {
  const fixture = await createHousehold()
  const grant = await createGrant(fixture, fixture.owner, { scopes })
  return { fixture, grant, principal: await resolveGrantPrincipal(grant) }
}

/** Whether a call of the fake write tool answered an error. */
async function refused(mcp: McpTestClient) {
  const answer = await mcp.call('fake_write')
  return answer.isError
}

const capKey = (grantId: number) => `mcp_write_${grantId}`
const capLimiter = () =>
  limiter.use({ requests: MCP_WRITES_PER_HOUR_PER_GRANT, duration: '1 hour' })

test.group('MCP: write tools gate', (group) => {
  group.each.setup(() => limiter.clear())

  test('test_write_tool_without_write_scope_is_refused_before_running', async ({ assert }) => {
    const { principal } = await grantPrincipal(['read'])
    const { logger, lines } = recordingLogger()
    const { mcp, runs } = await connectFake(principal, logger)

    const answer = await mcp.call('fake_write')

    assert.isTrue(answer.isError)
    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.include(answer.text, 'Settings > Connections')
    assert.equal(runs.count, 0)
    assert.equal(lines.at(-1)?.context.mcp.errorCode, 'write_not_allowed')
    await mcp.close()
  })

  test('test_write_tool_runs_with_the_write_scope', async ({ assert }) => {
    const { principal } = await grantPrincipal(['read', 'write'])
    const { mcp, runs } = await connectFake(principal)

    const data = await mcp.data('fake_write')

    assert.deepEqual(data, { changed: [], skipped: [] })
    assert.equal(runs.count, 1)
    await mcp.close()
  })

  test('test_write_tool_is_refused_once_write_is_switched_off_on_the_grant', async ({ assert }) => {
    const { grant, principal } = await grantPrincipal(['read', 'write'])
    const first = await connectFake(principal)
    assert.isFalse(await refused(first.mcp))
    await first.mcp.close()

    grant.scopes = ['read']
    await grant.save()
    // The door resolves the principal again on every /mcp call.
    const next = await connectFake(await resolveGrantPrincipal(grant))
    const answer = await next.mcp.call('fake_write')

    assert.isTrue(answer.isError)
    assert.equal(answer.text, WRITE_NOT_ALLOWED_MESSAGE)
    assert.equal(next.runs.count, 0)
    await next.mcp.close()
  })

  test('test_write_cap_refuses_the_61st_write_call_of_the_hour', async ({ assert }) => {
    const { principal } = await grantPrincipal(['read', 'write'])
    const other = await grantPrincipal(['read', 'write'])
    const { logger, lines } = recordingLogger()
    const { mcp, runs } = await connectFake(principal, logger)

    for (let call = 0; call < MCP_WRITES_PER_HOUR_PER_GRANT; call++) {
      assert.isFalse(await refused(mcp), `call ${call + 1}`)
    }
    const answer = await mcp.call('fake_write')

    assert.equal(MCP_WRITES_PER_HOUR_PER_GRANT, 60)
    assert.isTrue(answer.isError)
    assert.match(answer.text, /^Too many changes in the last hour\. Try again in \d+ minutes\.$/)
    assert.equal(runs.count, 60)
    assert.equal(lines.at(-1)?.context.mcp.errorCode, 'write_rate_limited')
    // The cap is per grant: another connection still writes.
    const elsewhere = await connectFake(other.principal)
    assert.isFalse(await refused(elsewhere.mcp))
    await elsewhere.mcp.close()
    await mcp.close()
  })

  test('test_calls_refused_for_scope_do_not_count_against_the_write_cap', async ({ assert }) => {
    const { grant, principal } = await grantPrincipal(['read'])
    const { mcp } = await connectFake(principal)
    for (let call = 0; call < 5; call++) {
      assert.isTrue(await refused(mcp))
    }
    await mcp.close()

    assert.equal(await capLimiter().remaining(capKey(grant.id)), MCP_WRITES_PER_HOUR_PER_GRANT)

    grant.scopes = ['read', 'write']
    await grant.save()
    const next = await connectFake(await resolveGrantPrincipal(grant))
    assert.isFalse(await refused(next.mcp))
    assert.equal(await capLimiter().remaining(capKey(grant.id)), MCP_WRITES_PER_HOUR_PER_GRANT - 1)
    await next.mcp.close()
  })

  test('test_calls_refused_as_busy_do_not_count_against_the_write_cap', async ({ assert }) => {
    const { grant, principal } = await grantPrincipal(['read', 'write'])
    const { logger, lines } = recordingLogger()
    const { mcp, runs } = await connectFake(principal, logger)
    // Every slot of the grant taken and its queue full.
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const held = Array.from({ length: MAX_RUNNING_PER_GRANT + MAX_WAITING_PER_GRANT }, () =>
      toolSlots.run(grant.id, () => gate)
    )

    const answer = await mcp.call('fake_write')

    assert.isTrue(answer.isError)
    assert.equal(lines.at(-1)?.context.mcp.errorCode, 'busy')
    assert.equal(runs.count, 0)
    assert.equal(await capLimiter().remaining(capKey(grant.id)), MCP_WRITES_PER_HOUR_PER_GRANT)

    release()
    await Promise.all(held)
    assert.isFalse(await refused(mcp))
    assert.equal(await capLimiter().remaining(capKey(grant.id)), MCP_WRITES_PER_HOUR_PER_GRANT - 1)
    await mcp.close()
  })

  test('test_write_tool_annotations_are_not_read_only_and_take_the_tools_hints', async ({
    assert,
  }) => {
    const { principal } = await grantPrincipal(['read'])
    const { mcp } = await connectFake(principal)

    const { tools } = await mcp.client.listTools()

    assert.deepEqual(tools[0].annotations, {
      title: 'Fake write',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    })
    await mcp.close()
  })

  test('test_write_tool_without_hints_is_destructive_and_not_idempotent', ({ assert }) => {
    const bare = defineTool({
      name: 'bare_write',
      title: 'Bare write',
      description: 'A test-only write tool without hints.',
      access: 'write',
      input: z.object({}),
      output: writeOutput,
      async run() {
        return { changed: [], skipped: [] }
      },
    })

    assert.deepEqual(toolAnnotations(bare), {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    })
  })

  test('test_rate_limited_message_counts_whole_minutes', ({ assert }) => {
    assert.equal(
      ToolError.writeRateLimited(30).message,
      'Too many changes in the last hour. Try again in 1 minute.'
    )
    assert.equal(
      ToolError.writeRateLimited(3599).message,
      'Too many changes in the last hour. Try again in 60 minutes.'
    )
    assert.equal(ToolError.writeRateLimited(61).code, 'write_rate_limited')
  })

  test('test_write_output_schema_keeps_only_its_named_fields', ({ assert }) => {
    const schema = writeOutputSchema({ created: z.number() })

    const parsed = schema.parse({
      changed: [],
      skipped: [{ transactionId: 4, reason: 'transfer', secret: 'x' }],
      created: 1,
      extra: true,
    })

    assert.deepEqual(parsed, {
      changed: [],
      skipped: [{ transactionId: 4, reason: 'transfer' }],
      created: 1,
    })
  })
})
