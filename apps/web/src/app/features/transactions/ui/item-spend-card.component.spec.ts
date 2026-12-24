import { signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { i18nTesting, i18nTestingProviders } from '../../../../testing/i18n-testing'
import { anItemSpend } from '../../../../testing/merchant-fixtures'
import type { ItemSpend } from '../../../core/ledger/reports.api'
import { APP_LOCALE } from '../../../shared/ui/app-locale.token'
import { provideTransactionsScope } from '../transactions.scope'
import { ItemSpendCardComponent } from './item-spend-card.component'

describe('ItemSpendCardComponent', () => {
  async function render(items: ItemSpend, lang: 'en' | 'es' = 'en') {
    TestBed.configureTestingModule({
      imports: [i18nTesting({ lang })],
      providers: [
        i18nTestingProviders(),
        { provide: APP_LOCALE, useValue: signal(lang === 'es' ? 'es-MX' : 'en-AU') },
      ],
    })
    TestBed.overrideComponent(ItemSpendCardComponent, {
      add: { providers: [provideTransactionsScope()] },
    })
    const fixture = TestBed.createComponent(ItemSpendCardComponent)
    fixture.componentRef.setInput('items', items)
    fixture.componentRef.setInput('query', 'Snacks')
    fixture.componentRef.setInput('monthName', lang === 'es' ? 'diciembre' : 'December')
    await fixture.whenStable()
    return fixture.nativeElement as HTMLElement
  }

  const text = (root: HTMLElement) =>
    root.querySelector('[data-testid="transactions.items.summary"]')?.textContent?.trim()

  it('test_sums_the_matching_lines_and_the_purchases_they_came_from', async () => {
    const root = await render(anItemSpend({ totalCents: 4_000, lineCount: 3, transactionCount: 2 }))

    expect(text(root)).toBe('Snacks in December: $40.00 across 3 lines in 2 purchases.')
    expect(root.textContent).toContain('Receipt lines')
  })

  it('test_one_line_in_one_purchase_reads_in_the_singular', async () => {
    const root = await render(anItemSpend({ totalCents: 650, lineCount: 1, transactionCount: 1 }))

    expect(text(root)).toBe('Snacks in December: $6.50 across 1 line in 1 purchase.')
  })

  it('test_the_summary_is_bilingual', async () => {
    const root = await render(
      anItemSpend({ totalCents: 4_000, lineCount: 3, transactionCount: 2 }),
      'es'
    )

    expect(text(root)).toBe('Snacks en diciembre: $40.00 en 3 líneas de 2 compras.')
  })
})
