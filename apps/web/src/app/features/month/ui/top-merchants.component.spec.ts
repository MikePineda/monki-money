import { Component, signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { Router, provideRouter } from '@angular/router'
import { i18nTesting, i18nTestingProviders } from '../../../../testing/i18n-testing'
import { aMerchantTotal } from '../../../../testing/merchant-fixtures'
import { ReportsApi, type MerchantTotal } from '../../../core/ledger/reports.api'
import { APP_LOCALE } from '../../../shared/ui/app-locale.token'
import { provideMonthScope } from '../month.scope'
import { TopMerchantsComponent } from './top-merchants.component'

@Component({ template: '' })
class Stub {}

const SIX: MerchantTotal[] = [
  aMerchantTotal({ key: 'corner grocer', name: 'Corner Grocer', totalCents: 41_000 }),
  aMerchantTotal({ key: 'harbour bottle', name: 'Harbour Bottle', totalCents: 9_000 }),
  aMerchantTotal({ key: 'fuel stop', name: 'Fuel Stop', totalCents: 8_000, purchaseCount: 1 }),
  aMerchantTotal({ key: 'bakery', name: 'Bakery', totalCents: 4_000 }),
  aMerchantTotal({ key: 'chemist', name: 'Chemist', totalCents: 3_000 }),
  aMerchantTotal({ key: 'newsagent', name: 'Newsagent', totalCents: 1_000 }),
]

describe('TopMerchantsComponent', () => {
  let reports: { merchants: ReturnType<typeof vi.fn> }

  async function render(merchants: MerchantTotal[], lang: 'en' | 'es' = 'en') {
    reports = { merchants: vi.fn(async () => merchants) }
    TestBed.configureTestingModule({
      imports: [i18nTesting({ lang })],
      providers: [
        i18nTestingProviders(),
        provideRouter([{ path: 'merchants/:key', component: Stub }]),
        { provide: ReportsApi, useValue: reports },
        { provide: APP_LOCALE, useValue: signal(lang === 'es' ? 'es-MX' : 'en-AU') },
      ],
    })
    TestBed.overrideComponent(TopMerchantsComponent, { add: { providers: [provideMonthScope()] } })
    const fixture = TestBed.createComponent(TopMerchantsComponent)
    fixture.componentRef.setInput('month', '2026-12')
    await fixture.whenStable()
    const root = fixture.nativeElement as HTMLElement
    return { fixture, root }
  }

  it('test_lists_the_months_five_biggest_merchants', async () => {
    const { root } = await render(SIX)

    expect(reports.merchants).toHaveBeenCalledWith('2026-12', expect.anything())
    const titles = [...root.querySelectorAll('app-list-row')].map((row) =>
      row.querySelector('.truncate')?.textContent?.trim()
    )
    expect(titles).toEqual(['Corner Grocer', 'Harbour Bottle', 'Fuel Stop', 'Bakery', 'Chemist'])
    expect(root.textContent).toContain('$410.00')
    expect(root.textContent).toContain('1 purchase')
  })

  it('test_a_merchant_row_opens_the_merchant_screen', async () => {
    const { root, fixture } = await render(SIX)
    const router = TestBed.inject(Router)

    root.querySelector<HTMLButtonElement>('app-list-row button')?.click()
    await fixture.whenStable()

    expect(router.url).toBe('/merchants/corner%20grocer')
  })

  it('test_a_month_without_merchants_shows_nothing', async () => {
    const { root } = await render([])

    expect(root.querySelector('[data-testid="month.merchants"]')).toBeNull()
  })

  it('test_the_heading_is_bilingual', async () => {
    const { root } = await render(SIX, 'es')

    expect(root.querySelector('h2')?.textContent?.trim()).toBe('Dónde más gastaste')
  })
})
