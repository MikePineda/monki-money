import { Injectable, computed, inject, signal } from '@angular/core'
import type { Transaction } from '../../../core/api/api-types'
import { failureMessage } from '../../../core/api/error-messages'
import { hasStatus, toApiError, type ApiError } from '../../../core/api/http-errors'
import { SessionStore } from '../../../core/auth/session.store'
import { HouseholdDirectory } from '../../../core/household/household-directory.store'
import { MonthStore } from '../../../core/month/month.store'
import { OutboxStore } from '../../../core/outbox/outbox.store'
import { newClientId } from '../../../core/platform/client-id'
import { readLastAccount, rememberLastAccount } from '../../../core/platform/last-account'
import { HOUSEHOLD_TIME_ZONE } from '../../../core/platform/time-zone.token'
import { WINDOW } from '../../../core/platform/window.token'
import { ToastStore } from '../../../core/ui/toast.store'
import { DEFAULT_CURRENCY } from '../../../domain/money'
import type { TransactionPayload } from '../../../domain/outbox'
import { monthOf, todayIn } from '../../../domain/month'
import { defaultAccountFor } from '../../../domain/quick-add-defaults'
import {
  categorizeLines,
  confidenceLevel,
  dropLines,
  foreignCurrency,
  linesFromReceipt,
  linesIssues,
  mergeLines,
  receiptAmount,
  receiptDate,
  receiptSplits,
  settledLines,
  type ReceiptConfidence,
  type ReceiptDraft,
  type ReceiptLine,
} from '../../../domain/receipt-draft'
import {
  OTHER_LINE_ID,
  ontoIssues,
  ontoCurrencyMismatch,
  ontoOtherCents,
  ontoPatch,
  receiptTargetProblem,
  receiptTotalDiffers,
  type ReceiptTargetProblem,
} from '../../../domain/receipt-onto'
import type { ReviewKey } from '../../../shared/review/review-list.component'
import {
  draftToCreate,
  type TransactionDraft,
} from '../../../shared/transaction-form/transaction-draft'
import { EMPTY_DRAFT } from '../../../shared/transaction-form/transaction-form.component'
import { ReceiptsApi, type ReceiptTransactionInput } from '../data-access/receipts.api'

/** The payee field's limit (the shared form's `maxLength`). */
const PAYEE_MAX = 120

/**
 * Toasts are translated where they render. Declared for
 * transloco-keys-manager: t(scan.toast.saved, scan.toast.queued, scan.toast.queuedMemory)
 * t(scan.toast.undo, scan.toast.undone, scan.toast.undoSynced, scan.toast.applied)
 * t(scan.onto.refused.private, scan.onto.refused.transfer, scan.onto.refused.payslip)
 * t(scan.onto.refused.notFound, scan.onto.refused.invalid, scan.onto.refused.offline)
 * t(scan.onto.refused.split)
 */
const TOAST_KEYS = {
  saved: 'scan.toast.saved',
  queued: 'scan.toast.queued',
  queuedMemory: 'scan.toast.queuedMemory',
  undo: 'scan.toast.undo',
  undone: 'scan.toast.undone',
  undoSynced: 'scan.toast.undoSynced',
  applied: 'scan.toast.applied',
} as const

/** Why the API refused the breakdown, worded for the person. */
const REFUSED_KEYS = {
  private: 'scan.onto.refused.private',
  transfer: 'scan.onto.refused.transfer',
  payslip: 'scan.onto.refused.payslip',
  split: 'scan.onto.refused.split',
  notFound: 'scan.onto.refused.notFound',
  invalid: 'scan.onto.refused.invalid',
  offline: 'scan.onto.refused.offline',
} as const

export type ReviewLoadState = 'loading' | 'ready' | 'error'

