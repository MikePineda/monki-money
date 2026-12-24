import { McpServer } from '@modelcontextprotocol/server'
import appLogger from '@adonisjs/core/services/logger'
import type { McpPrincipal } from '#mcp/principal'
import { toolContext } from '#mcp/tool_context'
import { MCP_INSTRUCTIONS } from '#mcp/instructions'
import { registerTool, type McpLogger } from '#mcp/tool'
import { getMonth } from '#mcp/tools/get_month'
import { getTrend } from '#mcp/tools/get_trend'
import { listGoals } from '#mcp/tools/list_goals'
import { getOverview } from '#mcp/tools/get_overview'
import { getTagDetail, listTags } from '#mcp/tools/tags'
import { listRecurring } from '#mcp/tools/list_recurring'
import { listCategories } from '#mcp/tools/list_categories'
import { getMonthSummary } from '#mcp/tools/get_month_summary'
import { getCategoryDetail } from '#mcp/tools/get_category_detail'
import { searchTransactions } from '#mcp/tools/search_transactions'
import { findReceiptMatches } from '#mcp/tools/find_receipt_matches'
import { saveReceipt } from '#mcp/tools/save_receipt'
import { addTransaction } from '#mcp/tools/add_transaction'
import { tagTransactions } from '#mcp/tools/tag_transactions'
import { categorizeTransactions } from '#mcp/tools/categorize_transactions'
// P4: rules, recurring, insights and personal settings.
import { generateInsights } from '#mcp/tools/generate_insights'
import { addRule, applyRule, listRules, updateRule } from '#mcp/tools/rules'
import { updateNotificationSettings, updateProfile } from '#mcp/tools/personal_settings'
import { addRecurring, detectRecurring, updateRecurring } from '#mcp/tools/recurring_writes'

export interface McpServerOptions {
  /** Where tool calls are logged; the app logger unless a test passes its own. */
  logger?: McpLogger
}

/**
 * Builds one fresh MCP server for one request (the /mcp door is stateless):
 * the instructions and the tools (the write ones behind the `write` scope),
 * every one a thin layer over the services, repositories and transformers
 * the API controllers use, so the caller sees exactly what they see in the
 * app.
 */
export function createMcpServer(
  principal: McpPrincipal,
  options: McpServerOptions = {}
): McpServer {
  const server = new McpServer(
    { name: 'monkimoney', version: '1.0.0' },
    { instructions: MCP_INSTRUCTIONS }
  )
  const ctx = toolContext(principal)
  const logger = options.logger ?? appLogger

  registerTool(server, ctx, logger, getOverview)
  registerTool(server, ctx, logger, getMonth)
  registerTool(server, ctx, logger, getTrend)
  registerTool(server, ctx, logger, getCategoryDetail)
  registerTool(server, ctx, logger, listCategories)
  registerTool(server, ctx, logger, searchTransactions)
  registerTool(server, ctx, logger, listGoals)
  registerTool(server, ctx, logger, listRecurring)
  registerTool(server, ctx, logger, listTags)
  registerTool(server, ctx, logger, getTagDetail)
  registerTool(server, ctx, logger, getMonthSummary)
  registerTool(server, ctx, logger, findReceiptMatches)
  registerTool(server, ctx, logger, saveReceipt)
  // Write tools (they run only for a grant with the `write` scope).
  registerTool(server, ctx, logger, addTransaction)
  registerTool(server, ctx, logger, categorizeTransactions)
  registerTool(server, ctx, logger, tagTransactions)
  // P4: rules, recurring, insights and personal settings.
  registerTool(server, ctx, logger, listRules)
  registerTool(server, ctx, logger, addRule)
  registerTool(server, ctx, logger, updateRule)
  registerTool(server, ctx, logger, applyRule)
  registerTool(server, ctx, logger, addRecurring)
  registerTool(server, ctx, logger, updateRecurring)
  registerTool(server, ctx, logger, detectRecurring)
  registerTool(server, ctx, logger, generateInsights)
  registerTool(server, ctx, logger, updateProfile)
  registerTool(server, ctx, logger, updateNotificationSettings)
  return server
}
