import { TestBed } from '@angular/core/testing'
import { Router, provideRouter, withComponentInputBinding } from '@angular/router'
import { RouterTestingHarness } from '@angular/router/testing'
import {
  aDuplicateRow,
  aMatchCandidate,
  aTentativeSuggestion,
  aTrustedSuggestion,
  anImportRow,
} from '../../../../testing/import-fixtures'
import {
  importTestingProviders,
  importsApiMock,
  type ImportsApiMock,
} from '../../../../testing/import-testing'
import { i18nTesting, i18nTestingProviders } from '../../../../testing/i18n-testing'
import { anAccount, httpError } from '../../../../testing/session-fixtures'
import type { Account, ImportRow } from '../../../core/api/api-types'
import { BottomSheetService } from '../../../shared/ui/bottom-sheet/bottom-sheet.service'
import ImportReviewPage from './review.page'

const rows = (): ImportRow[] => [
  anImportRow({ id: 1, nabMerchant: 'Corner Grocer', suggestion: aTrustedSuggestion(20) }),
  anImportRow({ id: 2, nabMerchant: 'Sample Fest', suggestion: aTentativeSuggestion(10, 0.61) }),
  anImportRow({ id: 3, nabMerchant: 'Riverside Deli', amountCents: -3254 }),
  anImportRow({ id: 4, nabMerchant: 'Translink', amountCents: 0, resolution: 'ignored' }),
]

/** One row that only needs a look (2) and one that blocks the confirm (5). */
const withBlocking = (): ImportRow[] => [
  anImportRow({ id: 1, nabMerchant: 'Corner Grocer', suggestion: aTrustedSuggestion(20) }),
  anImportRow({ id: 2, nabMerchant: 'Sample Fest', suggestion: aTentativeSuggestion(10, 0.61) }),
  anImportRow({
    id: 5,
    nabMerchant: 'Harbour Cafe',
    resolution: 'needs_confirmation',
    suggestion: aTentativeSuggestion(20),
  }),
]

/** A transfer to NAB Savings (2) the importer guessed: the only account it could be. */
const aGuessedTransfer = (): ImportRow =>
  anImportRow({
    id: 6,
    nabMerchant: null,
    description: 'ONLINE A1B2C3 Honeymoon SAMPLE HOLDER',
    amountCents: -50000,
    resolution: 'transfer_leg',
    needsReview: true,
    reasons: ['transfer_destination_guessed'],
    transfer: { signal: 'linked_account_memo', accountId: 2, legTransactionId: null, ruleId: null },
  })

/** The batch's account (1), two savings accounts and an archived one. */
const fourAccounts = (): Account[] => [
  anAccount({ id: 1, name: 'NAB Everyday', externalAccountNumber: '123456789' }),
  anAccount({ id: 2, name: 'NAB Savings', kind: 'savings' }),
  anAccount({ id: 3, name: 'Honeymoon Fund', kind: 'savings' }),
  anAccount({ id: 4, name: 'Old Saver', kind: 'savings', isActive: false }),
]

/**
 * A transfer whose linked holder is known in several accounts: the importer
 * cannot tell which one, so it asks (`candidateAccountIds`, no `accountId`).
 */
const anAmbiguousTransfer = (overrides: Partial<ImportRow> = {}): ImportRow =>
  anImportRow({
    id: 8,
    nabMerchant: null,
    description: 'ONLINE Z9Y8X7 SAMPLE HOLDER',
    amountCents: -20000,
    resolution: 'needs_confirmation',
    reasons: ['transfer_destination_unknown'],
    transfer: {
      signal: 'linked_account_memo',
      accountId: null,
      legTransactionId: null,
      ruleId: null,
      candidateAccountIds: [1, 2, 3, 4],
    },
    ...overrides,
  })

