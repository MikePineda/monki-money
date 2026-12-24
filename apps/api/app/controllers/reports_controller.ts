import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import ReportService from '#services/reports/report_service'
import ItemReportService from '#services/reports/item_report_service'
import MerchantReportService from '#services/reports/merchant_report_service'
import { requestLocale } from '#services/http/request_locale'
import {
  categoryReportValidator,
  itemReportValidator,
  merchantDetailReportValidator,
  merchantsReportValidator,
  monthReportValidator,
  trendReportValidator,
} from '#validators/reports'

/**
 * Reports over the ledger. Amounts are positive on their own side
 * (`expenseCents` = spent net of refunds); transfers never count; a
 * partner's private amounts show under the `private` bucket.
 */
@inject()
export default class ReportsController {
  constructor(
    protected reports: ReportService,
    protected itemReports: ItemReportService,
    protected merchantReports: MerchantReportService
  ) {}

  /** GET /reports/month?month=YYYY-MM&paidByUserId= */
  async month(ctx: HttpContext) {
    const input = await ctx.request.validateUsing(monthReportValidator)

    const summary = await this.reports.month(ctx.household, ctx.auth.getUserOrFail(), {
      ...input,
      locale: requestLocale(ctx),
    })

    return { data: summary }
  }

  /** GET /reports/trend?months=6&groupBy=group|category&month=YYYY-MM */
  async trend(ctx: HttpContext) {
    const input = await ctx.request.validateUsing(trendReportValidator)

    const trend = await this.reports.trend(ctx.household, ctx.auth.getUserOrFail(), input)

    return { data: trend }
  }

  /** GET /reports/category/:id?months=6&month=YYYY-MM */
  async category(ctx: HttpContext) {
    const { params, ...input } = await ctx.request.validateUsing(categoryReportValidator)

    const trend = await this.reports.category(
      ctx.household,
      ctx.auth.getUserOrFail(),
      params.id,
      input
    )

    return { data: trend }
  }

  /**
   * GET /reports/items?q=&month=|from=&to=: what was spent on an item, from
   * split line memos and the notes of rows that are not split.
   */
  async items(ctx: HttpContext) {
    const input = await ctx.request.validateUsing(itemReportValidator)

    const items = await this.itemReports.items(
      ctx.household,
      ctx.auth.getUserOrFail(),
      input,
      ctx.i18n
    )

    return { data: items }
  }

  /** GET /reports/merchants?month=|from=&to=: the top merchants by spend. */
  async merchants(ctx: HttpContext) {
    const input = await ctx.request.validateUsing(merchantsReportValidator)

    const merchants = await this.merchantReports.top(ctx.household, ctx.auth.getUserOrFail(), input)

    return { data: merchants }
  }

  /** GET /reports/merchants/detail?key=&months=6&month=YYYY-MM */
  async merchantDetail(ctx: HttpContext) {
    const input = await ctx.request.validateUsing(merchantDetailReportValidator)

    const detail = await this.merchantReports.detail(
      ctx.household,
      ctx.auth.getUserOrFail(),
      input,
      ctx.i18n
    )

    return { data: detail }
  }

  /** GET /reports/balances: cleared and available balance per account. */
  async balances(ctx: HttpContext) {
    return { data: await this.reports.balances(ctx.household) }
  }
}
