import { Injectable, computed, inject, resource, signal } from '@angular/core'
import { ReportsApi, type MerchantDetail } from '../../core/ledger/reports.api'
import { itemCoverage } from '../../domain/merchant-insights'

export type MerchantDetailStatus = 'loading' | 'ready' | 'empty' | 'error'

/**
 * One merchant over the last six months (`/merchants/:key`), from
 * `reports.merchants.detail`: the total, how much of it was itemised, by
 * category and per month. A key with nothing the reader can see in the
 * window (unknown, or only the partner's private rows) is `empty`.
 * Provided by the page.
 */
@Injectable()
export class MerchantDetailStore {
  private readonly reports = inject(ReportsApi)

  private readonly key = signal<string | null>(null)
  private readonly attempt = signal(0)

  private readonly loaded = resource({
    params: () => {
      const key = this.key()
      return key === null ? undefined : { key, attempt: this.attempt() }
    },
    loader: ({ params, abortSignal }): Promise<MerchantDetail> =>
      this.reports.merchantDetail(params.key, abortSignal),
  })

  readonly detail = computed(() => (this.loaded.hasValue() ? this.loaded.value() : undefined))

  readonly status = computed<MerchantDetailStatus>(() => {
    if (this.loaded.status() === 'error') {
      return 'error'
    }
    const detail = this.detail()
    if (!detail || this.loaded.isLoading()) {
      return 'loading'
    }
    return detail.purchaseCount === 0 && detail.totalCents === 0 ? 'empty' : 'ready'
  })

  readonly coverage = computed(() => {
    const detail = this.detail()
    return detail ? itemCoverage(detail) : null
  })

  /** Shows this merchant. */
  open(key: string): void {
    this.key.set(key)
  }

  retry(): void {
    this.attempt.update((value) => value + 1)
  }
}
