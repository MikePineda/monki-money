import { TestBed } from '@angular/core/testing'
import { TuyauHTTPError } from '@tuyau/core/client'
import { UploadNetworkError, type UploadResponse } from '../../core/api/upload.service'
import { ImageOptimizer, ImageUnreadableError } from '../../core/platform/image-optimizer'
import { OBJECT_URLS } from '../../core/platform/object-urls'
import { WINDOW } from '../../core/platform/window.token'
import type { OptimizedImage } from '../../domain/image-optimizer'
import type { ReceiptDraft } from '../../domain/receipt-draft'
import { HOUSEHOLD_TIME_ZONE } from '../../core/platform/time-zone.token'
import type { Transaction } from '../../core/api/api-types'
import { aTransaction } from '../../../testing/ledger-fixtures'
import { ReceiptsApi, type PresignedUpload, type PutOptions } from './data-access/receipts.api'
import { ScanStore, type ScanStep } from './scan.store'

function httpError(status: number, body: unknown = {}) {
  const kyError = {
    response: { status, headers: new Headers() },
    request: { url: 'http://localhost/api/v1/receipts/scan', method: 'POST' },
    options: { prefixUrl: 'http://localhost' },
  }
  return new TuyauHTTPError(kyError as never, body)
}

const RECEIPT: ReceiptDraft = {
  merchant: 'Corner Grocer',
  date: '2026-09-14',
  totalCents: 2345,
  currencyCode: 'AUD',
  categoryId: 7,
  categorySlug: 'groceries',
  items: [{ description: 'Bananas 1kg', amountCents: 2345, quantity: 1 }],
  confidence: 0.9,
  key: 'receipts/1/first.webp',
}

/** `GET /receipts/matches` as the API answers it. */
function found(
  rows: Transaction[],
  bankThrough: string | null = '2026-09-20',
  alreadySplit = false
) {
  return { rows, bankThrough, alreadySplit }
}

function photo(type = 'image/jpeg', size = 3_000_000, name = 'IMG_0001.jpg'): File {
  const file = new File(['original pixels'], name, { type })
  Object.defineProperty(file, 'size', { value: size })
  return file
}

/** A blob that claims `size` bytes without allocating them. */
function sized(blob: Blob, size: number): Blob {
  Object.defineProperty(blob, 'size', { value: size })
  return blob
}

function presigned(key: string): PresignedUpload {
  return {
    key,
    url: `https://bucket.example.test/${key}?X-Amz-Signature=sig`,
    headers: { 'Content-Type': 'image/webp' },
    expiresAt: '2026-10-16T00:05:00.000Z',
  }
}

