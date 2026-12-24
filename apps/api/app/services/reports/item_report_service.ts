import type User from '#models/user'
import Clock from '#services/clock'
import { inject } from '@adonisjs/core'
import type { I18n } from '@adonisjs/i18n'
import type Household from '#models/household'
import { currentMonth } from '#domain/calendar/month'
import { itemSpend } from '#domain/reports/item_spend'
import PostingsRepository from '#repositories/postings_repository'
import { assertReportWindow } from '#validators/reports'
import { reportWindow, type WindowInput } from '#domain/reports/report_window'
import { nameCategories, visibleDescribedPostings } from '#services/reports/item_reading'

export interface ItemReportInput extends WindowInput {
  /** The item to look for in line memos and notes (trimmed, 1-100 characters). */
  q: string
}

/**
 * "How much on snacks?": the item spend of app/domain/reports/item_spend.ts
 * over the window (default: the six months ending with the current one in
 * the household's time zone), the partner's private rows left out.
 */
@inject()
export default class ItemReportService {
  constructor(
    protected postings: PostingsRepository,
    protected clock: Clock
  ) {}

  async items(household: Household, viewer: User, input: ItemReportInput, i18n?: I18n) {
    const { from, to } = reportWindow(input, currentMonth(this.clock.now(), household.timezone))
    assertReportWindow({ from, to })
    const postings = await visibleDescribedPostings(this.postings, household, viewer, from, to)
    const { byCategory, ...spend } = itemSpend(postings, input.q)

    return {
      query: input.q,
      from,
      to,
      totalCents: spend.totalCents,
      lineCount: spend.lineCount,
      transactionCount: spend.transactionCount,
      byCategory: await nameCategories(household, byCategory, i18n),
      byMerchant: spend.byMerchant,
      lines: spend.lines,
    }
  }
}
