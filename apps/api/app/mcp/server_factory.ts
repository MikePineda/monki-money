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
import { getItemSpend } from '#mcp/tools/get_item_spend'
import { getMerchantBreakdown } from '#mcp/tools/get_merchant_breakdown'
import { searchTransactions } from '#mcp/tools/search_transactions'
import { findReceiptMatches } from '#mcp/tools/find_receipt_matches'
import { saveReceipt } from '#mcp/tools/save_receipt'
import { addTransaction } from '#mcp/tools/add_transaction'
import { tagTransactions } from '#mcp/tools/tag_transactions'
import { categorizeTransactions } from '#mcp/tools/categorize_transactions'
import {
  addCategory,
  addCategoryGroup,
  reorderCategories,
  reorderCategoryGroups,
  updateCategory,
  updateCategoryGroup,
} from '#mcp/tools/categories'
// P1: ledger edit tools.
import { updateTransaction } from '#mcp/tools/update_transaction'
import { updateSplits } from '#mcp/tools/update_splits'
import { addTransfer, updateTransfer } from '#mcp/tools/transfers'
import { addPayslip, findPayslipCandidates } from '#mcp/tools/payslips'
import { renameTag } from '#mcp/tools/rename_tag'
// P4: rules, recurring, insights and personal settings.
import { generateInsights } from '#mcp/tools/generate_insights'
import { addRule, applyRule, listRules, updateRule } from '#mcp/tools/rules'
import { updateNotificationSettings, updateProfile } from '#mcp/tools/personal_settings'
import { addRecurring, detectRecurring, updateRecurring } from '#mcp/tools/recurring_writes'
// P2: goals and accounts.
import { addGoal, addGoalContribution, reorderGoals, updateGoal } from '#mcp/tools/goal_tools'
import {
  addAccount,
  addAccountCard,
  reorderAccounts,
  updateAccount,
} from '#mcp/tools/account_tools'
import {
  answerImportQuestions,
  confirmImportBatch,
  getImportBatch,
  listImportBatches,
  previewImportConfirmation,
  uploadImport,
} from '#mcp/tools/imports'

export interface McpServerOptions {
  /** Where tool calls are logged; the app logger unless a test passes its own. */
  logger?: McpLogger
}

/**
 * Builds one fresh MCP server for one request (the /mcp door is stateless):
 * the instructions and the tools (the write ones behind the `write` scope,
 * the import ones behind the `import` scope),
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
  registerTool(server, ctx, logger, getItemSpend)
  registerTool(server, ctx, logger, getMerchantBreakdown)
  registerTool(server, ctx, logger, listCategories)
  registerTool(server, ctx, logger, searchTransactions)
  registerTool(server, ctx, logger, listGoals)
  registerTool(server, ctx, logger, listRecurring)
  registerTool(server, ctx, logger, listTags)
  registerTool(server, ctx, logger, getTagDetail)
  registerTool(server, ctx, logger, getMonthSummary)
  registerTool(server, ctx, logger, findReceiptMatches)
  registerTool(server, ctx, logger, saveReceipt)
  registerTool(server, ctx, logger, listImportBatches)
  registerTool(server, ctx, logger, getImportBatch)
  registerTool(server, ctx, logger, previewImportConfirmation)
  // Write tools (they run only for a grant with the `write` scope).
  registerTool(server, ctx, logger, addTransaction)
  registerTool(server, ctx, logger, categorizeTransactions)
  registerTool(server, ctx, logger, tagTransactions)
  // Categories and category groups (the categories screen).
  registerTool(server, ctx, logger, addCategory)
  registerTool(server, ctx, logger, updateCategory)
  registerTool(server, ctx, logger, reorderCategories)
  registerTool(server, ctx, logger, addCategoryGroup)
  registerTool(server, ctx, logger, updateCategoryGroup)
  registerTool(server, ctx, logger, reorderCategoryGroups)
  // P1: ledger edit tools (and the payslip form's read of candidate transfers).
  registerTool(server, ctx, logger, updateTransaction)
  registerTool(server, ctx, logger, updateSplits)
  registerTool(server, ctx, logger, addTransfer)
  registerTool(server, ctx, logger, updateTransfer)
  registerTool(server, ctx, logger, findPayslipCandidates)
  registerTool(server, ctx, logger, addPayslip)
  registerTool(server, ctx, logger, renameTag)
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
  // P2: goals and accounts (write).
  registerTool(server, ctx, logger, addGoal)
  registerTool(server, ctx, logger, updateGoal)
  registerTool(server, ctx, logger, reorderGoals)
  registerTool(server, ctx, logger, addGoalContribution)
  registerTool(server, ctx, logger, addAccount)
  registerTool(server, ctx, logger, updateAccount)
  registerTool(server, ctx, logger, reorderAccounts)
  registerTool(server, ctx, logger, addAccountCard)
  // Import tools (they run only for a grant with the `import` scope).
  registerTool(server, ctx, logger, uploadImport)
  registerTool(server, ctx, logger, answerImportQuestions)
  registerTool(server, ctx, logger, confirmImportBatch)
  return server
}
