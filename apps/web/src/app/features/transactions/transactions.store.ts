import {
  Injectable,
  computed,
  inject,
  linkedSignal,
  resource,
  signal,
  untracked,
} from '@angular/core'
import type { Transaction } from '../../core/api/api-types'
import { failureMessage } from '../../core/api/error-messages'
import { toApiError } from '../../core/api/http-errors'
import { loadFailureOf, type LoadFailure } from '../../core/api/load-failure'
import { AccountsApi } from '../../core/household/accounts.api'
import { CategoriesStore } from '../../core/household/categories.store'
import { MembersStore } from '../../core/household/members.store'
import { MonthStore } from '../../core/month/month.store'
import { ReportsApi, type ItemSpend } from '../../core/ledger/reports.api'
import { HOUSEHOLD_TIME_ZONE } from '../../core/platform/time-zone.token'
import { ToastStore } from '../../core/ui/toast.store'
import { monthOf, todayIn, type YearMonth } from '../../domain/month'
import { toSplitPayload, type SplitDraftLine } from '../../domain/split'
import {
  hasNarrowingFilters,
  initialFilters,
  toIdsQuery,
  toListQuery,
  type CategoryFilter,
  type PayerFilter,
  type TransactionFilters,
} from '../../domain/transaction-filters'
import { groupByDay, recentPayees } from '../../domain/transaction-list'
import {
  TransactionsApi,
  type BulkResult,
  type SelectableIds,
  type TransactionCreateInput,
  type TransactionPatch,
} from './data-access/transactions.api'
import { TransfersApi, type TransferInput } from './data-access/transfers.api'

/** What the list holds: every loaded page, flattened. */
interface ListState {
  rows: Transaction[]
  pages: number
  lastPage: number
  total: number
}

interface ListParams {
  filters: TransactionFilters
  pages: number
  revision: number
}

/** A transfer as both legs describe it. */
export interface TransferDetails {
  transferId: number
  date: string
  amountCents: number
  fromAccountId: number
  toAccountId: number | null
  memo: string | null
  /** Both legs carry them; a transfer into savings for a tag counts as set aside. */
  tags: string[]
}

type NarrowFilters = Omit<TransactionFilters, 'month'>

/** "Select all" was applied: how many rows match, and whether only the first ones were taken. */
interface AllPicked {
  total: number
  capped: boolean
}

/**
 * State of the transactions screen: the filters (the month is shared with
 * the Month view through {@link MonthStore}), the list as a `resource()`
 * that grows page by page ("load more"), and every change to it.
 *
 * Changes are optimistic: the list shows the edit at once, rolls back if the
 * API refuses it, and on success invalidates the months it touched, which
 * reloads this list and any month summary that reads the same revision.
 * Provided by the list page, so the edit and split sheets share it.
 */
@Injectable()
export class TransactionsStore {
  private readonly api = inject(TransactionsApi)
  private readonly transfersApi = inject(TransfersApi)
  private readonly accountsApi = inject(AccountsApi)
  private readonly reports = inject(ReportsApi)
  private readonly months = inject(MonthStore)
  private readonly toasts = inject(ToastStore)
  private readonly timeZone = inject(HOUSEHOLD_TIME_ZONE)
  readonly categories = inject(CategoriesStore)
  readonly members = inject(MembersStore)

  /* ------------------------------------------------------------- filters */

  private readonly narrow = signal<NarrowFilters>(this.blankNarrow())
  /** A tag filter shows every month until a month is picked (a trip spans several). */
  private readonly allMonths = signal(false)

  readonly filters = computed<TransactionFilters>(() => {
    const narrow = this.narrow()
    const everyMonth = this.allMonths() && narrow.tag !== null
    return { ...narrow, month: everyMonth ? null : this.months.selectedMonth() }
  })
  readonly hasNarrowingFilters = computed(() => hasNarrowingFilters(this.filters()))
  readonly currentMonth = this.months.current

  setMonth(month: YearMonth): void {
    this.allMonths.set(false)
    this.months.selectedMonth.set(month)
  }

  /** Every month at once (offered while a tag filter is set). */
  showAllMonths(): void {
    this.allMonths.set(true)
  }