describe('ImportReviewPage', () => {
  let api: ImportsApiMock

  async function open(initial: ImportRow[] = rows(), accounts?: Account[]) {
    api = importsApiMock(initial)
    TestBed.configureTestingModule({
      imports: [i18nTesting()],
      providers: [
        i18nTestingProviders(),
        provideRouter(
          [
            { path: 'import', children: [] },
            { path: 'import/:id', component: ImportReviewPage },
            { path: 'import/:id/result', children: [] },
          ],
          withComponentInputBinding()
        ),
        ...importTestingProviders({
          api,
          ...(accounts ? { accounts: { list: vi.fn(async () => accounts) } } : {}),
        }),
      ],
    })
    const harness = await RouterTestingHarness.create()
    await harness.navigateByUrl('/import/7')
    const root = harness.fixture.nativeElement as HTMLElement
    await vi.waitFor(() => {
      expect(text(root, 'h1')).toBe('Review import')
      expect(root.querySelectorAll('[data-testid="import.row"]').length).toBeGreaterThan(0)
    })
    await harness.fixture.whenStable()
    const settle = () => harness.fixture.whenStable()
    return { harness, root, settle }
  }

  function text(root: ParentNode, selector: string): string {
    return root.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
  }

  function row(root: ParentNode, id: number): HTMLElement {
    return root.querySelector(`[data-testid="import.row"][data-id="${id}"]`) as HTMLElement
  }

  function button(root: ParentNode, testId: string): HTMLButtonElement {
    return root.querySelector(`[data-testid="${testId}"]`) as HTMLButtonElement
  }

  function visibleIds(root: ParentNode): string[] {
    return [...root.querySelectorAll<HTMLElement>('[data-testid="import.row"]')].map(
      (item) => item.dataset['id'] ?? ''
    )
  }

  function tab(root: ParentNode, label: string): HTMLButtonElement {
    return [...root.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (item) => item.textContent?.trim() === label
    ) as HTMLButtonElement
  }

  function checkedTabs(root: ParentNode): string[] {
    return [...root.querySelectorAll<HTMLElement>('[role="radio"][aria-checked="true"]')].map(
      (item) => item.textContent?.trim() ?? ''
    )
  }

  afterEach(() => TestBed.inject(BottomSheetService).closeAll())

  it('test_a_batch_that_did_not_load_on_a_server_error_does_not_blame_the_connection', async () => {
    const { harness, root } = await open()
    api.show.mockRejectedValue(httpError(500))

    await harness.navigateByUrl('/import/8')

    await vi.waitFor(() =>
      expect(root.querySelector('[data-testid="import.review.error"]')).not.toBeNull()
    )
    expect(text(root, '[data-testid="import.review.error"] p')).toBe(
      'Something went wrong on our side. Try again in a moment.'
    )
    expect(
      root
        .querySelector('[data-testid="import.review.error"] app-mascot svg')
        ?.getAttribute('data-pose')
    ).toBe('oops')
  })

  it('test_the_header_summarises_the_batch_and_its_rows_by_state', async () => {
    const { root } = await open()

    expect(text(root, '[data-testid="import.review.subtitle"]')).toBe(
      'NAB Everyday · 1–27 Sept · 5 rows'
    )
    expect(text(root, '[data-testid="import.review.summary"]')).toBe(
      '1 auto 1 to review 1 new 1 duplicate 1 ignored'
    )
  })

  it('test_rows_show_the_three_states_with_their_category_source_and_word', async () => {
    const { root } = await open()

    expect(row(root, 1).dataset['tone']).toBe('auto')
    expect(text(row(root, 1), '[data-testid="import.row.meta"]')).toBe(
      'Sun 27 Sept · Groceries · Bank'
    )
    expect(text(row(root, 1), '[data-testid="import.row.status"]')).toBe('Auto')

    expect(row(root, 2).dataset['tone']).toBe('doubtful')
    expect(text(row(root, 2), '[data-testid="import.row.meta"]')).toBe('Sun 27 Sept · AI 61%')
    expect(text(row(root, 2), '[data-testid="import.row.status"]')).toBe('Review')
    expect(text(root, '[data-testid="import.row.suggestion"]')).toBe('Rent ?')

    expect(row(root, 3).dataset['tone']).toBe('new')
    expect(text(row(root, 3), '[data-testid="import.row.meta"]')).toBe(
      'Sun 27 Sept · Uncategorised'
    )
    expect(text(row(root, 3), '[data-testid="import.row.status"]')).toBe('New')
    expect(text(row(root, 4), '[data-testid="import.row.status"]')).toBe('Ignored')
  })

  it('test_accepting_a_suggestion_inline_saves_it_and_settles_the_row', async () => {
    const { root, settle } = await open()

    button(root, 'import.row.accept').click()
    await settle()

    expect(api.decide).toHaveBeenCalledWith(7, 2, { categoryId: 10 })
    await vi.waitFor(() => expect(row(root, 2).dataset['tone']).toBe('auto'))
    expect(text(row(root, 2), '[data-testid="import.row.status"]')).toBe('Ready')
  })

  it('test_the_filter_shows_only_the_rows_to_review', async () => {
    const { root, settle } = await open()

    ;[...root.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
      .find((item) => item.textContent?.trim() === 'To review')
      ?.click()
    await settle()

    expect(
      [...root.querySelectorAll<HTMLElement>('[data-testid="import.row"]')].map(
        (item) => item.dataset['id']
      )
    ).toEqual(['2'])
  })

  it('test_ticking_rows_brings_the_bulk_bar_whose_ignore_applies_to_them', async () => {
    const { root, settle } = await open()

    root.querySelector<HTMLInputElement>('input[aria-label^="Select Riverside Deli"]')?.click()
    await settle()

    expect(text(root, '[data-testid="import.review.bulk"] [aria-live]')).toBe('1 selected')
    expect(root.querySelector('[data-testid="import.review.footer"]')).toBeNull()
    expect(button(root, 'import.review.bulk.restore')).toBeNull()
    button(root, 'import.review.bulk.ignore').click()
    await vi.waitFor(() =>
      expect(api.decideMany).toHaveBeenCalledWith(7, [{ rowId: 3, resolution: 'ignored' }])
    )
    await settle()
    expect(root.querySelector('[data-testid="import.review.bulk"]')).toBeNull()
  })

  it('test_undo_in_the_toast_puts_back_the_rows_a_bulk_ignore_changed', async () => {
    const { root, settle } = await open()
    root.querySelector<HTMLInputElement>('input[aria-label^="Select Riverside Deli"]')?.click()
    await settle()
    button(root, 'import.review.bulk.ignore').click()
    await vi.waitFor(() => expect(row(root, 3).dataset['tone']).toBe('ignored'))
    await settle()

    const undo = [...root.querySelectorAll<HTMLButtonElement>('[role="status"] button')].find(
      (item) => item.textContent?.trim() === 'Undo'
    )
    expect(text(root, '[role="status"]')).toContain('1 movement updated.')
    undo?.click()
    await settle()

    await vi.waitFor(() =>
      expect(api.decideMany).toHaveBeenLastCalledWith(7, [{ rowId: 3, reset: true }])
    )
    await vi.waitFor(() => expect(row(root, 3).dataset['tone']).toBe('new'))
    await vi.waitFor(() => expect(text(root, '[role="status"]')).toContain('Changes undone.'))
  })

  it('test_selected_ignored_rows_offer_restore_in_the_bulk_bar', async () => {
    const { root, settle } = await open([
      ...rows(),
      anImportRow({
        id: 5,
        nabMerchant: 'Kmart',
        amountCents: -900,
        resolution: 'ignored',
        proposedResolution: 'new',
        decision: {},
        decidedAt: '2026-10-15T00:00:00.000Z',
      }),
    ])

    expect(root.querySelector('input[aria-label^="Select Translink"]')).toBeNull()
    root.querySelector<HTMLInputElement>('input[aria-label^="Select Kmart"]')?.click()
    await settle()

    expect(button(root, 'import.review.bulk.ignore')).toBeNull()
    expect(text(root, '[data-testid="import.review.bulk.restore"]')).toBe('Restore')
    button(root, 'import.review.bulk.restore').click()
    await settle()

    await vi.waitFor(() =>
      expect(api.decideMany).toHaveBeenCalledWith(7, [{ rowId: 5, reset: true }])
    )
    await vi.waitFor(() => expect(row(root, 5).dataset['tone']).toBe('new'))
  })

  it('test_duplicates_stay_out_of_the_list_until_their_chip_shows_them_read_only', async () => {
    const { root, settle } = await open([
      ...rows(),
      aDuplicateRow({ id: 9, nabMerchant: 'Harbour Cafe', amountCents: -2800 }),
    ])

    expect(visibleIds(root)).toEqual(['1', '2', '3', '4'])
    const chip = button(root, 'import.review.duplicates')
    expect(chip.textContent?.trim()).toBe('1 duplicate')
    expect(chip.getAttribute('aria-pressed')).toBe('false')
    chip.click()
    await settle()

    expect(visibleIds(root)).toEqual(['9'])
    expect(chip.getAttribute('aria-pressed')).toBe('true')
    expect(checkedTabs(root)).toEqual([])
    expect(row(root, 9).dataset['tone']).toBe('duplicate')
    expect(text(row(root, 9), '[data-testid="import.row.meta"]')).toBe(
      'Sun 27 Sept · Already imported: Sun 27 Sept, −$28.00'
    )
    expect(text(row(root, 9), '[data-testid="import.row.status"]')).toBe('Duplicate')
    expect(root.querySelector('input[aria-label^="Select Harbour Cafe"]')).toBeNull()
    expect(root.querySelector('[data-testid="import.row.accept"]')).toBeNull()

    chip.click()
    await settle()
    expect(visibleIds(root)).toEqual(['1', '2', '3', '4'])
  })

  it('test_accept_suggested_takes_every_suggestion_waiting', async () => {
    const { root, settle } = await open()

    expect(text(root, '[data-testid="import.review.acceptAll"]')).toBe('Accept suggested (1)')
    button(root, 'import.review.acceptAll').click()
    await settle()

    await vi.waitFor(() =>
      expect(api.decideMany).toHaveBeenCalledWith(7, [{ rowId: 2, categoryId: 10 }])
    )
  })

  it('test_a_guessed_transfer_is_to_review_and_says_which_account_was_guessed', async () => {
    const { root, settle } = await open([...rows(), aGuessedTransfer()])

    expect(row(root, 6).dataset['tone']).toBe('doubtful')
    expect(text(row(root, 6), '[data-testid="import.row.meta"]')).toBe(
      'Sun 27 Sept · Transfer to NAB Savings (guessed)'
    )
    expect(text(row(root, 6), '[data-testid="import.row.status"]')).toBe('Review')
    expect(root.querySelector('[data-testid="import.review.blocking"]')).toBeNull()
    expect(button(root, 'import.review.confirm').disabled).toBe(false)

    tab(root, 'To review').click()
    await settle()
    expect(visibleIds(root)).toEqual(['2', '6'])
  })

  it('test_an_incoming_transfer_says_where_the_money_came_from', async () => {
    const incoming = (overrides: Partial<ImportRow>): ImportRow =>
      anImportRow({
        nabMerchant: null,
        description: 'TRANSFER FROM SAMPLE WALLET',
        amountCents: 435_000,
        resolution: 'transfer_leg',
        transfer: {
          signal: 'linked_account_memo',
          accountId: 2,
          legTransactionId: null,
          ruleId: null,
        },
        ...overrides,
      })
    const { root } = await open([
      ...rows(),
      incoming({ id: 8 }),
      incoming({ id: 9, needsReview: true, reasons: ['transfer_destination_guessed'] }),
      incoming({
        id: 10,
        resolution: 'needs_confirmation',
        transfer: {
          signal: 'linked_account_memo',
          accountId: null,
          legTransactionId: null,
          ruleId: null,
        },
      }),
    ])

    expect(text(row(root, 8), '[data-testid="import.row.meta"]')).toBe(
      'Sun 27 Sept · Transfer from NAB Savings'
    )
    expect(text(row(root, 9), '[data-testid="import.row.meta"]')).toBe(
      'Sun 27 Sept · Transfer from NAB Savings (guessed)'
    )
    expect(text(row(root, 10), '[data-testid="import.row.meta"]')).toBe(
      'Sun 27 Sept · Transfer from an unknown account'
    )
  })

  it('test_the_triage_sheet_of_a_guessed_incoming_transfer_says_from', async () => {
    const { root, settle } = await open([
      ...rows(),
      { ...aGuessedTransfer(), amountCents: 435_000 },
    ])

    row(root, 6).click()
    await settle()

    await vi.waitFor(() =>
      expect(document.querySelector('[data-testid="import.triage.accept"]')).not.toBeNull()
    )
    expect(text(document, '[data-testid="import.triage.accept"]')).toBe(
      'Accept transfer from NAB Savings'
    )
    expect(text(document, '[data-testid="import.triage.transfer"]')).toContain('NAB Savings')
  })

  it('test_accept_suggested_counts_guessed_transfers_and_takes_their_account', async () => {
    const { root, settle } = await open([...rows(), aGuessedTransfer()])

    expect(text(root, '[data-testid="import.review.acceptAll"]')).toBe('Accept suggested (2)')
    root.querySelector<HTMLInputElement>('input[aria-label^="Select ONLINE A1B2C3"]')?.click()
    await settle()
    expect(text(root, '[data-testid="import.review.bulk.accept"]')).toBe('Accept (1)')
    button(root, 'import.review.bulk.accept').click()
    await settle()

    await vi.waitFor(() =>
      expect(api.decideMany).toHaveBeenCalledWith(7, [
        { rowId: 6, resolution: 'transfer_leg', transferAccountId: 2 },
      ])
    )
    expect(api.decideMany).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(row(root, 6).dataset['tone']).toBe('transfer'))
    expect(text(row(root, 6), '[data-testid="import.row.meta"]')).toBe(
      'Sun 27 Sept · Transfer to NAB Savings'
    )
  })

  it('test_the_triage_sheet_of_a_guessed_transfer_offers_to_accept_its_account', async () => {
    const { root, settle } = await open([...rows(), aGuessedTransfer()])

    row(root, 6).click()
    await settle()
    await vi.waitFor(() =>
      expect(document.querySelector('[data-testid="import.triage.accept"]')).not.toBeNull()
    )
    expect(text(document, '[data-testid="import.triage.accept"]')).toBe(
      'Accept transfer to NAB Savings'
    )
    expect(text(document, '[data-testid="import.triage"]')).toContain(
      'The other account is a guess: it is the only one it could be. Check it.'
    )
    document.querySelector<HTMLButtonElement>('[data-testid="import.triage.accept"]')?.click()
    await settle()

    expect(api.decide).toHaveBeenCalledWith(7, 6, {
      resolution: 'transfer_leg',
      transferAccountId: 2,
    })
    await vi.waitFor(() =>
      expect(document.querySelector('[data-testid="import.triage.accept"]')).toBeNull()
    )
  })

  async function openTriage(initial: ImportRow[], id: number) {
    const opened = await open(initial, fourAccounts())
    row(opened.root, id).click()
    await opened.settle()
    await vi.waitFor(() =>
      expect(document.querySelector('[data-testid="import.triage.transfer"]')).not.toBeNull()
    )
    return opened
  }

  function quickPicks(): HTMLButtonElement[] {
    return [
      ...document.querySelectorAll<HTMLButtonElement>('[data-testid="import.triage.candidate"]'),
    ]
  }

  it('test_each_candidate_shows_its_own_other_side_and_a_private_one_says_so', async () => {
    const twin = () => ({
      date: '2026-04-20',
      amountCents: 12_000,
      payee: null,
      source: 'import' as const,
      status: 'cleared' as const,
      accountId: 2,
    })
    const { root, settle } = await open(
      [
        ...rows(),
        anImportRow({
          id: 9,
          nabMerchant: null,
          description: 'INTERNET TRANSFER Bills',
          date: '2026-04-20',
          amountCents: 12_000,
          resolution: 'needs_confirmation',
          reasons: ['possible_match', 'transfer_filed_elsewhere'],
          suggestion: null,
          match: {
            transactionId: 501,
            score: 60,
            upgradesPending: false,
            transaction: twin(),
            provenSide: { accountId: null, date: null, description: null, isPrivate: true },
            alternatives: [
              {
                transactionId: 502,
                transaction: twin(),
                provenSide: {
                  accountId: 1,
                  date: '2026-04-20',
                  description: 'ONLINE C0000000042 Bills',
                  isPrivate: false,
                },
              },
            ],
          },
        }),
      ],
      fourAccounts()
    )

    row(root, 9).click()
    await settle()
    await vi.waitFor(() =>
      expect(document.querySelector('[data-testid="import.triage.link"]')).not.toBeNull()
    )

    expect(text(document, '[data-testid="import.triage.linkProvenSide"]')).toBe(
      'Other side: private to the other member'
    )
    const alternatives = [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[data-testid="import.triage.linkAlternative"]'
      ),
    ]
    expect(alternatives).toHaveLength(1)
    expect(alternatives[0]?.textContent).toContain(
      'Other side: NAB Everyday, Mon 20 Apr: ONLINE C0000000042 Bills'
    )
    alternatives[0]?.click()
    await settle()

    expect(api.decide).toHaveBeenCalledWith(7, 9, {
      resolution: 'auto_matched',
      matchTransactionId: 502,
    })
  })

  it('test_a_transfer_known_in_several_accounts_offers_them_as_quick_picks', async () => {
    await openTriage([...rows(), anAmbiguousTransfer()], 8)

    expect(text(document, '[data-testid="import.triage.candidates"]')).toContain(
      'This transfer could go to more than one of your accounts. Pick the one the money went to.'
    )
    // Not the batch's own account, not an archived one; the full list stays below.
    expect(quickPicks().map((pick) => pick.textContent?.trim())).toEqual([
      'Transfer to NAB Savings',
      'Transfer to Honeymoon Fund',
    ])
    expect(quickPicks().every((pick) => pick.getAttribute('aria-pressed') === 'false')).toBe(true)
    const sheet = document.querySelector('[data-testid="import.triage"]') as HTMLElement
    const order = [...sheet.querySelectorAll('[data-testid]')].map((item) =>
      item.getAttribute('data-testid')
    )
    expect(order.indexOf('import.triage.candidates')).toBeLessThan(
      order.indexOf('import.triage.transfer')
    )
  })

  it('test_a_quick_pick_makes_the_row_a_transfer_to_that_account', async () => {
    const { settle } = await openTriage([...rows(), anAmbiguousTransfer()], 8)

    quickPicks()[1]?.click()
    await settle()

    expect(api.decide).toHaveBeenCalledWith(7, 8, {
      resolution: 'transfer_leg',
      transferAccountId: 3,
    })
    await vi.waitFor(() => expect(quickPicks()[1]?.getAttribute('aria-pressed')).toBe('true'))
    expect(quickPicks()[0]?.getAttribute('aria-pressed')).toBe('false')
    expect(text(document, '[data-testid="import.triage.transfer"]')).toContain('Honeymoon Fund')
  })

  it('test_quick_picks_of_an_incoming_transfer_say_where_it_came_from', async () => {
    await openTriage([...rows(), anAmbiguousTransfer({ amountCents: 20000 })], 8)

    expect(text(document, '[data-testid="import.triage.candidates"]')).toContain(
      'Pick the one the money came from.'
    )
    expect(quickPicks()[0]?.textContent?.trim()).toBe('Transfer from NAB Savings')
  })

  it('test_a_transfer_with_one_known_account_shows_no_quick_picks', async () => {
    await openTriage([...rows(), aGuessedTransfer()], 6)

    expect(document.querySelector('[data-testid="import.triage.candidates"]')).toBeNull()
  })

  it('test_a_single_usable_candidate_still_gets_its_quick_pick', async () => {
    await openTriage(
      [
        ...rows(),
        anAmbiguousTransfer({
          transfer: {
            signal: 'linked_account_memo',
            accountId: null,
            legTransactionId: null,
            ruleId: null,
            candidateAccountIds: [2, 4],
          },
        }),
      ],
      8
    )

    expect(quickPicks().map((pick) => pick.textContent?.trim())).toEqual([
      'Transfer to NAB Savings',
    ])
  })

  it('test_confirm_waits_while_a_row_needs_a_decision', async () => {
    const { root } = await open([
      anImportRow({ id: 1, resolution: 'needs_confirmation', match: aMatchCandidate() }),
    ])

    expect(button(root, 'import.review.confirm').disabled).toBe(true)
    expect(text(root, '[data-testid="import.review.blocking"]')).toContain(
      '1 movement needs a decision before you confirm.'
    )
  })

  it('test_show_blocking_button_switches_to_the_blocking_filter', async () => {
    const { root, settle } = await open(withBlocking())

    expect(text(root, '[data-testid="import.review.blocking"]')).toContain(
      '1 movement needs a decision before you confirm.'
    )
    button(root, 'import.review.showBlocking').click()
    await settle()

    expect(visibleIds(root)).toEqual(['5'])
    expect(checkedTabs(root)).toEqual([])
    expect(button(root, 'import.review.showBlocking')).toBeNull()
    expect(text(root, '[data-testid="import.review.showAll"]')).toBe('Show all')
  })

  it('test_the_banner_button_keeps_focus_when_it_toggles', async () => {
    const { root, settle } = await open(withBlocking())
    const show = button(root, 'import.review.showBlocking')

    show.focus()
    show.click()
    await settle()

    expect(document.activeElement).toBe(show)
    expect(show.dataset['testid']).toBe('import.review.showAll')
    show.click()
    await settle()
    expect(document.activeElement).toBe(show)
    expect(show.dataset['testid']).toBe('import.review.showBlocking')
  })

  it('test_show_blocking_stays_available_on_the_to_review_tab', async () => {
    const { root, settle } = await open(withBlocking())

    tab(root, 'To review').click()
    await settle()

    expect(visibleIds(root)).toEqual(['2', '5'])
    expect(button(root, 'import.review.showBlocking')).not.toBeNull()
    button(root, 'import.review.showBlocking').click()
    await settle()
    expect(visibleIds(root)).toEqual(['5'])
  })

  it('test_show_all_in_the_banner_leaves_the_blocking_filter', async () => {
    const { root, settle } = await open(withBlocking())
    button(root, 'import.review.showBlocking').click()
    await settle()

    button(root, 'import.review.showAll').click()
    await settle()

    expect(visibleIds(root)).toEqual(['1', '2', '5'])
    expect(checkedTabs(root)).toEqual(['All'])
    expect(button(root, 'import.review.showAll')).toBeNull()
    expect(button(root, 'import.review.showBlocking')).not.toBeNull()
  })

  it('test_choosing_a_tab_leaves_the_blocking_filter', async () => {
    const { root, settle } = await open(withBlocking())
    button(root, 'import.review.showBlocking').click()
    await settle()

    tab(root, 'To review').click()
    await settle()

    expect(visibleIds(root)).toEqual(['2', '5'])
    expect(checkedTabs(root)).toEqual(['To review'])
    expect(button(root, 'import.review.showBlocking')).not.toBeNull()
  })

  it('test_deciding_the_last_blocking_row_leaves_an_empty_list_that_leads_back_to_all', async () => {
    const { root, settle } = await open(withBlocking())
    button(root, 'import.review.showBlocking').click()
    await settle()

    button(row(root, 5).parentElement as HTMLElement, 'import.row.accept').click()
    await settle()

    expect(api.decide).toHaveBeenCalledWith(7, 5, { resolution: 'new', categoryId: 20 })
    await vi.waitFor(() =>
      expect(root.querySelector('[data-testid="import.review.empty"]')).not.toBeNull()
    )
    expect(root.querySelector('[data-testid="import.review.blocking"]')).toBeNull()
    expect(button(root, 'import.review.confirm').disabled).toBe(false)
    button(root, 'import.review.empty').querySelector('button')?.click()
    await settle()
    expect(visibleIds(root)).toEqual(['1', '2', '5'])
  })

  it('test_confirmed_rows_are_shown_as_done_with_nothing_left_to_decide', async () => {
    const confirmedAt = '2026-10-15T00:00:00.000Z'
    const { root, settle } = await open([
      anImportRow({
        id: 1,
        nabMerchant: 'Sample Fest',
        suggestion: aTentativeSuggestion(10, 0.61),
        confirmedAt,
      }),
      anImportRow({ id: 2, nabMerchant: 'Transfer', resolution: 'transfer_leg', confirmedAt }),
      anImportRow({ id: 3, nabMerchant: 'Harbour Cafe', resolution: 'needs_confirmation' }),
    ])

    expect(text(root, '[data-testid="import.review.summary"]')).toBe(
      '1 auto 1 to review 0 new 1 duplicate 1 transfer'
    )
    expect(row(root, 1).dataset['tone']).toBe('auto')
    expect(text(row(root, 1), '[data-testid="import.row.status"]')).toBe('Auto')
    expect(root.querySelector('[data-testid="import.row.accept"]')).toBeNull()
    expect(root.querySelector('input[aria-label^="Select Sample Fest"]')).toBeNull()
    expect(root.querySelector('input[aria-label^="Select Harbour Cafe"]')).not.toBeNull()

    row(root, 1).click()
    await settle()
    await vi.waitFor(() =>
      expect(document.querySelector('[data-testid="import.triage.nothing"]')).not.toBeNull()
    )
    expect(document.querySelector('[data-testid="import.triage.ignore"]')).toBeNull()
  })

  it('test_confirm_sends_the_decisions_and_opens_the_result', async () => {
    const { root, settle } = await open()

    button(root, 'import.review.confirm').click()
    await settle()

    expect(api.confirm).toHaveBeenCalledWith(7, [])
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/import/7/result'))
  })

  it('test_a_row_opens_its_triage_sheet_where_ignore_is_saved', async () => {
    const { root, settle } = await open()

    row(root, 3).click()
    await settle()
    await vi.waitFor(() =>
      expect(document.querySelector('[data-testid="import.triage.ignore"]')).not.toBeNull()
    )
    expect(text(document, '[data-testid="import.triage.bank"]')).toBe(
      'V1111 27/09 TICKETS*SAMPLE FEST SYDNEY'
    )
    document.querySelector<HTMLButtonElement>('[data-testid="import.triage.ignore"]')?.click()
    await settle()

    expect(api.decide).toHaveBeenCalledWith(7, 3, { resolution: 'ignored' })
    await vi.waitFor(() =>
      expect(document.querySelector('[data-testid="import.triage.restore"]')).not.toBeNull()
    )
  })

  it('test_cancel_asks_first_then_drops_the_import', async () => {
    const { root, settle } = await open()

    button(root, 'import.review.cancel').click()
    await settle()
    await vi.waitFor(() =>
      expect(document.querySelector('[data-testid="confirm.yes"]')).not.toBeNull()
    )
    document.querySelector<HTMLButtonElement>('[data-testid="confirm.yes"]')?.click()

    await vi.waitFor(() => expect(api.cancel).toHaveBeenCalledWith(7))
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/import'))
  })
})
