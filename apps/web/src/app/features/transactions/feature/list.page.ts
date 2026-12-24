import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core'
import { takeUntilDestroyed } from '@angular/core/rxjs-interop'
import { ActivatedRoute, Router, RouterLink, RouterOutlet } from '@angular/router'
import { TranslocoPipe, TranslocoService, translateSignal } from '@jsverse/transloco'
import { distinctUntilChanged, filter, map } from 'rxjs'
import type { Transaction } from '../../../core/api/api-types'
import { TagsStore } from '../../../core/ledger/tags.store'
import { BulkBarComponent } from '../../../shared/review/bulk-bar.component'
import { HOUSEHOLD_TIME_ZONE } from '../../../core/platform/time-zone.token'
import { formatWeekdayDate } from '../../../domain/dates'
import {
  addMonths,
  label as monthLabel,
  todayIn,
  yearOf,
  type YearMonth,
} from '../../../domain/month'
import type { CategoryFilter, PayerFilter } from '../../../domain/transaction-filters'
import { relativeDay, type ListItem } from '../../../domain/transaction-list'
import { categoryIcon } from '../../../shared/icons/category-icons'
import { APP_LOCALE } from '../../../shared/ui/app-locale.token'
import { BottomSheetService } from '../../../shared/ui/bottom-sheet/bottom-sheet.service'
import { ButtonComponent } from '../../../shared/ui/button/button.component'
import { EmptyStateComponent } from '../../../shared/ui/empty-state/empty-state.component'
import { IconButtonComponent } from '../../../shared/ui/icon-button/icon-button.component'
import type { Person } from '../../../shared/ui/person-dot/person-dot.component'
import {
  openSelectSheet,
  type SelectOption,
} from '../../../shared/ui/select-sheet/select-sheet.component'
import { SkeletonComponent } from '../../../shared/ui/skeleton/skeleton.component'
import { TextFieldComponent } from '../../../shared/ui/text-field/text-field.component'
import { TransactionsStore } from '../transactions.store'
import { provideTransactionsScope } from '../transactions.scope'
import { DayHeaderComponent } from '../ui/day-header.component'
import {
  FiltersBarComponent,
  type FilterChipView,
  type FilterId,
} from '../ui/filters-bar.component'
import { TransactionRowComponent, type RowSelection } from '../ui/transaction-row.component'
import { ItemSpendCardComponent } from '../ui/item-spend-card.component'
import { BulkTagsSheetComponent, type BulkTagChanges, type BulkTagsData } from './bulk-tags.sheet'
import { rowView, type RowContext, type TransactionRowView } from '../ui/transaction-row.view'
import { loadFailureIcon, loadFailureMascot } from '../../../core/api/load-failure'

/** Search waits this long after the last keystroke. */
const SEARCH_DEBOUNCE_MS = 300
/** Months offered by the month filter, counting back from this one. */
const MONTHS_BACK = 24

type RowAction = 'edit' | 'duplicate' | 'delete' | 'select'

/**
 * Keys read from TypeScript. translateSignal() takes them relative to this
 * page's scope:
 * t(transactions.row.private, transactions.row.uncategorized, transactions.row.split)
 * t(transactions.row.transfer, transactions.row.noPayee, transactions.people.you)
 * t(transactions.people.joint, transactions.filters.allAccounts, transactions.filters.everyone)
 * t(transactions.filters.category, transactions.filters.uncategorized)
 * t(transactions.filters.allCategories, transactions.filters.tag, transactions.filters.allTags)
 * t(transactions.filters.allMonths, transactions.row.matched)
 * Full keys translated on demand:
 * t(transactions.row.transferFrom, transactions.row.transferTo, transactions.day.today)
 * t(transactions.day.yesterday, transactions.filters.monthTitle, transactions.filters.accountTitle)
 * t(transactions.filters.personTitle, transactions.filters.categoryTitle, transactions.actions.title)
 * t(transactions.actions.edit, transactions.actions.duplicate, transactions.actions.delete)
 * t(transactions.filters.tagTitle, transactions.filters.tagCount, transactions.filters.noTags)
 * t(transactions.actions.select, transactions.select.count, transactions.select.categoryTitle)
 * t(transactions.select.firstOf)
 */