  /** Only rows carrying this tag, over every month; null drops the filter. */
  setTag(tag: string | null): void {
    this.allMonths.set(tag !== null)
    this.patchNarrow({ tag })
  }

  setAccount(accountId: number | null): void {
    this.patchNarrow({ accountId })
  }

  /** A member's rows, the joint ones (`'joint'`), or everyone's (null). */
  setPaidBy(paidBy: PayerFilter | null): void {
    this.patchNarrow({ paidBy })
  }

  setCategory(category: CategoryFilter | null): void {
    this.patchNarrow({ category })
  }

  setSearch(q: string): void {
    this.patchNarrow({ q })
  }

  clearFilters(): void {
    this.allMonths.set(false)
    this.patchNarrow(this.blankNarrow())
  }

  /** Applies filter changes; the same values again leave the list alone (no reload). */
  private patchNarrow(changes: Partial<NarrowFilters>): void {
    const current = this.narrow()
    const next = { ...current, ...changes }
    if (JSON.stringify(next) !== JSON.stringify(current)) {
      this.narrow.set(next)
    }
  }

  /* ---------------------------------------------------------------- data */

  readonly accounts = resource({ loader: () => this.accountsApi.list() })

  /** Pages to show; back to one whenever the query (not the revision) changes. */
  private readonly pages = linkedSignal({
    source: () => JSON.stringify(toListQuery(this.filters(), 1)),
    computation: () => 1,
  })

  private loaded: { key: string; state: ListState } | null = null

  /** A list over every month reloads after a change in any of them. */
  private readonly revision = computed(() => {
    const month = this.filters().month
    return month === null ? this.months.ledgerRevision() : this.months.revisionOf(month)
  })

  readonly list = resource<ListState, ListParams>({
    params: () => ({ filters: this.filters(), pages: this.pages(), revision: this.revision() }),
    loader: ({ params, abortSignal }) => this.loadPages(params, abortSignal),
  })

  /**
   * What the receipt lines (and notes) matching the text search add up to
   * in the month on screen (`reports.items`), for the card above the list.
   * Only with a month (a tag over every month has no window to sum) and no
   * account, payer, category or tag filter: the report sums the whole
   * household's month, so a narrowed list would show a total it does not add up to.
   */
  private readonly items = resource<
    ItemSpend,
    { q: string; month: YearMonth; revision: number } | undefined
  >({
    params: () => {
      const { q, month, accountId, paidBy, category, tag } = this.filters()
      const text = q.trim()
      const narrowed = accountId !== null || paidBy !== null || category !== null || tag !== null
      return text && month !== null && !narrowed
        ? { q: text, month, revision: this.revision() }
        : undefined
    },
    loader: ({ params, abortSignal }) => this.reports.items(params.q, params.month, abortSignal),
  })

  /** The item total of the search, or null when no receipt line matches (or it did not load). */
  readonly itemSpend = computed(() => {
    const items = this.items.hasValue() ? this.items.value() : undefined
    return items && items.lineCount > 0 ? items : null
  })

  /** The last list that loaded: kept on screen (dimmed) while the next one loads. */
  private readonly shown = linkedSignal<ListState | undefined, ListState | undefined>({
    source: () => (this.list.hasValue() ? this.list.value() : undefined),
    computation: (next, previous) => next ?? previous?.value,
  })

  readonly rows = computed(() => this.shown()?.rows ?? [])
  readonly days = computed(() => groupByDay(this.rows()))
  readonly firstLoad = computed(() => this.shown() === undefined && this.list.isLoading())
  /** The next page is on its way ("load more"); the rows on screen stay as they are. */
  readonly loadingMore = computed(
    () => this.list.isLoading() && this.pages() > (this.shown()?.pages ?? Infinity)
  )
  /** A reload (filters, a change elsewhere): the previous rows stay, dimmed. */
  readonly refreshing = computed(
    () => this.shown() !== undefined && this.list.isLoading() && !this.loadingMore()
  )
  readonly failed = computed(() => this.list.status() === 'error')
  /** Why the list did not load; read it while `failed()`. */
  readonly failure = computed<LoadFailure>(() => loadFailureOf(this.list.error()))
  readonly hasMore = computed(() => {
    const state = this.shown()
    return state !== undefined && state.pages < state.lastPage
  })
  /** Payees seen in the loaded rows, most recent first (suggestions in the form). */
  readonly payeeHistory = computed(() =>
    recentPayees(
      this.rows().map((row) => row.payee),
      '',
      50
    )
  )

