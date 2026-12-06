import type { PayoutCandidate } from './payslip-draft'

/** A file's first and last dates ('YYYY-MM-DD'); null when the batch does not know them. */
export interface DateSpan {
  from: string | null
  to: string | null
}

/**
 * The payouts without a payslip (`GET /payslips/candidates`) that an import
 * brought into `accountId`: transfers from a wallet (an umbrella service's)
 * into the imported account, dated within the file. Until their payslip is
 * recorded the wallet shows a negative balance, so the import result says so.
 */
export function payoutsInto(
  candidates: readonly PayoutCandidate[],
  accountId: number,
  span: DateSpan
): PayoutCandidate[] {
  return candidates.filter(
    (candidate) =>
      candidate.toAccountId === accountId &&
      (span.from === null || candidate.date >= span.from) &&
      (span.to === null || candidate.date <= span.to)
  )
}