const WORD_KEYS = [
  'row.private',
  'row.uncategorized',
  'row.split',
  'row.transfer',
  'row.noPayee',
  'people.you',
  'people.joint',
  'filters.allAccounts',
  'filters.everyone',
  'filters.category',
  'filters.uncategorized',
  'filters.allCategories',
  'filters.tag',
  'filters.allTags',
  'filters.allMonths',
]
/** The label of a row found by a split line's memo, read by name (relative to the scope). */
const MATCHED_KEY = 'row.matched'
const KEYS = {
  transferFrom: 'transactions.row.transferFrom',
  transferTo: 'transactions.row.transferTo',
  today: 'transactions.day.today',
  yesterday: 'transactions.day.yesterday',
  monthTitle: 'transactions.filters.monthTitle',
  accountTitle: 'transactions.filters.accountTitle',
  personTitle: 'transactions.filters.personTitle',
  categoryTitle: 'transactions.filters.categoryTitle',
  actionsTitle: 'transactions.actions.title',
  edit: 'transactions.actions.edit',
  duplicate: 'transactions.actions.duplicate',
  delete: 'transactions.actions.delete',
  tagTitle: 'transactions.filters.tagTitle',
  tagCount: 'transactions.filters.tagCount',
  noTags: 'transactions.filters.noTags',
  select: 'transactions.actions.select',
  selectedCount: 'transactions.select.count',
  selectedFirst: 'transactions.select.firstOf',
  bulkCategoryTitle: 'transactions.select.categoryTitle',
}

/** The month sheet's extra option while a tag spans every month. */
const ALL_MONTHS = 'all'

interface DayView {
  date: string
  label: string
  subtotalCents: number
  showSubtotal: boolean
  rows: { view: TransactionRowView; row: Transaction }[]
}

function capitalize(text: string): string {
  return text.charAt(0).toLocaleUpperCase() + text.slice(1)
}

/**
 * Transactions (plan, screen 9; mock `transactions`): filter chips (month ·
 * account · person · category · tag) and search, then a dense list of 56px rows
 * grouped by day with a subtotal, "load more" at the end. Tap opens the
 * sheet (`/transactions/:id`, the child route), long-press offers edit,
 * duplicate and delete (with "Undo"). Honest empty states: nothing this
 * month, or nothing that matches the filters. A tag filter (the chip, or
 * `?tag=` from the tags screen) spans every month until one is picked.
 * "Select" (the header, or a row's long-press) turns taps into picks and
 * shows the bulk bar: a category or tags for every picked row at once
 * (the partner's private rows cannot be picked). "Select all" in the bar
 * picks every match, loaded or not (the first 500 when more match).
 * A search that matches receipt lines shows their memos under each row and
 * a card above the list with what those lines add up to in the month.
 */
