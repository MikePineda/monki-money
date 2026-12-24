import { DateTime } from 'luxon'
import type { ModelQueryBuilderContract } from '@adonisjs/lucid/types/model'
import Transaction from '#models/transaction'
import { isHiddenFrom, type PrivacyViewer } from '#domain/ledger/privacy'
import type { HouseholdRef } from '#models/mixins/household_scoped'
import type { ReceiptMatchesInput } from '#services/receipts/dto'

/** Days either side of the receipt's date a bank row may land on. */
export const RECEIPT_MATCH_WINDOW_DAYS = 3

/** At most this many rows are offered. */
export const RECEIPT_MATCH_LIMIT = 5

/** A card surcharge may add at most this share of the receipt's total (percent). */
export const RECEIPT_SURCHARGE_PERCENT = 3

/**
 * The most a row may be above `totalCents` and still be offered (whole
 * cents, rounded down: 3% of $10.50 allows 31 cents).
 */
export function maxSurchargeCents(totalCents: number): number {
  return Math.floor((totalCents * RECEIPT_SURCHARGE_PERCENT) / 100)
}

/**
 * The expenses already in the ledger a scanned receipt probably belongs
 * to, so the scanner can offer "add the breakdown to it" before saving a
 * second row:
 *
 * - an expense of exactly `totalCents`, or above it by at most
 *   {@link RECEIPT_SURCHARGE_PERCENT}% (a card surcharge the receipt does
 *   not show; never below the total), the review's "Other on this
 *   receipt" line takes the difference;
 * - dated within {@link RECEIPT_MATCH_WINDOW_DAYS} days of the receipt;
 * - not a transfer leg, not a payslip line, not split yet, in the
 *   receipt's currency when it is known (a transaction takes its account's
 *   currency) and not the partner's private row (which the reader could
 *   not change anyway).
 *
 * Pending bank holds are offered too: a hold upgraded by its posted copy
 * with the same amount keeps its lines (the importer stamps the bank
 * fields only).
 *
 * Every exact match comes before any surcharged one; then the closest
 * date, a posted row before a hold, the smallest difference, the newest
 * row. At most {@link RECEIPT_MATCH_LIMIT}.
 *
 * `includeSplit` offers split rows too: a duplicate check (the MCP
 * `add_transaction`) must find a purchase whose receipt was already saved
 * onto it, even though the scanner cannot add a breakdown to it again.
 */
export default class ReceiptMatches {
  async find(
    household: HouseholdRef,
    viewer: PrivacyViewer,
    input: ReceiptMatchesInput,
    options: { includeSplit?: boolean } = {}
  ): Promise<Transaction[]> {
    const rows = await this.matching(household, input)
      .if(!options.includeSplit, (query) => query.where('is_split', false))
      .orderByRaw('(amount_cents <> ?)', [-input.totalCents])
      .orderByRaw('ABS(date - ?::date)', [input.date])
      .orderByRaw("(status = 'pending')")
      .orderBy('amount_cents', 'desc')
      .orderBy('id', 'desc')
      // Enough to fill the page once the partner's private rows are left out.
      .limit(RECEIPT_MATCH_LIMIT * 4)
      .preload('splits')

    return rows.filter((row) => !isHiddenFrom(row, viewer)).slice(0, RECEIPT_MATCH_LIMIT)
  }

  /**
   * Whether a row `viewer` may see meets every rule of {@link find} except
   * that it is split already: probably this same receipt, applied before
   * (by the partner, for example), so "nothing matched" would be false.
   */
  async alreadySplit(
    household: HouseholdRef,
    viewer: PrivacyViewer,
    input: ReceiptMatchesInput
  ): Promise<boolean> {
    const row = await this.visibleTo(viewer, this.matching(household, input))
      .where('is_split', true)
      .select('id')
      .first()

    return row !== null
  }

  /**
   * How far the bank data reaches: the latest date among the household's
   * imported rows (pending holds included) that `viewer` may see, or null
   * when nothing was imported yet. A purchase after it cannot be in the
   * ledger as a bank row yet.
   */
  async bankThrough(household: HouseholdRef, viewer: PrivacyViewer): Promise<string | null> {
    const imported = Transaction.query()
      .withScopes((scopes) => scopes.forHousehold(household))
      .where('source', 'import')
    const [row] = await this.visibleTo(viewer, imported)
      .max('date as through')
      .pojo<{ through: string | null }>()

    return row?.through ?? null
  }

  /** Every match rule but the split one: kind, amount, window, currency, household. */
  private matching(household: HouseholdRef, input: ReceiptMatchesInput) {
    const day = DateTime.fromISO(input.date, { zone: 'utc' })
    const from = day.minus({ days: RECEIPT_MATCH_WINDOW_DAYS }).toISODate()!
    const to = day.plus({ days: RECEIPT_MATCH_WINDOW_DAYS }).toISODate()!
    const exact = -input.totalCents
    const farthest = -(input.totalCents + maxSurchargeCents(input.totalCents))

    return Transaction.query()
      .withScopes((scopes) => scopes.forHousehold(household))
      .where('kind', 'expense')
      .whereBetween('amount_cents', [farthest, exact])
      .whereBetween('date', [from, to])
      .whereNull('transfer_id')
      .whereNull('payslip_id')
      .if(input.currencyCode, (query) => query.where('currency_code', input.currencyCode!))
  }

  /** Leaves out the partner's private rows: isHiddenFrom (app/domain/ledger/privacy.ts) in SQL. */
  private visibleTo(
    viewer: PrivacyViewer,
    rows: ModelQueryBuilderContract<typeof Transaction, Transaction>
  ) {
    const members = [...viewer.memberIds].filter((id) => id !== viewer.userId)
    const owner = 'COALESCE(paid_by_user_id, created_by_user_id)'

    return rows.if(members.length > 0, (query) =>
      query.where((visible) =>
        visible
          .where('is_private', false)
          .orWhereRaw(`${owner} IS NULL`)
          .orWhereRaw(`${owner} NOT IN (${members.map(() => '?').join(', ')})`, members)
      )
    )
  }
}
