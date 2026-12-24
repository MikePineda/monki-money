import vine, { errors } from '@vinejs/vine'
import type { FieldContext } from '@vinejs/vine/types'
import { addMonths, monthOf } from '#domain/calendar/month'
import { id, idParams, isoDate, month } from '#validators/rules'

/** Up to two years of history per request. */
const months = () => vine.number().withoutDecimals().min(1).max(24)

export const monthReportValidator = vine.create({
  month: month().optional(),
  paidByUserId: id().optional(),
})

export const trendReportValidator = vine.create({
  months: months().optional(),
  month: month().optional(),
  groupBy: vine.enum(['group', 'category'] as const).optional(),
})

export const categoryReportValidator = vine.create({
  params: idParams(),
  months: months().optional(),
  month: month().optional(),
})

/** The longest window of the item and merchant reports. */
export const MAX_WINDOW_MONTHS = 24

/** What is wrong with a window of calendar dates (inclusive), else null. */
function windowProblem(from: string, to: string): 'to.beforeFrom' | 'to.windowTooLong' | null {
  if (to < from) return 'to.beforeFrom'
  // `to` must come before the same day 24 months on (a day the month lacks still sorts right).
  const limit = `${addMonths(monthOf(from), MAX_WINDOW_MONTHS)}${from.slice(7)}`
  return to >= limit ? 'to.windowTooLong' : null
}

const WINDOW_MESSAGES = {
  'to.beforeFrom': 'The end date must be on or after the start date',
  'to.windowTooLong': 'Choose a window of at most {{ max }} months',
} as const

/** `to` of a window given with its `from` (a `month` wins over both, so nothing to check). */
const windowRule = vine.createRule((value: unknown, _: undefined, field: FieldContext) => {
  const { from, month: asMonth } = field.parent as { from?: unknown; month?: unknown }
  if (typeof value !== 'string' || typeof from !== 'string' || asMonth !== undefined) return
  const problem = windowProblem(from, value)
  if (problem) field.report(WINDOW_MESSAGES[problem], problem, field, { max: MAX_WINDOW_MONTHS })
})

/**
 * Throws the validation error (422, `invalid_input` through MCP) of a
 * resolved window that is backwards or longer than {@link MAX_WINDOW_MONTHS}
 * months: the validator checks a `from`/`to` pair, this also catches a
 * lone `from` whose end is the current month.
 */
export function assertReportWindow(window: { from: string; to: string }) {
  const problem = windowProblem(window.from, window.to)
  if (!problem) return
  const message = WINDOW_MESSAGES[problem].replace('{{ max }}', String(MAX_WINDOW_MONTHS))
  throw new errors.E_VALIDATION_ERROR([
    { field: 'to', message, rule: problem, meta: { max: MAX_WINDOW_MONTHS } },
  ])
}

/**
 * The window of the item and merchant reports: `month` wins over
 * `from`/`to`; `to` is on or after `from`, at most 24 months later.
 */
const window = () => ({
  month: month().optional(),
  from: isoDate().optional(),
  to: isoDate().use(windowRule()).optional(),
})

/** `GET /reports/items?q=&month=|from=&to=` */
export const itemReportValidator = vine.create({
  q: vine.string().trim().minLength(1).maxLength(100),
  ...window(),
})

/** `GET /reports/merchants?month=|from=&to=` */
export const merchantsReportValidator = vine.create({ ...window() })

/** `GET /reports/merchants/detail?key=&months=&month=` */
export const merchantDetailReportValidator = vine.create({
  key: vine.string().trim().minLength(1).maxLength(200),
  months: months().optional(),
  month: month().optional(),
})
