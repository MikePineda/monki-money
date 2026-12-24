import { Injectable, inject } from '@angular/core'
import { API } from '../api/api'

/**
 * Data access for the ledger reports behind the Month view. Amounts are
 * positive on their own side (`expenseCents` = spent, net of refunds);
 * transfers never count; a partner's private rows show as the `private` bucket.
 */
@Injectable({ providedIn: 'root' })
export class ReportsApi {
  private readonly api = inject(API)

  /** `GET /reports/month?month=YYYY-MM`: totals and lines by group, category and person. */
  async month(month: string) {
    const { data } = await (await this.api()).request('reports.month', { query: { month } })
    return data
  }

  /** `GET /reports/trend`: `months` monthly totals ending at `month`, one series per group. */
  async trend(month: string, months: number) {
    const { data } = await (
      await this.api()
    ).request('reports.trend', { query: { month, months, groupBy: 'group' } })
    return data
  }

  /** `GET /reports/merchants?month=`: the month's top merchants by spend, biggest first. */
  async merchants(month: string, signal?: AbortSignal) {
    const { data } = await (
      await this.api()
    ).request('reports.merchants', {
      query: { month },
      signal,
    })
    return data
  }

  /**
   * `GET /reports/merchants/detail?key=`: one merchant over the last six
   * months (totals, how much was itemised, by category, per month).
   */
  async merchantDetail(key: string, signal?: AbortSignal) {
    const { data } = await (
      await this.api()
    ).request('reports.merchants.detail', {
      query: { key },
      signal,
    })
    return data
  }

  /** `GET /reports/items?q=&month=`: what the month's receipt lines and notes matching `q` add up to. */
  async items(q: string, month: string, signal?: AbortSignal) {
    const { data } = await (
      await this.api()
    ).request('reports.items', {
      query: { q, month },
      signal,
    })
    return data
  }
}

export type MonthReport = Awaited<ReturnType<ReportsApi['month']>>
export type TrendReport = Awaited<ReturnType<ReportsApi['trend']>>
export type MerchantTotal = Awaited<ReturnType<ReportsApi['merchants']>>[number]
export type MerchantDetail = Awaited<ReturnType<ReportsApi['merchantDetail']>>
export type ItemSpend = Awaited<ReturnType<ReportsApi['items']>>
