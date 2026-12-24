import { Component, signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { provideRouter, withComponentInputBinding } from '@angular/router'
import { RouterTestingHarness } from '@angular/router/testing'
import { i18nTesting, i18nTestingProviders } from '../../../../testing/i18n-testing'
import { aMerchantDetail, anUnknownMerchant } from '../../../../testing/merchant-fixtures'
import { networkError } from '../../../../testing/session-fixtures'
import type { MerchantDetail } from '../../../core/ledger/reports.api'
import { ReportsApi } from '../../../core/ledger/reports.api'
import { APP_LOCALE } from '../../../shared/ui/app-locale.token'
import MerchantPage from './merchant.page'

@Component({ template: '<p data-testid="stub">elsewhere</p>' })
class Stub {}

describe('MerchantPage', () => {
  let reports: { merchantDetail: ReturnType<typeof vi.fn> }

  async function open(
    options: { detail?: MerchantDetail; failing?: boolean; lang?: 'en' | 'es'; url?: string } = {}
  ) {
    reports = {
      merchantDetail: vi.fn(async () => {
        if (options.failing) {
          throw networkError()
        }
        return options.detail ?? aMerchantDetail()
      }),
    }
    TestBed.configureTestingModule({
      imports: [i18nTesting({ lang: options.lang ?? 'en' })],
      providers: [
        i18nTestingProviders(),
        provideRouter(
          [
            { path: 'month', component: Stub },
            { path: 'transactions', component: Stub },
            { path: 'merchants/:key', component: MerchantPage },
          ],
          withComponentInputBinding()
        ),
        { provide: ReportsApi, useValue: reports },
        { provide: APP_LOCALE, useValue: signal(options.lang === 'es' ? 'es-MX' : 'en-AU') },
      ],
    })
    const harness = await RouterTestingHarness.create()
    await harness.navigateByUrl(options.url ?? '/merchants/corner%20grocer')
    const root = harness.fixture.nativeElement as HTMLElement
    await vi.waitFor(() => {
      expect(root.querySelector('[data-testid="merchant.loading"]')).toBeNull()
    })
    await harness.fixture.whenStable()
    return { harness, root }
  }

  function text(root: ParentNode, selector: string): string {
    return root.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
  }

  it('test_the_merchant_key_comes_from_the_url', async () => {
    await open()

    expect(reports.merchantDetail).toHaveBeenCalledWith('corner grocer', expect.anything())
  })

  it('test_the_title_is_the_merchant_and_the_hero_its_total', async () => {
    const { root } = await open()

    expect(text(root, '[data-testid="merchant.name"]')).toBe('Corner Grocer')
    expect(text(root, '[data-testid="merchant.total"]')).toBe('$410.00')
    expect(text(root, '[data-testid="merchant.purchases"]')).toBe('9 purchases')
  })

  it('test_the_coverage_line_says_how_much_was_itemised', async () => {
    const { root } = await open()

    expect(text(root, '[data-testid="merchant.coverage"]')).toBe(
      'You itemised 3 of 9 purchases ($120.00 of $410.00).'
    )
  })

  it('test_the_coverage_line_is_bilingual', async () => {
    const { root } = await open({ lang: 'es' })

    expect(text(root, '[data-testid="merchant.coverage"]')).toBe(
      'Desglosaste 3 de 9 compras ($120.00 de $410.00).'
    )
  })

  it('test_nothing_itemised_invites_splitting_a_receipt', async () => {
    const { root } = await open({
      detail: aMerchantDetail({ itemisedCount: 0, itemisedCents: 0 }),
    })

    expect(text(root, '[data-testid="merchant.coverage"]')).toBe(
      'No receipts split here yet. Scan the next one to see what you buy at Corner Grocer.'
    )
  })

  it('test_categories_draw_as_bars_with_uncategorised_last', async () => {
    const { root } = await open()

    const labels = [
      ...root.querySelectorAll('[data-testid="merchant.byCategory"] [data-bar-label]'),
    ].map((label) => label.textContent?.trim())
    expect(labels).toEqual(['Groceries', 'Snacks', 'Uncategorised'])
  })

  it('test_the_months_draw_as_a_trend_line', async () => {
    const { root } = await open()

    expect(root.querySelector('[data-testid="merchant.trend"] app-trend-line')).not.toBeNull()
  })

  it('test_a_merchant_with_nothing_in_the_window_shows_the_empty_state', async () => {
    const { root } = await open({ detail: anUnknownMerchant() })

    expect(text(root, '[data-testid="merchant.empty"] h2')).toBe(
      'Nothing here in the last 6 months'
    )
    // Not one of Eme's moments: the icon square, never the mascot.
    expect(root.querySelector('[data-testid="merchant.empty"] app-mascot')).toBeNull()
    expect(root.querySelector('[data-testid="merchant.total"]')).toBeNull()
  })

  it('test_a_failed_load_offers_a_retry', async () => {
    const { root, harness } = await open({ failing: true })

    expect(root.querySelector('[data-testid="merchant.error"]')).not.toBeNull()
    reports.merchantDetail.mockResolvedValueOnce(aMerchantDetail())
    root.querySelector<HTMLElement>('[data-testid="merchant.error"] button')?.click()
    await vi.waitFor(() =>
      expect(text(root, '[data-testid="merchant.name"]')).toBe('Corner Grocer')
    )
    await harness.fixture.whenStable()
  })
})
