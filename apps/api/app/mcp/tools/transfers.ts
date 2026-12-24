import * as z from 'zod'
import app from '@adonisjs/core/services/app'
import type Transfer from '#models/transfer'
import { defineTool } from '#mcp/tool'
import { ToolError } from '#mcp/tool_errors'
import { dateArg, idArg, validated } from '#mcp/schemas'
import TransferService from '#services/ledger/transfer_service'
import AssistantWriteLog from '#services/oauth/assistant_write_log'
import { createTransferValidator, updateTransferValidator } from '#validators/transfers'
import { changedRow, writeOutputSchema, type ChangedRow } from '#mcp/write_output'
import { transactionProjector, type TransactionProjection } from '#mcp/transaction_projection'
import type { CreateTransferInput } from '#services/ledger/dto'
import {
  NothingChanged,
  UNCHANGED,
  projectedIn,
  projectedRows,
  refusalsAsToolErrors,
  sameProjections,
} from '#mcp/ledger_edit'

const tagList = z
  .array(z.string().min(1).max(40))
  .max(20)
  .optional()
  .describe('Tags on both sides (a trip, an event); on an edit, the full new list')

const memoArg = z.string().max(255).nullable().optional().describe('A note on both sides')

/** A clientId that already added another transfer: nothing is shown or added. */
export const TRANSFER_CLIENT_ID_REUSED_MESSAGE =
  'Invalid input: this clientId already added a transfer, and its amount, date or accounts are different now (a person may have edited it). Nothing was added. If this is a retry, stop: the transfer is there. Use a new clientId only for a different transfer.'

/** Only a true retry answers "already added": anything else is another transfer. */
function assertSameTransfer(transfer: Transfer, input: CreateTransferInput) {
  if (
    transfer.amountCents !== input.amountCents ||
    transfer.date !== input.date ||
    transfer.fromAccountId !== input.fromAccountId ||
    transfer.toAccountId !== input.toAccountId
  ) {
    throw new ToolError('invalid_input', TRANSFER_CLIENT_ID_REUSED_MESSAGE)
  }
}

const ADD_TRANSFER = 'add_transfer'

/**
 * Moves money between two of the household's own accounts through
 * POST /transfers' own validator and service: one transfer and its two
 * sides (out of one account, into the other), never spending or income.
 * The clientId is the idempotency key, as in the app's quick add.
 */
export const addTransfer = defineTool({
  name: ADD_TRANSFER,
  access: 'write',
  annotations: { destructiveHint: false, idempotentHint: true },
  title: 'Add a transfer',
  description:
    'Records money moved between two of the household’s own accounts (to savings, paying a card), like the app: one transfer with two sides, never spending or income. amountCents is positive. Generate a new clientId (uuid) per transfer and reuse it on a retry: the same clientId never adds a second one. Confirm both accounts with the person.',
  input: z.object({
    clientId: z.uuid().describe('New uuid per transfer; the same one on a retry'),
    fromAccountId: idArg.describe('The account the money leaves (from get_overview)'),
    toAccountId: idArg.describe('The account it arrives in (from get_overview)'),
    date: dateArg,
    amountCents: z.number().int().positive().describe('Positive integer cents'),
    memo: memoArg,
    tags: tagList,
  }),
  output: writeOutputSchema({
    added: z.boolean().describe('true only when this call added the transfer'),
    transferId: z.number(),
    message: z.string(),
  }),
  async run(args, ctx) {
    const { household, user } = ctx.principal
    const input = await validated(createTransferValidator, { ...args })
    const service = await app.container.make(TransferService)

    const { transfer, created } = await refusalsAsToolErrors(() =>
      service.create(household, user, input, {
        written: (trx, ids) =>
          AssistantWriteLog.record(trx, {
            principal: ctx.principal,
            tool: ADD_TRANSFER,
            action: 'created',
            transactionIds: ids,
          }),
      })
    )
    if (!created) {
      assertSameTransfer(transfer, input)
      return {
        changed: [],
        skipped: [],
        added: false,
        transferId: transfer.id,
        message: 'Already added with this clientId: nothing new was added.',
      }
    }

    const legs = await projectedRows(ctx, outgoingFirst(transfer))
    return {
      changed: legs.map((leg) => changedRow(null, leg)),
      skipped: [],
      added: true,
      transferId: transfer.id,
      message: 'Added.',
    }
  },
})

/** The transfer's legs, the outgoing one first. */
function outgoingFirst(transfer: Transfer) {
  return [...transfer.legs].sort((a, b) => a.amountCents - b.amountCents || a.id - b.id)
}

const UPDATE_TRANSFER = 'update_transfer'

/**
 * Edits a transfer through PATCH /transfers/:id's own validator and
 * service (the app's transfer edit): both sides follow. A transfer that
 * carries a payslip's net keeps its amount and source account; a side
 * that is the partner's private row makes the transfer "Not found". A call
 * that changes nothing is rolled back and answers both sides `unchanged`.
 */
export const updateTransfer = defineTool({
  name: UPDATE_TRANSFER,
  access: 'write',
  annotations: { destructiveHint: true, idempotentHint: true },
  title: 'Update a transfer',
  description:
    'Changes a transfer between the household’s accounts, like the app’s transfer edit: give only the fields to change; both sides follow. amountCents is positive. A transfer that carries a payslip’s net keeps its amount and source account. Repeating the same call changes nothing.',
  input: z.object({
    transferId: idArg.describe('The transferId of either side (from search_transactions)'),
    fromAccountId: idArg.optional().describe('From get_overview'),
    toAccountId: idArg.optional().describe('From get_overview'),
    date: dateArg.optional(),
    amountCents: z.number().int().positive().optional().describe('Positive integer cents'),
    memo: memoArg,
    tags: tagList,
  }),
  output: writeOutputSchema({ transferId: z.number() }),
  async run(args, ctx) {
    const { household, user } = ctx.principal
    const { transferId, ...fields } = args
    if (Object.values(fields).every((value) => value === undefined)) {
      throw new ToolError('invalid_input', 'Invalid input: give at least one field to change.')
    }
    const { params, ...body } = await validated(updateTransferValidator, {
      params: { id: transferId },
      ...fields,
    })
    const service = await app.container.make(TransferService)
    const project = await transactionProjector(ctx)
    const before = new Map<number, TransactionProjection>()
    const changed: ChangedRow[] = []
    let legIds: number[] = []

    try {
      await refusalsAsToolErrors(
        () =>
          service.update(household, user, params.id, body, {
            async locked(trx, ids) {
              for (const leg of await projectedIn(ctx, project, trx, ids)) before.set(leg.id, leg)
            },
            async written(trx, ids) {
              legIds = ids
              const after = await projectedIn(ctx, project, trx, ids)
              if (sameProjections(before, after)) throw new NothingChanged()
              for (const leg of after) changed.push(changedRow(before.get(leg.id) ?? null, leg))
              await AssistantWriteLog.record(trx, {
                principal: ctx.principal,
                tool: UPDATE_TRANSFER,
                action: 'updated',
                transactionIds: ids,
              })
            },
          }),
        'transfer'
      )
    } catch (error) {
      if (error instanceof NothingChanged) {
        return {
          changed: [],
          skipped: legIds.map((id) => ({ transactionId: id, reason: UNCHANGED })),
          transferId: params.id,
        }
      }
      throw error
    }
    return { changed, skipped: [], transferId: params.id }
  },
})
