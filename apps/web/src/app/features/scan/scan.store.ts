import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core'
import { receiptUploadProblem, type ReceiptUploadProblem } from '@monkimoney/shared'
import type { Transaction } from '../../core/api/api-types'
import { hasStatus, toApiError } from '../../core/api/http-errors'
import { UploadAbortedError, UploadNetworkError } from '../../core/api/upload.service'
import { ImageOptimizer, ImageUnreadableError } from '../../core/platform/image-optimizer'
import { OBJECT_URLS } from '../../core/platform/object-urls'
import { HOUSEHOLD_TIME_ZONE } from '../../core/platform/time-zone.token'
import { WINDOW } from '../../core/platform/window.token'
import {
  checkImageFile,
  undecodableFormat,
  type OptimizedImage,
} from '../../domain/image-optimizer'
import { todayIn } from '../../domain/month'
import { receiptAmount, receiptDate, type ReceiptDraft } from '../../domain/receipt-draft'
import { receiptTargetProblem, type ReceiptTargetProblem } from '../../domain/receipt-onto'
import { ReceiptsApi, type ReceiptMatches } from './data-access/receipts.api'

/**
 * Why a scan stopped:
 * - `notImage`: the picked file is not a photo (or is empty);
 * - `unreadablePhoto`: the device could not open the photo (with its
 *   `format` when that is the reason, such as HEIC on a browser without it);
 * - `tooLarge` / `wrongType`: the reduced photo is over the upload limit
 *   (10 MB) or of a type the bucket does not take (said before any upload);
 * - `offline`: no connection (scanning needs the network; nothing is queued);
 * - `quota`: the household's AI limit for the month (402);
 * - `unavailable`: the model or the bucket is down (503);
 * - `unreadable`: the model could not read the receipt (422);
 * - `throttled`: too many scans in a minute (429);
 * - `upload`: the bucket refused the photo (even with a fresh URL), or the
 *   browser could not reach it while online (a bucket without the CORS rule);
 * - `failed`: anything else.
 */
export type ScanProblem =
  | 'notImage'
  | 'unreadablePhoto'
  | 'tooLarge'
  | 'wrongType'
  | 'offline'
  | 'quota'
  | 'unavailable'
  | 'unreadable'
  | 'throttled'
  | 'upload'
  | 'failed'

/** Where the scan is; `retryable` says whether the same photo is worth sending again. */
export type ScanStep =
  | { step: 'idle' }
  | { step: 'optimizing' }
  | { step: 'presigning' }
  | { step: 'uploading'; progress: number | null }
  | { step: 'scanning' }
  | { step: 'review'; receipt: ReceiptDraft }
  | { step: 'error'; problem: ScanProblem; retryable: boolean; format?: string }

/**
 * Why the transaction a receipt was opened for cannot take it: the rule's
 * own reasons, `notFound` (gone, or another household's) or `failed`
 * (it could not be loaded).
 */
export type TargetProblem = ReceiptTargetProblem | 'notFound' | 'failed'

/** Problems a second try with the same photo cannot fix. */
const FINAL: ReadonlySet<ScanProblem> = new Set([
  'notImage',
  'unreadablePhoto',
  'tooLarge',
  'wrongType',
  'quota',
  'unreadable',
])

const WORKING: ReadonlySet<ScanStep['step']> = new Set([
  'optimizing',
  'presigning',
  'uploading',
  'scanning',
])

const UPLOAD_PROBLEMS: Record<ReceiptUploadProblem, ScanProblem> = {
  size: 'tooLarge',
  type: 'wrongType',
}

/** The bucket answered the PUT with something other than 2xx. */
class BucketRefusedError extends Error {
  constructor(readonly status: number) {
    super(`The bucket refused the upload (${status})`)
    this.name = 'BucketRefusedError'
  }
}

/** The reduced photo breaks the shared upload limits: nothing is asked of the API. */
class OutsideUploadLimitsError extends Error {
  constructor(readonly problem: ReceiptUploadProblem) {
    super(`The photo cannot be uploaded (${problem})`)
    this.name = 'OutsideUploadLimitsError'
  }
}

/** The scan was cancelled or replaced; whatever it was doing no longer matters. */
class SupersededError extends Error {}

