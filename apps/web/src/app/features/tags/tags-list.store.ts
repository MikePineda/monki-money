import { Injectable, computed, inject, linkedSignal, resource, signal } from '@angular/core'
import { loadFailureOf, type LoadFailure } from '../../core/api/load-failure'
import { TagsApi, type TagSummary } from '../../core/ledger/tags.api'
import { TagsStore, type TagsStatus } from '../../core/ledger/tags.store'
import { MonthStore } from '../../core/month/month.store'
import {
  ALL_TIME,
  sameTagPeriod,
  tagPeriodKey,
  tagRangeOf,
  type TagPeriodChoice,
} from './tag-period'

interface RangedList {
  /** {@link tagPeriodKey} of the period read: two custom ranges never match. */
  key: string
  tags: TagSummary[]
}

/**
 * The tags screen's list for the period on screen. Every date is the
 * shared {@link TagsStore} (the same list the forms suggest from); another
 * period reads `GET /tags?from=&to=` itself, again after any change to the
 * ledger, keeping the list on screen while the same period reloads.
 * Provided by the page.
 */
@Injectable()
export class TagsListStore {
  private readonly shared = inject(TagsStore)
  private readonly api = inject(TagsApi)
  private readonly months = inject(MonthStore)

  private readonly _period = signal<TagPeriodChoice>(ALL_TIME, { equal: sameTagPeriod })
  private readonly attempt = signal(0)

  readonly period = this._period.asReadonly()

  private readonly ranged = resource({
    params: () => {
      const period = this._period()
      return period.period === 'all'
        ? undefined
        : {
            key: tagPeriodKey(period),
            range: tagRangeOf(period, this.months.current()),
            revision: this.months.ledgerRevision(),
            attempt: this.attempt(),
          }
    },
    loader: async ({ params }): Promise<RangedList> => ({
      key: params.key,
      tags: await this.api.list(params.range),
    }),
  })

  /** The last list of the current period, kept while it reloads. */
  private readonly shown = linkedSignal<RangedList | undefined, RangedList | undefined>({
    source: () => (this.ranged.hasValue() ? this.ranged.value() : undefined),
    computation: (next, previous) =>
      next ?? (previous?.value?.key === tagPeriodKey(this._period()) ? previous.value : undefined),
  })

  readonly tags = computed<TagSummary[]>(() =>
    this._period().period === 'all' ? this.shared.tags() : (this.shown()?.tags ?? [])
  )

  readonly status = computed<TagsStatus>(() => {
    if (this._period().period === 'all') {
      return this.shared.status()
    }
    if (this.shown()) {
      return 'ready'
    }
    return this.ranged.status() === 'error' ? 'error' : 'loading'
  })

  /** Why the list did not load; read it while `status() === 'error'`. */
  readonly failure = computed<LoadFailure>(() =>
    loadFailureOf(this._period().period === 'all' ? this.shared.error() : this.ranged.error())
  )

  /** The shared list, read when there is none yet or the ledger changed. */
  load(): void {
    void this.shared.load()
  }

  setPeriod(period: TagPeriodChoice): void {
    this._period.set(period)
    if (period.period === 'all') {
      this.load()
    }
  }

  retry(): void {
    if (this._period().period === 'all') {
      void this.shared.refresh()
    } else {
      this.attempt.update((value) => value + 1)
    }
  }
}