/**
 * The review half of the receipt scanner: the scanned draft as an ordinary
 * expense in the shared transaction form, or split by its printed lines.
 * Provided by the review component.
 *
 * - Opens with the receipt's merchant (payee), date (today when missing or
 *   later than today), total (the lines' sum when unreadable) and category
 *   (only one the household offers for expenses), the account this person
 *   last used on this device and "you" as the payer.
 * - Split by lines: each line becomes a split line (its words as the memo)
 *   with the receipt's category, or the one picked on the form; lines can
 *   be merged, dropped or given a category; the last line takes whatever
 *   is left of the total.
 * - A receipt in another currency than the household's (`currencyCode`)
 *   waits for the person: continuing saves the amounts as typed, in the
 *   household's currency (nothing is converted); cancelling drops the draft.
 * - Saving posts `POST /transactions` with `source: 'receipt'` and a client
 *   id kept for the whole review, so a retry after a lost answer never
 *   creates it twice. The photo was read online already, so saving does
 *   not need the network: offline (or when the save fails for lack of
 *   network, a 5xx or a 429, like quick add) the reviewed receipt, lines
 *   and all, goes to the offline outbox with that client id ("Saved
 *   offline · will sync", with Undo) and syncs by itself later.
 * - Onto an existing row (`start(receipt, target)`: opened from the row's
 *   sheet, or a match the person picked): the row keeps its amount,
 *   account, date, payer and bank link; the receipt's lines become its
 *   split, and what they leave of the row's amount goes on an "Other on
 *   this receipt" line with its own category (never absorbed, never
 *   changing the amount). A receipt total that is not the row's amount
 *   waits for "Continue". Saving is one `PATCH /transactions/:id` (the
 *   merchant becomes the payee only when the row has none); it needs the
 *   network (nothing is queued) and the API's refusals (a transfer, a
 *   payslip line, the partner's private row) are said as such. A row split
 *   meanwhile (409 `E_ALREADY_SPLIT`) is said, reloaded and never
 *   overwritten. A receipt in another currency than the row's account is
 *   never applied (`ontoCurrency`; nothing is converted): the person
 *   categorises the row by hand.
 */
@Injectable()
export class ReceiptReviewStore {
  private readonly api = inject(ReceiptsApi)
  private readonly months = inject(MonthStore)
  private readonly outbox = inject(OutboxStore)
  private readonly toasts = inject(ToastStore)
  private readonly window = inject(WINDOW)
  private readonly timeZone = inject(HOUSEHOLD_TIME_ZONE)
  private readonly session = inject(SessionStore)
  readonly directory = inject(HouseholdDirectory)

  readonly receipt = signal<ReceiptDraft | null>(null)
  /** The row the receipt goes onto, or null for a new transaction. */
  readonly target = signal<Transaction | null>(null)
  /**
   * Onto a row: why it cannot take the receipt any more (the partner split
   * it meanwhile: the API said `E_ALREADY_SPLIT` and the row was reloaded).
   */
  readonly targetProblem = signal<ReceiptTargetProblem | null>(null)
  /** The "Other on this receipt" line's category (onto a row only). */
  readonly otherCategoryId = signal<number | null>(null)
  /** What the shared transaction form edits. */
  readonly entry = signal<TransactionDraft>(EMPTY_DRAFT)
  readonly splitByLines = signal(false)
  readonly lines = signal<ReceiptLine[]>([])
  readonly selection = signal<ReadonlySet<ReviewKey>>(new Set())
  readonly loadState = signal<ReviewLoadState>('loading')
  readonly saving = signal(false)
  /** 422 messages by API field. */
  readonly fieldErrors = signal<Record<string, string>>({})

  readonly today = computed(() => todayIn(this.timeZone()))
  readonly youId = computed(() => this.directory.youId())
  readonly confidence = computed<ReceiptConfidence>(() => {
    const receipt = this.receipt()
    return receipt ? confidenceLevel(receipt.confidence) : 'high'
  })
  readonly canSplit = computed(() => (this.receipt()?.items.length ?? 0) >= 2)

  /** The household's currency, the one every amount is saved in. */
  readonly householdCurrency = computed(
    () => this.session.household()?.currencyCode ?? DEFAULT_CURRENCY
  )
  /** The receipt's currency when it is another one ("USD"), else null. */
  readonly foreignCurrency = computed(() => {
    const receipt = this.receipt()
    return receipt ? foreignCurrency(receipt, this.householdCurrency()) : null
  })
  private readonly currencyAccepted = signal(false)
  /** A receipt in another currency the person has not agreed to save as typed yet. */
  readonly currencyPending = computed(
    () => this.target() === null && this.foreignCurrency() !== null && !this.currencyAccepted()
  )
  /**
   * Onto a row: the receipt's currency and the row's when they differ (the
   * lines are never applied then; nothing is converted), else null.
   */
  readonly ontoCurrency = computed(() => {
    const target = this.target()
    const receipt = this.receipt()
    return target && receipt ? ontoCurrencyMismatch(receipt.currencyCode, target) : null
  })

