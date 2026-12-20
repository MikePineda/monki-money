import {
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core'
import { TranslocoPipe, TranslocoService, translateSignal } from '@jsverse/transloco'
import type { Transaction } from '../../../core/api/api-types'
import { TagsStore } from '../../../core/ledger/tags.store'
import { flattenCategories } from '../../../domain/category-tree'
import { formatWeekdayDate } from '../../../domain/dates'
import { formatMoney, formatTransactionAmount } from '../../../domain/money'
import type { ReceiptConfidence, ReceiptDraft } from '../../../domain/receipt-draft'
import { OTHER_LINE_ID } from '../../../domain/receipt-onto'
import { categoryIcon } from '../../../shared/icons/category-icons'
import { IconComponent } from '../../../shared/icons/icon.component'
import type { IconName } from '../../../shared/icons/icon-names'
import { BulkBarComponent } from '../../../shared/review/bulk-bar.component'
import { ReviewListComponent, type ReviewKey } from '../../../shared/review/review-list.component'
import { ReviewRowDirective } from '../../../shared/review/review-row.directive'
import { TransactionFormComponent } from '../../../shared/transaction-form/transaction-form.component'
import { AmountDisplayComponent } from '../../../shared/ui/amount-display/amount-display.component'
import { APP_LOCALE } from '../../../shared/ui/app-locale.token'
import { BannerComponent } from '../../../shared/ui/banner/banner.component'
import { BottomSheetService } from '../../../shared/ui/bottom-sheet/bottom-sheet.service'
import { ButtonComponent } from '../../../shared/ui/button/button.component'
import { CheckboxComponent } from '../../../shared/ui/checkbox/checkbox.component'
import { openConfirmSheet } from '../../../shared/ui/confirm-sheet/confirm-sheet.component'
import { IconButtonComponent } from '../../../shared/ui/icon-button/icon-button.component'
import {
  openSelectSheet,
  type SelectOption,
} from '../../../shared/ui/select-sheet/select-sheet.component'
import { SkeletonComponent } from '../../../shared/ui/skeleton/skeleton.component'
import { ReceiptLineItemComponent, type ReceiptLineView } from './receipt-line-item.component'
import type { MatchLookup } from '../scan.store'
import { ReceiptReviewStore } from './receipt-review.store'

/**
 * Scoped keys read from TypeScript (relative to the page's `scan` scope):
 * t(scan.review.who.you, scan.review.who.joint)
 * t(scan.review.confidence.high, scan.review.confidence.medium, scan.review.confidence.low)
 * t(scan.review.issue.tooFewLines, scan.review.issue.missingCategory, scan.review.issue.zeroLine)
 * t(scan.review.issue.overTotal, scan.review.issue.tooManyLines)
 * t(scan.review.check, scan.review.lineCategory, scan.review.uncategorized)
 * t(scan.review.discardSheet.title, scan.review.discardSheet.body)
 * t(scan.review.discardSheet.confirm, scan.review.discardSheet.keep)
 * t(scan.review.photo.show, scan.review.photo.hide)
 * t(scan.onto.other, scan.onto.noPayee, scan.onto.noLines)
 * t(scan.lookup.notFound, scan.lookup.notFoundNoDate, scan.lookup.failed)
 * t(scan.lookup.alreadySplit)
 */
const PEOPLE_KEYS = ['review.who.you', 'review.who.joint']

const CONFIDENCE_ICON: Record<ReceiptConfidence, IconName> = {
  high: 'circle-check',
  medium: 'triangle-alert',
  low: 'triangle-alert',
}
const CONFIDENCE_CLASS: Record<ReceiptConfidence, string> = {
  high: 'text-status-good',
  medium: 'text-status-warning',
  low: 'text-status-warning',
}

/**
 * Reviewing a scanned receipt (the review half of `/scan`): a warning with
 * "Continue" or "Cancel" when the receipt is in another currency (saving
 * waits for it; nothing is converted), how sure the model was, "Show
 * photo" (the reduced photo, folded, to compare), the draft in the shared
 * transaction form (payee, date, amount, category, account, payer) and,
 * for a receipt with two or more
 * lines, "Split by lines": the printed lines in the shared ReviewList, each
 * with its category (tap to change it), merged, dropped or recategorised
 * from the bulk bar; the last line takes the difference to the total.
 * "Save" posts it as a receipt expense; the close button discards the
 * draft after a confirmation.
 *
 * With a `target` (a row already in the ledger) the review adds the
 * breakdown to it instead: the row's payee, date and amount on top (they
 * do not change, so no form), a warning with "Continue" or "Cancel" when
 * the receipt's total is not the row's amount, the lines always shown,
 * plus an "Other on this receipt" line for what they leave of the amount,
 * and "Add breakdown" applies it in one request.
 */
@Component({
  selector: 'app-receipt-review',
  providers: [ReceiptReviewStore],
  imports: [
    AmountDisplayComponent,
    BannerComponent,
    BulkBarComponent,
    ButtonComponent,
    CheckboxComponent,
    IconButtonComponent,
    IconComponent,
    ReceiptLineItemComponent,
    ReviewListComponent,
    ReviewRowDirective,
    SkeletonComponent,
    TransactionFormComponent,
    TranslocoPipe,
  ],
  template: `
    <header class="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-1 bg-surface-0 pr-4 pl-1">
      <button
        appIconButton
        type="button"
        icon="x"
        data-testid="scan.review.discard"
        [label]="'scan.review.discard' | transloco"
        (click)="discard()"
      ></button>
      <h1 class="truncate text-title text-ink-1">
        {{ (target() ? 'scan.onto.title' : 'scan.review.title') | transloco }}
      </h1>
    </header>

    <main class="flex flex-1 flex-col gap-6 pt-2 pb-40" data-testid="scan.review">
      @switch (store.loadState()) {
        @case ('loading') {
          <div class="flex flex-col gap-4 px-4" role="status">
            <span class="sr-only">{{ 'scan.review.loading' | transloco }}</span>
            <app-skeleton height="56px" />
            <app-skeleton width="50%" height="48px" />
            <app-skeleton height="136px" />
          </div>
        }
        @case ('error') {
          <app-banner
            class="mx-4"
            status="critical"
            data-testid="scan.review.loadError"
            [message]="'scan.review.loadError' | transloco"
            [actionLabel]="'errors.retry' | transloco"
            (action)="store.retry()"
          />
        }
        @default {
          @if (store.currencyPending()) {
            <section class="mx-4 flex flex-col gap-1" data-testid="scan.review.currency">
              <app-banner
                status="warning"
                [message]="
                  'scan.review.currency.message'
                    | transloco
                      : { currency: store.foreignCurrency(), home: store.householdCurrency() }
                "
              />
              <div class="flex justify-end gap-2">
                <button
                  appButton
                  type="button"
                  variant="ghost"
                  data-testid="scan.review.currency.cancel"
                  (click)="discarded.emit()"
                >
                  {{ 'scan.review.currency.cancel' | transloco }}
                </button>
                <button
                  appButton
                  type="button"
                  variant="secondary"
                  data-testid="scan.review.currency.continue"
                  (click)="store.continueInHouseholdCurrency()"
                >
                  {{ 'scan.review.currency.continue' | transloco }}
                </button>
              </div>
            </section>
          }

          @if (store.ontoCurrency(); as currencies) {
            <app-banner
              class="mx-4"
              status="warning"
              data-testid="scan.onto.currency"
              [message]="'scan.onto.currency' | transloco: currencies"
            />
          }

          @if (store.targetProblem(); as problem) {
            <app-banner
              class="mx-4"
              status="critical"
              data-testid="scan.onto.targetProblem"
              [message]="'scan.onto.problem.' + problem | transloco"
            />
          }

          @if (store.totalPending()) {
            <section class="mx-4 flex flex-col gap-1" data-testid="scan.onto.totalDiffers">
              <app-banner
                status="warning"
                [message]="
                  'scan.onto.totalDiffers'
                    | transloco: { receipt: receiptTotalText(), amount: targetAmountText() }
                "
              />
              <div class="flex justify-end gap-2">
                <button
                  appButton
                  type="button"
                  variant="ghost"
                  data-testid="scan.onto.totalDiffers.cancel"
                  (click)="discarded.emit()"
                >
                  {{ 'scan.onto.cancel' | transloco }}
                </button>
                <button
                  appButton
                  type="button"
                  variant="secondary"
                  data-testid="scan.onto.totalDiffers.continue"
                  (click)="store.continueWithOtherTotal()"
                >
                  {{ 'scan.onto.continue' | transloco }}
                </button>
              </div>
            </section>
          }

          @if (lookupNotice(); as notice) {
            <app-banner
              class="mx-4"
              data-testid="scan.review.lookup"
              [attr.data-state]="notice.state"
              [status]="notice.state === 'notFound' ? null : 'warning'"
              [icon]="'search'"
              [message]="notice.key | transloco: notice.params"
            />
          }

          <p
            class="mx-4 flex items-start gap-3 rounded-lg bg-surface-2 p-4 text-body text-ink-1"
            data-testid="scan.review.confidence"
            [attr.data-level]="store.confidence()"
          >
            <app-icon
              class="mt-0.5 shrink-0"
              [name]="confidenceIcon()"
              [class]="confidenceClass()"
            />
            <span>{{ 'scan.review.confidence.' + store.confidence() | transloco }}</span>
          </p>

          @if (photo(); as src) {
            <div class="flex flex-col gap-2 px-4">
              <button
                appButton
                type="button"
                variant="ghost"
                icon="image"
                class="-ml-3 self-start"
                aria-controls="scan-review-photo"
                data-testid="scan.review.photoToggle"
                [attr.aria-expanded]="photoShown()"
                (click)="photoShown.set(!photoShown())"
              >
                {{
                  (photoShown() ? 'scan.review.photo.hide' : 'scan.review.photo.show') | transloco
                }}
              </button>
              @if (photoShown()) {
                <img
                  id="scan-review-photo"
                  class="mx-auto max-h-[50dvh] w-auto max-w-full rounded-lg border border-line object-contain"
                  data-testid="scan.review.photo"
                  [src]="src"
                  [alt]="'scan.review.photo.alt' | transloco"
                />
              }
            </div>
          }

          @if (target(); as row) {
            <section class="mx-4 flex flex-col gap-2" data-testid="scan.onto.target">
              <div
                class="flex items-center justify-between gap-4 rounded-lg border border-line p-4"
              >
                <span class="flex min-w-0 flex-col">
                  <span
                    class="truncate text-body text-ink-1"
                    data-testid="scan.onto.target.payee"
                    >{{ targetPayee() }}</span
                  >
                  <span class="text-caption text-ink-3">{{ targetDate() }}</span>
                </span>
                <app-amount-display
                  data-testid="scan.onto.target.amount"
                  kind="expense"
                  [cents]="row.amountCents"
                />
              </div>
              <p class="text-caption text-ink-3">{{ 'scan.onto.keeps' | transloco }}</p>
            </section>
          } @else {
            <app-transaction-form
              [today]="store.today()"
              [accounts]="accountOptions()"
              [people]="peopleOptions()"
              [categories]="categoryOptions()"
              [tagSuggestions]="tags.names()"
              [serverErrors]="store.fieldErrors()"
              [splitCount]="store.splitByLines() ? store.lines().length : 0"
              [(draft)]="store.entry"
              (splitRequested)="showLines()"
            />
          }

          @if (store.canSplit() && !target()) {
            <app-checkbox
              class="px-4"
              data-testid="scan.review.split"
              [checked]="store.splitByLines()"
              (checkedChange)="store.toggleSplit($event)"
            >
              {{ 'scan.review.split' | transloco }}
              <span class="block text-caption text-ink-3">{{
                'scan.review.splitHint' | transloco
              }}</span>
            </app-checkbox>
          }

          @if (store.splitByLines() || target()) {
            <section #linesSection class="flex flex-col gap-2" data-testid="scan.review.lines">
              <h2 class="px-4 text-heading text-ink-1">{{ 'scan.review.lines' | transloco }}</h2>
              @for (issue of store.issues(); track issue) {
                <p
                  class="mx-4 flex items-start gap-1.5 text-label text-status-critical"
                  data-testid="scan.review.issue"
                  [attr.data-issue]="issue"
                >
                  <app-icon name="circle-alert" class="shrink-0" [size]="16" />
                  {{ issueKey(issue) | transloco }}
                </p>
              } @empty {
                @if (target() && store.otherCents() > 0) {
                  <p class="px-4 text-caption text-ink-2" data-testid="scan.onto.otherHint">
                    {{ 'scan.onto.otherHint' | transloco: { amount: otherText() } }}
                  </p>
                } @else if (!target() && store.differenceCents() !== 0) {
                  <p class="px-4 text-caption text-ink-2" data-testid="scan.review.difference">
                    {{ 'scan.review.difference' | transloco: { amount: differenceText() } }}
                  </p>
                }
              }
              <app-review-list
                data-testid="scan.review.list"
                [items]="lineViews()"
                [key]="keyOf"
                [label]="'scan.review.lines' | transloco"
                [checkLabel]="checkLabelOf()"
                [selectAllLabel]="'scan.review.selectAll' | transloco"
                [selected]="store.selection()"
                (selectedChange)="store.selection.set($event)"
              >
                <ng-template appReviewRow [appReviewRowOf]="lineViews()" let-row>
                  <app-receipt-line-item [line]="row" (opened)="chooseLineCategory(row.id)" />
                </ng-template>
              </app-review-list>
            </section>
          }
        }
      }
    </main>

    @if (store.selection().size > 0) {
      <app-bulk-bar
        data-testid="scan.review.bulk"
        [label]="'scan.review.bulk.label' | transloco"
        [clearLabel]="'scan.review.bulk.clear' | transloco"
        [countLabel]="'scan.review.selected' | transloco: { count: store.selection().size }"
        (cleared)="store.selection.set(emptySelection)"
      >
        <button
          bulkAside
          appButton
          variant="ghost"
          type="button"
          class="-mr-3"
          data-testid="scan.review.bulk.drop"
          (click)="store.dropSelected()"
        >
          {{ 'scan.review.bulk.drop' | transloco }}
        </button>
        <button
          appButton
          variant="secondary"
          type="button"
          data-testid="scan.review.bulk.category"
          (click)="categorizeSelected()"
        >
          {{ 'scan.review.bulk.category' | transloco }}
        </button>
        <button
          appButton
          type="button"
          icon="merge"
          data-testid="scan.review.bulk.merge"
          [disabled]="store.selection().size < 2"
          (click)="store.mergeSelected()"
        >
          {{ 'scan.review.bulk.merge' | transloco }}
        </button>
      </app-bulk-bar>
    } @else if (store.loadState() === 'ready') {
      <footer class="fixed inset-x-0 bottom-0 z-10 border-t border-line bg-surface-0">
        <div class="mx-auto max-w-app px-4 pt-3 pb-[max(16px,var(--safe-bottom))]">
          <button
            appButton
            type="button"
            size="block"
            data-testid="scan.review.save"
            [disabled]="!store.canSave()"
            [loading]="store.saving()"
            (click)="save()"
          >
            @if (target()) {
              {{ 'scan.onto.save' | transloco }}
            } @else {
              {{ 'scan.review.save' | transloco: { amount: saveAmount() } }}
            }
          </button>
        </div>
      </footer>
    }
  `,
  host: { class: 'flex flex-1 flex-col' },
})
export class ReceiptReviewComponent {
  protected readonly store = inject(ReceiptReviewStore)
  protected readonly tags = inject(TagsStore)
  private readonly sheets = inject(BottomSheetService)
  private readonly transloco = inject(TranslocoService)
  private readonly locale = inject(APP_LOCALE)

  readonly receipt = input.required<ReceiptDraft>()
  /** The row already in the ledger the receipt goes onto, or null for a new transaction. */
  readonly target = input<Transaction | null>(null)
  /** The reduced photo's local `blob:` URL (memory only), to compare with the fields. */
  readonly photo = input<string | null>(null)
  /**
   * How the scanner's match lookup ended: with no row to apply the
   * receipt to, the review says why nothing was offered (none matched up
   * to the bank data's latest date, the match has its breakdown already, or
   * the month could not be checked).
   */
  readonly lookup = input<MatchLookup>({ state: 'none' })
  /** The receipt is in the ledger. */
  readonly saved = output<void>()
  /** The person dropped the draft (back to the capture). */
  readonly discarded = output<void>()

  protected readonly emptySelection: ReadonlySet<ReviewKey> = new Set()
  /** "Show photo": folded by default so the fields open at the top. */
  protected readonly photoShown = signal(false)
  private readonly linesSection = viewChild<ElementRef<HTMLElement>>('linesSection')
  private readonly peopleLabels = translateSignal(PEOPLE_KEYS)

  /** The review's word on the match lookup (keys: see the scope note at the top). */
  protected readonly lookupNotice = computed(() => {
    const lookup = this.lookup()
    if (this.target() !== null) {
      return null
    }
    switch (lookup.state) {
      case 'failed':
        return { state: lookup.state, key: 'scan.lookup.failed', params: {} }
      case 'alreadySplit':
        return { state: lookup.state, key: 'scan.lookup.alreadySplit', params: {} }
      case 'notFound':
        return lookup.bankThrough === null
          ? { state: lookup.state, key: 'scan.lookup.notFoundNoDate', params: {} }
          : {
              state: lookup.state,
              key: 'scan.lookup.notFound',
              params: { date: formatWeekdayDate(lookup.bankThrough, this.locale()) },
            }
      default:
        return null
    }
  })

  protected readonly confidenceIcon = computed(() => CONFIDENCE_ICON[this.store.confidence()])
  protected readonly confidenceClass = computed(() => CONFIDENCE_CLASS[this.store.confidence()])

  protected readonly accountOptions = computed<SelectOption<number>[]>(() =>
    this.store.directory.activeAccounts().map((account) => ({
      value: account.id,
      label: account.name,
      meta: account.institution ?? undefined,
      icon: 'wallet',
    }))
  )

  /** You, the partner (when there is one) and joint, each with their own mark. */
  protected readonly peopleOptions = computed<SelectOption<number | null>[]>(() => {
    const directory = this.store.directory
    const [you = '', joint = ''] = this.peopleLabels()
    const youId = this.store.youId()
    const partner = directory.partner()
    const options: SelectOption<number | null>[] = []
    if (youId !== null) {
      options.push({ value: youId, label: you, person: directory.personOf(youId) })
    }
    if (partner) {
      options.push({
        value: partner.userId,
        label: partner.name,
        person: directory.personOf(partner.userId),
      })
    }
    options.push({ value: null, label: joint, person: 'joint' })
    return options
  })

  protected readonly categoryOptions = computed(() =>
    flattenCategories(this.store.directory.groups())
  )

  protected readonly lineViews = computed<ReceiptLineView[]>(() => {
    // The people labels resolve once the scope is in; the category words follow it.
    this.peopleLabels()
    const settled = this.store.settled()
    const onto = this.store.target() !== null
    const difference = onto ? 0 : this.store.differenceCents()
    const view = (
      id: number,
      description: string,
      amountCents: number,
      quantity: number | null,
      categoryId: number | null,
      adjusted: boolean
    ): ReceiptLineView => {
      const entry = this.store.directory.category(categoryId)
      return {
        id,
        description,
        amountCents,
        quantity,
        categoryName: entry?.category.name ?? this.t('scan.review.uncategorized'),
        categoryIcon: entry ? categoryIcon(entry.category) : 'circle-dashed',
        adjusted,
      }
    }
    const views = settled.map((line, index) =>
      view(
        line.id,
        line.description,
        line.amountCents,
        line.quantity,
        line.categoryId,
        index === settled.length - 1 && difference !== 0
      )
    )
    const other = this.store.otherCents()
    if (onto && other > 0) {
      views.push(
        view(
          OTHER_LINE_ID,
          this.t('scan.onto.other'),
          other,
          null,
          this.store.otherCategoryId(),
          false
        )
      )
    }
    return views
  })

  protected readonly keyOf = (line: ReceiptLineView): ReviewKey => line.id

  protected readonly checkLabelOf = computed(() => {
    this.peopleLabels()
    const locale = this.locale()
    return (line: ReceiptLineView) =>
      this.t('scan.review.check', {
        description: line.description,
        amount: formatTransactionAmount(line.amountCents, 'expense', locale),
      })
  })

  protected readonly differenceText = computed(() =>
    formatMoney(this.store.differenceCents(), this.locale())
  )

  /** Onto a row, "too few lines" can only mean none are left. */
  protected issueKey(issue: string): string {
    return this.target() && issue === 'tooFewLines'
      ? 'scan.onto.noLines'
      : `scan.review.issue.${issue}`
  }

  protected readonly otherText = computed(() => formatMoney(this.store.otherCents(), this.locale()))

  protected readonly targetPayee = computed(() => {
    // Worded once the scope is in.
    this.peopleLabels()
    const row = this.target()
    return row?.payee?.trim() || row?.rawDescription?.trim() || this.t('scan.onto.noPayee')
  })

  protected readonly targetDate = computed(() => {
    const row = this.target()
    return row ? formatWeekdayDate(row.date, this.locale(), { withYear: true }) : ''
  })

  protected readonly targetAmountText = computed(() =>
    formatMoney(Math.abs(this.target()?.amountCents ?? 0), this.locale())
  )

  protected readonly receiptTotalText = computed(() =>
    formatMoney(this.receipt().totalCents ?? 0, this.locale())
  )

  protected readonly saveAmount = computed(() =>
    formatTransactionAmount(this.store.signedCents(), this.store.entry().kind, this.locale())
  )

  constructor() {
    void this.tags.load()
    effect(() => {
      const receipt = this.receipt()
      const target = this.target()
      untracked(() => void this.store.start(receipt, target))
    })
  }

  protected async save(): Promise<void> {
    if (await this.store.save(this.t('scan.onto.other'))) {
      this.saved.emit()
    }
  }

  protected discard(): void {
    openConfirmSheet(this.sheets, {
      title: this.t('scan.review.discardSheet.title'),
      body: this.t('scan.review.discardSheet.body'),
      confirmLabel: this.t('scan.review.discardSheet.confirm'),
      cancelLabel: this.t('scan.review.discardSheet.keep'),
      destructive: true,
    }).subscribe((confirmed) => {
      if (confirmed) {
        this.discarded.emit()
      }
    })
  }

  /** The form's "Split · N" chip brings the lines into view. */
  protected showLines(): void {
    this.linesSection()?.nativeElement.scrollIntoView({ block: 'start' })
  }

  protected chooseLineCategory(id: number): void {
    const line = this.store.lines().find((item) => item.id === id)
    this.pickCategory(line?.categoryId ?? null, (categoryId) =>
      this.store.setLineCategory(id, categoryId)
    )
  }

  protected categorizeSelected(): void {
    this.pickCategory(null, (categoryId) => this.store.categorizeSelected(categoryId))
  }

  private pickCategory(selected: number | null, apply: (categoryId: number | null) => void): void {
    const options: SelectOption<number | null>[] = [
      { value: null, label: this.t('scan.review.uncategorized'), icon: 'circle-dashed' },
      ...this.store.directory.categoriesOf('expense').map(({ category, group }) => ({
        value: category.id,
        label: category.name,
        meta: group.name,
        icon: categoryIcon(category),
      })),
    ]
    openSelectSheet(this.sheets, {
      title: this.t('scan.review.lineCategory'),
      options,
      selected,
    }).subscribe((categoryId) => {
      if (categoryId !== undefined) {
        apply(categoryId)
      }
    })
  }

  private t(key: string, params?: Record<string, string | number>): string {
    return this.transloco.translate(key, params)
  }
}
