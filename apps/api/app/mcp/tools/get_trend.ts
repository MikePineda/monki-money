import * as z from 'zod'
import app from '@adonisjs/core/services/app'
import { defineTool } from '#mcp/tool'
import { moneySchema } from '#mcp/money'
import { categoryDirectory } from '#mcp/directory'
import { trendReportValidator } from '#validators/reports'
import ReportService from '#services/reports/report_service'
import { flow, monthArg, validated } from '#mcp/schemas'

const point = z.object({ month: z.string(), amount: moneySchema })

const output = z.object({
  months: z.array(z.string()),
  groupBy: z.enum(['group', 'category']),
  totals: z.array(
    z.object({ month: z.string(), income: moneySchema, expenses: moneySchema, net: moneySchema })
  ),
  series: z.array(
    z.object({
      bucket: z.enum(['group', 'category', 'uncategorized', 'private']),
      id: z.number().nullable().describe('Group or category id'),
      name: z.string().nullable(),
      kind: flow,
      total: moneySchema,
      points: z.array(point),
    })
  ),
})

export const getTrend = defineTool({
  name: 'get_trend',
  access: 'read',
  title: 'Monthly trend',
  description:
    'Income, expenses and net per month over a window (default 6 months ending with the current one, at most 24), plus one series per category group or per category.',
  input: z.object({
    months: z.number().int().min(1).max(24).optional().describe('Window length, default 6'),
    month: monthArg.optional().describe('Last month of the window, default the current one'),
    groupBy: z.enum(['group', 'category']).optional().describe('Default group'),
  }),
  output,
  async run(args, ctx) {
    const input = await validated(trendReportValidator, args)
    const reports = await app.container.make(ReportService)
    const [trend, categories] = await Promise.all([
      reports.trend(ctx.principal.household, ctx.principal.user, input),
      categoryDirectory(ctx),
    ])
    const { money } = ctx
    const nameOf = (bucket: string, id: number | null) => {
      if (bucket === 'group') return categories.group(id)?.name ?? null
      if (bucket === 'category') return categories.category(id)?.name ?? null
      return null
    }

    return {
      months: trend.months,
      groupBy: trend.groupBy,
      totals: trend.totals.map((month) => ({
        month: month.month,
        income: money(month.incomeCents),
        expenses: money(month.expenseCents),
        net: money(month.netCents),
      })),
      series: trend.series.map((series) => ({
        bucket: series.bucket,
        id: series.id,
        name: nameOf(series.bucket, series.id),
        kind: series.kind,
        total: money(series.totalCents),
        points: series.points.map((p) => ({ month: p.month, amount: money(p.amountCents) })),
      })),
    }
  },
})