@Component({
  selector: 'app-transactions-page',
  imports: [
    BulkBarComponent,
    ButtonComponent,
    DayHeaderComponent,
    EmptyStateComponent,
    FiltersBarComponent,
    IconButtonComponent,
    ItemSpendCardComponent,
    RouterLink,
    RouterOutlet,
    SkeletonComponent,
    TextFieldComponent,
    TransactionRowComponent,
    TranslocoPipe,
  ],
  providers: [TransactionsStore, provideTransactionsScope()],
  template: `
    <div
      #top
      class="sticky top-[var(--safe-top)] z-10 border-b border-line bg-surface-0"
      data-testid="transactions.header"
    >
      <header class="flex h-14 items-center justify-between gap-2 pr-1 pl-4">
        <h1 class="min-w-0 flex-1 truncate text-title text-ink-1">
          {{ 'transactions.title' | transloco }}
        </h1>
        @if (!store.selecting()) {
          <button
            appIconButton
            type="button"
            icon="circle-check"
            data-testid="transactions.select.start"
            [label]="'transactions.select.start' | transloco"
            [disabled]="store.rows().length === 0"
            (click)="startSelecting()"
          ></button>
        }
        <button
          appIconButton
          type="button"
          data-testid="transactions.search.toggle"
          [icon]="searchOpen() ? 'x' : 'search'"
          [label]="
            (searchOpen() ? 'transactions.search.close' : 'transactions.search.open') | transloco
          "
          [attr.aria-expanded]="searchOpen()"
          (click)="toggleSearch()"
        ></button>
      </header>
      @if (searchOpen()) {
        <app-text-field
          class="px-4 pb-2"
          type="search"
          autocomplete="off"
          data-testid="transactions.search"
          [label]="'transactions.search.label' | transloco"
          [(value)]="searchText"
        />
      }
      <app-filters-bar
        [label]="'transactions.filters.label' | transloco"
        [chips]="chips()"
        [clearLabel]="store.hasNarrowingFilters() ? ('transactions.filters.clear' | transloco) : ''"
        (opened)="openFilter($event)"
        (cleared)="clearFilters()"
      />
    </div>

    @if (store.firstLoad()) {
      <div class="flex flex-col gap-2 px-4 pt-4" aria-hidden="true">
        <app-skeleton height="16px" width="40%" />
        @for (item of [1, 2, 3, 4, 5]; track item) {
          <app-skeleton height="56px" />
        }
      </div>
    } @else if (store.failed() && store.rows().length === 0) {
      <app-empty-state
        [icon]="failureIcon(store.failure())"
        [mascot]="failureMascot(store.failure())"
        data-testid="transactions.error"
        [title]="'transactions.error.title' | transloco"
        [body]="
          store.failure() === 'offline'
            ? ('transactions.error.body' | transloco)
            : ('errors.server' | transloco)
        "
      >
        <button
          appButton
          type="button"
          variant="secondary"
          icon="refresh-cw"
          (click)="store.retry()"
        >
          {{ 'transactions.error.retry' | transloco }}
        </button>
      </app-empty-state>
    } @else if (days().length === 0) {
      @if (store.hasNarrowingFilters()) {
        <app-empty-state
          icon="search"
          data-testid="transactions.filtered"
          [title]="'transactions.filtered.title' | transloco"
          [body]="'transactions.filtered.body' | transloco"
        >
          <button appButton type="button" variant="secondary" (click)="clearFilters()">
            {{ 'transactions.filtered.action' | transloco }}
          </button>
        </app-empty-state>
      } @else {
        <app-empty-state
          icon="receipt"
          mascot="searching"
          data-testid="transactions.empty"
          [title]="'transactions.empty.title' | transloco: { month: monthName() }"
          [body]="'transactions.empty.body' | transloco"
        >
          <a appButton variant="secondary" icon="plus" routerLink="/add">
            {{ 'transactions.empty.action' | transloco }}
          </a>
        </app-empty-state>
      }
    } @else {
      <div
        class="transition-opacity"
        data-testid="transactions.list"
        [class]="store.selecting() ? 'pb-40' : 'pb-6'"
        [class.opacity-60]="store.refreshing()"
        [attr.aria-busy]="store.refreshing() || null"
      >
        @if (store.itemSpend(); as items) {
          <app-item-spend-card
            class="px-4 pt-4 pb-2"
            [items]="items"
            [query]="itemQuery()"
            [monthName]="monthName()"
          />
        }
        @for (day of days(); track day.date) {
          <section [attr.aria-label]="day.label" data-testid="transactions.day">
            <app-day-header
              [label]="day.label"
              [subtotalCents]="day.subtotalCents"
              [showSubtotal]="day.showSubtotal"
            />
            <div role="list">
              @for (item of day.rows; track item.view.key) {
                <app-transaction-row
                  [view]="item.view"
                  [selection]="selectionOf(item.row)"
                  (opened)="tap(item.row)"
                  (held)="hold(item.row)"
                />
              }
            </div>
          </section>
        }
        @if (store.hasMore()) {
          <div class="flex justify-center px-4 pt-4">
            <button
              appButton
              type="button"
              variant="secondary"
              data-testid="transactions.loadMore"
              [loading]="store.loadingMore()"
              (click)="store.loadMore()"
            >
              {{ 'transactions.list.loadMore' | transloco }}
            </button>
          </div>
        }
      </div>
    }

    @if (store.selecting()) {
      <app-bulk-bar
        class="z-30!"
        data-testid="transactions.bulk"
        [countLabel]="selectedLabel()"
        [clearLabel]="'transactions.select.clear' | transloco"
        [label]="'transactions.select.label' | transloco"
        (cleared)="store.stopSelecting()"
      >
        @if (store.selectAllOffer(); as total) {
          <button
            bulkAside
            appButton
            variant="ghost"
            type="button"
            class="-mr-3"
            data-testid="transactions.bulk.all"
            [disabled]="bulkBusy()"
            (click)="store.selectAll()"
          >
            {{ 'transactions.select.all' | transloco: { count: total } }}
          </button>
        }
        <button
          appButton
          type="button"
          variant="secondary"
          icon="circle-dashed"
          data-testid="transactions.bulk.category"
          [disabled]="store.selectedCount() === 0 || bulkBusy()"
          (click)="bulkCategory()"
        >
          {{ 'transactions.select.category' | transloco }}
        </button>
        <button
          appButton
          type="button"
          icon="tag"
          data-testid="transactions.bulk.tag"
          [disabled]="store.selectedCount() === 0"
          [loading]="bulkBusy()"
          (click)="bulkTag()"
        >
          {{ 'transactions.select.tag' | transloco }}
        </button>
      </app-bulk-bar>
    }

    <router-outlet />
  `,
  host: { 'class': 'block', '[style.--day-header-top]': 'stickyTop()' },
})
export default class TransactionsPage {
  protected readonly store = inject(TransactionsStore)
  protected readonly failureIcon = loadFailureIcon
  protected readonly failureMascot = loadFailureMascot
  private readonly tags = inject(TagsStore)
  private readonly router = inject(Router)
  private readonly route = inject(ActivatedRoute)
  private readonly sheets = inject(BottomSheetService)
  private readonly transloco = inject(TranslocoService)
  private readonly locale = inject(APP_LOCALE)
  private readonly timeZone = inject(HOUSEHOLD_TIME_ZONE)
  private readonly destroyRef = inject(DestroyRef)
  private readonly injector = inject(Injector)

