import * as z from 'zod'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import {
  MAX_MEMO_LENGTH,
  MAX_SPLIT_LINES,
  ontoCurrencyMismatch,
  ontoOtherCents,
  ontoPatch,
  receiptOntoBreakdown,
  receiptOntoProblem,
  type OntoPatch,
  type ReceiptOntoIssue,
  type ReceiptTargetProblem,
} from '@monkimoney/shared'
import Transaction from '#models/transaction'
import { defineTool } from '#mcp/tool'
import type { ToolContext } from '#mcp/tool_context'
import { ToolError } from '#mcp/tool_errors'
import { currencyArg, idArg, validated } from '#mcp/schemas'
import { changedRow, writeOutput } from '#mcp/write_output'
import { isHiddenFrom } from '#domain/ledger/privacy'
import { privacyViewer } from '#services/ledger/privacy_viewer'
import { updateTransactionValidator } from '#validators/transactions'
import TransactionService from '#services/ledger/transaction_service'
import AssistantWriteLog from '#services/oauth/assistant_write_log'
import { transactionProjector, viewerOf } from '#mcp/transaction_projection'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

const TOOL = 'save_receipt'

/** The skip reason of a retry that finds its own breakdown already stored. */
export const SAME_BREAKDOWN = 'It already has this breakdown: nothing changed.'

/** Why the row cannot take a receipt, in the words the model passes on. */
const TARGET_REASONS: Record<Exclude<ReceiptTargetProblem, 'private'>, string> = {
  transfer:
    'This transaction is one side of a transfer between accounts: a receipt cannot be saved onto it.',
  payslip:
    'This transaction is a line of a payslip, which owns it: a receipt cannot be saved onto it.',
  notExpense: 'This transaction is not an expense: a receipt can only be saved onto an expense.',
  split:
    'This transaction is already split into lines: they can only be changed in monkimoney, in its split editor.',
}

function refused(message: string) {
  return new ToolError('invalid_input', message)
}

/** "$2.50 (250 cents)": the text a person reads and the number the model uses. */
function amountText(ctx: ToolContext, cents: number, currency: string) {
  return `${ctx.money(cents, currency).text} (${cents} cents)`
}

/** One sentence per rule the lines break, with the cents involved. */
function issuesMessage(
  ctx: ToolContext,
  issues: ReceiptOntoIssue[],
  row: Transaction,
  lines: readonly { amountCents: number }[]
) {
  const amount = Math.abs(row.amountCents)
  const money = (cents: number) => amountText(ctx, cents, row.currencyCode)
  const left = ontoOtherCents(amount, lines)
  const sentences = issues.map((issue) => {
    switch (issue) {
      case 'overTotal':
        return `The lines add up to ${money(amount - left)}, ${-left} cents more than the transaction's ${money(amount)}; its amount never changes, so check the lines.`
      case 'missingCategory':
        return `The lines leave ${left} cents of the transaction's ${money(amount)}. Give otherCategoryId, a category for those cents, and they go on one extra line.`
      case 'tooManyLines':
        return `Too many lines: at most ${MAX_SPLIT_LINES}, the extra line for what the lines leave included.`
      case 'memoTooLong':
        return `A memo is longer than ${MAX_MEMO_LENGTH} characters.`
      case 'zeroLine':
        return 'Every line needs an amount above zero.'
      case 'tooFewLines':
        return 'Give at least one line.'
    }
  })
  return sentences.join(' ')
}

/** Whether the row's stored lines are exactly the `splits` this call would save. */
function sameSplits(row: Transaction, patch: OntoPatch) {
  const stored = row.splits ?? []
  return (
    patch.splits !== undefined &&
    patch.splits.length === stored.length &&
    patch.splits.every((line, index) => {
      const own = stored[index]
      return (
        own.categoryId === line.categoryId &&
        Math.abs(own.amountCents) === line.amountCents &&
        (own.memo ?? null) === line.memo
      )
    })
  )
}

/**
 * Whether a plain category `patch` would change nothing on the unsplit
 * `row`: the same category, the review flag already what the update leaves
 * (a category clears it unless the patch carries it, as on a hold) and no
 * payee to set. A retry of a one-line receipt then reads as a no-op.
 */
function sameCategory(row: Transaction, patch: OntoPatch) {
  return (
    patch.categoryId !== undefined &&
    !row.isSplit &&
    row.categoryId === patch.categoryId &&
    row.needsReview === (patch.needsReview ?? false) &&
    patch.payee === undefined
  )
}

/**
 * The row locked for the rest of `trx` with its lines in order, or
 * `not_found` when it is missing, another household's or the partner's
 * private row: the three answer the same, so a private row's existence
 * never shows (the endpoint answers 403 there; a model must not learn it).
 */
