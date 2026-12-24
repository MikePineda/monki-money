import * as z from 'zod'
import { isDeepStrictEqual } from 'node:util'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import { TRANSACTION_STATUSES } from '@monkimoney/shared'
import { defineTool } from '#mcp/tool'
import { ToolError } from '#mcp/tool_errors'
import { dateArg, idArg, validated } from '#mcp/schemas'
import { changedRow, writeOutput } from '#mcp/write_output'
import { updateTransactionValidator } from '#validators/transactions'
import TransactionService from '#services/ledger/transaction_service'
import AssistantWriteLog from '#services/oauth/assistant_write_log'
import { transactionProjector, viewerOf } from '#mcp/transaction_projection'
import {
  ALREADY_SPLIT_MESSAGE,
  NothingChanged,
  UNCHANGED,
  lockedEditableRow,
  refusalsAsToolErrors,
} from '#mcp/ledger_edit'

const TOOL = 'update_transaction'

/** The fields the app's edit sheet changes (PATCH /transactions/:id), by their API names. */
const FIELDS = [
  'date',
  'amountCents',
  'kind',
  'accountId',
  'categoryId',
  'payee',
  'description',
  'tags',
  'isPrivate',
  'paidByUserId',
  'status',
  'needsReview',
] as const

/**
 * Edits one expense or income through PATCH /transactions/:id's own
 * validator and service (the app's edit sheet): the same rules for a split
 * row (its amount stays its lines' total), a payslip's line (amount, kind,
 * account and date belong to the payslip) and a pending hold. Never
 * `applyToFuture`: an assistant's change teaches no merchant rule. A
 * transfer leg is refused (update_transfer); the partner's private row
 * answers "Not found". A call that changes nothing is rolled back and
 * answers `skipped: unchanged`, with no trace.
 */
export const updateTransaction = defineTool({
  name: TOOL,
  access: 'write',
  annotations: { destructiveHint: true, idempotentHint: true },
  title: 'Update a transaction',
  description:
    'Changes one expense or income, like the app’s edit sheet: give only the fields to change. amountCents is positive (kind gives the sign). A split row keeps its lines (change them with update_splits); a payslip line keeps its amount, kind, account and date; a transfer side is changed with update_transfer. Learns no merchant rule. Repeating the same call changes nothing.',
  input: z.object({
    transactionId: idArg.describe('From search_transactions'),
    date: dateArg.optional(),
    amountCents: z.number().int().positive().optional().describe('Positive integer cents'),
    kind: z.enum(['expense', 'income']).optional(),
    accountId: idArg.optional().describe('From get_overview'),
    categoryId: idArg.nullable().optional().describe('From list_categories; null = none'),
    payee: z.string().max(120).nullable().optional(),
    note: z.string().max(500).nullable().optional().describe('The row’s note (description)'),
    tags: z
      .array(z.string().min(1).max(40))
      .max(20)
      .optional()
      .describe('The full new list of tags (replaces them)'),
    isPrivate: z.boolean().optional().describe("Hidden from the partner's view (amount stays)"),
    paidByUserId: idArg.nullable().optional().describe('A person from get_overview; null = joint'),
    status: z.enum(TRANSACTION_STATUSES).optional(),
    needsReview: z.boolean().optional(),
  }),
  output: writeOutput,
  async run(args, ctx) {
    const { household, user } = ctx.principal
    const { transactionId, note, ...rest } = args
    const fields: Record<string, unknown> = { ...rest, description: note }
    if (FIELDS.every((field) => fields[field] === undefined)) {
      throw new ToolError('invalid_input', 'Invalid input: give at least one field to change.')
    }
    const { params, ...body } = await validated(updateTransactionValidator, {
      params: { id: transactionId },
      ...Object.fromEntries(FIELDS.map((field) => [field, fields[field]])),
    })
    const [service, project] = await Promise.all([
      app.container.make(TransactionService),
      transactionProjector(ctx),
    ])

    try {
      return await db.transaction(async (trx) => {
        const row = await lockedEditableRow(ctx, params.id, trx)
        if (row.isSplit && body.categoryId !== undefined && body.categoryId !== null) {
          throw new ToolError('invalid_input', ALREADY_SPLIT_MESSAGE)
        }
        const before = project(row, await viewerOf(ctx, [row]))

        const saved = await refusalsAsToolErrors(() =>
          service.update(household, user, params.id, body, trx)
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