  private readonly top = viewChild.required<ElementRef<HTMLElement>>('top')

  protected readonly searchOpen = signal(false)
  protected readonly searchText = signal('')
  /** Day headers stick right under the (sticky) top bar, whatever its height. */
  protected readonly stickyTop = signal('0px')

  /** "3 selected", or "First 500 of 734 selected" when more match than one change takes. */
  protected readonly selectedLabel = computed(() => {
    const cap = this.store.selectionCap()
    return cap
      ? this.t(KEYS.selectedFirst, { count: cap.count, total: cap.total })
      : this.t(KEYS.selectedCount, { count: this.store.selectedCount() })
  })
  protected readonly bulkBusy = signal(false)

  private readonly words = translateSignal(WORD_KEYS)
  private readonly matchedLabel = translateSignal(MATCHED_KEY)

  private readonly accounts = computed(() =>
    this.store.accounts.hasValue() ? this.store.accounts.value() : []
  )

  private readonly rowContext = computed<RowContext>(() => {
    const words = this.words()
    const [privateLabel = '', uncategorized = '', split = '', transfer = '', noPayee = ''] = words
    const accounts = new Map(this.accounts().map((account) => [account.id, account.name]))
    const categories = this.store.categories.byId()
    return {
      labels: {
        private: privateLabel,
        uncategorized,
        split,
        transfer,
        noPayee,
        matched: this.matchedLabel(),
        transferFrom: (account) => this.t(KEYS.transferFrom, { account }),
        transferTo: (account) => this.t(KEYS.transferTo, { account }),
      },
      accountName: (id) => accounts.get(id) ?? '',
      category: (id) => categories.get(id),
      person: (userId) => this.store.members.personOf(userId),
      personLabel: (userId) => this.personName(userId),
    }
  })

