import * as z from 'zod'
import Account from '#models/account'
import Category from '#models/category'
import app from '@adonisjs/core/services/app'
import { TRANSACTION_KINDS, TRANSACTION_SOURCES, TRANSACTION_STATUSES } from '@monkimoney/shared'
import { transactionProjector, transactionSchema } from '#mcp/transaction_projection'
import { defineTool } from '#mcp/tool'
import { ToolError } from '#mcp/tool_errors'
import { idsInHousehold } from '#repositories/scoped'
import type { HouseholdRef } from '#models/mixins/household_scoped'
import { listTransactionsValidator } from '#validators/transactions'
import TransactionPages from '#services/ledger/transaction_pages'
import { assertMemberOf } from '#services/households/membership_lookup'
import { dateArg, idArg, monthArg, validated } from '#mcp/schemas'

/** Rows per page unless asked otherwise; the list's own maximum is 100. */
const DEFAULT_PER_PAGE = 50
const MAX_PER_PAGE = 100

const output = z.object({
  page: z.number().int(),
  perPage: z.number().int(),
  total: z.number().int().describe('Rows matching the filters, over every page'),
  lastPage: z.number().int(),
  hasMore: z.boolean(),
  transactions: z.array(transactionSchema),
})

/** Throws `not_found` unless every id belongs to the household. */
async function assertAllInHousehold(
  model: typeof Account | typeof Category,
  household: HouseholdRef,
  ids: number[] | undefined
) {
  if (!ids?.length) return
  const found = await idsInHousehold(model, household, ids)
  if (ids.some((id) => !found.has(id))) throw ToolError.notFound()
}

export const searchTransactions = defineTool({
  name: 'search_transactions',
  access: 'read',
  title: 'Search transactions',
  description:
    'Ledger rows with the filters of the transactions screen (month or date range, accounts, categories, tag, text, payer, kind...), newest first, 50 per page by default and at most 100. Always says the total and whether more pages exist. Do not add rows up for totals: use get_month or get_trend.',
  input: z.object({
    month: monthArg.optional().describe("'YYYY-MM'; takes precedence over from/to"),
    from: dateArg.optional(),
    to: dateArg.optional(),
    accountIds: z.array(idArg).max(50).optional(),
    categoryIds: z.array(idArg).max(50).optional().describe('Rows or split lines in these'),
    uncategorized: z.boolean().optional().describe('Only rows with no category yet'),
    paidByUserId: idArg.optional(),
    paidBy: z.enum(['joint']).optional().describe('Only joint rows (no single payer)'),
    kind: z.enum(TRANSACTION_KINDS).optional(),
    status: z.enum(TRANSACTION_STATUSES).optional(),
    source: z.enum(TRANSACTION_SOURCES).optional(),
    needsReview: z.boolean().optional(),
    text: z
      .string()
      .min(1)
      .max(100)
      .optional()
      .describe(
        'Search payee, notes, bank text and split line memos; each split line says if it matched'
      ),
    tag: z.string().min(1).max(40).optional(),
    page: z.number().int().min(1).optional(),
    perPage: z.number().int().min(1).max(MAX_PER_PAGE).optional().describe('Default 50, max 100'),
    sort: z.enum(['date', '-date', 'amount', '-amount']).optional().describe('Default -date'),
  }),
  output,
  async run({ accountIds, categoryIds, text, ...args }, ctx) {
    const { household, user } = ctx.principal
    const filters = await validated(listTransactionsValidator, {
      ...args,
      accountId: accountIds,
      categoryId: categoryIds,
      q: text,
      perPage: args.perPage ?? DEFAULT_PER_PAGE,
    })
    await assertAllInHousehold(Account, household, filters.accountId)
    await assertAllInHousehold(Category, household, filters.categoryId)
    if (filters.paidByUserId !== undefined) {
      await assertMemberOf(household, filters.paidByUserId, 'paidByUserId')
    }

    const pages = await app.container.make(TransactionPages)
    const [{ page, rows, viewer }, project] = await Promise.all([
      pages.page(household, user, filters),
      transactionProjector(ctx),
    ])

    return {
      page: page.currentPage,
      perPage: page.perPage,
      total: page.total,
      lastPage: page.lastPage,
      hasMore: page.hasMorePages,
      transactions: rows.map((row) => project(row, viewer, filters.q)),
    }
  },
})
