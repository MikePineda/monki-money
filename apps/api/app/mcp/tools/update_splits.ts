import * as z from 'zod'
import { isDeepStrictEqual } from 'node:util'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import { MAX_MEMO_LENGTH, MAX_SPLIT_LINES } from '@monkimoney/shared'
import type Transaction from '#models/transaction'
import { defineTool } from '#mcp/tool'
import { ToolError } from '#mcp/tool_errors'
import { idArg, validated } from '#mcp/schemas'
import { sumCents } from '#domain/money/cents'
import { signedLines } from '#domain/ledger/amounts'
import { validateSplits } from '#domain/ledger/splits'
import { changedRow, writeOutput } from '#mcp/write_output'
import { updateSplitsValidator } from '#validators/transactions'
import TransactionService from '#services/ledger/transaction_service'
import AssistantWriteLog from '#services/oauth/assistant_write_log'
import type { SplitLineInput } from '#services/ledger/dto'
import { transactionProjector, viewerOf } from '#mcp/transaction_projection'
import {
  NothingChanged,
  UNCHANGED,
  lockedEditableRow,
  refusalsAsToolErrors,
} from '#mcp/ledger_edit'

const TOOL = 'update_splits'

/**
 * The lines against the row's amount with the service's own rule
 * (validateSplits over the signed values, as `splitLines` signs them), so
 * the model reads by how many cents they miss or pass it. Other split
 * problems are the service's 422 (`Invalid input: splits (...)`).
 */
function assertLinesAddUp(row: Transaction, splits: SplitLineInput[]) {
  if (splits.length < 2) return
  const direction = row.amountCents < 0 ? 'expense' : 'income'
  const amounts = signedLines(
    direction,
    splits.map((line) => line.amountCents)
  )
  const validation = validateSplits(
    row.amountCents,
    amounts.map((amountCents, index) => ({ categoryId: splits[index].categoryId, amountCents }))
  )
  if (validation.valid || validation.problem !== 'sumMismatch') return

  const total = Math.abs(row.amountCents)
  const lineTotal = sumCents(splits.map((line) => line.amountCents))
  const how = lineTotal < total ? 'are short of' : 'go over'
  throw new ToolError(
    'invalid_input',
    `Invalid input: the lines add up to ${lineTotal} cents and ${how} the transaction's ${total} cents by ${Math.abs(total - lineTotal)} cents. They must add up exactly; its amount never changes here.`
  )
}

/**
 * Replaces the split lines of one expense or income through
 * PUT /transactions/:id/splits' own validator and service (the app's split
 * editor): 2 to 50 lines that add up exactly to the amount, or none to
 * join it back into one row (optionally with a category). A transfer leg
 * is refused, a payslip line is never split, the partner's private row
 * answers "Not found". The same lines again change nothing.
 */
export const updateSplits = defineTool({
  name: TOOL,
  access: 'write',
  annotations: { destructiveHint: true, idempotentHint: true },
  title: 'Update split lines',
  description:
    'Replaces the split lines of one expense or income, like the app’s split editor: 2 to 50 lines by category that add up exactly to its amount (positive cents, like the amount; the amount never changes), or an empty list to join it back into one row, optionally with categoryId. Replaces the lines it had. Not for a transfer or a payslip line. Repeating the same call changes nothing.',
  input: z.object({
    transactionId: idArg.describe('From search_transactions'),
    splits: z
      .array(
        z.object({
          categoryId: idArg.describe('From list_categories'),
          amountCents: z.number().int().describe('Positive like the amount; negative goes back'),
          memo: z.string().max(MAX_MEMO_LENGTH).nullable().optional(),
        })
      )
      .max(MAX_SPLIT_LINES)
      .describe('The new lines; [] = not split anymore'),
    categoryId: idArg
      .nullable()
      .optional()
      .describe('Only with no lines: the category of the joined row (from list_categories)'),
  }),
  output: writeOutput,
  async run(args, ctx) {
    const { household, user } = ctx.principal
    const { params, ...body } = await validated(updateSplitsValidator, {
      params: { id: args.transactionId },
      splits: args.splits,
      categoryId: args.categoryId,
    })
    const [service, project] = await Promise.all([
      app.container.make(TransactionService),
      transactionProjector(ctx),
    ])

    try {
      return await db.transaction(async (trx) => {
        const row = await lockedEditableRow(ctx, params.id, trx)
        assertLinesAddUp(row, body.splits)
        const before = project(row, await viewerOf(ctx, [row]))

        const saved = await refusalsAsToolErrors(() =>
          service.updateSplits(household, user, params.id, body, trx)
        )
        const after = project(saved, await viewerOf(ctx, [saved]))
        if (isDeepStrictEqual(before, after)) throw new NothingChanged()

        await AssistantWriteLog.record(trx, {
          principal: ctx.principal,
          tool: TOOL,
          action: 'updated',
          transactionIds: [saved.id],
        })
        return { changed: [changedRow(before, after)], skipped: [] }
      })
    } catch (error) {
      if (error instanceof NothingChanged) {
        return { changed: [], skipped: [{ transactionId: params.id, reason: UNCHANGED }] }
      }
      throw error
    }
  },
})
