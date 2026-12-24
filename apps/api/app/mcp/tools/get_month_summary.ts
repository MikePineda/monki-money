import * as z from 'zod'
import Clock from '#services/clock'
import app from '@adonisjs/core/services/app'
import { defineTool } from '#mcp/tool'
import { monthArg, validated } from '#mcp/schemas'
import { insightParamsValidator } from '#validators/insights'
import InsightService from '#services/insights/insight_service'
import { addMonths, currentMonth } from '#domain/calendar/month'
import MonthlyInsightTransformer from '#transformers/monthly_insight_transformer'

const output = z.object({
  month: z.string(),
  locale: z.string(),
  stored: z.boolean(),
  summary: z
    .object({
      headline: z.string(),
      body: z.string().describe('Markdown'),
      highlights: z.array(z.object({ tone: z.string(), text: z.string() })),
      generatedAt: z.string(),
    })
    .nullable(),
  note: z.string().nullable(),
})

/**
 * Reads the stored summary only: writing one calls a paid model, which
 * this read-only server never does (`InsightService.show`, never `generate`).
 */
export const getMonthSummary = defineTool({
  name: 'get_month_summary',
  access: 'read',
  title: 'Stored monthly summary',
  description:
    "The written summary of a month the app already stored, in the reader's language. Default month: the last finished one. It never writes a new summary; when none is stored it says so.",
  input: z.object({ month: monthArg.optional().describe('Default: the last finished month') }),
  output,
  async run(args, ctx) {
    const { household } = ctx.principal
    const clock = await app.container.make(Clock)
    const month = args.month ?? addMonths(currentMonth(clock.now(), household.timezone), -1)
    const { params } = await validated(insightParamsValidator, { params: { month } })
    const insights = await app.container.make(InsightService)
    const insight = await insights.show(household, params.month, ctx.locale)

    if (!insight) {
      return {
        month: params.month,
        locale: ctx.locale,
        stored: false,
        summary: null,
        note: 'No summary is stored for this month in this language. A person can ask the app to write one; this server cannot.',
      }
    }
    const seen = new MonthlyInsightTransformer(insight).toObject()
    return {
      month: seen.month,
      locale: seen.locale,
      stored: true,
      summary: {
        headline: seen.headline,
        body: seen.bodyMarkdown,
        highlights: seen.highlights.map((item) => ({ tone: item.tone, text: item.text })),
        generatedAt: seen.generatedAt,
      },
      note: null,
    }
  },
})