  protected readonly days = computed<DayView[]>(() => {
    const context = this.rowContext()
    const locale = this.locale()
    const today = todayIn(this.timeZone())
    const thisYear = yearOf(this.store.currentMonth())
    return this.store.days().map((day) => {
      const date = formatWeekdayDate(day.date, locale, {
        withYear: Number(day.date.slice(0, 4)) !== thisYear,
      })
      const relative = relativeDay(day.date, today)
      return {
        date: day.date,
        label: relative ? this.t(KEYS[relative], { date }) : capitalize(date),
        subtotalCents: day.subtotalCents,
        showSubtotal: day.items.some((item) => item.type === 'entry'),
        rows: day.items.map((item) => ({ view: rowView(item, context), row: rowOf(item) })),
      }
    })
  })

  protected readonly monthName = computed(() => {
    const month = this.store.filters().month
    return month === null ? '' : this.monthText(month, false)
  })

  /** The search as typed, as the item card names it ("Chips in December: …"). */
  protected readonly itemQuery = computed(() => capitalize(this.store.filters().q.trim()))

  protected readonly chips = computed<FilterChipView[]>(() => {
    const words = this.words()
    const filters = this.store.filters()
    const account = this.accounts().find((item) => item.id === filters.accountId)
    const category =
      filters.category?.type === 'category'
        ? this.store.categories.byId().get(filters.category.id)?.name
        : filters.category?.type === 'uncategorized'
          ? words[10]
          : undefined
    const everyMonth = filters.month === null
    return [
      {
        id: 'month',
        label: everyMonth ? (words[14] ?? '') : capitalize(this.monthName()),
        active: !everyMonth,
      },
      { id: 'account', label: account?.name ?? words[7] ?? '', active: filters.accountId !== null },
      {
        id: 'person',
        label:
          filters.paidBy === null
            ? (words[8] ?? '')
            : filters.paidBy === 'joint'
              ? (words[6] ?? '')
              : this.personName(filters.paidBy),
        active: filters.paidBy !== null,
      },
      { id: 'category', label: category ?? words[9] ?? '', active: filters.category !== null },
      { id: 'tag', label: filters.tag ?? words[12] ?? '', active: filters.tag !== null },
    ]
  })

  constructor() {
    void this.tags.load()
    // `?tag=` (from the tags screen) opens the list filtered by that tag.
    this.route.queryParamMap
      .pipe(
        map((params) => params.get('tag')),
        filter((tag): tag is string => !!tag),
        distinctUntilChanged(),
        takeUntilDestroyed()
      )
      .subscribe((tag) => this.store.setTag(tag))

    // Debounced search: the list reloads once typing pauses.
    effect((onCleanup) => {
      const text = this.searchText()
      const timer = setTimeout(
        () => untracked(() => this.store.setSearch(text)),
        SEARCH_DEBOUNCE_MS
      )
      onCleanup(() => clearTimeout(timer))
    })

    afterNextRender(() => {
      const element = this.top().nativeElement
      const measure = () => this.stickyTop.set(`calc(var(--safe-top) + ${element.offsetHeight}px)`)
      measure()
      if (typeof ResizeObserver === 'undefined') {
        return
      }
      const observer = new ResizeObserver(measure)
      observer.observe(element)
      this.destroyRef.onDestroy(() => observer.disconnect())
    })
  }

  protected toggleSearch(): void {
    if (this.searchOpen()) {
      this.searchText.set('')
      this.store.setSearch('')
    }
    this.searchOpen.update((open) => !open)
  }

  protected clearFilters(): void {
    this.searchText.set('')
    this.searchOpen.set(false)
    this.store.clearFilters()
  }

  protected open(id: number): void {
    void this.router.navigate([id], { relativeTo: this.route })
  }

  protected openFilter(id: FilterId): void {
    switch (id) {
      case 'month':
        return this.chooseMonth()
      case 'account':
        return this.chooseAccount()
      case 'person':
        return this.choosePerson()
      case 'category':
        return this.chooseCategory()
      case 'tag':
        return void this.chooseTag()
    }
  }

  protected selectionOf(row: Transaction): RowSelection {
    if (!this.store.selecting()) {
      return 'none'
    }
    if (row.isMasked) {
      return 'unavailable'
    }
    return this.store.isPicked(row.id) ? 'selected' : 'unselected'
  }

  /** A tap opens the row, or picks it while selecting. */
  protected tap(row: Transaction): void {
    if (this.store.selecting()) {
      this.store.toggle(row)
    } else {
      this.open(row.id)
    }
  }

