import type ImportRow from '#models/import_row'
import type Transaction from '#models/transaction'
import { isHiddenFrom, type PrivacyViewer } from '#domain/ledger/privacy'
import { BaseTransformer } from '@adonisjs/core/transformers'
import { isoTimestamp } from '#domain/time/iso_timestamp'
import { decodeHtmlEntities } from '#importers/html_entities'
import type { ProvenSide } from '#services/imports/parked_legs'

/**
 * One bank row under review: the bank's data, what the importer proposes
 * (`resolution`, `match`, `suggestion`, `transfer`, payer) and what the
 * person decided. `description` is the bank text (entities decoded): plain
 * text, never HTML. Needs `transaction` and `matchTransaction` preloaded:
 * a row linked to the partner's private transaction hides its bank text,
 * merchant, suggestion and decision (`isMasked`), like the ledger does.
 */
export default class ImportRowTransformer extends BaseTransformer<ImportRow> {
  constructor(
    resource: ImportRow,
    protected viewer: PrivacyViewer
  ) {
    super(resource)
  }

  toObject() {
    const row = this.resource
    const matched = row.matchTransaction ?? null
    const linked = row.transaction ?? matched
    // Linked to the partner's private transaction: the bank text would reveal it.
    const masked = linked !== null && isHiddenFrom(linked, this.viewer)
    const text = <Value>(value: Value) => (masked ? null : value)

    return {
      id: row.id,
      rowIndex: row.rowIndex,
      bankDate: row.bankDate,
      date: row.date,
      amountCents: row.amountCents,
      balanceCents: row.balanceCents,
      transactionType: row.transactionType,
      description: text(decodeHtmlEntities(row.descriptionRaw)),
      descriptionNormalized: text(row.descriptionNormalized),
      merchantKey: text(row.merchantKey),
      merchantFullKey: text(row.merchantFullKey),
      nabCategory: text(row.nabCategory),
      nabMerchant: text(row.nabMerchant),
      isMasked: masked,
      cardSuffix: row.cardSuffix,
      isPending: row.isPending,
      isFutureDated: row.isFutureDated,
      resolution: row.resolution,
      proposedResolution: row.proposedResolution,
      needsReview: row.needsReview,
      reasons: row.reasons,
      match:
        row.matchTransactionId === null
          ? null
          : {
              transactionId: row.matchTransactionId,
              score: row.matchScore,
              upgradesPending: row.upgradesPending,
              transaction: matched ? this.matchedTransaction(matched) : null,
              provenSide: provenSideOf(row.$extras['provenSide'], this.viewer),
              // When a person chooses: the other candidates, each with its own other side.
              alternatives: alternativesOf(row).map((alternative) => ({
                transactionId: alternative.transaction.id,
                transaction: this.matchedTransaction(alternative.transaction),
                provenSide: provenSideOf(alternative.provenSide, this.viewer),
              })),
            },
      suggestion:
        row.suggestionSource === null || masked
          ? null
          : {
              source: row.suggestionSource,
              categoryId: row.suggestedCategoryId,
              confidence: row.suggestionConfidence,
              needsReview: row.suggestionNeedsReview,
              ruleId: row.suggestionRuleId,
              payee: row.suggestedPayee,
            },
      transfer:
        row.transferSignal === null
          ? null
          : {
              signal: row.transferSignal,
              accountId: row.suggestedTransferAccountId,
              legTransactionId: row.transferLegTransactionId,
              ruleId: row.transferRuleId,
              // When several accounts fit: the linked holder is known in several
              // (`accountId` null), or a rule a claim moved (`accountId` proposed).
              ...candidatesOf(row),
            },
      suggestedPaidByUserId: row.suggestedPaidByUserId,
      decision: text(row.decision),
      decidedAt: isoTimestamp(row.decidedAt),
      transactionId: row.transactionId,
      confirmedAt: isoTimestamp(row.confirmedAt),
    }
  }

  /** What the sheet shows of a candidate ledger row (the payee hidden when private to the partner). */
  protected matchedTransaction(transaction: Transaction) {
    return {
      date: transaction.date,
      amountCents: transaction.amountCents,
      payee: isHiddenFrom(transaction, this.viewer) ? null : transaction.payee,
      source: transaction.source,
      status: transaction.status,
      accountId: transaction.accountId,
    }
  }
}

/**
 * A matched transfer leg's other side, as its own bank showed it (account,
 * date, memo), so a person can tell which transfer a leg is. When that
 * other leg is the partner's private transaction, nothing of it shows:
 * only that it is private.
 */
function provenSideOf(side: ProvenSide | null | undefined, viewer: PrivacyViewer) {
  if (!side) return null
  if (isHiddenFrom(side, viewer)) {
    return { accountId: null, date: null, description: null, isPrivate: true }
  }
  return { accountId: side.accountId, date: side.date, description: side.details, isPrivate: false }
}

/** `$extras.matchAlternatives` (`ParkedLegs.attachProvenSides`), empty when not loaded. */
function alternativesOf(
  row: ImportRow
): Array<{ transaction: Transaction; provenSide: ProvenSide | null }> {
  return row.$extras['matchAlternatives'] ?? []
}

/** The accounts a row's transfer may be with, when there are several (else nothing). */
function candidatesOf(row: ImportRow): { candidateAccountIds?: number[] } {
  const ids = row.transferCandidateAccountIds ?? []
  return ids.length > 0 ? { candidateAccountIds: ids } : {}
}