  constructor() {
    void this.categories.load().catch(() => undefined)
  }

  loadMore(): void {
    if (this.hasMore() && !this.list.isLoading()) {
      this.pages.update((count) => count + 1)
    }
  }

  retry(): void {
    this.list.reload()
  }

  /** A row from the list, or from the API when it is not loaded (deep link). */
  async find(id: number): Promise<Transaction> {
    return this.rows().find((row) => row.id === id) ?? (await this.api.show(id))
  }

  /** The merchant key of a row (`transactions.show`), for the merchant screen; null when none. */
  async merchantKeyOf(id: number): Promise<string | null> {
    return this.api.merchantKey(id)
  }

  /**
   * Both sides of a transfer: from the loaded legs when the list has both,
   * else in one call (`GET /transfers/:id`, both legs and the memo).
   */
  async transferOf(leg: Transaction): Promise<TransferDetails> {
    const transferId = leg.transferId as number
    const listed = this.rows().filter((row) => row.transferId === transferId)
    if (listed.length < 2) {
      const transfer = await this.transfersApi.show(transferId)
      return {
        transferId,
        date: transfer.date,
        amountCents: transfer.amountCents,
        fromAccountId: transfer.fromAccountId,
        toAccountId: transfer.toAccountId,
        memo: transfer.memo,
        tags: [...leg.tags],
      }
    }
    const outgoing = listed.find((row) => row.amountCents < 0) ?? leg
    const incoming = listed.find((row) => row.amountCents > 0) ?? null
    return {
      transferId,
      date: leg.date,
      amountCents: Math.abs(leg.amountCents),
      fromAccountId: outgoing.accountId,
      toAccountId: incoming?.accountId ?? null,
      memo: leg.description,
      tags: [...leg.tags],
    }
  }

  /* ----------------------------------------------------------- selection */

  /** Multi-select: taps pick rows and the bulk bar acts on the picks. */
  readonly selecting = signal(false)

  private readonly filterKey = computed(() => JSON.stringify(toIdsQuery(this.filters())))
  /** Picked ids: by hand, or every match after "select all". A filter change empties them. */
  private readonly picked = linkedSignal<string, ReadonlySet<number>>({
    source: this.filterKey,
    computation: () => new Set(),
  })
  private readonly allPicked = linkedSignal<string, AllPicked | null>({
    source: this.filterKey,
    computation: () => null,
  })

  /**
   * What "select all" would take (`GET /transactions/ids`), read while
   * selecting: the first 500 rows a person can pick and how many match.
   */
  readonly selectable = resource<SelectableIds, { query: object; revision: number } | undefined>({
    params: () =>
      this.selecting()
        ? { query: toIdsQuery(this.filters()), revision: this.revision() }
        : undefined,
    loader: ({ params, abortSignal }) => this.api.ids(params.query, abortSignal),
  })

  /**
   * The ids a bulk change sends. Hand picks count while their row is in
   * the list; after "select all" the picks reach rows not loaded yet.
   */
  readonly selectedIds = computed(() => {
    const picked = this.picked()
    if (this.allPicked()) {
      return [...picked]
    }
    return [
      ...new Set(
        this.rows()
          .filter((row) => picked.has(row.id))
          .map((row) => row.id)
      ),
    ]
  })
  readonly selectedCount = computed(() => this.selectedIds().length)
  /** The picked rows that are loaded (the only ones with data on screen). */
  readonly selectedRows = computed(() => {
    const picked = this.picked()
    return this.rows().filter((row) => picked.has(row.id))
  })
  /** Every picked row is loaded: their tags and dates are all known. */
  readonly selectionLoaded = computed(() => {
    const loaded = new Set(this.rows().map((row) => row.id))
    return this.selectedIds().every((id) => loaded.has(id))
  })
  /** How many "select all" would pick, while it would add anything; else null. */
  readonly selectAllOffer = computed(() => {
    if (!this.selecting() || !this.selectable.hasValue()) {
      return null
    }
    const { ids, total } = this.selectable.value()
    const picked = this.picked()
    return total > 0 && ids.some((id) => !picked.has(id)) ? total : null
  })
  /** More rows match than one bulk change takes: only the first ones are picked. */
  readonly selectionCap = computed(() => {
    const all = this.allPicked()
    return all?.capped ? { count: this.selectedCount(), total: all.total } : null
  })

