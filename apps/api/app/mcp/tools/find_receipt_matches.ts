import * as z from 'zod'
import app from '@adonisjs/core/services/app'
import { receiptOntoProblem } from '@monkimoney/shared'
import { defineTool } from '#mcp/tool'
import { currencyArg, dateArg, validated } from '#mcp/schemas'
import { receiptMatchesValidator } from '#validators/receipts'
import ReceiptMatches from '#services/receipts/receipt_matches'
import { privacyViewer } from '#services/ledger/privacy_viewer'
import { transactionProjector, transactionSchema, viewerOf } from '#mcp/transaction_projection'

/**
 * Problems a listed row could have. `private` is left out on purpose: a
 * partner's private row is never listed (see `run`).
 */
const PROBLEMS = ['transfer', 'payslip', 'notExpense', 'split', 'currency'] as const

const output = z.object({
  matches: z.array(
    z.object({
      transaction: transactionSchema,
      canTakeBreakdown: z.boolean().describe('save_receipt can put the receipt on this row'),
      problem: z
        .enum(PROBLEMS)
        .nullable()
        .describe('Why it cannot take the receipt; null if it can'),
      overByCents: z
        .number()
        .int()
        .describe('How far the row is above the receipt total (a card surcharge); 0 when exact'),
    })
  ),
  bankThrough: z
    .string()
    .nullable()
    .describe(
      'Latest date the bank data reaches (null before any import): a purchase after it cannot be in the ledger yet'
    ),
  alreadySplit: z
    .boolean()
    .describe('A row that fits already has a breakdown: probably this receipt, saved before'),
})

export const findReceiptMatches = defineTool({
  name: 'find_receipt_matches',
  access: 'read',
  title: 'Find receipt matches',
  description:
    'Before saving a receipt, find the expense already in the ledger it probably belongs to (the bank usually imported the purchase as one row): same total or up to 3% above it (a card surcharge), within 3 days, in the receipt currency; at most 5, best first. Put the breakdown on a match with save_receipt instead of adding a second row. Amounts are integer cents.',
  input: z.object({
    totalCents: z.number().int().positive().describe('The receipt total, integer cents'),
    date: dateArg.describe("The receipt date 'YYYY-MM-DD'"),
    currencyCode: currencyArg.describe('The receipt currency, ISO 4217 (e.g. AUD)'),
  }),
  output,
  async run(args, ctx) {
    const { household, user } = ctx.principal
    // The endpoint's own validator (GET /receipts/matches).
    const input = await validated(receiptMatchesValidator, args)
    const reader = await privacyViewer(household, user)
    const matches = await app.container.make(ReceiptMatches)

    const [rows, bankThrough, alreadySplit, project] = await Promise.all([
      matches.find(household, reader, input),
      matches.bankThrough(household, reader),
      matches.alreadySplit(household, reader, input),
      transactionProjector(ctx),
    ])
    const viewer = await viewerOf(ctx, rows)

    return {
      // The service already leaves out the partner's private rows (and
      // counts none of them in `bankThrough` or `alreadySplit`), so their
      // existence never shows. A masked row is dropped here as well rather
      // than listed with problem `private`: listing it would reveal it.
      matches: rows.flatMap((row) => {
        const transaction = project(row, viewer)
        if (transaction.isMasked) return []
        const problem = receiptOntoProblem(
          { ...transaction, payslipId: row.payslipId, currencyCode: row.currencyCode },
          input.currencyCode
        )
        return [
          {
            transaction,
            canTakeBreakdown: problem === null,
            problem: problem === 'private' ? null : problem,
            overByCents: Math.abs(row.amountCents) - input.totalCents,
          },
        ]
      }),
      bankThrough,
      alreadySplit,
    }
  },
})
