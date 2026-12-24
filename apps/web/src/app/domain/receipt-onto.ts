/**
 * A scanned receipt applied to a transaction already in the ledger. The
 * rule lives in `@monkimoney/shared` (`receipt_onto.ts`), shared with the
 * API's assistant tool; this file adds the review's glue: the "Other on
 * this receipt" line's id and the review lines (whose words are their
 * `description`) turned into the shared rule's lines (whose words are their
 * `memo`). Pure: no Angular.
 */
import {
  ontoPatch as sharedOntoPatch,
  type OntoInput as SharedOntoInput,
  type OntoPatch,
} from '@monkimoney/shared'
import type { ReceiptLine } from './receipt-draft'

export {
  ontoCurrencyMismatch,
  ontoIssues,
  ontoOtherCents,
  receiptTargetProblem,
  receiptTotalDiffers,
  type OntoPatch,
  type ReceiptTarget,
  type ReceiptTargetProblem,
} from '@monkimoney/shared'

/** The review's id for the "Other on this receipt" line (receipt lines count from 1). */
export const OTHER_LINE_ID = 0

export interface OntoInput extends Omit<SharedOntoInput, 'lines'> {
  lines: readonly ReceiptLine[]
}

/**
 * The `PATCH /transactions/:id` body for the review's lines (see the
 * shared `ontoPatch`). Throws while `ontoIssues` reports a problem.
 */
export function ontoPatch(input: OntoInput): OntoPatch {
  return sharedOntoPatch({
    ...input,
    lines: input.lines.map((item) => ({
      categoryId: item.categoryId,
      amountCents: item.amountCents,
      memo: item.description,
    })),
  })
}
