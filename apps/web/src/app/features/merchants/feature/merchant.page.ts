import { Location } from '@angular/common'
import { Component, computed, effect, inject, input, untracked } from '@angular/core'
import { Router, RouterLink } from '@angular/router'
import { TranslocoPipe, translateSignal } from '@jsverse/transloco'
import { formatMoney } from '../../../domain/money'
import { merchantCategoryBars, merchantTrend } from '../../../domain/merchant-insights'
import { BarListComponent } from '../../../shared/charts/bar-list/bar-list.component'
import { ChartFrameComponent } from '../../../shared/charts/chart-frame/chart-frame.component'
import { TrendLineComponent } from '../../../shared/charts/trend-line/trend-line.component'
import { AmountDisplayComponent } from '../../../shared/ui/amount-display/amount-display.component'
import { APP_LOCALE } from '../../../shared/ui/app-locale.token'
import { BannerComponent } from '../../../shared/ui/banner/banner.component'
import { ButtonComponent } from '../../../shared/ui/button/button.component'
import { EmptyStateComponent } from '../../../shared/ui/empty-state/empty-state.component'
import { IconButtonComponent } from '../../../shared/ui/icon-button/icon-button.component'
import { SkeletonComponent } from '../../../shared/ui/skeleton/skeleton.component'
import { MerchantDetailStore } from '../merchant-detail.store'
import { provideMerchantsScope } from '../merchants.scope'

/**
 * Keys read from TypeScript, relative to the merchants scope:
 * t(merchants.byCategory.uncategorized, merchants.trend.series)
 * and picked at runtime:
 * t(merchants.coverage.some, merchants.coverage.all, merchants.coverage.none)
 */
const WORD_KEYS = ['byCategory.uncategorized', 'trend.series']
const SERIES_ID = 'spent'

/**
 * One merchant `/merchants/:key` over the last six months: its name as the
 * title, what was spent there as the hero with the number of purchases,
 * how much of it was itemised from receipts (an invitation to split one
 * when nothing was), where the money went by category (receipt lines in
 * their own categories) and month by month. Reached from the transaction
 * sheet ("See everything at …") and the Month view's top merchants.
 * Not one of Eme's moments: the empty state keeps the icon square.
 */
