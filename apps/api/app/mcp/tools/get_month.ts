import * as z from 'zod'
import app from '@adonisjs/core/services/app'
import { defineTool } from '#mcp/tool'
import { moneySchema } from '#mcp/money'
import { addMonths } from '#domain/calendar/month'
import { monthReportValidator } from '#validators/reports'
import ReportService from '#services/reports/report_service'
import { categoryDirectory, peopleDirectory } from '#mcp/directory'
import {
  categoryLine,
  categoryLineSchema,
  flow,
  idArg,
  monthArg,
  personLine,
  personLineSchema,
  validated,
} from '#mcp/schemas'

const totals = z.object({ income: moneySchema, expenses: moneySchema, net: moneySchema })

const output = z.object({
  month: z.string(),
  from: z.string(),
  to: z.string(),
  income: moneySchema,
  expenses: moneySchema.describe('Spent, net of refunds (positive)'),
  net: moneySchema.describe('Income minus expenses'),
  uncategorized: moneySchema,
  pending: moneySchema.describe('Still pending at the bank'),
  transactionCount: z.number().int(),
  previous: totals.extend({ month: z.string() }),
  previousToDate: totals
    .extend({ throughDay: z.number().int() })
    .nullable()
    .describe('Running month only: the previous month over the same days (compare with this)'),
  byGroup: z.array(
    z.object({
      bucket: z.enum(['group', 'uncategorized', 'private']),
      groupId: z.number().nullable(),
      name: z.string().nullable(),
      kind: flow,
      amount: moneySchema,
      count: z.number().int(),
    })
  ),
  byCategory: z.array(categoryLineSchema),
  byPerson: z.array(personLineSchema),
  topExpenses: z.array(
    z.object({
      transactionId: z.number(),
      date: z.string(),
      payee: z.string().nullable(),
      description: z.string().nullable(),
      amount: moneySchema,
      categoryId: z.number().nullable(),
      categoryName: z.string().nullable(),
      isSplit: z.boolean(),
      paidByUserId: z.number().nullable(),
      isMasked: z.boolean().describe('A partner’s private purchase: amount only'),
    })
  ),
  committed: z.object({
    paid: moneySchema.describe('Paid this month by recurring payments'),
    upcoming: moneySchema.describe('Still due this month, overdue included'),
    items: z.array(
      z.object({
        recurringId: z.number(),
        payee: z.string(),
        amount: moneySchema,
        dueDate: z.string(),
        paid: z.boolean(),
        overdue: z.boolean(),
        categoryId: z.number().nullable(),
      })
    ),
  }),
  summaryStored: z.boolean().describe('A monthly summary is stored (see get_month_summary)'),
})

export const getMonth = defineTool({
  name: 'get_month',
  access: 'read',
  title: 'Month report',
  description:
    'Where the money went in one month: income, expenses and net, by group, category and person, compared with the previous month, the largest expenses and what recurring payments commit. Transfers never count. Default month: the current one.',
  input: z.object({
    month: monthArg.optional(),
    paidByUserId: idArg.optional().describe('Only what this person paid'),
  }),
  output,
  async run(args, ctx) {
    const input = await validated(monthReportValidator, args)
    const reports = await app.container.make(ReportService)
    const [report, categories, people] = await Promise.all([
      reports.month(ctx.principal.household, ctx.principal.user, {
        ...input,
        locale: ctx.locale,
      }),
      categoryDirectory(ctx),
      peopleDirectory(ctx),
    ])
    const { money } = ctx

    return {
      month: report.month,
      from: report.from,
      to: report.to,
      income: money(report.incomeCents),
      expenses: money(report.expenseCents),
      net: money(report.netCents),
      uncategorized: money(report.uncategorizedCents),
      pending: money(report.pendingCents),
      transactionCount: report.transactionCount,
      previous: {
        month: addMonths(report.month, -1),
        income: money(report.previous.incomeCents),
        expenses: money(report.previous.expenseCents),
        net: money(report.previous.netCents),
      },
      previousToDate: report.previousToDate && {
        throughDay: report.previousToDate.throughDay,
        income: money(report.previousToDate.incomeCents),
        expenses: money(report.previousToDate.expenseCents),
        net: money(report.previousToDate.netCents),
      },
      byGroup: report.byGroup.map((line) => ({
        bucket: line.bucket,
        groupId: line.groupId,
        name: line.bucket === 'group' ? (categories.group(line.groupId)?.name ?? null) : null,
        kind: line.kind,
        amount: money(line.amountCents),
        count: line.count,
      })),
      byCategory: report.byCategory.map((line) => categoryLine(line, categories, money)),
      byPerson: report.byPerson.map((line) => personLine(line, people, money)),
      topExpenses: report.topExpenses.map((row) => ({
        transactionId: row.id,
        date: row.date,
        payee: row.payee,
        description: row.description,
        amount: money(row.amountCents),
        categoryId: row.categoryId,
        categoryName: categories.category(row.categoryId)?.name ?? null,
        isSplit: row.isSplit,
        paidByUserId: row.paidByUserId,
        isMasked: row.isMasked,
      })),
      committed: {
        paid: money(report.committed.paidCents),
        upcoming: money(report.committed.upcomingCents),
        items: report.committed.items.map((item) => ({
          recurringId: item.id,
          payee: item.payee,
          amount: money(item.amountCents),
          dueDate: item.dueDate,
          paid: item.paid,
          overdue: item.overdue,
          categoryId: item.categoryId,
        })),
      },
      summaryStored: report.insight.available,
    }
  },
})
