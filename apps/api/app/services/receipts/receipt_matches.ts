import { DateTime } from 'luxon'
import Transaction from '#models/transaction'
import { isHiddenFrom, type PrivacyViewer } from '#domain/ledger/privacy'
import type { HouseholdRef } from '#models/mixins/household_scoped'
import type { ReceiptMatchesInput } from '#services/receipts/dto'

/** Days either side of the receipt's date a bank row may land on. */
export const RECEIPT_MATCH_WINDOW_DAYS = 3

/** At most this many rows are offered. */
export const RECEIPT_MATCH_LIMIT = 5

/**
 * The expenses already in the ledger a scanned receipt probably belongs
 * to, so the scanner can offer "add the breakdown to it" before saving a
 * second row: the same total (an expense of exactly `totalCents`), dated
 * within {@link RECEIPT_MATCH_WINDOW_DAYS} days of the receipt, not a
 * transfer leg, not a payslip line, not split yet, not a pending bank
 * hold (the posted copy can carry another amount and replace it: the
 * person scans once it is posted), in the receipt's currency when it is
 * known (a transaction takes its account's currency) and not the partner's
 * private row (which the reader could not change anyway). Closest date
 * first, then the newest row.
 */
export default class ReceiptMatches {
  async find(
    household: HouseholdRef,
    viewer: PrivacyViewer,
    input: ReceiptMatchesInput
  ): Promise<Transaction[]> {
    const day = DateTime.fromISO(input.date, { zone: 'utc' })
    const from = day.minus({ days: RECEIPT_MATCH_WINDOW_DAYS }).toISODate()!
    const to = day.plus({ days: RECEIPT_MATCH_WINDOW_DAYS }).toISODate()!

    const rows = await Transaction.query()
      .withScopes((scopes) => scopes.forHousehold(household))
      .where('kind', 'expense')
      .where('amount_cents', -input.totalCents)
      .whereBetween('date', [from, to])
      .whereNull('transfer_id')
      .whereNull('payslip_id')
      .where('is_split', false)
      .whereNot('status', 'pending')
      .if(input.currencyCode, (query) => query.where('currency_code', input.currencyCode!))
      .orderByRaw('ABS(date - ?::date)', [input.date])
      .orderBy('id', 'desc')
      // Enough to fill the page once the partner's private rows are left out.
      .limit(RECEIPT_MATCH_LIMIT * 4)
      .preload('splits')

    return rows.filter((row) => !isHiddenFrom(row, viewer)).slice(0, RECEIPT_MATCH_LIMIT)
  }
}
