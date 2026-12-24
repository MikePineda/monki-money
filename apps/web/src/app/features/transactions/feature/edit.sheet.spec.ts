import { Component, Injector, computed, inject, signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { Router, provideRouter } from '@angular/router'
import { i18nTesting, i18nTestingProviders } from '../../../../testing/i18n-testing'
import { aCategoryTree, aTransaction } from '../../../../testing/ledger-fixtures'
import { tagsStoreStub } from '../../../../testing/tag-fixtures'
import { HOUSEHOLD_TIME_ZONE } from '../../../core/platform/time-zone.token'
import type { Transaction } from '../../../core/api/api-types'
import { flattenCategories } from '../../../domain/category-tree'
import { BottomSheetService } from '../../../shared/ui/bottom-sheet/bottom-sheet.service'
import { TransactionsStore } from '../transactions.store'
import { provideTransactionsScope } from '../transactions.scope'
import { EditSheetComponent, type EditSheetData } from './edit.sheet'

@Component({ template: '', providers: [provideTransactionsScope()] })
class Host {
  private readonly sheets = inject(BottomSheetService)
  private readonly injector = inject(Injector)

  sheet: EditSheetComponent | null = null

  open(id: number): void {
    const ref = this.sheets.open<unknown, EditSheetData, EditSheetComponent>(EditSheetComponent, {
      data: { id },
      injector: this.injector,
    })
    this.sheet = ref.componentInstance
  }
}

describe('EditSheetComponent: scan receipt', () => {
  let merchantKeyOf: ReturnType<typeof vi.fn>

  async function open(
    row: Transaction,
    ready: 'save' | 'transfer' | 'private' = 'save',
    merchantKey: string | null = 'corner grocer'
  ) {
    merchantKeyOf = vi.fn(async () => merchantKey)
    const tree = aCategoryTree()
    TestBed.configureTestingModule({
      imports: [i18nTesting()],
      providers: [
        i18nTestingProviders(),
        provideRouter([
          { path: 'scan', children: [] },
          { path: 'merchants/:key', children: [] },
          { path: 'transactions', children: [] },
        ]),
        tagsStoreStub(),
        { provide: HOUSEHOLD_TIME_ZONE, useValue: signal('Australia/Brisbane') },
        {
          provide: TransactionsStore,
          useValue: {
            find: vi.fn(async () => row),
            merchantKeyOf,
            transferOf: vi.fn(async () => null),
            accounts: {
              hasValue: () => true,
              value: () => [{ id: 1, name: 'NAB Everyday', isActive: true }],
            },
            members: { people: signal([]), find: () => null },
            categories: { options: computed(() => flattenCategories(tree)) },
            payeeHistory: signal([]),
          },
        },
      ],
    })
    const fixture = TestBed.createComponent(Host)
    fixture.componentInstance.open(row.id)
    await fixture.whenStable()
    const button = () =>
      document.querySelector<HTMLButtonElement>('[data-testid="transactions.edit.scanReceipt"]')
    await vi.waitFor(() =>
      expect(document.querySelector(`[data-testid="transactions.edit.${ready}"]`)).not.toBeNull()
    )
    return { fixture, button }
  }

  afterEach(() => TestBed.inject(BottomSheetService).closeAll())

  it('test_an_imported_expense_offers_scan_receipt_and_opens_the_scanner_for_it', async () => {
    const { fixture, button } = await open(aTransaction({ id: 42, source: 'import' }))

    expect(button()?.textContent?.trim()).toBe('Scan receipt')
    button()?.click()
    await fixture.whenStable()

    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/scan?transaction=42'))
  })

  it('test_a_pending_hold_offers_scan_receipt_too', async () => {
    const { fixture, button } = await open(
      aTransaction({ id: 43, source: 'import', status: 'pending' })
    )

    expect(button()).not.toBeNull()
    button()?.click()
    await fixture.whenStable()

    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/scan?transaction=43'))
  })

  it('test_a_split_row_a_payslip_line_or_income_never_offer_it', async () => {
    for (const row of [
      aTransaction({ isSplit: true, categoryId: null }),
      aTransaction({ payslipId: 3 }),
      aTransaction({ kind: 'income', amountCents: 5000 }),
    ]) {
      const { button } = await open(row)
      expect(button()).toBeNull()
      TestBed.inject(BottomSheetService).closeAll()
      TestBed.resetTestingModule()
    }
  })
  it('test_unsaved_edits_disable_scan_receipt_and_say_why', async () => {
    const { fixture, button } = await open(
      aTransaction({ id: 42, source: 'import', payee: 'Corner Grocer' })
    )
    const hint = () =>
      document.querySelector<HTMLElement>('[data-testid="transactions.edit.scanReceiptHint"]')
    expect(button()?.disabled).toBe(false)
    expect(hint()).toBeNull()

    const payee = () =>
      document.querySelector<HTMLInputElement>('[data-testid="transactions.form.payee"] input')
    if (!payee()) {
      document
        .querySelector<HTMLButtonElement>('[data-testid="transactions.form.detailsToggle"]')
        ?.click()
      await fixture.whenStable()
    }
    const input = payee() as HTMLInputElement
    input.value = 'Another payee'
    input.dispatchEvent(new Event('input'))
    await fixture.whenStable()

    await vi.waitFor(() => expect(button()?.disabled).toBe(true))
    expect(hint()?.textContent?.trim()).toBe('Save or undo your changes before scanning a receipt.')
    expect(button()?.getAttribute('aria-describedby')).toBe(hint()?.id)
    button()?.click()
    await fixture.whenStable()
    expect(TestBed.inject(Router).url).not.toContain('/scan')
  })

  it('test_a_row_an_assistant_added_says_so_quietly', async () => {
    await open(aTransaction({ id: 44, addedWith: 'Claude' }))

    const trace = document.querySelector<HTMLElement>('[data-testid="transactions.edit.addedWith"]')
    expect(trace?.textContent?.trim()).toBe('Added with Claude')
    expect(trace?.classList).toContain('text-ink-3')
  })

  it('test_the_trace_sits_at_the_top_before_the_form_fields', async () => {
    await open(aTransaction({ id: 46, addedWith: 'Claude' }))

    const trace = document.querySelector('[data-testid="transactions.edit.addedWith"]')
    const form = document.querySelector('app-transaction-form')
    expect(trace).not.toBeNull()
    expect(form).not.toBeNull()
    expect(trace!.compareDocumentPosition(form!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('test_a_row_a_person_added_has_no_trace_line', async () => {
    await open(aTransaction({ id: 45, addedWith: null, changedWith: null }))

    expect(document.querySelector('[data-testid="transactions.edit.addedWith"]')).toBeNull()
    expect(document.querySelector('[data-testid="transactions.edit.changedWith"]')).toBeNull()
  })

  it('test_a_row_an_assistant_changed_says_so_quietly_with_the_day', async () => {
    // Late on the 19th in UTC is already the 20th for a household in Brisbane.
    const changedWith = { name: 'Claude', at: '2026-12-19T22:30:00.000Z' }
    await open(aTransaction({ id: 47, changedWith }))

    const trace = document.querySelector<HTMLElement>(
      '[data-testid="transactions.edit.changedWith"]'
    )
    expect(trace?.textContent?.trim()).toBe('Changed with Claude on 20 Dec 2026')
    expect(trace?.classList).toContain('text-ink-3')
    expect(document.querySelector('[data-testid="transactions.edit.addedWith"]')).toBeNull()
  })

  it('test_a_row_an_assistant_added_never_says_changed_too', async () => {
    const changedWith = { name: 'Claude', at: '2026-12-19T22:30:00.000Z' }
    await open(aTransaction({ id: 48, addedWith: 'Claude', changedWith }))

    expect(document.querySelector('[data-testid="transactions.edit.addedWith"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="transactions.edit.changedWith"]')).toBeNull()
  })

  it('test_a_transfer_an_assistant_tagged_says_so', async () => {
    const changedWith = { name: 'Claude', at: '2026-12-19T22:30:00.000Z' }
    await open(aTransaction({ id: 49, kind: 'transfer', transferId: 5, changedWith }), 'transfer')

    expect(
      document.querySelector('[data-testid="transactions.edit.changedWith"]')?.textContent?.trim()
    ).toBe('Changed with Claude on 20 Dec 2026')
  })

  it('test_an_expense_at_a_merchant_links_to_everything_spent_there', async () => {
    const { fixture } = await open(aTransaction({ id: 50, payee: 'Corner Grocer' }))
    const link = () =>
      document.querySelector<HTMLElement>('[data-testid="transactions.edit.merchant"]')

    await vi.waitFor(() => expect(link()).not.toBeNull())
    expect(merchantKeyOf).toHaveBeenCalledWith(50)
    expect(link()?.textContent?.trim()).toBe('See everything at Corner Grocer')
    link()?.click()
    await fixture.whenStable()

    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/merchants/corner%20grocer'))
  })

  it('test_the_merchant_key_of_one_row_never_links_another_row', async () => {
    const { fixture } = await open(aTransaction({ id: 50, payee: 'Corner Grocer' }))
    const link = () =>
      document.querySelector<HTMLElement>('[data-testid="transactions.edit.merchant"]')
    await vi.waitFor(() => expect(link()).not.toBeNull())

    // The sheet is handed another row (as a split save hands it a fresh copy).
    const sheet = fixture.componentInstance.sheet as unknown as {
      row: { set(row: Transaction): void }
    }
    sheet.row.set(aTransaction({ id: 60, payee: 'Harbour Bottle Shop' }))
    await fixture.whenStable()

    expect(link()).toBeNull()
  })

  it('test_a_row_without_a_merchant_key_has_no_merchant_link', async () => {
    const { fixture } = await open(aTransaction({ id: 51, payee: 'Corner Grocer' }), 'save', null)
    await fixture.whenStable()

    expect(document.querySelector('[data-testid="transactions.edit.merchant"]')).toBeNull()
  })

  it('test_income_or_a_partners_private_row_never_ask_for_the_merchant', async () => {
    for (const [row, ready] of [
      [aTransaction({ kind: 'income', amountCents: 5000, payee: 'Employer' }), 'save'],
      [aTransaction({ isMasked: true, isPrivate: true, payee: null }), 'private'],
    ] as const) {
      const { fixture } = await open(row, ready)
      await fixture.whenStable()
      expect(merchantKeyOf).not.toHaveBeenCalled()
      expect(document.querySelector('[data-testid="transactions.edit.merchant"]')).toBeNull()
      TestBed.inject(BottomSheetService).closeAll()
      TestBed.resetTestingModule()
    }
  })
})