/**
 * What the match lookup ended with, for the review: rows were offered
 * (`found`), the only match has its breakdown already (`alreadySplit`),
 * none matched (`notFound`, with how far the bank data reaches, null
 * before any import), or the lookup failed or ran out of
 * time (`failed`: the month could not be checked). `none` when nothing was
 * looked up (a scan for a given transaction, a receipt without a total).
 */
export type MatchLookup =
  | { state: 'none' }
  | { state: 'found' }
  | { state: 'alreadySplit' }
  | { state: 'notFound'; bankThrough: string | null }
  | { state: 'failed' }

/** The match lookup gets this long; then the review opens as "save as new". */
export const MATCHES_TIMEOUT_MS = 3_000

/**
 * The capture half of the receipt scanner `/scan`: picks a photo, reduces
 * it on the device (never the original goes up), checks it against the
 * shared upload limits, asks the API for a presigned URL sized to the
 * reduced photo, PUTs it straight to the bucket with real progress, and
 * asks the API to read it.
 *
 * `idle → optimizing → presigning → uploading(progress) → scanning →
 * review | error`. A 403 from the bucket (the five-minute URL expired) gets
 * one fresh URL. Scanning needs the network: offline is said, never queued,
 * and "Try again" uploads the same reduced photo under a new key (each key
 * scans once). Cancel aborts whatever is in flight.
 *
 * The photo lives in memory only, as `blob:` URLs, and is never persisted:
 * the original's preview while it is read (revoked once the draft is
 * back), then the reduced copy (`reviewPhoto`) while the review is open, to
 * compare with the fields. Both go on cancel, on discard, with a new photo
 * and when the screen goes away. Provided by the page.
 *
 * A receipt belongs to one transaction at most:
 * - opened for a transaction (`bindTo`, from its sheet), the row is loaded
 *   and checked first (an expense, not a transfer, a payslip line, split or
 *   the partner's private row) and the review applies the receipt to it;
 * - otherwise, once the draft is back, the rows already in the ledger with
 *   the same total a few days around its date (`candidates`) are offered
 *   before saving a new one; the person picks one (`choose`) or "Save as
 *   new". Only rows in the receipt's currency are asked for. A failed
 *   lookup, or one slower than {@link MATCHES_TIMEOUT_MS}, offers nothing
 *   (today's flow): the scan was paid for, the review never waits on it.
 */
@Injectable()
export class ScanStore {
  private readonly api = inject(ReceiptsApi)
  private readonly optimizer = inject(ImageOptimizer)
  private readonly urls = inject(OBJECT_URLS)
  private readonly window = inject(WINDOW)
  private readonly timeZone = inject(HOUSEHOLD_TIME_ZONE)

  readonly step = signal<ScanStep>({ step: 'idle' })
  /** The transaction this scan was opened for (from its sheet), once loaded. */
  readonly target = signal<Transaction | null>(null)
  readonly targetState = signal<'none' | 'loading' | 'ready' | 'problem'>('none')
  readonly targetProblem = signal<TargetProblem | null>(null)
  /** Rows already in the ledger the scanned receipt probably belongs to. */
  readonly candidates = signal<Transaction[]>([])
  /** How the lookup for `candidates` ended (the review says why nothing is offered). */
  readonly lookup = signal<MatchLookup>({ state: 'none' })
  /** The answer to the candidates: one of them, a new transaction, or none yet. */
  readonly choice = signal<Transaction | 'new' | null>(null)
  /** The row the review applies the receipt to, if any. */
  readonly applyTo = computed<Transaction | null>(() => {
    const choice = this.choice()
    return this.target() ?? (choice !== null && choice !== 'new' ? choice : null)
  })
  /** The candidates wait for an answer before any review opens. */
  readonly offering = computed(
    () => this.target() === null && this.candidates().length > 0 && this.choice() === null
  )
  /** The picked photo, shown while it is read. */
  readonly preview = signal<string | null>(null)
  /** The reduced photo (what was read), kept while the review is open. */
  readonly reviewPhoto = signal<string | null>(null)
  readonly busy = computed(() => WORKING.has(this.step().step))

  private photo: File | null = null
  private optimized: OptimizedImage | null = null
  private controller: AbortController | null = null

  constructor() {
    inject(DestroyRef).onDestroy(() => this.reset())
  }

