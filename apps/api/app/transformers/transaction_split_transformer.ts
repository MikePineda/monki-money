import type TransactionSplit from '#models/transaction_split'
import { containsText } from '#domain/text/contains_text'
import { BaseTransformer } from '@adonisjs/core/transformers'

/**
 * One line of a split transaction; `amountCents` is signed like the parent.
 * `matched` is true when the list's text filter (`search`) is found in
 * the line's memo (what the receipt said), so the client can point at the
 * line that made the row match; false without a text filter.
 */
export default class TransactionSplitTransformer extends BaseTransformer<TransactionSplit> {
  constructor(
    resource: TransactionSplit,
    protected search?: string
  ) {
    super(resource)
  }

  toObject() {
    return {
      id: this.resource.id,
      categoryId: this.resource.categoryId,
      amountCents: this.resource.amountCents,
      memo: this.resource.memo,
      sortOrder: this.resource.sortOrder,
      matched: this.search ? containsText(this.resource.memo, this.search) : false,
    }
  }
}
