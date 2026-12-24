import { addMonths, monthOf, monthRange, type Month } from '#domain/calendar/month'

/** Months a report covers when it is asked for no dates. */
export const DEFAULT_WINDOW_MONTHS = 6

export type WindowInput = { month?: Month; from?: string; to?: string }

/**
 * The calendar dates (inclusive) a report reads, like the ledger list's
 * filters: `month` wins over `from`/`to`; with neither, the
 * {@link DEFAULT_WINDOW_MONTHS} months ending with `current`. A missing
 * `to` is the end of the current month; a missing `from` starts the six
 * months that end with `to`'s month.
 */
export function reportWindow(input: WindowInput, current: Month): { from: string; to: string } {
  if (input.month) return monthRange(input.month)
  const to = input.to ?? monthRange(current).to
  const from = input.from ?? monthRange(addMonths(monthOf(to), 1 - DEFAULT_WINDOW_MONTHS)).from
  return { from, to }
}