  /** The lines as they will be saved (the last one takes what is left of the total). */
  readonly settled = computed(() =>
    this.target() ? this.lines() : settledLines(this.entry().amountCents, this.lines())
  )
  /** What the last line absorbs: the total minus the printed lines (0 when they agree). */
  readonly differenceCents = computed(
    () => this.entry().amountCents - this.lines().reduce((sum, line) => sum + line.amountCents, 0)
  )
  /** Onto a row: what the lines leave of its amount ("Other on this receipt" when > 0). */
  readonly otherCents = computed(() => {
    const target = this.target()
    return target ? ontoOtherCents(target.amountCents, this.lines()) : 0
  })
  readonly issues = computed(() => {
    const target = this.target()
    if (target) {
      return ontoIssues(target.amountCents, this.lines(), this.otherCategoryId())
    }
    return this.splitByLines() ? linesIssues(this.entry().amountCents, this.lines()) : []
  })

  private readonly totalAccepted = signal(false)
  /** Onto a row: the receipt's total is not the row's amount, and the person has not said go on. */
  readonly totalPending = computed(() => {
    const target = this.target()
    const receipt = this.receipt()
    return (
      target !== null &&
      receipt !== null &&
      receiptTotalDiffers(receipt.totalCents, target.amountCents) &&
      !this.totalAccepted()
    )
  })

  readonly canSave = computed(() => {
    const entry = this.entry()
    if (this.target()) {
      return (
        this.loadState() === 'ready' &&
        !this.saving() &&
        this.ontoCurrency() === null &&
        this.targetProblem() === null &&
        !this.totalPending() &&
        this.issues().length === 0
      )
    }
    return (
      this.loadState() === 'ready' &&
      !this.saving() &&
      !this.currencyPending() &&
      entry.amountCents > 0 &&
      entry.accountId !== null &&
      entry.date !== '' &&
      this.issues().length === 0
    )
  })

  /** The amount as the save button repeats it ("−$23.45"). */
  readonly signedCents = computed(() => {
    const entry = this.entry()
    return entry.kind === 'expense' ? -entry.amountCents : entry.amountCents
  })

  private clientId = newClientId()

  /**
   * Opens the review of a scanned receipt (waits for the household's
   * accounts and categories), as a new transaction or onto `target`.
   */
  async start(receipt: ReceiptDraft, target: Transaction | null = null): Promise<void> {
    this.receipt.set(receipt)
    this.target.set(target)
    this.targetProblem.set(null)
    this.clientId = newClientId()
    this.currencyAccepted.set(false)
    this.totalAccepted.set(false)
    this.splitByLines.set(false)
    this.selection.set(new Set())
    this.fieldErrors.set({})
    this.loadState.set('loading')
    try {
      await this.directory.load()
    } catch {
      this.loadState.set('error')
      return
    }
    const categoryId = this.offeredCategory(receipt.categoryId)
    this.entry.set({
      ...EMPTY_DRAFT,
      kind: 'expense',
      amountCents: receiptAmount(receipt),
      accountId: this.defaultAccount(),
      paidByUserId: this.youId(),
      categoryId,
      date: receiptDate(receipt, this.today()),
      payee: (receipt.merchant ?? '').trim().slice(0, PAYEE_MAX),
    })
    if (target) {
      // The receipt's category for its lines, else the row's; the row's for "Other".
      const offeredRowCategory = this.offeredCategory(target.categoryId)
      this.entry.update((entry) => ({ ...entry, amountCents: Math.abs(target.amountCents) }))
      this.lines.set(linesFromReceipt(receipt, categoryId ?? offeredRowCategory))
      this.otherCategoryId.set(offeredRowCategory ?? categoryId)
    } else {
      this.lines.set(linesFromReceipt(receipt, categoryId))
    }
    this.loadState.set('ready')
  }

  /** Retries opening after the household data failed to load, onto the same row if any. */
  retry(): Promise<void> {
    const receipt = this.receipt()
    return receipt ? this.start(receipt, this.target()) : Promise.resolve()
  }

  /** "Continue" on the total warning: the row keeps its amount, the lines are checked against it. */
  continueWithOtherTotal(): void {
    this.totalAccepted.set(true)
  }

  /** "Continue" on the currency warning: the amounts are saved as typed, in the household's currency. */
  continueInHouseholdCurrency(): void {
    this.currencyAccepted.set(true)
  }

