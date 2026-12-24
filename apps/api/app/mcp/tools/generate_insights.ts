import * as z from 'zod'
import Clock from '#services/clock'
import app from '@adonisjs/core/services/app'
import { defineTool } from '#mcp/tool'
import { ToolError } from '#mcp/tool_errors'
import { monthArg, validated } from '#mcp/schemas'
import { LlmQuotaExceededError } from '#llm/errors'
import { InsightsUnavailable } from '#exceptions/errors'
import { generateInsightValidator } from '#validators/insights'
import { addMonths, currentMonth } from '#domain/calendar/month'
import InsightService from '#services/insights/insight_service'
import AssistantWriteLog from '#services/oauth/assistant_write_log'
import { monthSummaryShape, storedSummary } from '#mcp/tools/get_month_summary'

const TOOL = 'generate_insights'

/**
 * The month view's "write a summary" (POST /insights/:month/generate):
 * the same validator, `InsightService.generate` with the reader's
 * language and `force`, so the stored summary comes back unless `force`,
 * and a fresh one counts against the household's monthly AI quota (the
 * service checks it before calling the model, as for the web). Traced
 * (`insight`, `created`) only when the model wrote it now.
 */
export const generateInsights = defineTool({
  name: TOOL,
  access: 'write',
  annotations: { destructiveHint: true, idempotentHint: false },
  title: 'Write a monthly summary',
  description:
    "Writes the AI summary of a month in the reader's language, as the app's month view does, and stores it for the whole household. Without force it returns the summary already stored (no new one is written). force: true writes it again and replaces the stored one; each new summary uses the household's monthly AI quota, so use force only when the person asks. Default month: the last finished one.",
  input: z.object({
    month: monthArg.optional().describe('Default: the last finished month'),
    force: z.boolean().optional().describe('Write it again even when one is stored'),
  }),
  output: z.object({
    ...monthSummaryShape,
    generated: z.boolean().describe('true: written now; false: the summary already stored'),
  }),
  async run(args, ctx) {
    const { household, user } = ctx.principal
    const clock = await app.container.make(Clock)
    const month = args.month ?? addMonths(currentMonth(clock.now(), household.timezone), -1)
    const { params, force } = await validated(generateInsightValidator, {
      params: { month },
      force: args.force,
    })
    const insights = await app.container.make(InsightService)

    try {
      const { insight, fresh } = await insights.generate(
        household,
        user,
        params.month,
        ctx.locale,
        {
          force,
          written: (trx, insightId) =>
            AssistantWriteLog.recordTargets(trx, {
              principal: ctx.principal,
              tool: TOOL,
              action: 'created',
              targetType: 'insight',
              targetIds: [insightId],
            }),
        }
      )
      return { ...storedSummary(insight), generated: fresh }
    } catch (error) {
      if (error instanceof LlmQuotaExceededError) {
        throw new ToolError(
          'write_rate_limited',
          "The household's monthly AI quota is used up: no summary was written. It renews next month."
        )
      }
      if (error instanceof InsightsUnavailable) {
        throw new ToolError(
          'invalid_input',
          'Monthly summaries are not available in this monkimoney: none was written.'
        )
      }
      throw error
    }
  },
})