async function lockedRow(ctx: ToolContext, transactionId: number, trx: TransactionClientContract) {
  const { household, user } = ctx.principal
  const row = await Transaction.query({ client: trx })
    .where('household_id', household.id)
    .where('id', transactionId)
    .forUpdate()
    .first()
  if (!row || isHiddenFrom(row, await privacyViewer(household, user))) throw ToolError.notFound()
  await row.load('splits', (splits) => splits.orderBy('sort_order').orderBy('id'))
  return row
}

const input = z.object({
  transactionId: idArg.describe('The expense to put the receipt on (from find_receipt_matches)'),
  currencyCode: currencyArg.describe(
    'The receipt currency, ISO 4217; must be the transaction’s, nothing is converted'
  ),
  lines: z
    .array(
      z.object({
        categoryId: idArg,
        amountCents: z.number().int().positive().describe('Positive integer cents'),
        memo: z.string().optional().describe('The receipt words for this line'),
      })
    )
    .min(1)
    .max(MAX_SPLIT_LINES),
  otherCategoryId: idArg
    .optional()
    .describe('Category for what the lines leave of the amount (rounding, discount, surcharge)'),
  payee: z.string().min(1).optional().describe('The merchant; set only when the row has none'),
})

export const saveReceipt = defineTool({
  name: TOOL,
  access: 'write',
  annotations: { destructiveHint: true, idempotentHint: true },
  title: 'Save receipt',
  description:
    'Puts a receipt breakdown on an expense already in the ledger, as the app scanner does: each line becomes a split line with its category and memo; what the lines leave of the amount goes on one extra line (needs otherCategoryId). The amount, account, date and bank link never change. One resulting line just sets the category. Replaces the row category. Refused for a split row, a transfer, a payslip line, income or another currency. Repeating the same call changes nothing.',
  input,
  output: writeOutput,
  async run(args, ctx) {
    const { household, user } = ctx.principal
    const service = await app.container.make(TransactionService)
    const project = await transactionProjector(ctx)

    return db.transaction(async (trx) => {
      const row = await lockedRow(ctx, args.transactionId, trx)

      // The shared rule (the web's scanner runs it too); a private row was answered above.
      const problem = receiptOntoProblem(
        {
          kind: row.kind,
          isSplit: row.isSplit,
          isMasked: false,
          transferId: row.transferId,
          payslipId: row.payslipId,
          currencyCode: row.currencyCode,
        },
        args.currencyCode
      )
      if (problem === 'currency') {
        const mismatch = ontoCurrencyMismatch(args.currencyCode, row)!
        throw refused(
          `The receipt is in ${mismatch.receipt} and the transaction is in ${mismatch.row}. Nothing is converted, so the breakdown cannot be saved onto it: give it a category instead.`
        )
      }
      if (problem !== null && problem !== 'split' && problem !== 'private') {
        throw refused(TARGET_REASONS[problem])
      }

      const breakdown = receiptOntoBreakdown({
        amountCents: row.amountCents,
        lines: args.lines,
        otherCategoryId: args.otherCategoryId,
        memos: 'refuse',
      })
      if (breakdown.kind === 'issues') {
        throw refused(issuesMessage(ctx, breakdown.issues, row, args.lines))
      }
      const patch = ontoPatch({
        amountCents: row.amountCents,
        lines: args.lines,
        otherCategoryId: args.otherCategoryId ?? null,
        otherMemo: ctx.i18n.t('messages.receipt.otherLine'),
        // Never overwrites a payee the row has (the web does the same).
        payee: row.payee?.trim() ? null : (args.payee ?? null),
        holdNeedsReview: row.status === 'pending' ? row.needsReview : null,
      })

      if (problem === 'split') {
        // A retry of a call that went through finds its own lines: a no-op,
        // kinder to retries than the already-split refusal.
        if (sameSplits(row, patch) && patch.payee === undefined) {
          return { changed: [], skipped: [{ transactionId: row.id, reason: SAME_BREAKDOWN }] }
        }
        throw refused(TARGET_REASONS.split)
      }

      if (sameCategory(row, patch)) {
        return { changed: [], skipped: [{ transactionId: row.id, reason: SAME_BREAKDOWN }] }
      }

      const before = project(row, await viewerOf(ctx, [row]))
      // PATCH /transactions/:id's validator and service, never `applyToFuture`:
      // an assistant's change teaches no merchant rule.
      const { params, ...body } = await validated(updateTransactionValidator, {
        params: { id: row.id },
        ...patch,
      })
      const saved = await service.update(household, user, params.id, body, trx)
      await AssistantWriteLog.record(trx, {
        principal: ctx.principal,
        tool: TOOL,
        action: 'updated',
        transactionIds: [saved.id],
      })

      return {
        changed: [changedRow(before, project(saved, await viewerOf(ctx, [saved])))],
        skipped: [],
      }
    })
  },
})
