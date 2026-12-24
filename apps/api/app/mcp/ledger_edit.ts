import { isDeepStrictEqual } from 'node:util'
import Transaction from '#models/transaction'
import type { ToolContext } from '#mcp/tool_context'
import { ToolError } from '#mcp/tool_errors'
import { isHiddenFrom } from '#domain/ledger/privacy'
import { privacyViewer } from '#services/ledger/privacy_viewer'
import {
  AlreadySplit,
  PayslipLineReadOnly,
  PrivateTransaction,
  TransferLegReadOnly,
} from '#exceptions/errors'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import {
  transactionProjector,
  viewerOf,
  type TransactionProjection,
  type TransactionProjector,
} from '#mcp/transaction_projection'

/**
 * Shared pieces of the ledger edit tools (update_transaction,
 * update_splits, add_transfer, update_transfer, add_payslip, rename_tag):
 * the services' refusals in words a model can act on, the rows projected
 * inside the edit's DB transaction, and a no-op detected after the change
 * and rolled back, so an unchanged call writes nothing and leaves no trace.
 */

/** The skip reason of a call that would leave the record exactly as it is. */
export const UNCHANGED = 'unchanged'

export const TRANSFER_LEG_MESSAGE =
  'This transaction is one side of a transfer between accounts: change it with update_transfer (its transferId), which keeps both sides together.'

export const PAYSLIP_LINE_MESSAGE =
  'This transaction is a line of a payslip, which owns its amount, kind, account and date, and it cannot be split. In monkimoney the person can delete the payslip and record it again.'

export const PAYSLIP_NET_MESSAGE =
  "This transfer carries a payslip's net: its amount and source account belong to the payslip. In monkimoney the person can delete the payslip and record it again."

export const ALREADY_SPLIT_MESSAGE =
  'This transaction is split into lines: change them, or join them back, with update_splits.'

/** Thrown inside an edit's DB transaction to roll back a change that changed nothing. */
export class NothingChanged extends Error {}

/**
 * The service's domain refusals as the model reads them: a partner's
 * private row is "not found" (the web answers 403; the tool never reveals
 * it), the others say what to do instead. Anything else passes through to
 * `toToolError`.
 */
export function ledgerRefusal(error: unknown, payslip: 'line' | 'transfer' = 'line'): unknown {
  if (error instanceof PrivateTransaction) return ToolError.notFound()
  if (error instanceof TransferLegReadOnly) {
    return new ToolError('invalid_input', TRANSFER_LEG_MESSAGE)
  }
  if (error instanceof PayslipLineReadOnly) {
    return new ToolError(
      'invalid_input',
      payslip === 'transfer' ? PAYSLIP_NET_MESSAGE : PAYSLIP_LINE_MESSAGE
    )
  }
  if (error instanceof AlreadySplit) return new ToolError('invalid_input', ALREADY_SPLIT_MESSAGE)
  return error
}

/** Runs `work`, turning the service's refusals into tool errors. */
export async function refusalsAsToolErrors<T>(
  work: () => Promise<T>,
  payslip: 'line' | 'transfer' = 'line'
): Promise<T> {
  try {
    return await work()
  } catch (error) {
    throw ledgerRefusal(error, payslip)
  }
}

/**
 * The row locked for the rest of `trx`, or `not_found` when it is missing,
 * another household's or the partner's private row (the three answer the
 * same). A transfer leg is refused, pointing at update_transfer.
 */
export async function lockedEditableRow(
  ctx: ToolContext,
  transactionId: number,
  trx: TransactionClientContract
) {
  const { household, user } = ctx.principal
  const row = await Transaction.query({ client: trx })
    .where('household_id', household.id)
    .where('id', transactionId)
    .forUpdate()
    .first()
  if (!row || isHiddenFrom(row, await privacyViewer(household, user))) throw ToolError.notFound()
  if (row.isTransferLeg) throw new ToolError('invalid_input', TRANSFER_LEG_MESSAGE)
  await row.load('splits', (splits) => splits.orderBy('sort_order').orderBy('id'))
  return row
}

/** Projects rows `ids` (with their lines) as `trx` sees them, in the order of `ids`. */
export async function projectedIn(
  ctx: ToolContext,
  project: TransactionProjector,
  trx: TransactionClientContract,
  ids: readonly number[]
): Promise<TransactionProjection[]> {
  if (ids.length === 0) return []
  const rows = await Transaction.query({ client: trx })
    .withScopes((scopes) => scopes.forHousehold(ctx.principal.household))
    .whereIn('id', [...ids])
    .preload('splits', (splits) => splits.orderBy('sort_order').orderBy('id'))
  const viewer = await viewerOf(ctx, rows)
  const byId = new Map(rows.map((row) => [row.id, project(row, viewer)]))
  return ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []))
}

/** Projects rows already loaded (with their lines). */
export async function projectedRows(ctx: ToolContext, rows: Transaction[]) {
  const [project, viewer] = await Promise.all([transactionProjector(ctx), viewerOf(ctx, rows)])
  return rows.map((row) => project(row, viewer))
}

/** Whether every projection in `after` equals the one in `before` with its id. */
export function sameProjections(
  before: ReadonlyMap<number, TransactionProjection>,
  after: readonly TransactionProjection[]
) {
  return (
    after.length === before.size && after.every((row) => isDeepStrictEqual(before.get(row.id), row))
  )
}
