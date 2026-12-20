import * as z from 'zod'
import app from '@adonisjs/core/services/app'
import { defineTool } from '#mcp/tool'
import { moneySchema } from '#mcp/money'
import { ToolError } from '#mcp/tool_errors'
import { categoryDirectory } from '#mcp/directory'
import { categoryReportValidator } from '#validators/reports'
import ReportService from '#services/reports/report_service'
import { flow, idArg, monthArg, validated } from '#mcp/schemas'

const output = z.object({
  category: z.object({
    id: z.number(),
    name: z.string(),
    groupId: z.number(),
    groupName: z.string(),
    kind: flow,
  }),
  months: z.array(z.string()),
  total: moneySchema,
  average: moneySchema.describe('Monthly average over the window'),
  points: z.array(z.object({ month: z.string(), amount: moneySchema })),
})

export const getCategoryDetail = defineTool({
  name: 'get_category_detail',
  access: 'read',
  title: 'Category detail',
  description:
    'Monthly amounts of one category over a window (default 6 months ending with the current one), with its total and monthly average. Get category ids from list_categories.',
  input: z.object({
    categoryId: idArg,
    months: z.number().int().min(1).max(24).optional().describe('Window length, default 6'),
    month: monthArg.optional().describe('Last month of the window, default the current one'),
  }),
  output,
  async run({ categoryId, ...args }, ctx) {
    const { params, ...input } = await validated(categoryReportValidator, {
      ...args,
      params: { id: categoryId },
    })
    const reports = await app.container.make(ReportService)
    const detail = await reports.category(
      ctx.principal.household,
      ctx.principal.user,
      params.id,
      input
    )
    const categories = await categoryDirectory(ctx)
    const category = categories.category(detail.categoryId)
    if (!category) throw ToolError.notFound()
    const { money } = ctx

    return {
      category: {
        id: category.id,
        name: category.name,
        groupId: category.groupId,
        groupName: category.groupName,
        kind: detail.kind,
      },
      months: detail.months,
      total: money(detail.totalCents),
      average: money(detail.averageCents),
      points: detail.points.map((p) => ({ month: p.month, amount: money(p.amountCents) })),
    }
  },
})