  /** Opens the scanner for an existing transaction: loads it and checks it can take a receipt. */
  async bindTo(id: number): Promise<void> {
    this.target.set(null)
    this.targetProblem.set(null)
    if (!Number.isInteger(id) || id <= 0) {
      this.targetProblem.set('notFound')
      this.targetState.set('problem')
      return
    }
    this.targetState.set('loading')
    try {
      const row = await this.api.transaction(id)
      const problem = receiptTargetProblem(row)
      if (problem !== null) {
        this.targetProblem.set(problem)
        this.targetState.set('problem')
        return
      }
      this.target.set(row)
      this.targetState.set('ready')
    } catch (error) {
      this.targetProblem.set(hasStatus(toApiError(error), 404) ? 'notFound' : 'failed')
      this.targetState.set('problem')
    }
  }

  /** "Add the breakdown to it": the review applies the receipt to this row. */
  choose(row: Transaction): void {
    if (this.candidates().some((candidate) => candidate.id === row.id)) {
      this.choice.set(row)
    }
  }

  /** "Save as new": today's review, as if nothing matched. */
  saveAsNew(): void {
    this.choice.set('new')
  }

  /** Starts over with a new photo. */
  async pick(file: File): Promise<void> {
    this.reset()
    if (checkImageFile(file) !== null) {
      this.step.set({ step: 'error', problem: 'notImage', retryable: false })
      return
    }
    this.photo = file
    this.preview.set(this.urls.create(file))
    await this.run()
  }

  /** Sends the same photo again (a new upload: each key scans once). */
  async retry(): Promise<void> {
    if (this.photo !== null) {
      await this.run()
    }
  }

  /** Stops whatever is in flight and goes back to the capture. */
  cancel(): void {
    this.reset()
  }

  /** Back to the capture with nothing kept: aborts, forgets the photo, revokes its URLs. */
  reset(): void {
    this.controller?.abort()
    this.controller = null
    this.forgetPhoto()
    this.releaseReviewPhoto()
    this.candidates.set([])
    this.lookup.set({ state: 'none' })
    this.choice.set(null)
    this.step.set({ step: 'idle' })
  }

  private async run(): Promise<void> {
    this.controller?.abort()
    const controller = new AbortController()
    this.controller = controller
    const live = () => {
      if (this.controller !== controller) {
        throw new SupersededError()
      }
    }

    if (this.window.navigator.onLine === false) {
      this.fail({ problem: 'offline' })
      this.controller = null
      return
    }
    try {
      const image = await this.optimize(live)
      const key = await this.upload(image, controller.signal, live)
      this.step.set({ step: 'scanning' })
      const receipt = await this.api.scan(key, controller.signal)
      live()
      await this.findCandidates(receipt, controller.signal)
      live()
      this.controller = null
      // The draft is back: the original goes, the reduced copy stays for the review.
      this.forgetPhoto()
      this.reviewPhoto.set(this.urls.create(image.blob))
      this.step.set({ step: 'review', receipt })
    } catch (error) {
      if (this.controller !== controller) {
        return
      }
      this.controller = null
      this.fail(this.problemOf(error))
    }
  }

