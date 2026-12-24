import type Transaction from '#models/transaction'
import { isHiddenFrom, unlessHiddenPayslipMemo, type LedgerViewer } from '#domain/ledger/privacy'
import { BaseTransformer } from '@adonisjs/core/transformers'
import { isoTimestamp } from '#domain/time/iso_timestamp'
import TransactionSplitTransformer from '#transformers/transaction_split_transformer'

/**
 * A ledger row as `viewer` may see it (needs `splits` preloaded).
 * `amountCents` is signed: negative = money out.
 *
 * Privacy: a partner's private transaction keeps its amount, date,
 * account, payer and kind, but its payee, notes, bank description, tags,
 * category and split lines are withheld and it never shows as "needs
 * review" (`isMasked: true`), so the app shows it as "Private". A
 * transfer leg whose note is the memo of a payslip with a private gross
 * line (`viewer.hiddenPayslipMemos`) keeps everything but that note.
 *
 * `addedWith` is the name of the assistant (MCP connection) that created
 * the row, from `assistantCreation` when preloaded (TransactionService.find
 * and the list do); null when none did, when not preloaded, and always
 * for a masked row. `changedWith` is the last assistant that changed a row
 * none created, and when (`assistantChange`, under the same rules): null
 * when `addedWith` says more.
 *
 * `search` is the list's text filter: each split line says whether its
 * memo matches it (`matched`).
 */
export default class TransactionTransformer extends BaseTransformer<Transaction> {
  constructor(
    resource: Transaction,
    protected viewer: LedgerViewer,
    /** The list's text filter (`q`), which marks the split lines it matches. */
    protected search?: string
  ) {
    super(resource)
  }

  toObject() {
    const transaction = this.resource
    const masked = isHiddenFrom(transaction, this.viewer)
    const creation = masked ? null : (transaction.assistantCreation ?? null)
    const change = masked || creation ? null : (transaction.assistantChange ?? null)

    return {
      id: transaction.id,
      accountId: transaction.accountId,
      kind: transaction.kind,
      date: transaction.date,
      bankDate: transaction.bankDate,
      amountCents: transaction.amountCents,
      currencyCode: transaction.currencyCode,
      payee: masked ? null : transaction.payee,
      description: masked
        ? null
        : unlessHiddenPayslipMemo(transaction.description, transaction.transferId, this.viewer),
      rawDescription: masked ? null : transaction.rawDescription,
      categoryId: masked ? null : transaction.categoryId,
      isSplit: masked ? false : transaction.isSplit,
      splits: TransactionSplitTransformer.transform(
        masked ? [] : (transaction.splits ?? []),
        this.search
      ),
      transferId: transaction.transferId,
      /** Set on the gross and deduction rows of a payslip (their amounts belong to it). */
      payslipId: transaction.payslipId,
      paidByUserId: transaction.paidByUserId,
      status: transaction.status,
      source: transaction.source,
      needsReview: masked ? false : transaction.needsReview,
      cardSuffix: transaction.cardSuffix,
      clientId: transaction.clientId,
      isPrivate: transaction.isPrivate,
      isMasked: masked,
      tags: masked ? [] : transaction.tags,
      addedWith: creation?.clientName ?? null,
      changedWith: change && { name: change.clientName, at: isoTimestamp(change.createdAt)! },
      createdByUserId: transaction.createdByUserId,
      updatedByUserId: transaction.updatedByUserId,
      createdAt: isoTimestamp(transaction.createdAt)!,
      updatedAt: isoTimestamp(transaction.updatedAt)!,
    }
  }
}
