import type { Mock } from 'vitest'
import { TestBed } from '@angular/core/testing'
import { Router, provideRouter, withComponentInputBinding } from '@angular/router'
import { RouterTestingHarness } from '@angular/router/testing'
import { anImportBatch } from '../../../../testing/import-fixtures'
import {
  importTestingProviders,
  importsApiMock,
  type ImportsApiMock,
} from '../../../../testing/import-testing'
import { i18nTesting, i18nTestingProviders } from '../../../../testing/i18n-testing'
import { aPayoutCandidate } from '../../../../testing/payslip-fixtures'
import { anAccount, httpError, networkError } from '../../../../testing/session-fixtures'
import { PayoutCandidatesApi } from '../../../core/ledger/payout-candidates.api'
import { ImportResults } from '../data-access/import-results'
import ImportResultPage from './result.page'

describe('ImportResultPage', () => {
  let api: ImportsApiMock
  let months: Record<'invalidate' | 'select', Mock>
  /** `GET /payslips/candidates`: a wallet's payouts without a payslip. */
  let payouts: Mock

  async function open(prepare: () => void = () => undefined, options: { wallet?: boolean } = {}) {
    api = importsApiMock()
    payouts = vi.fn(async () => [
      aPayoutCandidate({ transferId: 71, date: '2026-09-15', toAccountId: 1 }),
      // Before the file's first date: an older payout, not this import's.
      aPayoutCandidate({ transferId: 70, date: '2026-08-31', toAccountId: 1 }),
    ])
    const accounts = [
      anAccount({ id: 1, name: 'NAB Everyday' }),
      ...(options.wallet ? [anAccount({ id: 3, name: 'Payroll wallet', kind: 'wallet' })] : []),
    ]
    months = { invalidate: vi.fn(), select: vi.fn() }
    TestBed.configureTestingModule({
      imports: [i18nTesting()],
      providers: [
        i18nTestingProviders(),
        provideRouter(
          [
            { path: 'import', children: [] },
            { path: 'import/:id', children: [] },
            { path: 'import/:id/result', component: ImportResultPage },
            { path: 'month/:ym', children: [] },
            { path: 'settings/accounts/:id/payslips', children: [] },
          ],
          withComponentInputBinding()
        ),
        ...importTestingProviders({ api, months, accounts: { list: vi.fn(async () => accounts) } }),
        { provide: PayoutCandidatesApi, useValue: { list: payouts } },
      ],
    })
    prepare()
    const harness = await RouterTestingHarness.create()
    await harness.navigateByUrl('/import/7/result')
    const root = harness.fixture.nativeElement as HTMLElement
    await harness.fixture.whenStable()
    return { harness, root }
  }

  function text(root: ParentNode, selector: string): string {
    return root.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
  }

  const RESULT = {
    batchId: 7,
    status: 'completed' as const,
    created: 29,
    matched: 2,
    ignored: 2,
    transfers: 2,
    remaining: 0,
    reconciliation: anImportBatch().reconciliation,
  }

  it('test_a_confirmed_import_is_a_moment_eme_celebrates_with_the_haptic_pulse', async () => {
    const vibrate = vi.fn()
    Object.defineProperty(navigator, 'vibrate', { value: vibrate, configurable: true })
    try {
      const { root } = await open(() =>
        TestBed.inject(ImportResults).remember(RESULT, anImportBatch({ status: 'completed' }))
      )
      await vi.waitFor(() => expect(root.querySelector('app-mascot')).not.toBeNull())

      const eme = root.querySelector('app-mascot')
      expect(eme?.querySelector('svg')?.getAttribute('data-pose')).toBe('celebrating')
      expect(eme?.querySelector('svg')?.getAttribute('width')).toBe('96')
      expect(eme?.getAttribute('aria-hidden')).toBe('true')
      expect(eme?.classList).toContain('mascot-enter')
      expect(vibrate).toHaveBeenCalledTimes(1)
      expect(vibrate).toHaveBeenCalledWith(10)
    } finally {
      Reflect.deleteProperty(navigator, 'vibrate')
    }
  })

  it('test_a_result_opened_later_shows_eme_celebrating_without_the_moment', async () => {
    const vibrate = vi.fn()
    Object.defineProperty(navigator, 'vibrate', { value: vibrate, configurable: true })
    try {
      const { root } = await open(() =>
        api.batch.mockResolvedValue(anImportBatch({ status: 'completed' }))
      )
      await vi.waitFor(() => expect(root.querySelector('app-mascot')).not.toBeNull())

      const eme = root.querySelector('app-mascot')
      expect(eme?.querySelector('svg')?.getAttribute('data-pose')).toBe('celebrating')
      expect(eme?.classList).not.toContain('mascot-enter')
      expect(vibrate).not.toHaveBeenCalled()
    } finally {
      Reflect.deleteProperty(navigator, 'vibrate')
    }
  })

  it('test_a_result_that_did_not_load_shows_eme_oops', async () => {
    const { root } = await open(() => api.batch.mockRejectedValue(new TypeError('Failed to fetch')))
    await vi.waitFor(() =>
      expect(root.querySelector('[data-testid="import.result.error"]')).not.toBeNull()
    )

    expect(
      root
        .querySelector('[data-testid="import.result.error"] app-mascot svg')
        ?.getAttribute('data-pose')
    ).toBe('oops')
    expect(root.querySelectorAll('app-mascot')).toHaveLength(1)
  })

  it('test_shows_what_confirm_did_and_that_the_ledger_matches_the_bank', async () => {
    const { root } = await open(() =>
      TestBed.inject(ImportResults).remember(
        {
          batchId: 7,
          status: 'completed',
          created: 29,
          matched: 2,
          ignored: 2,
          transfers: 2,
          remaining: 0,
          reconciliation: anImportBatch().reconciliation,
        },
        anImportBatch({ status: 'completed' })
      )
    )
    await vi.waitFor(() => expect(text(root, 'h1')).toBe('Import confirmed'))

    expect(api.show).not.toHaveBeenCalled()
    expect(text(root, '[data-testid="import.result.headline"]')).toBe('29')
    expect(text(root, '[data-testid="import.result.count.matched"]')).toBe('Matched 2')
    expect(text(root, '[data-testid="import.result.reconciliation"]')).toBe(
      'Balanced with the bank: $7,642.75 on 27 Sept 2026.'
    )
  })

  it('test_after_a_reload_the_counts_come_from_the_batch_and_missing_movements_are_named', async () => {
    const { root } = await open(() => {
      api.batch.mockResolvedValue(
        anImportBatch({
          status: 'completed',
          counts: { ...anImportBatch().counts, new: 4, autoMatched: 1 },
          reconciliation: {
            asOf: '2026-09-27',
            expectedBalanceCents: 764275,
            computedBalanceCents: 700000,
            differenceCents: 64275,
            balanced: false,
            openingBalanceCents: null,
            missingBefore: '2026-09-01',
            parkedLegCount: 0,
            retargetedRuleCount: 0,
          },
        })
      )
    })
    await vi.waitFor(() => expect(text(root, '[data-testid="import.result.headline"]')).toBe('4'))
    expect(api.batch).toHaveBeenCalledWith(7)
    expect(api.show).not.toHaveBeenCalled()

    expect(text(root, '[data-testid="import.result.reconciliation"]')).toBe(
      '$642.75 away from the bank’s balance. Movements before 1 Sept 2026 are missing: ' +
        'import an older export to fill the gap.'
    )
  })

  it('test_a_reloaded_result_names_the_parked_legs_and_the_rules_it_moved', async () => {
    const { root } = await open(() => {
      api.batch.mockResolvedValue(
        anImportBatch({
          status: 'completed',
          reconciliation: {
            asOf: '2026-09-30',
            expectedBalanceCents: 500000,
            computedBalanceCents: 520000,
            differenceCents: -20000,
            balanced: false,
            openingBalanceCents: null,
            missingBefore: null,
            parkedLegCount: 22,
            retargetedRuleCount: 1,
          },
        })
      )
    })

    await vi.waitFor(() =>
      expect(text(root, '[data-testid="import.result.reconciliation"]')).toContain(
        '22 transfers filed under this account belong'
      )
    )
    expect(text(root, '[data-testid="import.result.retargeted"]')).toBe(
      '1 transfer rule now files into this account: the bank proved where its transfers land.'
    )
  })

  it('test_no_rule_line_when_the_import_moved_no_rule', async () => {
    const { root } = await open(() => {
      api.batch.mockResolvedValue(anImportBatch({ status: 'completed' }))
    })

    await vi.waitFor(() => expect(text(root, 'h1')).toBe('Import confirmed'))
    await vi.waitFor(() =>
      expect(root.querySelector('[data-testid="import.result.reconciliation"]')).not.toBeNull()
    )
    expect(root.querySelector('[data-testid="import.result.retargeted"]')).toBeNull()
  })

  it('test_a_result_that_did_not_load_tells_a_server_error_from_no_connection', async () => {
    const server = await open(() => api.batch.mockRejectedValue(httpError(500)))
    await vi.waitFor(() =>
      expect(server.root.querySelector('[data-testid="import.result.error"]')).not.toBeNull()
    )
    expect(text(server.root, '[data-testid="import.result.error"] p')).toBe(
      'Something went wrong on our side. Try again in a moment.'
    )
    expect(
      server.root
        .querySelector('[data-testid="import.result.error"] app-mascot svg')
        ?.getAttribute('data-pose')
    ).toBe('oops')

    TestBed.resetTestingModule()
    const offline = await open(() => api.batch.mockRejectedValue(networkError()))
    await vi.waitFor(() =>
      expect(text(offline.root, '[data-testid="import.result.error"] p')).toBe(
        'Can’t reach monkimoney. Check your connection and try again.'
      )
    )
    // A failed import result is Eme's `oops` moment either way (DESIGN.md).
    expect(
      offline.root
        .querySelector('[data-testid="import.result.error"] app-mascot svg')
        ?.getAttribute('data-pose')
    ).toBe('oops')
  })

  it('test_payouts_this_import_brought_from_a_wallet_point_to_its_payslips', async () => {
    const { root } = await open(
      () =>
        api.batch.mockResolvedValue(
          anImportBatch({
            status: 'completed',
            counts: { ...anImportBatch().counts, transferLeg: 1 },
          })
        ),
      { wallet: true }
    )

    await vi.waitFor(() =>
      expect(text(root, '[data-testid="import.result.payoutHint"]')).toBe(
        'This import brought in a payout from Payroll wallet. Record its payslip so ' +
          'Payroll wallet does not show a negative balance. Record payslips'
      )
    )
    expect(payouts).toHaveBeenCalledWith(3)

    const action = [
      ...root.querySelectorAll<HTMLButtonElement>(
        '[data-testid="import.result.payoutHint"] button'
      ),
    ].find((button) => button.textContent?.trim() === 'Record payslips')
    action?.click()

    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/settings/accounts/3/payslips'))
  })

  it('test_an_import_without_transfers_does_not_look_for_payouts', async () => {
    const { root } = await open(
      () =>
        api.batch.mockResolvedValue(
          anImportBatch({
            status: 'completed',
            counts: { ...anImportBatch().counts, transferLeg: 0 },
          })
        ),
      { wallet: true }
    )
    await vi.waitFor(() => expect(text(root, '[data-testid="import.result.headline"]')).toBe('2'))

    expect(payouts).not.toHaveBeenCalled()
    expect(root.querySelector('[data-testid="import.result.payoutHint"]')).toBeNull()
  })

  it('test_a_batch_still_staged_goes_back_to_its_review', async () => {
    await open(() => api.batch.mockResolvedValue(anImportBatch()))

    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/import/7'))
  })

  it('test_view_month_reloads_and_opens_the_month_the_file_ends_in', async () => {
    const { root } = await open(() =>
      api.batch.mockResolvedValue(anImportBatch({ status: 'completed' }))
    )
    await vi.waitFor(() =>
      expect(root.querySelector('[data-testid="import.result.month"]')).not.toBeNull()
    )

    root.querySelector<HTMLButtonElement>('[data-testid="import.result.month"]')?.click()

    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/month/2026-09'))
    expect(months.invalidate).toHaveBeenCalledWith('2026-09')
    expect(months.select).toHaveBeenCalledWith('2026-09')
  })
})
