import * as z from 'zod'
import Transaction from '#models/transaction'
import type { ToolContext } from '#mcp/tool_context'
import AssistantWriteLog from '#services/oauth/assistant_write_log'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type { BulkEditOptions, BulkEditResult, BulkSkipReason } from '#services/ledger/dto'
import { changedRow, type ChangedRow, type SkippedRow } from '#mcp/write_output'
import {
  transactionProjector,
  viewerOf,
  type TransactionProjection,
} from '#mcp/transaction_projection'

/** Rows one bulk write tool call may name (the app's own bulk endpoints take up to 500). */
export const MAX_TOOL_IDS = 50

export const transactionIdsArg = z
  .array(z.number().int().positive())
  .min(1)
  .max(MAX_TOOL_IDS)
  .describe(`1 to ${MAX_TOOL_IDS} distinct transaction ids (from search_transactions)`)

/**
 * What a skipped row's `reason` says, per service outcome. `private` only
 * reaches a tool as a transfer whose other leg is a partner's private row:
 * a selected private row answers "Not found", like a missing id.
 */
export const SKIP_REASONS: Record<BulkSkipReason, string> = {
  transfer: 'transfer_leg',
  split: 'split',
  private: 'private_transfer_leg',
  unchanged: 'unchanged',
  tooManyTags: 'too_many_tags',
}

/** Rows (with their split lines) as `trx` sees them, by id. */
function rowsIn(ctx: ToolContext, trx: TransactionClientContract, ids: readonly number[]) {
  return Transaction.query({ client: trx })
    .withScopes((scopes) => scopes.forHousehold(ctx.principal.household))
    .whereIn('id', [...ids])
    .orderBy('id')
    .preload('splits', (splits) => splits.orderBy('sort_order').orderBy('id'))
}

/**
 * Runs one of the app's bulk edits (bulk categorize, bulk tags) for a
 * write tool, all inside the edit's own DB transaction: a partner's
 * private row answers like a missing id (the whole call is "Not found"),
 * a row the edit would leave as it is is skipped `unchanged`, each row is
 * projected under its lock before and after the change, and the trace is
 * recorded (`updated`) with the change, so nothing is ever half applied.
 */
export async function bulkWrite(
  ctx: ToolContext,
  tool: string,
  edit: (options: BulkEditOptions) => Promise<BulkEditResult>
): Promise<{ changed: ChangedRow[]; skipped: SkippedRow[] }> {
  const project = await transactionProjector(ctx)
  const before = new Map<number, TransactionProjection>()
  const changed: ChangedRow[] = []

  const projected = async (trx: TransactionClientContract, ids: number[]) => {
    const rows = await rowsIn(ctx, trx, ids)
    const viewer = await viewerOf(ctx, rows)
    return rows.map((row) => project(row, viewer))
  }

  const result = await edit({
    hiddenAsMissing: true,
    skipUnchanged: true,
    async locked(trx, ids) {
      for (const row of await projected(trx, ids)) before.set(row.id, row)
    },
    async written(trx, ids) {
      for (const after of await projected(trx, ids)) {
        changed.push(changedRow(before.get(after.id) ?? null, after))
      }
      await AssistantWriteLog.record(trx, {
        principal: ctx.principal,
        tool,
        action: 'updated',
        transactionIds: ids,
      })
    },
  })

  return {
    changed,
    skipped: result.outcomes.flatMap(({ id, skipped }) =>
      skipped === null ? [] : [{ transactionId: id, reason: SKIP_REASONS[skipped] }]
    ),
  }
}
