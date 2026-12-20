import type { TagRange } from '../../core/ledger/tags.api'
import { addMonths, isIsoDate, yearOf, type IsoDate, type YearMonth } from '../../domain/month'

/**
 * The preset date ranges the tags screens offer (`?period=` in their URL):
 * every date, the last twelve months, this calendar year or the one before.
 */
export const TAG_PERIODS = ['all', 'last12', 'thisYear', 'lastYear'] as const
export type TagPeriod = (typeof TAG_PERIODS)[number]

/**
 * The dates on screen: a preset, or a custom range of two calendar days,
 * both included (`?period=custom&from=YYYY-MM-DD&to=YYYY-MM-DD`).
 */
export type TagPeriodChoice =
  { period: TagPeriod } | { period: 'custom'; from: IsoDate; to: IsoDate }

export const ALL_TIME: TagPeriodChoice = { period: 'all' }

/** The query parameters a choice reads from (and writes to) the URL. */
export interface TagPeriodParams {
  period: string | null
  from: string | null
  to: string | null
}

/**
 * The period in a URL. Anything unknown (or none) is every date, and so is
 * a custom range without two real dates in order.
 */
export function tagPeriodOf(params: Partial<TagPeriodParams>): TagPeriodChoice {
  const period = params.period ?? ''
  if (period === 'custom') {
    const from = params.from ?? ''
    const to = params.to ?? ''
    return isIsoDate(from) && isIsoDate(to) && from <= to ? { period, from, to } : ALL_TIME
  }
  return (TAG_PERIODS as readonly string[]).includes(period)
    ? { period: period as TagPeriod }
    : ALL_TIME
}

/** The period's query parameters, read from a route's `queryParamMap`. */
export function periodParamsOf(params: { get(name: string): string | null }): TagPeriodParams {
  return { period: params.get('period'), from: params.get('from'), to: params.get('to') }
}

/** The query parameters of `choice`; `null` drops one from the URL. */
export function tagPeriodParams(choice: TagPeriodChoice): TagPeriodParams {
  if (choice.period === 'custom') {
    return { period: 'custom', from: choice.from, to: choice.to }
  }
  return { period: choice.period === 'all' ? null : choice.period, from: null, to: null }
}

/** One string per distinct choice: two custom ranges differ by their dates. */
export function tagPeriodKey(choice: TagPeriodChoice): string {
  return choice.period === 'custom' ? `custom:${choice.from}:${choice.to}` : choice.period
}

export function sameTagPeriod(a: TagPeriodChoice, b: TagPeriodChoice): boolean {
  return tagPeriodKey(a) === tagPeriodKey(b)
}

/**
 * The `from`/`to` dates of `choice`, counted from `current` (this month in
 * the household's time zone). The last twelve months include this one and
 * stay open at the end; a custom range is its own two dates.
 */
export function tagRangeOf(choice: TagPeriodChoice, current: YearMonth): TagRange {
  const year = yearOf(current)
  switch (choice.period) {
    case 'all':
      return {}
    case 'last12':
      return { from: `${addMonths(current, -11)}-01` }
    case 'thisYear':
      return { from: `${year}-01-01`, to: `${year}-12-31` }
    case 'lastYear':
      return { from: `${year - 1}-01-01`, to: `${year - 1}-12-31` }
    case 'custom':
      return { from: choice.from, to: choice.to }
  }
}

/** What is wrong with a custom range typed in the sheet, field by field. */
export interface TagRangeProblems {
  from?: 'missing'
  to?: 'missing' | 'order'
}

/**
 * Both dates are needed, and the end may not come before the start (the
 * API would take it and answer with nothing). The same day twice is fine.
 */
export function tagRangeProblems(range: { from: string; to: string }): TagRangeProblems {
  const problems: TagRangeProblems = {}
  const from = isIsoDate(range.from)
  const to = isIsoDate(range.to)
  if (!from) {
    problems.from = 'missing'
  }
  if (!to) {
    problems.to = 'missing'
  } else if (from && range.to < range.from) {
    problems.to = 'order'
  }
  return problems
}
