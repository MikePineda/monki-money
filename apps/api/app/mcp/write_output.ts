import * as z from 'zod'
import { transactionSchema, type TransactionProjection } from '#mcp/transaction_projection'

/**
 * The answer every write tool shares: what it changed (each row before and
 * after, `before` null for a row it created) and what it left alone and
 * why. Rows are the allowlisted projection of `search_transactions`.
 */
export const changedSchema = z.object({
  transactionId: z.number(),
  before: transactionSchema.nullable().describe('null: the tool created this row'),
  after: transactionSchema,
})

export const skippedSchema = z.object({
  transactionId: z.number(),
  reason: z.string().describe('Why this row was left unchanged'),
})

export const writeOutputShape = {
  changed: z.array(changedSchema),
  skipped: z.array(skippedSchema),
}

/** A write tool's output schema: `changed`, `skipped` and its own fields. */
export function writeOutputSchema<Extra extends z.ZodRawShape>(extra: Extra) {
  return z.object({ ...writeOutputShape, ...extra })
}

export const writeOutput = writeOutputSchema({})

export type ChangedRow = z.input<typeof changedSchema>
export type SkippedRow = z.input<typeof skippedSchema>

/** One `changed` entry. */
export function changedRow(
  before: TransactionProjection | null,
  after: TransactionProjection
): ChangedRow {
  return { transactionId: after.id, before, after }
}
