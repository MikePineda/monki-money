import vine from '@vinejs/vine'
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

/** The window of the item and merchant reports: `month` wins over `from`/`to`. */
const window = () => ({
  month: month().optional(),
  from: isoDate().optional(),
  to: isoDate().optional(),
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