  /**
   * The rows this receipt probably belongs to (none when the scan is bound
   * to a transaction already, or when the lookup fails or takes longer than
   * {@link MATCHES_TIMEOUT_MS}: then the review is today's and says the
   * month could not be checked). Nothing is written once `signal` (the
   * scan's) is aborted: a lookup that ignores the abort and answers late
   * must not overwrite the next scan's offer.
   */
  private async findCandidates(receipt: ReceiptDraft, signal: AbortSignal): Promise<void> {
    this.candidates.set([])
    this.lookup.set({ state: 'none' })
    this.choice.set(null)
    const totalCents = receiptAmount(receipt)
    if (this.target() !== null || totalCents <= 0) {
      return
    }
    const lookup = new AbortController()
    const stop = () => lookup.abort()
    signal.addEventListener('abort', stop, { once: true })
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        lookup.abort()
        resolve(null)
      }, MATCHES_TIMEOUT_MS)
    })
    let answer: ReceiptMatches | null
    try {
      const date = receiptDate(receipt, todayIn(this.timeZone()))
      const currency = receipt.currencyCode?.trim().toUpperCase() || null
      const found = this.api.matches(totalCents, date, currency, lookup.signal)
      answer = await Promise.race([found, timedOut])
    } catch {
      answer = null
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
    }
    if (signal.aborted) {
      return
    }
    this.candidates.set(answer?.rows ?? [])
    this.lookup.set(lookupOf(answer))
  }

  private async optimize(live: () => void): Promise<OptimizedImage> {
    if (this.optimized) {
      return this.optimized
    }
    this.step.set({ step: 'optimizing' })
    const image = await this.optimizer.optimize(this.photo as Blob)
    live()
    this.optimized = image
    return image
  }

  /**
   * Checks the shared upload limits, presigns and PUTs the photo; a 403
   * (expired URL) gets one fresh URL. Resolves with the key.
   */
  private async upload(
    image: OptimizedImage,
    signal: AbortSignal,
    live: () => void
  ): Promise<string> {
    const outside = receiptUploadProblem({ type: image.contentType, size: image.blob.size })
    if (outside !== null) {
      throw new OutsideUploadLimitsError(outside)
    }
    for (let attempt = 1; ; attempt += 1) {
      this.step.set({ step: 'presigning' })
      const upload = await this.api.presign(image.contentType, image.blob.size)
      live()
      this.step.set({ step: 'uploading', progress: 0 })
      const response = await this.api.put(upload, image.blob, {
        signal,
        onProgress: (progress) => this.progress(progress),
      })
      live()
      if (response.status >= 200 && response.status < 300) {
        return upload.key
      }
      if (response.status !== 403 || attempt > 1) {
        throw new BucketRefusedError(response.status)
      }
    }
  }

  private progress(progress: number | null): void {
    this.step.update((current) =>
      current.step === 'uploading' ? { ...current, progress } : current
    )
  }

  private problemOf(error: unknown): { problem: ScanProblem; format?: string } {
    if (error instanceof ImageUnreadableError) {
      const format = this.photo ? undecodableFormat(this.photo) : null
      return format === null
        ? { problem: 'unreadablePhoto' }
        : { problem: 'unreadablePhoto', format }
    }
    if (error instanceof OutsideUploadLimitsError) {
      return { problem: UPLOAD_PROBLEMS[error.problem] }
    }
    if (error instanceof UploadNetworkError) {
      // A bucket that refuses the browser (no CORS rule) fails like a dropped
      // connection; while the device is online, say the upload failed instead.
      return { problem: this.window.navigator.onLine === false ? 'offline' : 'upload' }
    }
    if (error instanceof BucketRefusedError) {
      return { problem: 'upload' }
    }
    if (error instanceof UploadAbortedError) {
      return { problem: 'failed' }
    }
    const failure = toApiError(error)
    switch (failure.kind) {
      case 'offline':
        return { problem: 'offline' }
      case 'validation':
        return { problem: 'unreadable' }
      case 'throttled':
        return { problem: 'throttled' }
      default:
        if (hasStatus(failure, 402)) {
          return { problem: 'quota' }
        }
        return { problem: hasStatus(failure, 503) ? 'unavailable' : 'failed' }
    }
  }

  private fail({ problem, format }: { problem: ScanProblem; format?: string }): void {
    const retryable = !FINAL.has(problem)
    this.step.set(
      format === undefined
        ? { step: 'error', problem, retryable }
        : { step: 'error', problem, retryable, format }
    )
  }

  /** Drops the original photo and its preview (the reduced copy is the review's to release). */
  private forgetPhoto(): void {
    const preview = this.preview()
    if (preview !== null) {
      this.urls.revoke(preview)
      this.preview.set(null)
    }
    this.photo = null
    this.optimized = null
  }

  private releaseReviewPhoto(): void {
    const photo = this.reviewPhoto()
    if (photo !== null) {
      this.urls.revoke(photo)
      this.reviewPhoto.set(null)
    }
  }
}

/** The review's account of a lookup: null is a failed or timed-out one. */
function lookupOf(answer: ReceiptMatches | null): MatchLookup {
  if (answer === null) {
    return { state: 'failed' }
  }
  if (answer.rows.length > 0) {
    return { state: 'found' }
  }
  return answer.alreadySplit
    ? { state: 'alreadySplit' }
    : { state: 'notFound', bankThrough: answer.bankThrough }
}