@Component({
  selector: 'app-merchant-page',
  imports: [
    AmountDisplayComponent,
    BannerComponent,
    BarListComponent,
    ButtonComponent,
    ChartFrameComponent,
    EmptyStateComponent,
    IconButtonComponent,
    RouterLink,
    SkeletonComponent,
    TranslocoPipe,
    TrendLineComponent,
  ],
  providers: [MerchantDetailStore, provideMerchantsScope()],
  template: `
    <header class="flex h-14 items-center gap-1 pr-4 pl-1">
      <button
        appIconButton
        type="button"
        icon="arrow-left"
        data-testid="merchant.back"
        [label]="'merchants.back' | transloco"
        (click)="leave()"
      ></button>
      <h1 class="min-w-0 flex-1 truncate text-heading text-ink-1" data-testid="merchant.name">
        {{ store.detail()?.name ?? ('merchants.title' | transloco) }}
      </h1>
    </header>

    @switch (store.status()) {
      @case ('loading') {
        <div class="flex flex-col gap-8 px-4 pt-2" data-testid="merchant.loading" role="status">
          <span class="sr-only">{{ 'merchants.loading' | transloco }}</span>
          <div class="flex flex-col gap-2">
            <app-skeleton width="50%" height="16px" />
            <app-skeleton width="60%" height="48px" />
            <app-skeleton width="80%" height="24px" />
          </div>
          <app-skeleton height="160px" />
          <app-skeleton height="180px" />
        </div>
      }
      @case ('error') {
        <app-banner
          class="mx-4 mt-2"
          data-testid="merchant.error"
          status="critical"
          [message]="'merchants.error' | transloco"
          [actionLabel]="'merchants.retry' | transloco"
          (action)="store.retry()"
        />
      }
      @case ('empty') {
        <app-empty-state
          data-testid="merchant.empty"
          icon="store"
          [title]="'merchants.empty.title' | transloco"
          [body]="'merchants.empty.body' | transloco"
        >
          <a appButton variant="secondary" routerLink="/transactions">{{
            'merchants.empty.action' | transloco
          }}</a>
        </app-empty-state>
      }
      @default {
        @if (store.detail(); as detail) {
          <div class="flex flex-col gap-8 px-4 pt-2 pb-8" data-testid="merchant.content">
            <section class="flex flex-col gap-1 border-b border-line pb-6">
              <p class="text-eyebrow text-ink-2 uppercase">
                {{ 'merchants.hero.eyebrow' | transloco }}
              </p>
              <app-amount-display
                data-testid="merchant.total"
                variant="hero"
                [cents]="detail.totalCents"
              />
              <p class="text-body text-ink-2" data-testid="merchant.purchases">
                {{ 'merchants.hero.purchases' | transloco: { count: detail.purchaseCount } }}
              </p>
              @if (coverage(); as line) {
                <p class="mt-2 text-body text-ink-1" data-testid="merchant.coverage">
                  {{ line.key | transloco: line.params }}
                </p>
              }
            </section>

            <app-chart-frame
              data-testid="merchant.byCategory"
              skeletonHeight="160px"
              [title]="'merchants.byCategory.title' | transloco"
              [subtitle]="'merchants.byCategory.subtitle' | transloco"
              [emptyText]="'merchants.byCategory.empty' | transloco"
              [state]="bars().length > 0 ? 'ready' : 'empty'"
            >
              <app-bar-list
                [data]="bars()"
                [nameHeader]="'merchants.byCategory.header' | transloco"
              />
            </app-chart-frame>

            <app-chart-frame
              data-testid="merchant.trend"
              skeletonHeight="180px"
              [title]="'merchants.trend.title' | transloco"
              [subtitle]="'merchants.hero.eyebrow' | transloco"
              state="ready"
            >
              <app-trend-line [series]="trendSeries()" [data]="trendData()" />
            </app-chart-frame>
          </div>
        }
      }
    }
  `,
})
export default class MerchantPage {
  protected readonly store = inject(MerchantDetailStore)
  private readonly router = inject(Router)
  private readonly location = inject(Location)
  private readonly locale = inject(APP_LOCALE)

  /** `/merchants/:key`, bound by the router (already decoded). */
  readonly key = input.required<string>()

  private readonly words = translateSignal(WORD_KEYS)

  protected readonly bars = computed(() =>
    merchantCategoryBars(this.store.detail()?.byCategory ?? [], this.words()[0] ?? '')
  )
  protected readonly trendSeries = computed(() => [{ id: SERIES_ID, label: this.words()[1] ?? '' }])
  protected readonly trendData = computed(() =>
    merchantTrend(this.store.detail()?.points ?? [], SERIES_ID)
  )

  /** "You itemised 3 of 9 purchases ($120.00 of $410.00)." and its siblings. */
  protected readonly coverage = computed(() => {
    const coverage = this.store.coverage()
    const detail = this.store.detail()
    if (!coverage || !detail) {
      return null
    }
    const money = (cents: number) => formatMoney(cents, this.locale())
    switch (coverage.kind) {
      case 'some':
        return {
          key: 'merchants.coverage.some',
          params: {
            itemised: coverage.itemised,
            purchases: coverage.purchases,
            itemisedAmount: money(coverage.itemisedCents),
            totalAmount: money(coverage.totalCents),
          },
        }
      case 'all':
        return {
          key: 'merchants.coverage.all',
          params: { purchases: coverage.purchases, amount: money(coverage.itemisedCents) },
        }
      case 'none':
        return { key: 'merchants.coverage.none', params: { merchant: detail.name ?? '' } }
      default:
        return null
    }
  })

  constructor() {
    effect(() => {
      const key = this.key()
      untracked(() => this.store.open(key))
    })
  }

  /** Back to the previous screen, or to the month when the merchant was opened directly. */
  protected leave(): void {
    if (this.router.lastSuccessfulNavigation()?.previousNavigation) {
      this.location.back()
    } else {
      void this.router.navigateByUrl('/month')
    }
  }
}
