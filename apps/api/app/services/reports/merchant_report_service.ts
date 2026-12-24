import type User from '#models/user'
import Clock from '#services/clock'
import { inject } from '@adonisjs/core'
import type { I18n } from '@adonisjs/i18n'
import type Household from '#models/household'
import PostingsRepository from '#repositories/postings_repository'
import { assertReportWindow } from '#validators/reports'
import { currentMonth, monthRange, previousMonths, type Month } from '#domain/calendar/month'
import { reportWindow, type WindowInput } from '#domain/reports/report_window'
import { merchantDetail, topMerchants } from '#domain/reports/merchant_breakdown'
import { nameCategories, visibleDescribedPostings } from '#services/reports/item_reading'

export interface MerchantDetailInput {
  /** A merchant key, as the top list answers it. */
  key: string
  /** Number of months, ending at `month`. Default 6. */
  months?: number
  /** Last month of the window; default: the current month. */
  month?: Month
}

/**
 * Where the money goes by merchant (app/domain/reports/merchant_breakdown.ts)
 * and what is inside one merchant's spend, the partner's private rows left
 * out. The merchant key is computed in TypeScript after one household-
 * scoped read of the window, as MerchantPaymentsRepository does.
 */
@inject()
export default class MerchantReportService {
  constructor(
    protected postings: PostingsRepository,
    protected clock: Clock
  ) {}

  /** The top merchants of the window (default: the six months ending with the current one). */
  async top(household: Household, viewer: User, input: WindowInput = {}) {
    const { from, to } = reportWindow(input, this.currentMonth(household))
    assertReportWindow({ from, to })
    return topMerchants(await visibleDescribedPostings(this.postings, household, viewer, from, to))
  }

  /** One merchant over `months` months ending at `month`; an unknown key answers zeros. */
  async detail(household: Household, viewer: User, input: MerchantDetailInput, i18n?: I18n) {
    const months = previousMonths(input.month ?? this.currentMonth(household), input.months ?? 6)
    const from = monthRange(months[0]).from
    const to = monthRange(months[months.length - 1]).to
    const postings = await visibleDescribedPostings(this.postings, household, viewer, from, to)
    const { byCategory, ...detail } = merchantDetail(postings, input.key, months)

    return {
      key: detail.key,
      name: detail.name,
      totalCents: detail.totalCents,
      purchaseCount: detail.purchaseCount,
      itemisedCount: detail.itemisedCount,
      itemisedCents: detail.itemisedCents,
      byCategory: await nameCategories(household, byCategory, i18n),
      points: detail.points,
    }
  }

  protected currentMonth(household: Household) {
    return currentMonth(this.clock.now(), household.timezone)
  }
}
