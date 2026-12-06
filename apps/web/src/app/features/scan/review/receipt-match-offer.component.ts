import { Component, computed, inject, input, output } from '@angular/core'
import { TranslocoPipe } from '@jsverse/transloco'
import type { Transaction } from '../../../core/api/api-types'
import { formatWeekdayDate } from '../../../domain/dates'
import { AmountDisplayComponent } from '../../../shared/ui/amount-display/amount-display.component'
import { APP_LOCALE } from '../../../shared/ui/app-locale.token'
import { ButtonComponent } from '../../../shared/ui/button/button.component'

/** A candidate row as the offer words it. */
interface CandidateView {
  row: Transaction
  /** The payee, else the bank's text, else null ("No payee"). */
  payee: string | null
  date: string
}

/**
 * After a scan, before anything is saved: the rows already in the ledger
 * this receipt probably belongs to (same total, a few days around its
 * date). One row is offered first ("This is already in your month: …"
 * with "Add the breakdown"); several are listed to pick from. "Save as
 * new" goes on with today's review. Nothing is created here.
 */
@Component({
  selector: 'app-receipt-match-offer',
  imports: [AmountDisplayComponent, ButtonComponent, TranslocoPipe],
  template: `
    <main class="flex flex-1 flex-col gap-4 px-4 pt-2 pb-8" data-testid="scan.match">
      <h2 class="text-heading text-ink-1">{{ 'scan.match.title' | transloco }}</h2>
      @if (single(); as only) {
        <p class="text-body text-ink-1" data-testid="scan.match.one">
          {{
            'scan.match.one'
              | transloco
                : { payee: only.payee ?? ('scan.match.noPayee' | transloco), date: only.date }
          }}
        </p>
        <div class="flex items-center justify-between gap-4 rounded-lg bg-surface-2 p-4">
          <span class="flex min-w-0 flex-col">
            <span class="truncate text-body text-ink-1">{{
              only.payee ?? ('scan.match.noPayee' | transloco)
            }}</span>
            <span class="text-caption text-ink-3">{{ only.date }}</span>
          </span>
          <app-amount-display kind="expense" [cents]="only.row.amountCents" />
        </div>
        <button
          appButton
          type="button"
          size="block"
          data-testid="scan.match.add"
          (click)="chosen.emit(only.row)"
        >
          {{ 'scan.match.add' | transloco }}
        </button>
      } @else {
        <p class="text-body text-ink-1" data-testid="scan.match.many">
          {{ 'scan.match.many' | transloco }}
        </p>
        <ul class="flex flex-col gap-2" data-testid="scan.match.list">
          @for (candidate of views(); track candidate.row.id) {
            <li>
              <button
                type="button"
                class="flex min-h-14 w-full items-center justify-between gap-4 rounded-lg border border-line bg-surface-0 p-4 text-left active:bg-surface-2"
                data-testid="scan.match.pick"
                [attr.data-id]="candidate.row.id"
                (click)="chosen.emit(candidate.row)"
              >
                <span class="flex min-w-0 flex-col">
                  <span class="truncate text-body text-ink-1">{{
                    candidate.payee ?? ('scan.match.noPayee' | transloco)
                  }}</span>
                  <span class="text-caption text-ink-3">{{ candidate.date }}</span>
                </span>
                <app-amount-display kind="expense" [cents]="candidate.row.amountCents" />
              </button>
            </li>
          }
        </ul>
      }
      <button
        appButton
        type="button"
        size="block"
        variant="secondary"
        data-testid="scan.match.new"
        (click)="dismissed.emit()"
      >
        {{ 'scan.match.saveAsNew' | transloco }}
      </button>
    </main>
  `,
  host: { class: 'flex flex-1 flex-col' },
})
export class ReceiptMatchOfferComponent {
  private readonly locale = inject(APP_LOCALE)

  readonly candidates = input.required<readonly Transaction[]>()
  /** "Add the breakdown" to this row. */
  readonly chosen = output<Transaction>()
  /** "Save as new". */
  readonly dismissed = output<void>()

  protected readonly views = computed<CandidateView[]>(() => {
    const locale = this.locale()
    return this.candidates().map((row) => ({
      row,
      payee: row.payee?.trim() || row.rawDescription?.trim() || null,
      date: formatWeekdayDate(row.date, locale),
    }))
  })

  protected readonly single = computed(() => {
    const views = this.views()
    return views.length === 1 ? (views[0] ?? null) : null
  })
}
