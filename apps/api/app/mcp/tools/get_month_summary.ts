import * as z from 'zod'
import Clock from '#services/clock'
import app from '@adonisjs/core/services/app'
import { defineTool } from '#mcp/tool'
import { monthArg, validated } from '#mcp/schemas'
import { insightParamsValidator } from '#validators/insights'
import InsightService from '#services/insights/insight_service'
import { addMonths, currentMonth } from '#domain/calendar/month'
import type MonthlyInsight from '#models/monthly_insight'
import MonthlyInsightTransformer from '#transformers/monthly_insight_transformer'

export const monthSummaryShape = {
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
}

const output = z.object(monthSummaryShape)

/** A stored summary as `get_month_summary` answers it (never the model's name or its input). */
export function storedSummary(insight: MonthlyInsight) {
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
}

/**
 * Reads the stored summary only (`InsightService.show`): writing one calls
 * a paid model, which only the write tool `generate_insights` does.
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
        note: 'No summary is stored for this month in this language. With writing switched on, generate_insights writes one; a person can also ask the app.',
      }
    }
    return storedSummary(insight)
  },
})