describe('ScanStore', () => {
  let api: {
    presign: ReturnType<typeof vi.fn>
    put: ReturnType<typeof vi.fn>
    scan: ReturnType<typeof vi.fn>
    matches: ReturnType<typeof vi.fn>
    transaction: ReturnType<typeof vi.fn>
  }
  let optimizer: { optimize: ReturnType<typeof vi.fn> }
  let urls: { create: ReturnType<typeof vi.fn>; revoke: ReturnType<typeof vi.fn> }
  let view: { navigator: { onLine: boolean } }
  let optimized: OptimizedImage
  let steps: ScanStep['step'][]

  function setup() {
    optimized = {
      blob: new Blob(['small webp'], { type: 'image/webp' }),
      contentType: 'image/webp',
      width: 1200,
      height: 1600,
    }
    let keys = 0
    api = {
      presign: vi.fn(async () => presigned(`receipts/1/key-${++keys}.webp`)),
      put: vi.fn(async (): Promise<UploadResponse> => ({ status: 200, body: null })),
      scan: vi.fn(async (key: string) => ({ ...RECEIPT, key })),
      matches: vi.fn(async () => found([])),
      transaction: vi.fn(async (id: number) => aTransaction({ id })),
    }
    optimizer = { optimize: vi.fn(async () => optimized) }
    let created = 0
    urls = { create: vi.fn(() => `blob:preview-${++created}`), revoke: vi.fn() }
    view = { navigator: { onLine: true } }
    TestBed.configureTestingModule({
      providers: [
        ScanStore,
        { provide: ReceiptsApi, useValue: api },
        { provide: ImageOptimizer, useValue: optimizer },
        { provide: OBJECT_URLS, useValue: urls },
        { provide: WINDOW, useValue: view },
        { provide: HOUSEHOLD_TIME_ZONE, useValue: () => 'Australia/Brisbane' },
      ],
    })
    const store = TestBed.inject(ScanStore)
    steps = []
    const original = store.step.set.bind(store.step)
    store.step.set = (value: ScanStep) => {
      steps.push(value.step)
      original(value)
    }
    return store
  }

  it('test_a_file_that_is_not_an_image_never_leaves_the_device', async () => {
    const store = setup()

    await store.pick(photo('application/pdf'))

    expect(store.step()).toEqual({ step: 'error', problem: 'notImage', retryable: false })
    expect(optimizer.optimize).not.toHaveBeenCalled()
    expect(api.presign).not.toHaveBeenCalled()
  })

  it('test_a_photo_is_optimised_presigned_uploaded_and_scanned_in_that_order', async () => {
    const store = setup()

    await store.pick(photo())

    // A new photo first clears whatever the screen showed.
    expect(steps).toEqual(['idle', 'optimizing', 'presigning', 'uploading', 'scanning', 'review'])
    expect(api.presign).toHaveBeenCalledWith('image/webp', optimized.blob.size)
    expect(api.scan).toHaveBeenCalledWith('receipts/1/key-1.webp', expect.any(AbortSignal))
    expect(store.step()).toEqual({
      step: 'review',
      receipt: { ...RECEIPT, key: 'receipts/1/key-1.webp' },
    })
  })

  it('test_only_the_optimised_photo_goes_up_never_the_original', async () => {
    const store = setup()
    const original = photo()

    await store.pick(original)

    expect(optimizer.optimize).toHaveBeenCalledWith(original)
    expect(api.put).toHaveBeenCalledWith(
      presigned('receipts/1/key-1.webp'),
      optimized.blob,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    )
  })

  it('test_the_upload_reports_its_progress', async () => {
    const store = setup()
    let release!: () => void
    api.put.mockImplementationOnce(
      async (_upload: PresignedUpload, _blob: Blob, options: PutOptions) => {
        options.onProgress?.(0.5)
        await new Promise<void>((done) => (release = done))
        return { status: 200, body: null }
      }
    )

    const scanning = store.pick(photo())
    await vi.waitFor(() => expect(store.step()).toEqual({ step: 'uploading', progress: 0.5 }))
    release()
    await scanning

    expect(store.step().step).toBe('review')
  })

  it('test_the_preview_shows_while_scanning_and_is_revoked_once_the_draft_is_back', async () => {
    const store = setup()
    let seen: string | null = null
    api.scan.mockImplementationOnce(async (key: string) => {
      seen = store.preview()
      return { ...RECEIPT, key }
    })

    await store.pick(photo())

    expect(seen).toBe('blob:preview-1')
    expect(urls.revoke).toHaveBeenCalledWith('blob:preview-1')
    expect(store.preview()).toBeNull()
  })

  it('test_the_review_keeps_only_the_reduced_photo_in_memory_to_compare', async () => {
    const store = setup()

    await store.pick(photo())

    // The original goes; the reduced copy (what was uploaded) stays as a blob: URL.
    expect(urls.create).toHaveBeenLastCalledWith(optimized.blob)
    expect(store.reviewPhoto()).toBe('blob:preview-2')
    expect(urls.revoke).not.toHaveBeenCalledWith('blob:preview-2')
  })

  it('test_discarding_the_review_releases_its_photo', async () => {
    const store = setup()
    await store.pick(photo())

    store.reset()

    expect(urls.revoke).toHaveBeenCalledWith('blob:preview-2')
    expect(store.reviewPhoto()).toBeNull()
  })

  it('test_leaving_the_review_releases_its_photo', async () => {
    const store = setup()
    await store.pick(photo())

    TestBed.resetTestingModule()

    expect(urls.revoke).toHaveBeenCalledWith('blob:preview-2')
  })

  it('test_a_new_photo_releases_the_previous_reviews_photo', async () => {
    const store = setup()
    await store.pick(photo())

    await store.pick(photo())

    expect(urls.revoke).toHaveBeenCalledWith('blob:preview-2')
    expect(store.reviewPhoto()).toBe('blob:preview-4')
  })

  it('test_a_photo_over_the_upload_limit_is_refused_before_asking_for_a_url', async () => {
    const store = setup()
    optimized = { ...optimized, blob: sized(new Blob(['huge']), 10 * 1024 * 1024 + 1) }
    optimizer.optimize.mockResolvedValueOnce(optimized)

    await store.pick(photo())

    expect(store.step()).toEqual({ step: 'error', problem: 'tooLarge', retryable: false })
    expect(api.presign).not.toHaveBeenCalled()
  })

  it('test_a_photo_of_a_type_the_bucket_refuses_is_said_before_asking_for_a_url', async () => {
    const store = setup()
    optimizer.optimize.mockResolvedValueOnce({ ...optimized, contentType: 'image/gif' as never })

    await store.pick(photo())

    expect(store.step()).toEqual({ step: 'error', problem: 'wrongType', retryable: false })
    expect(api.presign).not.toHaveBeenCalled()
  })

  it('test_an_expired_upload_url_is_presigned_again_once', async () => {
    const store = setup()
    api.put.mockResolvedValueOnce({ status: 403, body: null })

    await store.pick(photo())

    expect(api.presign).toHaveBeenCalledTimes(2)
    expect(api.put).toHaveBeenCalledTimes(2)
    expect(api.scan).toHaveBeenCalledWith('receipts/1/key-2.webp', expect.any(AbortSignal))
    expect(store.step().step).toBe('review')
  })

  it('test_a_second_refusal_of_the_bucket_is_an_upload_problem', async () => {
    const store = setup()
    api.put.mockResolvedValue({ status: 403, body: null })

    await store.pick(photo())

    expect(api.presign).toHaveBeenCalledTimes(2)
    expect(api.scan).not.toHaveBeenCalled()
    expect(store.step()).toEqual({ step: 'error', problem: 'upload', retryable: true })
  })

  it('test_offline_says_so_queues_nothing_and_retry_scans_once_back_online', async () => {
    const store = setup()
    view.navigator.onLine = false

    await store.pick(photo())

    expect(store.step()).toEqual({ step: 'error', problem: 'offline', retryable: true })
    expect(api.presign).not.toHaveBeenCalled()

    view.navigator.onLine = true
    await store.retry()

    expect(store.step().step).toBe('review')
  })

  it('test_a_dropped_connection_is_offline_and_retry_uploads_a_fresh_key_without_reoptimising', async () => {
    const store = setup()
    api.put.mockImplementationOnce(async () => {
      view.navigator.onLine = false
      throw new UploadNetworkError()
    })

    await store.pick(photo())
    expect(store.step()).toEqual({ step: 'error', problem: 'offline', retryable: true })
    expect(store.preview()).toBe('blob:preview-1')

    view.navigator.onLine = true
    await store.retry()

    expect(optimizer.optimize).toHaveBeenCalledTimes(1)
    expect(api.presign).toHaveBeenCalledTimes(2)
    expect(api.scan).toHaveBeenCalledWith('receipts/1/key-2.webp', expect.any(AbortSignal))
  })

  it('test_a_put_the_browser_blocks_while_online_is_an_upload_problem_not_offline', async () => {
    // A bucket without the CORS rule fails the PUT exactly like a dropped connection.
    const store = setup()
    api.put.mockRejectedValueOnce(new UploadNetworkError())

    await store.pick(photo())

    expect(store.step()).toEqual({ step: 'error', problem: 'upload', retryable: true })
  })

  it('test_402_reads_as_the_ai_limit', async () => {
    const store = setup()
    api.scan.mockRejectedValueOnce(httpError(402, { code: 'E_LLM_QUOTA_EXCEEDED' }))

    await store.pick(photo())

    expect(store.step()).toEqual({ step: 'error', problem: 'quota', retryable: false })
  })

  it('test_503_reads_as_scanning_unavailable_whether_the_model_or_the_bucket_is_down', async () => {
    const store = setup()
    api.scan.mockRejectedValueOnce(httpError(503, { code: 'E_LLM_UNAVAILABLE' }))
    await store.pick(photo())
    expect(store.step()).toEqual({ step: 'error', problem: 'unavailable', retryable: true })

    api.presign.mockRejectedValueOnce(httpError(503, { code: 'E_STORAGE_UNAVAILABLE' }))
    await store.retry()
    expect(store.step()).toEqual({ step: 'error', problem: 'unavailable', retryable: true })
  })

  it('test_422_reads_as_a_receipt_that_could_not_be_read', async () => {
    const store = setup()
    api.scan.mockRejectedValueOnce(
      httpError(422, { errors: [{ field: 'key', rule: 'image', message: 'Not an image' }] })
    )

    await store.pick(photo())

    expect(store.step()).toEqual({ step: 'error', problem: 'unreadable', retryable: false })
  })

  it('test_a_throttle_and_any_other_failure_can_be_retried', async () => {
    const store = setup()
    api.scan.mockRejectedValueOnce(httpError(429))
    await store.pick(photo())
    expect(store.step()).toEqual({ step: 'error', problem: 'throttled', retryable: true })

    api.scan.mockRejectedValueOnce(httpError(404, { code: 'E_ROW_NOT_FOUND' }))
    await store.retry()
    expect(store.step()).toEqual({ step: 'error', problem: 'failed', retryable: true })
  })

  it('test_a_damaged_photo_the_device_cannot_decode_asks_for_another_one', async () => {
    const store = setup()
    optimizer.optimize.mockRejectedValueOnce(new ImageUnreadableError())

    await store.pick(photo('image/jpeg'))

    expect(store.step()).toEqual({ step: 'error', problem: 'unreadablePhoto', retryable: false })
    expect(api.presign).not.toHaveBeenCalled()
  })

  it('test_a_heic_photo_neither_decoder_opens_names_its_format', async () => {
    const store = setup()
    optimizer.optimize.mockRejectedValue(new ImageUnreadableError())

    await store.pick(photo('image/heic', 2_000_000, 'IMG_0001.HEIC'))
    expect(store.step()).toEqual({
      step: 'error',
      problem: 'unreadablePhoto',
      retryable: false,
      format: 'HEIC',
    })

    // Some pickers leave the type blank: the extension still names it.
    await store.pick(photo('', 2_000_000, 'IMG_0002.heic'))
    expect(store.step()).toMatchObject({ problem: 'unreadablePhoto', format: 'HEIC' })
    expect(api.presign).not.toHaveBeenCalled()
  })

  it('test_cancel_aborts_the_upload_and_goes_back_to_the_capture', async () => {
    const store = setup()
    let signal: AbortSignal | undefined
    api.put.mockImplementationOnce(
      (_upload: PresignedUpload, _blob: Blob, options: PutOptions) =>
        new Promise((_resolve, reject) => {
          signal = options.signal
          options.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        })
    )

    const scanning = store.pick(photo())
    await vi.waitFor(() => expect(store.step().step).toBe('uploading'))
    store.cancel()
    await scanning

    expect(signal?.aborted).toBe(true)
    expect(store.step()).toEqual({ step: 'idle' })
    expect(urls.revoke).toHaveBeenCalledWith('blob:preview-1')
    expect(store.preview()).toBeNull()
    expect(api.scan).not.toHaveBeenCalled()
  })

  it('test_leaving_the_screen_mid_scan_aborts_it_and_revokes_the_preview', async () => {
    const store = setup()
    let signal: AbortSignal | undefined
    api.scan.mockImplementationOnce((_key: string, scanSignal: AbortSignal) => {
      signal = scanSignal
      return new Promise(() => undefined)
    })

    void store.pick(photo())
    await vi.waitFor(() => expect(store.step().step).toBe('scanning'))
    TestBed.resetTestingModule()

    expect(signal?.aborted).toBe(true)
    expect(urls.revoke).toHaveBeenCalledWith('blob:preview-1')
  })

  describe('a receipt that belongs to a row already in the ledger', () => {
    it('test_scan_offers_the_bank_row_instead_of_a_new_transaction', async () => {
      const store = setup()
      const bank = aTransaction({ id: 77, amountCents: -2345, source: 'import' })
      api.matches.mockResolvedValueOnce(found([bank]))

      await store.pick(photo())

      expect(api.matches).toHaveBeenCalledWith(2345, '2026-09-14', 'AUD', expect.any(AbortSignal))
      expect(store.step().step).toBe('review')
      expect(store.candidates()).toEqual([bank])
      expect(store.offering()).toBe(true)
      expect(store.applyTo()).toBeNull()

      store.choose(bank)

      expect(store.offering()).toBe(false)
      expect(store.applyTo()).toEqual(bank)
    })

    it('test_save_as_new_goes_on_with_todays_review', async () => {
      const store = setup()
      api.matches.mockResolvedValueOnce(found([aTransaction({ id: 77 }), aTransaction({ id: 78 })]))

      await store.pick(photo())
      store.saveAsNew()

      expect(store.offering()).toBe(false)
      expect(store.applyTo()).toBeNull()
    })

    it('test_nothing_in_the_ledger_says_how_far_the_bank_data_reaches', async () => {
      const store = setup()
      api.matches.mockResolvedValueOnce(found([], '2026-09-10'))

      await store.pick(photo())

      expect(store.step().step).toBe('review')
      expect(store.candidates()).toEqual([])
      expect(store.offering()).toBe(false)
      expect(store.lookup()).toEqual({ state: 'notFound', bankThrough: '2026-09-10' })
    })

    it('test_nothing_found_before_any_import_says_no_date', async () => {
      const store = setup()
      api.matches.mockResolvedValueOnce(found([], null))

      await store.pick(photo())

      expect(store.lookup()).toEqual({ state: 'notFound', bankThrough: null })
    })

    it('test_a_matching_row_already_split_is_not_nothing_found', async () => {
      const store = setup()
      api.matches.mockResolvedValueOnce(found([], '2026-09-20', true))

      await store.pick(photo())

      expect(store.offering()).toBe(false)
      expect(store.lookup()).toEqual({ state: 'alreadySplit' })
    })

    it('test_an_offered_row_wins_over_another_already_split', async () => {
      const store = setup()
      api.matches.mockResolvedValueOnce(found([aTransaction({ id: 77 })], '2026-09-20', true))

      await store.pick(photo())

      expect(store.offering()).toBe(true)
      expect(store.lookup()).toEqual({ state: 'found' })
    })

    it('test_a_failed_lookup_offers_nothing_and_says_the_month_was_not_checked', async () => {
      const store = setup()
      api.matches.mockRejectedValueOnce(httpError(503))

      await store.pick(photo())

      expect(store.step().step).toBe('review')
      expect(store.candidates()).toEqual([])
      expect(store.offering()).toBe(false)
      expect(store.lookup()).toEqual({ state: 'failed' })
    })

    it('test_offered_rows_say_nothing_about_a_missing_match', async () => {
      const store = setup()
      api.matches.mockResolvedValueOnce(found([aTransaction({ id: 77 })]))

      await store.pick(photo())

      expect(store.lookup()).toEqual({ state: 'found' })
    })

    it('test_a_cancelled_lookup_that_answers_late_never_clears_the_next_scans_offer', async () => {
      const store = setup()
      let answerFirst: (value: ReturnType<typeof found>) => void = () => undefined
      api.matches.mockImplementationOnce(
        () => new Promise((resolve) => (answerFirst = resolve)) // ignores the abort
      )
      const bank = aTransaction({ id: 77, amountCents: -2345 })
      api.matches.mockResolvedValueOnce(found([bank]))
      const first = store.pick(photo())
      await vi.waitFor(() => expect(api.matches).toHaveBeenCalledTimes(1))

      await store.pick(photo())
      answerFirst(found([], '2026-01-01'))
      await first

      expect(store.candidates()).toEqual([bank])
      expect(store.offering()).toBe(true)
      expect(store.lookup()).toEqual({ state: 'found' })
    })

    it('test_a_cancelled_lookup_that_fails_late_never_clears_the_next_scans_offer', async () => {
      const store = setup()
      let failFirst: (error: unknown) => void = () => undefined
      api.matches.mockImplementationOnce(
        () => new Promise((_resolve, reject) => (failFirst = reject)) // ignores the abort
      )
      const bank = aTransaction({ id: 77, amountCents: -2345 })
      api.matches.mockResolvedValueOnce(found([bank]))
      const first = store.pick(photo())
      await vi.waitFor(() => expect(api.matches).toHaveBeenCalledTimes(1))

      await store.pick(photo())
      failFirst(httpError(503))
      await first

      expect(store.candidates()).toEqual([bank])
      expect(store.lookup()).toEqual({ state: 'found' })
    })

    it('test_a_receipt_without_a_readable_currency_asks_for_any_currency', async () => {
      const store = setup()
      api.scan.mockResolvedValueOnce({ ...RECEIPT, currencyCode: null })

      await store.pick(photo())

      expect(api.matches).toHaveBeenCalledWith(2345, '2026-09-14', null, expect.any(AbortSignal))
    })

    it('test_a_slow_match_lookup_never_holds_the_review', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const store = setup()
        let lookup: AbortSignal | undefined
        api.matches.mockImplementationOnce(
          (_total: number, _date: string, _currency: string | null, signal: AbortSignal) => {
            lookup = signal
            return new Promise(() => undefined)
          }
        )

        const scanning = store.pick(photo())
        await vi.advanceTimersByTimeAsync(2_900)
        expect(store.step().step).toBe('scanning')
        await vi.advanceTimersByTimeAsync(200)
        await scanning

        // About 3 s at most, then today's "save as new" review.
        expect(store.step().step).toBe('review')
        expect(store.candidates()).toEqual([])
        expect(store.offering()).toBe(false)
        expect(store.lookup()).toEqual({ state: 'failed' })
        expect(lookup?.aborted).toBe(true)
      } finally {
        vi.useRealTimers()
      }
    })

    it('test_a_new_photo_forgets_the_previous_answer', async () => {
      const store = setup()
      const bank = aTransaction({ id: 77 })
      api.matches.mockResolvedValue(found([bank]))
      await store.pick(photo())
      store.choose(bank)

      await store.pick(photo())

      expect(store.choice()).toBeNull()
      expect(store.offering()).toBe(true)
    })

    it('test_a_scan_opened_for_a_transaction_applies_to_it_and_looks_up_nothing', async () => {
      const store = setup()
      const bank = aTransaction({ id: 77, source: 'import', categoryId: null })
      api.transaction.mockResolvedValueOnce(bank)

      await store.bindTo(77)
      await store.pick(photo())

      expect(api.transaction).toHaveBeenCalledWith(77)
      expect(store.targetState()).toBe('ready')
      expect(store.applyTo()).toEqual(bank)
      expect(api.matches).not.toHaveBeenCalled()
      expect(store.lookup()).toEqual({ state: 'none' })
    })

    it('test_a_pending_hold_can_take_a_receipt_from_its_sheet', async () => {
      const store = setup()
      const hold = aTransaction({ id: 78, source: 'import', status: 'pending', categoryId: null })
      api.transaction.mockResolvedValueOnce(hold)

      await store.bindTo(78)

      expect(store.targetState()).toBe('ready')
      expect(store.targetProblem()).toBeNull()
      expect(store.target()).toEqual(hold)
    })

    it('test_a_row_that_cannot_take_a_receipt_says_why', async () => {
      const store = setup()

      api.transaction.mockResolvedValueOnce(aTransaction({ kind: 'transfer', transferId: 4 }))
      await store.bindTo(5)
      expect(store.targetProblem()).toBe('transfer')

      api.transaction.mockResolvedValueOnce(aTransaction({ payslipId: 9 }))
      await store.bindTo(6)
      expect(store.targetProblem()).toBe('payslip')

      api.transaction.mockResolvedValueOnce(aTransaction({ isMasked: true }))
      await store.bindTo(7)
      expect(store.targetProblem()).toBe('private')

      api.transaction.mockRejectedValueOnce(httpError(404, { code: 'E_ROW_NOT_FOUND' }))
      await store.bindTo(8)
      expect(store.targetProblem()).toBe('notFound')
      expect(store.targetState()).toBe('problem')
      expect(store.target()).toBeNull()
    })
  })
})