  /** "Split by lines": lines without a category take the form's category. */
  toggleSplit(on: boolean): void {
    if (on && !this.canSplit()) {
      return
    }
    this.splitByLines.set(on)
    this.selection.set(new Set())
    if (on) {
      const categoryId = this.entry().categoryId
      this.lines.update((lines) =>
        lines.map((line) => (line.categoryId === null ? { ...line, categoryId } : line))
      )
    }
  }

  setLineCategory(id: number, categoryId: number | null): void {
    if (id === OTHER_LINE_ID) {
      this.otherCategoryId.set(categoryId)
      return
    }
    this.lines.update((lines) => categorizeLines(lines, new Set([id]), categoryId))
  }

  dropLine(id: number): void {
    this.lines.update((lines) => dropLines(lines, new Set([id])))
    this.selection.update((selection) => withoutKey(selection, id))
  }

  mergeSelected(): void {
    this.lines.update((lines) => mergeLines(lines, this.selectedIds()))
    this.selection.set(new Set())
  }

  dropSelected(): void {
    this.lines.update((lines) => dropLines(lines, this.selectedIds()))
    this.selection.set(new Set())
  }

  categorizeSelected(categoryId: number | null): void {
    if (this.selection().has(OTHER_LINE_ID)) {
      this.otherCategoryId.set(categoryId)
    }
    this.lines.update((lines) => categorizeLines(lines, this.selectedIds(), categoryId))
    this.selection.set(new Set())
  }

  /**
   * Saves the reviewed receipt; resolves true when it is in the ledger.
   * `otherMemo` is the "Other on this receipt" line's memo in the person's
   * language (onto a row only).
   */
  async save(otherMemo = ''): Promise<boolean> {
    if (!this.canSave()) {
      return false
    }
    const target = this.target()
    if (target) {
      return this.applyOnto(target, otherMemo)
    }
    const body = this.createBody()
    if (this.window.navigator.onLine === false) {
      this.queue(body)
      return true
    }
    this.saving.set(true)
    this.fieldErrors.set({})
    try {
      const saved = await this.api.save(body)
      const youId = this.youId()
      if (youId !== null) {
        rememberLastAccount(this.window, youId, saved.accountId)
      }
      this.vibrate()
      this.months.invalidate(monthOf(saved.date))
      this.toasts.show({ messageKey: TOAST_KEYS.saved })
      return true
    } catch (error) {
      return this.afterFailure(error, body)
    } finally {
      this.saving.set(false)
    }
  }

  /** One `PATCH` with the breakdown; the row's money fields are never sent. */
  private async applyOnto(target: Transaction, otherMemo: string): Promise<boolean> {
    if (this.window.navigator.onLine === false) {
      this.refused(REFUSED_KEYS.offline)
      return false
    }
    const merchant = this.entry().payee.trim()
    const body = ontoPatch({
      amountCents: target.amountCents,
      lines: this.lines(),
      otherCategoryId: this.otherCategoryId(),
      otherMemo,
      payee: (target.payee ?? '').trim() === '' && merchant !== '' ? merchant : null,
      holdNeedsReview: target.status === 'pending' ? target.needsReview : null,
    })
    this.saving.set(true)
    this.fieldErrors.set({})
    try {
      const saved = await this.api.apply(target.id, body)
      this.vibrate()
      this.months.invalidate(monthOf(saved.date))
      this.toasts.show({ messageKey: TOAST_KEYS.applied })
      return true
    } catch (error) {
      const failure = toApiError(error)
      if (failure.kind === 'http' && failure.code === 'E_ALREADY_SPLIT') {
        this.refused(REFUSED_KEYS.split)
        await this.reloadTarget(target)
        return false
      }
      this.afterApplyFailure(failure)
      return false
    } finally {
      this.saving.set(false)
    }
  }

  /**
   * The row as it is now (split by someone else meanwhile): its lines are
   * never overwritten, the review says why it cannot apply any more.
   */
  private async reloadTarget(target: Transaction): Promise<void> {
    try {
      const fresh = await this.api.transaction(target.id)
      this.target.set(fresh)
      this.targetProblem.set(receiptTargetProblem(fresh) ?? 'split')
    } catch {
      this.targetProblem.set('split')
    }
  }

