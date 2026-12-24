import { Component, computed, inject, input, resource } from '@angular/core'
import { Router } from '@angular/router'
import { TranslocoPipe } from '@jsverse/transloco'
import { ReportsApi } from '../../../core/ledger/reports.api'
import { ListRowComponent } from '../../../shared/ui/list-row/list-row.component'

/** How many merchants the Month view lists. */
const SHOWN = 5

/**
 * "Top merchants" on the Month view: the month's five biggest merchants by
 * spend (`reports.merchants`), each a row that opens its merchant screen
 * (`/merchants/:key`). Hidden while it loads, on a failure and when the
 * month has none: the rest of the view already says how the month went.
 * Uses the month scope its page provides.
 */
@Component({
  selector: 'app-top-merchants',
  imports: [ListRowComponent, TranslocoPipe],
  template: `
    @if (rows().length > 0) {
      <section data-testid="month.merchants" class="flex flex-col">
        <h2 class="text-heading text-ink-1">{{ 'month.merchants.title' | transloco }}</h2>
        <div role="list" class="-mx-4 mt-2">
          @for (row of rows(); track row.key) {
            <app-list-row
              interactive
              icon="store"
              [attr.data-merchant]="row.key"
              [title]="row.name"
              [meta]="['month.merchants.purchases' | transloco: { count: row.purchaseCount }]"
              [amountCents]="-row.totalCents"
              kind="expense"
              (pressed)="open(row.key)"
            />
          }
        </div>
      </section>
    }
  `,
  host: { class: 'block empty:hidden' },
})
export class TopMerchantsComponent {
  private readonly reports = inject(ReportsApi)
  private readonly router = inject(Router)

  /** The month on screen (YYYY-MM). */
  readonly month = input.required<string>()

  private readonly merchants = resource({
    params: () => ({ month: this.month() }),
    loader: ({ params, abortSignal }) => this.reports.merchants(params.month, abortSignal),
  })

  protected readonly rows = computed(() =>
    this.merchants.hasValue() ? this.merchants.value().slice(0, SHOWN) : []
  )

  protected open(key: string): void {
    void this.router.navigate(['/merchants', key])
  }
}