  protected hold(row: Transaction): void {
    if (this.store.selecting()) {
      this.store.toggle(row)
    } else {
      this.actions(row)
    }
  }

  protected startSelecting(row?: Transaction): void {
    this.store.startSelecting(row)
  }

  /** One category (or none) for every picked row; transfers and splits keep theirs. */
  protected bulkCategory(): void {
    const count = this.store.selectedCount()
    if (count === 0) {
      return
    }
    const options: SelectOption<number | null>[] = [
      { value: null, label: this.words()[10] ?? '', icon: 'circle-dashed' },
      ...this.store.categories.options().map((option) => ({
        value: option.id as number | null,
        label: option.name,
        meta: option.groupName,
        icon: categoryIcon(option),
      })),
    ]
    openSelectSheet(this.sheets, {
      title: this.t(KEYS.bulkCategoryTitle, { count }),
      options,
    }).subscribe((categoryId) => {
      if (categoryId !== undefined) {
        void this.runBulk(() => this.store.bulkCategorize(categoryId))
      }
    })
  }

  /**
   * Tags to add to, or take off, every picked row. When some picks are not
   * loaded their tags are unknown, so every household tag is offered to
   * take off instead of only the ones on screen.
   */
  protected async bulkTag(): Promise<void> {
    const count = this.store.selectedCount()
    if (count === 0) {
      return
    }
    await this.tags.load()
    const known = this.tags.names()
    const partial = !this.store.selectionLoaded()
    const onScreen = this.store.selectedRows().flatMap((row) => row.tags)
    const current = [...new Set(partial ? [...onScreen, ...known] : onScreen)]
    this.sheets
      .open<BulkTagChanges, BulkTagsData>(BulkTagsSheetComponent, {
        data: { count, current, known, partial },
        injector: this.injector,
      })
      .closed.subscribe((changes) => {
        if (changes) {
          void this.runBulk(() => this.store.bulkTags(changes))
        }
      })
  }

  /** The store ends the selection once the change is saved. */
  private async runBulk(change: () => Promise<unknown>): Promise<void> {
    this.bulkBusy.set(true)
    try {
      await change()
    } finally {
      this.bulkBusy.set(false)
    }
  }

  protected actions(row: Transaction): void {
    if (row.isMasked) {
      this.open(row.id)
      return
    }
    const options: SelectOption<RowAction>[] = [
      { value: 'edit', label: this.t(KEYS.edit), icon: 'pencil' },
      { value: 'duplicate', label: this.t(KEYS.duplicate), icon: 'copy' },
      // A payslip's rows go with the payslip, never one by one.
      ...(row.payslipId === null
        ? [{ value: 'delete' as const, label: this.t(KEYS.delete), icon: 'trash-2' as const }]
        : []),
      { value: 'select', label: this.t(KEYS.select), icon: 'circle-check' },
    ]
    openSelectSheet(this.sheets, {
      title: this.t(KEYS.actionsTitle),
      options,
    }).subscribe((action) => {
      if (action === 'edit') {
        this.open(row.id)
      } else if (action === 'duplicate') {
        void this.store.duplicate(row)
      } else if (action === 'delete') {
        void this.store.remove(row)
      } else if (action === 'select') {
        this.startSelecting(row)
      }
    })
  }

  private chooseMonth(): void {
    const current = this.store.currentMonth()
    const filters = this.store.filters()
    const options: SelectOption<YearMonth | typeof ALL_MONTHS>[] = Array.from(
      { length: MONTHS_BACK },
      (_, index) => {
        const month = addMonths(current, -index)
        return { value: month, label: capitalize(this.monthText(month, true)) }
      }
    )
    if (filters.tag !== null) {
      options.unshift({ value: ALL_MONTHS, label: this.words()[14] ?? '', icon: 'calendar' })
    }
    openSelectSheet<YearMonth | typeof ALL_MONTHS>(this.sheets, {
      title: this.t(KEYS.monthTitle),
      options,
      selected: filters.month ?? ALL_MONTHS,
    }).subscribe((month) => {
      if (month === ALL_MONTHS) {
        this.store.showAllMonths()
      } else if (month) {
        this.store.setMonth(month)
      }
    })
  }

