import { TestBed } from '@angular/core/testing'
import { Router, provideRouter, withComponentInputBinding } from '@angular/router'
import { RouterTestingHarness } from '@angular/router/testing'
import type { Mock } from 'vitest'
import { i18nTesting, i18nTestingProviders } from '../../../testing/i18n-testing'
import {
  aReceipt,
  receiptsApiMock,
  scanTestingProviders,
  type ReceiptsApiMock,
} from '../../../testing/scan-testing'
import { aTransaction } from '../../../testing/ledger-fixtures'
import { httpError } from '../../../testing/session-fixtures'
import { ImageOptimizer, ImageUnreadableError } from '../../core/platform/image-optimizer'
import { WINDOW } from '../../core/platform/window.token'
import type { ReceiptDraft } from '../../domain/receipt-draft'
import { BottomSheetService } from '../../shared/ui/bottom-sheet/bottom-sheet.service'
import ScanPage from './scan.page'

function photo(): File {
  return new File(['pixels'], 'receipt.jpg', { type: 'image/jpeg' })
}

describe('ScanPage', () => {
  let api: ReceiptsApiMock

  async function open(
    receipt: ReceiptDraft = aReceipt(),
    url = '/scan',
    prepare: (mock: ReceiptsApiMock) => void = () => undefined
  ) {
    api = receiptsApiMock(receipt)
    prepare(api)
    TestBed.configureTestingModule({
      imports: [i18nTesting()],
      providers: [
        i18nTestingProviders(),
        provideRouter(
          [
            { path: 'scan', component: ScanPage },
            { path: 'month', children: [] },
            { path: 'add', children: [] },
          ],
          withComponentInputBinding()
        ),
        ...scanTestingProviders({ api }),
      ],
    })
    const harness = await RouterTestingHarness.create()
    await harness.navigateByUrl(url)
    const root = harness.fixture.nativeElement as HTMLElement
    await vi.waitFor(() => expect(text(root, 'h1')).toBe('Scan a receipt'))
    await harness.fixture.whenStable()
    const settle = () => harness.fixture.whenStable()
    const pick = async (file: File, input = 'scan.capture.libraryInput') => {
      const element = root.querySelector<HTMLInputElement>(`[data-testid="${input}"]`)
      Object.defineProperty(element, 'files', { value: [file], configurable: true })
      element?.dispatchEvent(new Event('change'))
      await settle()
    }
    return { harness, root, settle, pick }
  }

  function text(root: ParentNode, selector: string): string {
    return root.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
  }

  function el<T extends HTMLElement = HTMLButtonElement>(root: ParentNode, testId: string): T {
    return root.querySelector(`[data-testid="${testId}"]`) as T
  }

  async function reviewOpen(root: HTMLElement): Promise<void> {
    await vi.waitFor(() => {
      expect(text(root, 'h1')).toBe('Review receipt')
      expect(el(root, 'scan.review.save')).not.toBeNull()
    })
  }

  afterEach(() => TestBed.inject(BottomSheetService).closeAll())

  describe('capture', () => {
    it('test_the_camera_opens_the_back_camera_and_the_library_any_photo', async () => {
      const { root } = await open()

      const camera = el<HTMLInputElement>(root, 'scan.capture.cameraInput')
      const library = el<HTMLInputElement>(root, 'scan.capture.libraryInput')
      expect(camera.getAttribute('accept')).toBe('image/*')
      expect(camera.getAttribute('capture')).toBe('environment')
      expect(library.getAttribute('accept')).toBe('image/*')
      expect(library.hasAttribute('capture')).toBe(false)
      expect(text(root, '[data-testid="scan.capture.camera"]')).toBe('Take a photo')
      expect(text(root, '[data-testid="scan.capture.library"]')).toBe('Choose from library')
    })

    it('test_a_picked_photo_shows_its_preview_and_progress_while_it_is_read', async () => {
      const { root, pick, settle } = await open()
      let release!: (receipt: ReceiptDraft) => void
      api.scan.mockImplementationOnce(() => new Promise((done) => (release = done)))

      await pick(photo())

      await vi.waitFor(() =>
        expect(text(root, '[data-testid="scan.capture.status"]')).toBe('Reading the receipt')
      )
      expect(el<HTMLImageElement>(root, 'scan.capture.preview').getAttribute('src')).toBe(
        'blob:preview'
      )
      expect(el(root, 'scan.capture.camera')).toBeNull()
      expect(el(root, 'scan.capture.cancel')).not.toBeNull()

      release(aReceipt())
      await settle()
      await reviewOpen(root)
    })

    it('test_scanning_unavailable_is_said_with_try_again_and_add_by_hand', async () => {
      const { root, pick } = await open()
      api.scan.mockRejectedValueOnce(httpError(503, { code: 'E_LLM_UNAVAILABLE' }))

      await pick(photo())

      await vi.waitFor(() =>
        expect(text(root, '[data-testid="scan.capture.problem"]')).toBe(
          'Scanning is not available right now.'
        )
      )
      expect(el(root, 'scan.capture.retry')).not.toBeNull()
      expect(el<HTMLAnchorElement>(root, 'scan.capture.manual').getAttribute('href')).toBe('/add')
      expect(text(root, '[data-testid="scan.capture.camera"]')).toBe('Take another photo')
    })

    it('test_the_ai_limit_cannot_be_retried', async () => {
      const { root, pick } = await open()
      api.scan.mockRejectedValueOnce(httpError(402, { code: 'E_LLM_QUOTA_EXCEEDED' }))

      await pick(photo())

      await vi.waitFor(() =>
        expect(text(root, '[data-testid="scan.capture.problem"]')).toBe(
          'AI limit reached for this month. You can still add the expense by hand.'
        )
      )
      expect(el(root, 'scan.capture.retry')).toBeNull()
    })

    it('test_an_unreadable_receipt_asks_for_a_clearer_photo', async () => {
      const { root, pick } = await open()
      api.scan.mockRejectedValueOnce(
        httpError(422, { errors: [{ field: 'key', rule: 'image', message: 'Unreadable' }] })
      )

      await pick(photo())

      await vi.waitFor(() =>
        expect(text(root, '[data-testid="scan.capture.problem"]')).toBe(
          'We could not read this receipt, try a clearer photo.'
        )
      )
    })

    it('test_offline_says_scanning_needs_the_internet', async () => {
      const { root, pick } = await open()
      const view = TestBed.inject(WINDOW)
      const offline = vi.spyOn(view.navigator, 'onLine', 'get').mockReturnValue(false)

      await pick(photo())

      await vi.waitFor(() =>
        expect(text(root, '[data-testid="scan.capture.problem"]')).toBe(
          'No connection. Scanning needs the internet, so try again when you are back online.'
        )
      )
      expect(api.presign).not.toHaveBeenCalled()
      offline.mockRestore()
    })

    it('test_a_heic_photo_this_browser_cannot_open_names_the_format', async () => {
      const { root, pick } = await open()
      const optimizer = TestBed.inject(ImageOptimizer) as unknown as { optimize: Mock }
      optimizer.optimize.mockRejectedValueOnce(new ImageUnreadableError())

      await pick(new File(['heic'], 'IMG_0001.HEIC', { type: 'image/heic' }))

      await vi.waitFor(() =>
        expect(text(root, '[data-testid="scan.capture.problem"]')).toBe(
          'This browser cannot open HEIC photos. Choose a JPEG or PNG, or take the photo with the camera button.'
        )
      )
      expect(el(root, 'scan.capture.retry')).toBeNull()
      expect(api.presign).not.toHaveBeenCalled()
    })

    it('test_cancel_goes_back_to_the_capture', async () => {
      const { root, pick, settle } = await open()
      api.scan.mockImplementationOnce(() => new Promise(() => undefined))
      await pick(photo())
      await vi.waitFor(() => expect(el(root, 'scan.capture.cancel')).not.toBeNull())

      el(root, 'scan.capture.cancel').click()
      await settle()

      expect(el(root, 'scan.capture.camera')).not.toBeNull()
      expect(el(root, 'scan.capture.preview')).toBeNull()
    })
  })

  describe('review', () => {
    it('test_the_draft_opens_in_the_form_with_a_confidence_hint', async () => {
      const { root, pick } = await open()

      await pick(photo())
      await reviewOpen(root)

      expect(text(root, '[data-testid="transactions.form.amount"]')).toContain('$23.45')
      expect(
        el<HTMLInputElement>(root, 'transactions.form.payee').querySelector('input')?.value
      ).toBe('Corner Grocer')
      expect(text(root, '[data-testid="transactions.form.category"]')).toBe('Groceries')
      expect(text(root, '[data-testid="transactions.form.account"]')).toBe('NAB Everyday')
      expect(text(root, '[data-testid="scan.review.confidence"]')).toBe(
        'Read clearly. Check the details before saving.'
      )
      expect(text(root, '[data-testid="scan.review.save"]')).toBe('Save −$23.45')
    })

    it('test_show_photo_puts_the_receipt_above_the_fields_to_compare', async () => {
      const { root, pick, settle } = await open()
      await pick(photo())
      await reviewOpen(root)

      const toggle = el(root, 'scan.review.photoToggle')
      expect(toggle.textContent?.trim()).toBe('Show photo')
      expect(toggle.getAttribute('aria-expanded')).toBe('false')
      expect(el(root, 'scan.review.photo')).toBeNull()

      toggle.click()
      await settle()

      expect(el<HTMLImageElement>(root, 'scan.review.photo').getAttribute('src')).toBe(
        'blob:preview'
      )
      expect(el(root, 'scan.review.photoToggle').textContent?.trim()).toBe('Hide photo')
      expect(el(root, 'scan.review.photoToggle').getAttribute('aria-expanded')).toBe('true')
    })

    it('test_a_receipt_in_another_currency_warns_and_continues_with_the_typed_amounts', async () => {
      const { root, pick, settle } = await open(aReceipt({ currencyCode: 'USD' }))
      await pick(photo())
      await vi.waitFor(() => expect(el(root, 'scan.review.currency')).not.toBeNull())

      expect(text(root, '[data-testid="scan.review.currency"]')).toContain(
        'This receipt is in USD. It will be saved in AUD with the amounts as you type them, without converting.'
      )
      expect(el(root, 'scan.review.save').disabled).toBe(true)

      el(root, 'scan.review.currency.continue').click()
      await settle()

      expect(el(root, 'scan.review.currency')).toBeNull()
      el(root, 'scan.review.save').click()
      await settle()
      await vi.waitFor(() => expect(api.save).toHaveBeenCalled())
      expect(api.save.mock.calls[0]?.[0]).toMatchObject({ amountCents: 2345 })
    })

    it('test_cancelling_a_receipt_in_another_currency_goes_back_to_the_capture', async () => {
      const { root, pick, settle } = await open(aReceipt({ currencyCode: 'USD' }))
      await pick(photo())
      await vi.waitFor(() => expect(el(root, 'scan.review.currency.cancel')).not.toBeNull())

      el(root, 'scan.review.currency.cancel').click()
      await settle()

      await vi.waitFor(() => expect(text(root, 'h1')).toBe('Scan a receipt'))
      expect(api.save).not.toHaveBeenCalled()
    })

    it('test_a_low_confidence_reading_asks_to_check_every_field', async () => {
      const { root, pick } = await open(aReceipt({ confidence: 0.3 }))

      await pick(photo())
      await reviewOpen(root)

      expect(el(root, 'scan.review.confidence').getAttribute('data-level')).toBe('low')
      expect(text(root, '[data-testid="scan.review.confidence"]')).toBe(
        'Hard to read. Check every field before saving.'
      )
    })

    it('test_saving_posts_the_receipt_and_goes_back_with_a_toast', async () => {
      const { root, pick, settle } = await open()
      await pick(photo())
      await reviewOpen(root)

      el(root, 'scan.review.save').click()
      await settle()

      await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/month'))
      expect(api.save).toHaveBeenCalledWith(
        expect.objectContaining({
          source: 'receipt',
          amountCents: 2345,
          categoryId: 20,
          payee: 'Corner Grocer',
        })
      )
    })

    it('test_split_by_lines_lists_each_line_and_saves_one_split_per_line', async () => {
      const { root, pick, settle } = await open(aReceipt({ totalCents: 2340 }))
      await pick(photo())
      await reviewOpen(root)

      el(root, 'scan.review.split').querySelector('input')?.click()
      await settle()

      const lines = [...root.querySelectorAll('[data-testid="scan.line"]')]
      expect(lines.map((line) => text(line, '[data-testid="scan.line.description"]'))).toEqual([
        'Bananas 1kg',
        'Coffee beans 500g',
        'Sourdough loaf',
      ])
      expect(lines.map((line) => text(line, '[data-testid="scan.line.amount"]'))).toEqual([
        '−$3.90',
        '−$16.55',
        '−$2.95',
      ])
      expect(text(root, '[data-testid="scan.review.difference"]')).toBe(
        'The last line takes −$0.05 so the lines match the total.'
      )
      expect(text(root, '[data-testid="transactions.form.category"]')).toBe('Split · 3 categories')

      el(root, 'scan.review.save').click()
      await settle()

      await vi.waitFor(() => expect(api.save).toHaveBeenCalled())
      expect(api.save.mock.calls[0]?.[0]).toMatchObject({
        splits: [
          { categoryId: 20, amountCents: 390, memo: 'Bananas 1kg' },
          { categoryId: 20, amountCents: 1655, memo: 'Coffee beans 500g' },
          { categoryId: 20, amountCents: 295, memo: 'Sourdough loaf' },
        ],
      })
    })

    it('test_selected_lines_merge_from_the_bulk_bar', async () => {
      const { root, pick, settle } = await open()
      await pick(photo())
      await reviewOpen(root)
      el(root, 'scan.review.split').querySelector('input')?.click()
      await settle()

      const checks = root.querySelectorAll<HTMLInputElement>('[data-testid="review.check"]')
      checks[0]?.click()
      checks[2]?.click()
      await settle()
      expect(text(root, '[data-testid="scan.review.bulk"]')).toContain('2 lines selected')

      el(root, 'scan.review.bulk.merge').click()
      await settle()

      expect(
        [...root.querySelectorAll('[data-testid="scan.line.description"]')].map(
          (line) => line.textContent?.trim() ?? ''
        )
      ).toEqual(['Bananas 1kg + Sourdough loaf', 'Coffee beans 500g'])
      expect(el(root, 'scan.review.bulk')).toBeNull()
    })

    it('test_a_line_takes_another_category_from_the_select_sheet', async () => {
      const { root, pick, settle } = await open()
      await pick(photo())
      await reviewOpen(root)
      el(root, 'scan.review.split').querySelector('input')?.click()
      await settle()

      root.querySelector<HTMLButtonElement>('[data-testid="scan.line"][data-id="2"]')?.click()
      await settle()
      await vi.waitFor(() => expect(document.querySelector('[role="option"]')).not.toBeNull())
      const utilities = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (option) => option.textContent?.includes('Utilities')
      )
      utilities?.click()
      await settle()

      await vi.waitFor(() =>
        expect(
          text(root, '[data-testid="scan.line"][data-id="2"] [data-testid="scan.line.category"]')
        ).toBe('Utilities')
      )
    })

    it('test_discarding_asks_first_then_returns_to_the_capture', async () => {
      const { root, pick, settle } = await open()
      await pick(photo())
      await reviewOpen(root)

      el(root, 'scan.review.discard').click()
      await settle()
      await vi.waitFor(() =>
        expect(document.querySelector('[data-testid="confirm.yes"]')).not.toBeNull()
      )
      document.querySelector<HTMLButtonElement>('[data-testid="confirm.yes"]')?.click()
      await settle()

      await vi.waitFor(() => expect(text(root, 'h1')).toBe('Scan a receipt'))
      expect(api.save).not.toHaveBeenCalled()
    })
  })

  describe('a receipt that belongs to a row already in the ledger', () => {
    /** The bank's row of the same purchase (Utilities is category 11 in aCategoryTree). */
    const bankRow = (overrides: Parameters<typeof aTransaction>[0] = {}) =>
      aTransaction({
        id: 77,
        date: '2026-09-15',
        amountCents: -2345,
        source: 'import',
        categoryId: 11,
        payee: null,
        rawDescription: 'SUPERMARKET 123456',
        ...overrides,
      })

    async function offered(root: HTMLElement): Promise<void> {
      await vi.waitFor(() => expect(el(root, 'scan.match')).not.toBeNull())
    }

    it('test_scan_offers_the_bank_row_instead_of_a_new_transaction', async () => {
      const { root, pick, settle } = await open(aReceipt(), '/scan', (mock) =>
        mock.matches.mockResolvedValue({
          rows: [bankRow()],
          bankThrough: '2026-09-15',
          alreadySplit: false,
        })
      )
      await pick(photo())
      await offered(root)

      expect(text(root, '[data-testid="scan.match.one"]')).toMatch(
        /^This is already in your month: SUPERMARKET 123456, .+\. Add the breakdown to it\.$/
      )
      expect(el(root, 'scan.review.save')).toBeNull()

      el(root, 'scan.match.add').click()
      await settle()
      await vi.waitFor(() => expect(text(root, 'h1')).toBe('Add the breakdown'))
      expect(el(root, 'transactions.form.category')).toBeNull()
      expect(root.querySelectorAll('[data-testid="scan.line"]')).toHaveLength(3)

      el(root, 'scan.review.save').click()
      await settle()

      await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/month'))
      expect(api.apply).toHaveBeenCalledWith(77, {
        payee: 'Corner Grocer',
        splits: [
          { categoryId: 20, amountCents: 390, memo: 'Bananas 1kg' },
          { categoryId: 20, amountCents: 1655, memo: 'Coffee beans 500g' },
          { categoryId: 20, amountCents: 300, memo: 'Sourdough loaf' },
        ],
      })
      expect(api.save).not.toHaveBeenCalled()
    })

    it('test_save_as_new_goes_on_with_todays_review', async () => {
      const { root, pick, settle } = await open(aReceipt(), '/scan', (mock) =>
        mock.matches.mockResolvedValue({
          rows: [bankRow()],
          bankThrough: '2026-09-15',
          alreadySplit: false,
        })
      )
      await pick(photo())
      await offered(root)

      el(root, 'scan.match.new').click()
      await settle()
      await reviewOpen(root)
      el(root, 'scan.review.save').click()
      await settle()

      await vi.waitFor(() => expect(api.save).toHaveBeenCalled())
      expect(api.apply).not.toHaveBeenCalled()
    })

    it('test_several_rows_are_listed_to_pick_from', async () => {
      const { root, pick, settle } = await open(aReceipt(), '/scan', (mock) =>
        mock.matches.mockResolvedValue({
          rows: [
            bankRow({ id: 77, payee: 'Corner Grocer' }),
            bankRow({ id: 78, date: '2026-09-12' }),
          ],
          bankThrough: '2026-09-15',
          alreadySplit: false,
        })
      )
      await pick(photo())
      await offered(root)

      expect(text(root, '[data-testid="scan.match.many"]')).toBe(
        'These are already in your month. Is the receipt one of them?'
      )
      root
        .querySelector<HTMLButtonElement>('[data-testid="scan.match.pick"][data-id="78"]')
        ?.click()
      await settle()
      await vi.waitFor(() => expect(text(root, 'h1')).toBe('Add the breakdown'))
      el(root, 'scan.review.save').click()
      await settle()

      await vi.waitFor(() => expect(api.apply).toHaveBeenCalled())
      expect(api.apply.mock.calls[0]?.[0]).toBe(78)
    })

    it('test_a_pending_hold_is_offered_and_says_it_is_pending_at_the_bank', async () => {
      const { root, pick, settle } = await open(aReceipt(), '/scan', (mock) =>
        mock.matches.mockResolvedValue({
          rows: [bankRow({ status: 'pending' })],
          bankThrough: '2026-09-15',
          alreadySplit: false,
        })
      )
      await pick(photo())
      await offered(root)

      expect(text(root, '[data-testid="scan.match.pending"]')).toBe('Pending at the bank')
      expect(el(root, 'scan.match.surcharge')).toBeNull()

      el(root, 'scan.match.add').click()
      await settle()
      await vi.waitFor(() => expect(text(root, 'h1')).toBe('Add the breakdown'))
      el(root, 'scan.review.save').click()
      await settle()

      await vi.waitFor(() => expect(api.apply).toHaveBeenCalled())
      expect(api.apply.mock.calls[0]?.[0]).toBe(77)
    })

    it('test_a_row_above_the_total_says_the_difference_and_the_other_line_takes_it', async () => {
      const { root, pick, settle } = await open(aReceipt(), '/scan', (mock) =>
        mock.matches.mockResolvedValue({
          rows: [bankRow({ amountCents: -2400 })],
          bankThrough: '2026-09-15',
          alreadySplit: false,
        })
      )
      await pick(photo())
      await offered(root)

      expect(text(root, '[data-testid="scan.match.surcharge"]')).toBe(
        '$0.55 more than the receipt, maybe a card surcharge. It goes on its own line.'
      )
      expect(el(root, 'scan.match.pending')).toBeNull()

      el(root, 'scan.match.add').click()
      await settle()
      await vi.waitFor(() => expect(text(root, 'h1')).toBe('Add the breakdown'))
      el(root, 'scan.onto.totalDiffers.continue').click()
      await settle()
      el(root, 'scan.review.save').click()
      await settle()

      await vi.waitFor(() => expect(api.apply).toHaveBeenCalled())
      const [id, body] = api.apply.mock.calls[0] ?? []
      expect(id).toBe(77)
      expect(body.splits.at(-1)).toMatchObject({ amountCents: 55, memo: 'Other on this receipt' })
      const sum = body.splits.reduce(
        (total: number, line: { amountCents: number }) => total + line.amountCents,
        0
      )
      expect(sum).toBe(2400)
    })

    it('test_nothing_found_says_how_far_the_bank_data_reaches_and_still_saves', async () => {
      const { root, pick, settle } = await open(aReceipt(), '/scan', (mock) =>
        mock.matches.mockResolvedValue({ rows: [], bankThrough: '2026-09-10', alreadySplit: false })
      )
      await pick(photo())
      await reviewOpen(root)

      const notice = el<HTMLElement>(root, 'scan.review.lookup')
      expect(notice.getAttribute('data-state')).toBe('notFound')
      expect(text(notice, 'p')).toMatch(
        /^No expense without a breakdown matches this receipt\. Your bank data reaches Thu 10 Sept?\. Save it on the account you paid with and, when you import, check that it was linked\.$/
      )
      el(root, 'scan.review.save').click()
      await settle()

      await vi.waitFor(() => expect(api.save).toHaveBeenCalled())
    })

    it('test_nothing_found_before_any_import_mentions_no_date', async () => {
      const { root, pick } = await open(aReceipt(), '/scan', (mock) =>
        mock.matches.mockResolvedValue({ rows: [], bankThrough: null, alreadySplit: false })
      )
      await pick(photo())
      await reviewOpen(root)

      const message = text(el<HTMLElement>(root, 'scan.review.lookup'), 'p')
      expect(message).toBe(
        'No expense without a breakdown matches this receipt. Save it on the account you paid with and, when you import, check that it was linked.'
      )
    })

    it('test_a_matching_row_already_split_warns_before_saving_it_again', async () => {
      const { root, pick } = await open(aReceipt(), '/scan', (mock) =>
        mock.matches.mockResolvedValue({ rows: [], bankThrough: '2026-09-15', alreadySplit: true })
      )
      await pick(photo())
      await reviewOpen(root)

      const notice = el<HTMLElement>(root, 'scan.review.lookup')
      expect(notice.getAttribute('data-state')).toBe('alreadySplit')
      expect(text(notice, 'p')).toBe(
        "An expense like this already has its breakdown around these dates. If it is this receipt, don't save it again."
      )
      // Said, never blocked: it can be another purchase of the same amount.
      expect(el(root, 'scan.review.save').disabled).toBe(false)
    })

    it('test_a_failed_lookup_says_the_month_could_not_be_checked_and_still_saves', async () => {
      const { root, pick, settle } = await open(aReceipt(), '/scan', (mock) =>
        mock.matches.mockRejectedValue(httpError(503))
      )
      await pick(photo())
      await reviewOpen(root)

      const notice = el<HTMLElement>(root, 'scan.review.lookup')
      expect(notice.getAttribute('data-state')).toBe('failed')
      expect(text(notice, 'p')).toBe(
        'Your month could not be checked for this purchase, so it may already be there. You can still save it, or check Transactions first.'
      )
      expect(el(root, 'scan.review.save').disabled).toBe(false)
      el(root, 'scan.review.save').click()
      await settle()

      await vi.waitFor(() => expect(api.save).toHaveBeenCalled())
    })

    it('test_save_as_new_after_an_offer_says_nothing_about_the_lookup', async () => {
      const { root, pick, settle } = await open(aReceipt(), '/scan', (mock) =>
        mock.matches.mockResolvedValue({
          rows: [bankRow()],
          bankThrough: '2026-09-15',
          alreadySplit: false,
        })
      )
      await pick(photo())
      await offered(root)
      el(root, 'scan.match.new').click()
      await settle()
      await reviewOpen(root)

      expect(el(root, 'scan.review.lookup')).toBeNull()
    })

    it('test_a_pending_hold_opens_the_scanner_from_its_sheet', async () => {
      const { root, pick } = await open(aReceipt(), '/scan?transaction=77', (mock) =>
        mock.transaction.mockResolvedValue(bankRow({ status: 'pending' }))
      )
      await vi.waitFor(() => expect(el(root, 'scan.onto.for')).not.toBeNull())
      expect(el(root, 'scan.onto.problem')).toBeNull()

      await pick(photo())
      await vi.waitFor(() => expect(text(root, 'h1')).toBe('Add the breakdown'))
      expect(el(root, 'scan.review.lookup')).toBeNull()
    })

    it('test_a_transaction_opens_the_scanner_for_it_and_the_difference_gets_its_own_line', async () => {
      const { root, pick, settle } = await open(aReceipt(), '/scan?transaction=77', (mock) =>
        mock.transaction.mockResolvedValue(bankRow({ amountCents: -2500 }))
      )
      await vi.waitFor(() =>
        expect(text(root, '[data-testid="scan.onto.for"]')).toMatch(
          /^Receipt for SUPERMARKET 123456, /
        )
      )
      expect(api.transaction).toHaveBeenCalledWith(77)

      await pick(photo())
      await vi.waitFor(() => expect(text(root, 'h1')).toBe('Add the breakdown'))
      expect(api.matches).not.toHaveBeenCalled()
      expect(text(root, '[data-testid="scan.onto.totalDiffers"]')).toContain(
        'The receipt says $23.45 and the transaction says $25.00.'
      )
      expect(el(root, 'scan.review.save').disabled).toBe(true)

      el(root, 'scan.onto.totalDiffers.continue').click()
      await settle()

      const lines = [...root.querySelectorAll('[data-testid="scan.line"]')]
      expect(lines.map((line) => text(line, '[data-testid="scan.line.description"]'))).toEqual([
        'Bananas 1kg',
        'Coffee beans 500g',
        'Sourdough loaf',
        'Other on this receipt',
      ])
      expect(text(lines[3] as Element, '[data-testid="scan.line.amount"]')).toBe('−$1.55')
      expect(text(lines[3] as Element, '[data-testid="scan.line.category"]')).toBe('Utilities')
      expect(text(root, '[data-testid="scan.onto.otherHint"]')).toBe(
        'The lines leave $1.55 of the transaction. It goes on its own line, so give it a category.'
      )

      el(root, 'scan.review.save').click()
      await settle()

      await vi.waitFor(() => expect(api.apply).toHaveBeenCalled())
      expect(api.apply.mock.calls[0]?.[1]).toMatchObject({
        splits: [
          { amountCents: 390 },
          { amountCents: 1655 },
          { amountCents: 300 },
          { categoryId: 11, amountCents: 155, memo: 'Other on this receipt' },
        ],
      })
      expect(api.save).not.toHaveBeenCalled()
    })

    it('test_a_transfer_cannot_take_a_receipt_and_says_why', async () => {
      const { root } = await open(aReceipt(), '/scan?transaction=77', (mock) =>
        mock.transaction.mockResolvedValue(bankRow({ kind: 'transfer', transferId: 5 }))
      )

      await vi.waitFor(() =>
        expect(text(root, '[data-testid="scan.onto.problem"]')).toBe(
          'This is a transfer. A receipt can only go on an expense.'
        )
      )
      expect(el(root, 'scan.capture.camera')).toBeNull()
    })

    it('test_a_receipt_in_another_currency_than_the_transaction_is_not_applied', async () => {
      const { root, pick } = await open(
        aReceipt({ currencyCode: 'USD' }),
        '/scan?transaction=77',
        (mock) => mock.transaction.mockResolvedValue(bankRow())
      )
      await vi.waitFor(() => expect(el(root, 'scan.onto.for')).not.toBeNull())

      await pick(photo())
      await vi.waitFor(() => expect(el(root, 'scan.onto.currency')).not.toBeNull())

      expect(text(root, '[data-testid="scan.onto.currency"]')).toBe(
        'This receipt is in USD and the transaction is in AUD. Nothing is converted, so the breakdown cannot be added: give the transaction a category by hand.'
      )
      expect(el(root, 'scan.review.currency')).toBeNull()
      expect(el(root, 'scan.review.save').disabled).toBe(true)
    })

    it('test_a_transaction_split_meanwhile_is_said_and_never_overwritten', async () => {
      const { root, pick, settle } = await open(aReceipt(), '/scan?transaction=77', (mock) => {
        mock.transaction
          .mockResolvedValueOnce(bankRow({ amountCents: -2345 }))
          .mockResolvedValueOnce(bankRow({ amountCents: -2345, isSplit: true, categoryId: null }))
        mock.apply.mockRejectedValueOnce(httpError(409, { code: 'E_ALREADY_SPLIT' }))
      })
      await vi.waitFor(() => expect(el(root, 'scan.onto.for')).not.toBeNull())
      await pick(photo())
      await vi.waitFor(() => expect(text(root, 'h1')).toBe('Add the breakdown'))

      el(root, 'scan.review.save').click()
      await settle()

      await vi.waitFor(() =>
        expect(text(root, '[data-testid="scan.onto.targetProblem"]')).toBe(
          'This transaction is already split. Undo the split first to add a receipt.'
        )
      )
      expect(api.transaction).toHaveBeenCalledTimes(2)
      expect(api.apply).toHaveBeenCalledTimes(1)
      expect(el(root, 'scan.review.save').disabled).toBe(true)
    })
  })
})