  startSelecting(row?: Transaction): void {
    this.picked.set(new Set(row && !row.isMasked ? [row.id] : []))
    this.allPicked.set(null)
    this.selecting.set(true)
  }

  stopSelecting(): void {
    this.selecting.set(false)
    this.picked.set(new Set())
    this.allPicked.set(null)
  }

  /** Picks or drops a row; the partner's private rows cannot be picked. */
  toggle(row: Transaction): void {
    if (row.isMasked) {
      return
    }
    this.picked.update((ids) => {
      const next = new Set(ids)
      if (!next.delete(row.id)) {
        next.add(row.id)
      }
      return next
    })
  }

  isPicked(id: number): boolean {
    return this.picked().has(id)
  }

  /** Every match the API lists (at most 500), loaded or not. */
  selectAll(): void {
    if (!this.selectable.hasValue()) {
      return
    }
    const { ids, total } = this.selectable.value()
    this.picked.set(new Set(ids))
    this.allPicked.set({ total, capped: total > ids.length })
  }

  /* ------------------------------------------------------------- changes */

  /** PATCH with an optimistic preview; rejects (after rolling back) with the API error. */
  async update(row: Transaction, patch: TransactionPatch): Promise<Transaction> {
    const before = this.snapshot()
    this.replaceLocal(row.id, previewPatch(row, patch))
    try {
      const saved = await this.api.update(row.id, patch)
      this.replaceLocal(row.id, saved)
      this.invalidate(row.date, saved.date)
      return saved
    } catch (error) {
      this.restore(before)
      throw error
    }
  }

  /** Replaces the split lines (the remainder fills the last one). */
  async saveSplits(row: Transaction, lines: readonly SplitDraftLine[]): Promise<Transaction> {
    const saved = await this.api.updateSplits(row.id, {
      splits: toSplitPayload(row.amountCents, lines),
    })
    this.replaceLocal(row.id, saved)
    this.invalidate(row.date)
    return saved
  }

  /** Back to a single category. */
  async unsplit(row: Transaction, categoryId: number | null): Promise<Transaction> {
    const saved = await this.api.updateSplits(row.id, { splits: [], categoryId })
    this.replaceLocal(row.id, saved)
    this.invalidate(row.date)
    return saved
  }

  /** Deletes (a transfer leg deletes its transfer) and offers "Undo", which recreates it. */
  async remove(row: Transaction): Promise<void> {
    const before = this.snapshot()
    const isTransfer = row.transferId !== null
    const removed = this.rows().filter((item) =>
      isTransfer ? item.transferId === row.transferId : item.id === row.id
    )
    this.removeLocal((item) => removed.includes(item))
    try {
      let undo: () => Promise<unknown>
      if (isTransfer) {
        const details = await this.transferOf(row)
        await this.transfersApi.remove(row.transferId as number)
        undo = () => this.recreateTransfer(details)
      } else {
        await this.api.remove(row.id)
        undo = () => this.api.create(this.recreateInput(row, row.date))
      }
      this.invalidate(row.date)
      this.toasts.show({
        /** t(transactions.toast.deleted, transactions.toast.transferDeleted, transactions.toast.undo) */
        messageKey: isTransfer
          ? 'transactions.toast.transferDeleted'
          : 'transactions.toast.deleted',
        action: {
          labelKey: 'transactions.toast.undo',
          run: () => void this.run(undo, row.date),
        },
      })
    } catch (error) {
      this.restore(before)
      this.fail(error)
    }
  }

  /** A copy dated today (or of the transfer, between the same accounts). */
  async duplicate(row: Transaction): Promise<void> {
    const today = todayIn(this.timeZone())
    await this.run(async () => {
      if (row.transferId !== null) {
        await this.recreateTransfer({ ...(await this.transferOf(row)), date: today })
      } else {
        await this.api.create(this.recreateInput(row, today))
      }
      /** t(transactions.toast.duplicated) */
      this.toasts.show({ messageKey: 'transactions.toast.duplicated', status: 'good' })
    }, today)
  }

