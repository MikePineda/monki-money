import { Location } from '@angular/common'
import { Component, computed, effect, inject, input, untracked } from '@angular/core'
import { Router } from '@angular/router'
import { TranslocoPipe } from '@jsverse/transloco'
import { formatWeekdayDate } from '../../domain/dates'
import { receiptAmount } from '../../domain/receipt-draft'
import { APP_LOCALE } from '../../shared/ui/app-locale.token'
import { BannerComponent } from '../../shared/ui/banner/banner.component'
import { SkeletonComponent } from '../../shared/ui/skeleton/skeleton.component'
import { HouseholdDirectory } from '../../core/household/household-directory.store'
import { ToastOutletComponent } from '../../layouts/toast-outlet/toast-outlet.component'
import { IconButtonComponent } from '../../shared/ui/icon-button/icon-button.component'
import { ReceiptMatchOfferComponent } from './review/receipt-match-offer.component'
import { ReceiptReviewComponent } from './review/receipt-review.component'
import { ScanStore } from './scan.store'
import { provideScanScope } from './scan.scope'
import { ScanCaptureComponent } from './ui/scan-capture.component'

/**
 * Scan a receipt `/scan` (full screen, like the bank import): the capture
 * (camera or library, then optimise, upload and read with progress) and,
 * once the draft is back, its review. Saving goes back to where the person
 * came from (quick add, the More menu) or to the month. The household's
 * accounts and categories load while the photo is read, so the review
 * opens at once.
 *
 * `/scan?transaction=<id>` (the row's "Scan receipt") scans for that
 * transaction: it is loaded and checked first (a row that cannot take a
 * receipt says why and offers nothing to scan), named above the capture,
 * and the review adds the breakdown to it. Without it, the rows already in
 * the ledger the receipt probably belongs to are offered before the review
 * (pick one or "Save as new"); when none is, the review says why
 * (nothing matched up to the bank data's latest date, the match has its
 * breakdown already, or the month could not be checked) and saving stays possible.
 *
 * Keys read dynamically:
 * t(scan.onto.problem.private, scan.onto.problem.transfer, scan.onto.problem.payslip)
 * t(scan.onto.problem.notExpense, scan.onto.problem.split, scan.onto.problem.notFound)
 * t(scan.onto.problem.failed)
 */
@Component({
  selector: 'app-scan-page',
  imports: [
    BannerComponent,
    IconButtonComponent,
    ReceiptMatchOfferComponent,
    ReceiptReviewComponent,
    SkeletonComponent,
    ScanCaptureComponent,
    ToastOutletComponent,
    TranslocoPipe,
  ],
  providers: [ScanStore, provideScanScope()],
  template: `
    <div
      class="mx-auto flex min-h-dvh w-full max-w-app flex-col bg-surface-0 pt-safe text-ink-1"
      data-testid="scan.page"
    >
      <app-toast-outlet class="fixed inset-x-0 top-[calc(var(--safe-top)+56px)] z-20" />
      @if (receipt(); as draft) {
        @if (store.offering()) {
          <header class="flex h-14 shrink-0 items-center gap-1 pr-4 pl-1">
            <button
              appIconButton
              type="button"
              icon="x"
              data-testid="scan.match.discard"
              [label]="'scan.review.discard' | transloco"
              (click)="store.reset()"
            ></button>
            <h1 class="truncate text-title text-ink-1">{{ 'scan.review.title' | transloco }}</h1>
          </header>
          <app-receipt-match-offer
            [candidates]="store.candidates()"
            [totalCents]="totalCents()"
            (chosen)="store.choose($event)"
            (dismissed)="store.saveAsNew()"
          />
        } @else {
          <app-receipt-review
            [receipt]="draft"
            [target]="store.applyTo()"
            [photo]="store.reviewPhoto()"
            [lookup]="store.lookup()"
            (saved)="leave()"
            (discarded)="store.reset()"
          />
        }
      } @else {
        <header class="flex h-14 shrink-0 items-center gap-1 pr-4 pl-1">
          <button
            appIconButton
            type="button"
            icon="arrow-left"
            data-testid="scan.back"
            [label]="'scan.back' | transloco"
            (click)="leave()"
          ></button>
          <h1 class="truncate text-title text-ink-1">{{ 'scan.title' | transloco }}</h1>
        </header>
        @switch (store.targetState()) {
          @case ('loading') {
            <div class="flex flex-col gap-4 px-4" role="status">
              <span class="sr-only">{{ 'scan.onto.loading' | transloco }}</span>
              <app-skeleton height="56px" />
            </div>
          }
          @case ('problem') {
            <app-banner
              class="mx-4"
              status="critical"
              data-testid="scan.onto.problem"
              [attr.data-problem]="store.targetProblem()"
              [message]="'scan.onto.problem.' + store.targetProblem() | transloco"
            />
          }
          @default {
            @if (store.target(); as row) {
              <app-banner
                class="mx-4"
                icon="receipt"
                data-testid="scan.onto.for"
                [message]="
                  'scan.onto.target'
                    | transloco
                      : {
                          payee: targetPayee() || ('scan.onto.noPayee' | transloco),
                          date: targetDate(),
                        }
                "
              />
            }
            <app-scan-capture
              [step]="store.step()"
              [preview]="store.preview()"
              (picked)="store.pick($event)"
              (retried)="store.retry()"
              (cancelled)="store.cancel()"
            />
          }
        }
      }
    </div>
  `,
})
export default class ScanPage {
  protected readonly store = inject(ScanStore)
  private readonly router = inject(Router)
  private readonly location = inject(Location)
  private readonly locale = inject(APP_LOCALE)

  /** `?transaction=<id>`: the row this receipt is for (component input binding). */
  readonly transaction = input<string | undefined>()

  protected readonly targetPayee = computed(() => {
    const row = this.store.target()
    return row?.payee?.trim() || row?.rawDescription?.trim() || ''
  })

  protected readonly targetDate = computed(() => {
    const row = this.store.target()
    return row ? formatWeekdayDate(row.date, this.locale()) : ''
  })

  /** The receipt's total as the lookup used it, for the offer's surcharge note. */
  protected readonly totalCents = computed(() => {
    const draft = this.receipt()
    return draft ? receiptAmount(draft) : 0
  })

  protected readonly receipt = computed(() => {
    const step = this.store.step()
    return step.step === 'review' ? step.receipt : null
  })

  constructor() {
    void inject(HouseholdDirectory)
      .load()
      .catch(() => undefined)
    effect(() => {
      const id = this.transaction()
      if (id !== undefined && id !== '') {
        untracked(() => void this.store.bindTo(Number(id)))
      }
    })
  }

  /** Back to the previous screen, or to the month when /scan was opened directly. */
  protected leave(): void {
    if (this.router.lastSuccessfulNavigation()?.previousNavigation) {
      this.location.back()
    } else {
      void this.router.navigateByUrl('/month')
    }
  }
}
