import { Component, computed, inject, input } from '@angular/core'
import { TranslocoPipe } from '@jsverse/transloco'
import type { ItemSpend } from '../../../core/ledger/reports.api'
import { formatMoney } from '../../../domain/money'
import { APP_LOCALE } from '../../../shared/ui/app-locale.token'
import { CardComponent } from '../../../shared/ui/card/card.component'

/**
 * The card above a searched list when the search matches receipt lines
 * (`reports.items` for the same text and month): "Snacks in December:
 * $40.00 across 3 lines in 2 purchases." Only the lines count, not the
 * whole purchases they sit in. Uses the transactions scope of its page.
 */
@Component({
  selector: 'app-item-spend-card',
  imports: [CardComponent, TranslocoPipe],
  template: `
    <app-card data-testid="transactions.items" [eyebrow]="'transactions.items.eyebrow' | transloco">
      <p class="text-body text-ink-1" data-testid="transactions.items.summary">
        {{ 'transactions.items.summary' | transloco: params() }}
      </p>
    </app-card>
  `,
  host: { class: 'block' },
})
export class ItemSpendCardComponent {
  private readonly locale = inject(APP_LOCALE)

  readonly items = input.required<ItemSpend>()
  /** The search as the person typed it. */
  readonly query = input.required<string>()
  /** The month on screen, in words ("December"). */
  readonly monthName = input.required<string>()

  protected readonly params = computed(() => {
    const items = this.items()
    return {
      query: this.query(),
      month: this.monthName(),
      amount: formatMoney(items.totalCents, this.locale()),
      lines: items.lineCount,
      purchases: items.transactionCount,
    }
  })
}