  async updateTransfer(details: TransferDetails, input: Partial<TransferInput>): Promise<void> {
    await this.transfersApi.update(details.transferId, input)
    this.invalidate(details.date, input.date)
  }

  /**
   * Adds and removes tags on the selected rows (a transfer changes both
   * legs) and says how many changed; null when the API refused it (the
   * toast says why). The months of the rows reload and the selection ends.
   */
  async bulkTags(changes: {
    add: readonly string[]
    remove: readonly string[]
  }): Promise<BulkResult | null> {
    return this.bulk((ids) => this.api.bulkTags(ids, changes), {
      /** t(transactions.toast.bulkTagged) */
      messageKey: 'transactions.toast.bulkTagged',
    })
  }

  /**
   * One category (null = none) on the selected rows; transfers, split rows
   * and the partner's private ones are left as they were.
   */
  async bulkCategorize(categoryId: number | null): Promise<BulkResult | null> {
    return this.bulk((ids) => this.api.bulkCategorize(ids, categoryId), {
      /** t(transactions.toast.bulkCategorized) */
      messageKey: 'transactions.toast.bulkCategorized',
    })
  }

  /* ------------------------------------------------------------ internals */

  private blankNarrow(): NarrowFilters {
    const { accountId, paidBy, category, q, tag } = initialFilters(this.months.current())
    return { accountId, paidBy, category, q, tag }
  }

  private async loadPages(params: ListParams, signal: AbortSignal): Promise<ListState> {
    const key = `${JSON.stringify(toListQuery(params.filters, 1))}#${params.revision}`
    const previous = this.loaded
    let state: ListState
    if (previous && previous.key === key && params.pages === previous.state.pages + 1) {
      const next = await this.api.list(toListQuery(params.filters, params.pages), signal)
      const base = untracked(() => (this.list.hasValue() ? this.list.value().rows : null))
      state = {
        rows: [...(base ?? previous.state.rows), ...next.rows],
        pages: params.pages,
        lastPage: next.lastPage,
        total: next.total,
      }
    } else {
      state = { rows: [], pages: 0, lastPage: 1, total: 0 }
      for (let number = 1; number <= params.pages; number++) {
        const next = await this.api.list(toListQuery(params.filters, number), signal)
        state = {
          rows: [...state.rows, ...next.rows],
          pages: number,
          lastPage: next.lastPage,
          total: next.total,
        }
        if (number >= next.lastPage) {
          break
        }
      }
    }
    this.loaded = { key, state }
    return state
  }

  private snapshot(): ListState | undefined {
    return this.list.hasValue() ? this.list.value() : undefined
  }

  private restore(state: ListState | undefined): void {
    if (state) {
      this.list.value.set(state)
    }
  }

  private replaceLocal(id: number, next: Transaction): void {
    if (!this.list.hasValue()) {
      return
    }
    this.list.value.update((state) => ({
      ...state,
      rows: state.rows.map((row) => (row.id === id ? next : row)),
    }))
  }

  private removeLocal(predicate: (row: Transaction) => boolean): void {
    if (!this.list.hasValue()) {
      return
    }
    this.list.value.update((state) => ({
      ...state,
      rows: state.rows.filter((row) => !predicate(row)),
    }))
  }

  private invalidate(...dates: (string | undefined)[]): void {
    const months = new Set(dates.filter((date): date is string => !!date).map(monthOf))
    for (const month of months) {
      this.months.invalidate(month)
    }
  }

  private async run(change: () => Promise<unknown>, date: string): Promise<void> {
    try {
      await change()
      this.invalidate(date)
    } catch (error) {
      this.fail(error)
    }
  }