  /** The household's tags, most recently used first (read again if the ledger changed). */
  private async chooseTag(): Promise<void> {
    await this.tags.load()
    const words = this.words()
    const known = this.tags.tags()
    const options: SelectOption<string | null>[] = [
      {
        value: null,
        label: words[13] ?? '',
        icon: 'tag',
        ...(known.length === 0 ? { meta: this.t(KEYS.noTags) } : {}),
      },
      ...known.map((tag) => ({
        value: tag.tag as string | null,
        label: tag.tag,
        meta: this.t(KEYS.tagCount, { count: tag.count }),
      })),
    ]
    openSelectSheet(this.sheets, {
      title: this.t(KEYS.tagTitle),
      options,
      selected: this.store.filters().tag,
    }).subscribe((tag) => {
      if (tag !== undefined) {
        this.store.setTag(tag)
      }
    })
  }

  private chooseAccount(): void {
    const words = this.words()
    const options: SelectOption<number | null>[] = [
      { value: null, label: words[7] ?? '', icon: 'wallet' },
      ...this.accounts().map((account) => ({ value: account.id, label: account.name })),
    ]
    openSelectSheet(this.sheets, {
      title: this.t(KEYS.accountTitle),
      options,
      selected: this.store.filters().accountId,
    }).subscribe((accountId) => {
      if (accountId !== undefined) {
        this.store.setAccount(accountId)
      }
    })
  }

  /** Everyone, you, the partner, or what "both of us" paid. */
  private choosePerson(): void {
    const words = this.words()
    const options: SelectOption<PayerFilter | null>[] = [
      { value: null, label: words[8] ?? '', icon: 'users' },
      ...this.store.members.people().map((person) => ({
        value: person.userId as PayerFilter | null,
        label: person.isYou ? (words[5] ?? '') : person.name,
        person: person.person as Person,
      })),
      { value: 'joint', label: words[6] ?? '', person: 'joint' },
    ]
    openSelectSheet(this.sheets, {
      title: this.t(KEYS.personTitle),
      options,
      selected: this.store.filters().paidBy,
    }).subscribe((paidBy) => {
      if (paidBy !== undefined) {
        this.store.setPaidBy(paidBy)
      }
    })
  }

  private chooseCategory(): void {
    const words = this.words()
    const options: SelectOption<string>[] = [
      { value: 'all', label: words[11] ?? '', icon: 'tag' },
      { value: 'uncategorized', label: words[10] ?? '', icon: 'circle-dashed' },
      ...this.store.categories.options().map((option) => ({
        value: `c${option.id}`,
        label: option.name,
        meta: option.groupName,
        icon: categoryIcon(option),
      })),
    ]
    const filter = this.store.filters().category
    const selected =
      filter === null ? 'all' : filter.type === 'uncategorized' ? 'uncategorized' : `c${filter.id}`
    openSelectSheet(this.sheets, {
      title: this.t(KEYS.categoryTitle),
      options,
      selected,
    }).subscribe((value) => {
      if (value === undefined) {
        return
      }
      const next: CategoryFilter | null =
        value === 'all'
          ? null
          : value === 'uncategorized'
            ? { type: 'uncategorized' }
            : { type: 'category', id: Number(value.slice(1)) }
      this.store.setCategory(next)
    })
  }

  private personName(userId: number | null): string {
    const words = this.words()
    const person = this.store.members.find(userId)
    if (!person) {
      return words[6] ?? ''
    }
    return person.isYou ? (words[5] ?? '') : person.name
  }

  private monthText(month: YearMonth, alwaysYear: boolean): string {
    const withYear = alwaysYear || yearOf(month) !== yearOf(this.store.currentMonth())
    return monthLabel(month, this.locale(), { long: true, withYear })
  }

  private t(key: string, params?: Record<string, string | number>): string {
    return this.transloco.translate(key, params)
  }
}

function rowOf(item: ListItem<Transaction>): Transaction {
  return item.type === 'entry' ? item.row : ((item.outgoing ?? item.incoming) as Transaction)
}