  /** Says why the breakdown was not saved (nothing is queued: it needs the network). */
  private afterApplyFailure(failure: ApiError): void {
    if (failure.kind === 'unauthorized') {
      return
    }
    if (failure.kind === 'validation') {
      this.fieldErrors.set(failure.fields)
      this.refused(REFUSED_KEYS.invalid)
      return
    }
    if (failure.kind === 'forbidden' && failure.code === 'E_TRANSACTION_PRIVATE') {
      this.refused(REFUSED_KEYS.private)
      return
    }
    if (failure.kind === 'http' && failure.code === 'E_TRANSFER_LEG') {
      this.refused(REFUSED_KEYS.transfer)
      return
    }
    if (failure.kind === 'http' && failure.code === 'E_PAYSLIP_LINE') {
      this.refused(REFUSED_KEYS.payslip)
      return
    }
    if (hasStatus(failure, 404)) {
      this.refused(REFUSED_KEYS.notFound)
      return
    }
    const message = failureMessage(failure)
    this.toasts.show({ messageKey: message.key, params: message.params, status: 'critical' })
  }

  private refused(messageKey: string): void {
    this.toasts.show({ messageKey, status: 'critical' })
  }

  /**
   * Into the outbox: on disk before the toast (or only in memory, which the
   * toast says), with "Undo". The month refreshes once it syncs.
   */
  private queue(body: ReceiptTransactionInput): void {
    const payload: TransactionPayload = { ...body, categoryId: body.categoryId ?? null }
    this.outbox.enqueue({ kind: 'transaction', payload })
    const youId = this.youId()
    if (youId !== null) {
      rememberLastAccount(this.window, youId, body.accountId)
    }
    this.vibrate()
    this.toasts.show({
      messageKey: this.outbox.isPersisted() ? TOAST_KEYS.queued : TOAST_KEYS.queuedMemory,
      action: { labelKey: TOAST_KEYS.undo, run: () => void this.undoQueued(body.clientId) },
    })
  }

  /** "Undo" on "Saved offline": drops the queued receipt, or deletes the row it became. */
  private async undoQueued(id: string): Promise<void> {
    try {
      const outcome = await this.outbox.undo(id)
      this.toasts.show({
        messageKey: outcome === 'removed' ? TOAST_KEYS.undone : TOAST_KEYS.undoSynced,
      })
    } catch (error) {
      const message = failureMessage(toApiError(error))
      this.toasts.show({ messageKey: message.key, params: message.params, status: 'critical' })
    }
  }

  private createBody(): ReceiptTransactionInput {
    const entry = this.entry()
    const { categoryId, ...base } = draftToCreate(entry, this.clientId)
    if (this.splitByLines()) {
      return { ...base, splits: receiptSplits(entry.amountCents, this.lines()), source: 'receipt' }
    }
    return { ...base, categoryId, source: 'receipt' }
  }

  /** Resolves true when the receipt is safe anyway (queued in the outbox). */
  private afterFailure(error: unknown, body: ReceiptTransactionInput): boolean {
    const failure = toApiError(error)
    switch (failure.kind) {
      case 'validation':
        this.fieldErrors.set(failure.fields)
        return false
      case 'offline':
      case 'server':
      case 'throttled':
        // It may have landed anyway: the outbox retries with the same client id.
        this.queue(body)
        return true
      case 'unauthorized':
        // The session store already sends the person to the login screen.
        return false
      default: {
        const message = failureMessage(failure)
        this.toasts.show({ messageKey: message.key, params: message.params, status: 'critical' })
        return false
      }
    }
  }

  /** The receipt's category when the household offers it for expenses, else none. */
  private offeredCategory(categoryId: number | null): number | null {
    const offered = this.directory
      .categoriesOf('expense')
      .some((entry) => entry.category.id === categoryId)
    return offered ? categoryId : null
  }

  private defaultAccount(): number | null {
    const youId = this.youId()
    const accounts = this.directory.accounts()
    if (youId === null) {
      return this.directory.activeAccounts()[0]?.id ?? null
    }
    return defaultAccountFor(youId, [], accounts, readLastAccount(this.window, youId))
  }

  private selectedIds(): ReadonlySet<number> {
    return new Set([...this.selection()].filter((key): key is number => typeof key === 'number'))
  }

  private vibrate(): void {
    const navigator = this.window.navigator
    if ('vibrate' in navigator) {
      navigator.vibrate(10)
    }
  }
}

function withoutKey(selection: ReadonlySet<ReviewKey>, key: ReviewKey): ReadonlySet<ReviewKey> {
  const next = new Set(selection)
  next.delete(key)
  return next
}
