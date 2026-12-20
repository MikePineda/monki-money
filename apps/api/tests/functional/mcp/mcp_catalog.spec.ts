import { test } from '@japa/runner'
import { createHousehold } from '#tests/helpers/household'
import { connectMcp, principalFor } from '#tests/helpers/mcp'

/** The tool set, pinned: a new or renamed tool changes this list on purpose. */
const TOOLS: Record<string, string> = {
  get_overview: 'Household overview',
  get_month: 'Month report',
  get_trend: 'Monthly trend',
  get_category_detail: 'Category detail',
  list_categories: 'Categories',
  search_transactions: 'Search transactions',
  list_goals: 'Savings goals',
  list_recurring: 'Recurring payments',
  list_tags: 'Tags',
  get_tag_detail: 'Tag detail',
  get_month_summary: 'Stored monthly summary',
  find_receipt_matches: 'Find receipt matches',
  save_receipt: 'Save receipt',
  add_transaction: 'Add a transaction',
  categorize_transactions: 'Categorise transactions',
  tag_transactions: 'Tag transactions',
}

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
}

/** The write tools' hints, pinned per tool (everything else is read-only). */
const WRITE_HINTS: Record<string, { destructiveHint: boolean; idempotentHint: boolean }> = {
  save_receipt: { destructiveHint: true, idempotentHint: true },
  add_transaction: { destructiveHint: false, idempotentHint: true },
  categorize_transactions: { destructiveHint: true, idempotentHint: true },
  tag_transactions: { destructiveHint: true, idempotentHint: true },
}

test.group('MCP: tool catalogue', () => {
  test('test_server_lists_exactly_the_tools_with_titles_and_annotations', async ({ assert }) => {
    const fixture = await createHousehold()
    const mcp = await connectMcp(principalFor(fixture, fixture.owner))

    const { tools } = await mcp.client.listTools()

    assert.deepEqual(
      Object.fromEntries(tools.map((tool) => [tool.name, tool.title])),
      TOOLS,
      'names and titles'
    )
    for (const tool of tools) {
      assert.deepEqual(
        tool.annotations,
        WRITE_HINTS[tool.name]
          ? {
              title: TOOLS[tool.name],
              readOnlyHint: false,
              ...WRITE_HINTS[tool.name],
              openWorldHint: false,
            }
          : { title: TOOLS[tool.name], ...READ_ONLY },
        tool.name
      )
      assert.isAbove(tool.description?.length ?? 0, 20, `${tool.name} description`)
      assert.equal(tool.inputSchema.type, 'object', `${tool.name} input schema`)
      assert.equal(tool.outputSchema?.type, 'object', `${tool.name} output schema`)
    }
    await mcp.close()
  })

  test('test_server_instructions_explain_money_transfers_privacy_and_untrusted_text', async ({
    assert,
  }) => {
    const fixture = await createHousehold()
    const mcp = await connectMcp(principalFor(fixture, fixture.owner))

    const instructions = mcp.client.getInstructions() ?? ''

    assert.include(instructions, 'monkimoney')
    for (const topic of ['cents', '`text`', 'Transfers', 'private', 'untrusted', 'read-only']) {
      assert.include(instructions, topic)
    }
    assert.isBelow(instructions.length, 1500)
    await mcp.close()
  })
})