  /**
   * Sends the selection. Rows not loaded have no date on screen, so a change
   * that reached them reloads every month. A row deleted meanwhile makes the
   * API refuse the whole call (422 `ids`): the selection is read again and
   * the person told, nothing changed (and there is nothing to undo).
   */
  private async bulk(
    change: (ids: number[]) => Promise<BulkResult>,
    toast: { messageKey: string }
  ): Promise<BulkResult | null> {
    const ids = this.selectedIds()
    if (ids.length === 0) {
      return null
    }
    const dates = this.selectedRows().map((row) => row.date)
    const loaded = this.selectionLoaded()
    try {
      const result = await change(ids)
      if (loaded) {
        this.invalidate(...dates)
      } else {
        this.months.invalidateAll()
      }
      this.stopSelecting()
      this.toasts.show({
        messageKey: toast.messageKey,
        params: { updated: result.updated, skipped: result.skipped },
        status: result.updated > 0 ? 'good' : 'warning',
      })
      return result
    } catch (error) {
      const failure = toApiError(error)
      if (failure.kind === 'validation' && 'ids' in failure.fields) {
        await this.refreshSelection()
      } else {
        this.fail(error)
      }
      return null
    }
  }

  /** Drops the picks that are gone (or no longer match) and says so. */
  private async refreshSelection(): Promise<void> {
    try {
      const fresh = await this.api.ids(toIdsQuery(this.filters()))
      const all = this.allPicked()
      // A partial answer (over 500 matches) cannot tell which hand picks are gone:
      // the list reload drops them from the loaded rows instead.
      if (all || fresh.total <= fresh.ids.length) {
        const still = new Set(fresh.ids)
        this.picked.update((ids) => new Set([...ids].filter((id) => still.has(id))))
      }
      if (all) {
        this.allPicked.set({ total: fresh.total, capped: fresh.total > fresh.ids.length })
      }
      this.selectable.set(fresh)
      this.list.reload()
      /** t(transactions.toast.selectionRefreshed) */
      this.toasts.show({ messageKey: 'transactions.toast.selectionRefreshed', status: 'warning' })
    } catch (error) {
      this.fail(error)
    }
  }

  private recreateInput(row: Transaction, date: string): TransactionCreateInput {
    const kind = row.kind === 'income' ? 'income' : 'expense'
    const direction = row.amountCents < 0 ? -1 : 1
    return {
      clientId: crypto.randomUUID(),
      accountId: row.accountId,
      kind,
      date,
      amountCents: Math.abs(row.amountCents),
      ...(row.isSplit && row.splits.length >= 2
        ? {
            splits: row.splits.map((line) => ({
              categoryId: line.categoryId,
              amountCents: line.amountCents * direction,
              memo: line.memo,
            })),
          }
        : { categoryId: row.categoryId }),
      payee: row.payee,
      description: row.description,
      paidByUserId: row.paidByUserId,
      status: row.status,
      isPrivate: row.isPrivate,
      tags: [...row.tags],
    }
  }

  private recreateTransfer(details: TransferDetails) {
    if (details.toAccountId === null) {
      return Promise.reject(new Error('A transfer needs both accounts'))
    }
    return this.transfersApi.create({
      clientId: crypto.randomUUID(),
      fromAccountId: details.fromAccountId,
      toAccountId: details.toAccountId,
      date: details.date,
      amountCents: details.amountCents,
      memo: details.memo,
      tags: [...details.tags],
    })
  }

  private fail(error: unknown): void {
    const failure = toApiError(error)
    if (failure.kind === 'unauthorized') {
      return
    }
    if (failure.kind === 'forbidden' && failure.code === 'E_TRANSACTION_PRIVATE') {
      /** t(transactions.toast.private) */
      this.toasts.show({ messageKey: 'transactions.toast.private', status: 'critical' })
      return
    }
    if (failure.kind === 'http' && failure.code === 'E_PAYSLIP_LINE') {
      /** t(transactions.toast.payslipLine) */
      this.toasts.show({ messageKey: 'transactions.toast.payslipLine', status: 'critical' })
      return
    }
    const message = failureMessage(failure)
    this.toasts.show({ messageKey: message.key, params: message.params, status: 'critical' })
  }
}

/** The row as it will look once the PATCH lands (amounts typed positive, signed by kind). */
export function previewPatch(row: Transaction, patch: TransactionPatch): Transaction {
  const { amountCents, kind, ...rest } = patch
  const nextKind = kind ?? row.kind
  const magnitude = amountCents ?? Math.abs(row.amountCents)
  return {
    ...row,
    ...rest,
    kind: nextKind,
    amountCents: nextKind === 'expense' ? -magnitude : magnitude,
  } as Transaction
}
