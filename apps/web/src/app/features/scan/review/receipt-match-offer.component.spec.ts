import { Component, input } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import type { Transaction } from '../../../core/api/api-types'
import type { AppLang } from '../../../domain/locale'
import { i18nTesting, i18nTestingProviders } from '../../../../testing/i18n-testing'
import { aTransaction } from '../../../../testing/ledger-fixtures'
import { provideScanScope } from '../scan.scope'
import { ReceiptMatchOfferComponent } from './receipt-match-offer.component'

@Component({
  imports: [ReceiptMatchOfferComponent],
  providers: [provideScanScope()],
  template: `<app-receipt-match-offer [candidates]="rows()" [totalCents]="total()" />`,
})
class Host {
  readonly rows = input.required<readonly Transaction[]>()
  readonly total = input.required<number>()
}

describe('ReceiptMatchOfferComponent', () => {
  async function render(rows: Transaction[], total = 10_000, lang: AppLang = 'en') {
    TestBed.configureTestingModule({
      imports: [i18nTesting({ lang })],
      providers: [i18nTestingProviders()],
    })
    const fixture = TestBed.createComponent(Host)
    fixture.componentRef.setInput('rows', rows)
    fixture.componentRef.setInput('total', total)
    await fixture.whenStable()
    return fixture.nativeElement as HTMLElement
  }

  const text = (root: ParentNode, testId: string) =>
    root.querySelector(`[data-testid="${testId}"]`)?.textContent?.replace(/\s+/g, ' ').trim() ??
    null

  it('test_an_exact_posted_match_carries_no_pending_or_surcharge_note', async () => {
    const root = await render([aTransaction({ amountCents: -10_000, payee: 'Grocer' })])

    expect(text(root, 'scan.match.one')).toMatch(/^This is already in your month: Grocer, /)
    expect(text(root, 'scan.match.pending')).toBeNull()
    expect(text(root, 'scan.match.surcharge')).toBeNull()
  })

  it('test_a_pending_hold_says_so_in_words_next_to_an_icon', async () => {
    const root = await render([aTransaction({ amountCents: -10_000, status: 'pending' })])

    const mark = root.querySelector('[data-testid="scan.match.pending"]') as HTMLElement
    expect(mark.textContent?.trim()).toBe('Pending at the bank')
    expect(mark.querySelector('[data-icon="circle-dashed"]')).not.toBeNull()
  })

  it('test_a_row_above_the_total_says_by_how_much', async () => {
    const root = await render([aTransaction({ amountCents: -10_300 })])

    expect(text(root, 'scan.match.surcharge')).toBe(
      '$3.00 more than the receipt, maybe a card surcharge. It goes on its own line.'
    )
  })

  it('test_each_listed_row_carries_its_own_notes', async () => {
    const root = await render([
      aTransaction({ id: 1, amountCents: -10_000 }),
      aTransaction({ id: 2, amountCents: -10_000, status: 'pending' }),
      aTransaction({ id: 3, amountCents: -10_150 }),
    ])

    const pick = (id: number) =>
      root.querySelector(`[data-testid="scan.match.pick"][data-id="${id}"]`) as HTMLElement
    expect(text(pick(1), 'scan.match.pending')).toBeNull()
    expect(text(pick(1), 'scan.match.surcharge')).toBeNull()
    expect(text(pick(2), 'scan.match.pending')).toBe('Pending at the bank')
    expect(text(pick(3), 'scan.match.surcharge')).toMatch(/^\$1\.50 more than the receipt/)
  })

  it('test_the_notes_read_in_spanish_too', async () => {
    const root = await render(
      [aTransaction({ amountCents: -10_300, status: 'pending' })],
      10_000,
      'es'
    )

    expect(text(root, 'scan.match.pending')).toBe('Pendiente en el banco')
    expect(text(root, 'scan.match.surcharge')).toMatch(/^\$3\.00 más que el ticket/)
  })
})
