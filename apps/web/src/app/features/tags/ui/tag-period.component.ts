import { Component, Injector, computed, inject, input, output } from '@angular/core'
import { TranslocoService, translateSignal } from '@jsverse/transloco'
import { HOUSEHOLD_TIME_ZONE } from '../../../core/platform/time-zone.token'
import { formatDateRange } from '../../../domain/dates'
import { todayIn } from '../../../domain/month'
import { APP_LOCALE } from '../../../shared/ui/app-locale.token'
import { BottomSheetService } from '../../../shared/ui/bottom-sheet/bottom-sheet.service'
import { ChipComponent } from '../../../shared/ui/chip/chip.component'
import {
  openSelectSheet,
  type SelectOption,
} from '../../../shared/ui/select-sheet/select-sheet.component'
import { TAG_PERIODS, type TagPeriod, type TagPeriodChoice } from '../tag-period'
import { TagRangeSheetComponent, type TagRangeSheetData } from './tag-range-sheet.component'

type Option = TagPeriod | 'custom'

/**
 * Keys read from TypeScript, relative to the `tags` scope:
 * t(tags.period.all, tags.period.last12, tags.period.thisYear, tags.period.lastYear)
 * t(tags.period.custom)
 * and the sheet's title, a full key: t(tags.period.title)
 */
const OPTIONS: readonly Option[] = [...TAG_PERIODS, 'custom']
const OPTION_KEYS = OPTIONS.map((option) => `period.${option}`)
const TITLE_KEY = 'tags.period.title'

/**
 * The date range of the tags screens: a chip with the period on screen
 * ("All time", or a custom range such as "3–20 Mar"), selected once it
 * narrows the dates, that opens a sheet of the periods (all time, the last
 * 12 months, this year, last year, a custom range). "Custom range" opens a
 * second sheet with two dates. Emits the period picked; the page keeps it
 * in its URL.
 */
@Component({
  selector: 'app-tag-period',
  imports: [ChipComponent],
  template: `
    <button
      appChip
      icon="calendar"
      trailing="chevron-down"
      data-testid="tags.period"
      [selected]="period().period !== 'all'"
      (click)="choose()"
    >
      {{ label() }}
    </button>
  `,
  host: { class: 'block' },
})
export class TagPeriodComponent {
  private readonly sheets = inject(BottomSheetService)
  private readonly transloco = inject(TranslocoService)
  private readonly injector = inject(Injector)
  private readonly locale = inject(APP_LOCALE)
  private readonly timeZone = inject(HOUSEHOLD_TIME_ZONE)

  readonly period = input.required<TagPeriodChoice>()
  readonly changed = output<TagPeriodChoice>()

  private readonly labels = translateSignal(OPTION_KEYS)

  protected readonly label = computed(() => {
    const period = this.period()
    if (period.period === 'custom') {
      return formatDateRange(period.from, period.to, this.locale(), {
        today: todayIn(this.timeZone()),
      })
    }
    return this.labels()[OPTIONS.indexOf(period.period)] ?? ''
  })

  protected choose(): void {
    const labels = this.labels()
    const options: SelectOption<Option>[] = OPTIONS.map((option, index) => ({
      value: option,
      label: labels[index] ?? '',
      icon: 'calendar',
    }))
    const current = this.period()
    openSelectSheet(this.sheets, {
      title: this.transloco.translate(TITLE_KEY),
      options,
      selected: current.period,
    }).subscribe((option) => {
      if (option === 'custom') {
        this.chooseRange()
      } else if (option !== undefined && option !== current.period) {
        this.changed.emit({ period: option })
      }
    })
  }

  /** The custom range sheet, filled with the range on screen or this month so far. */
  private chooseRange(): void {
    const current = this.period()
    const today = todayIn(this.timeZone())
    const data: TagRangeSheetData =
      current.period === 'custom'
        ? { from: current.from, to: current.to }
        : { from: `${today.slice(0, 8)}01`, to: today }
    this.sheets
      .open<TagRangeSheetData, TagRangeSheetData>(TagRangeSheetComponent, {
        data,
        injector: this.injector,
      })
      .closed.subscribe((range) => {
        if (
          range &&
          (current.period !== 'custom' || range.from !== current.from || range.to !== current.to)
        ) {
          this.changed.emit({ period: 'custom', from: range.from, to: range.to })
        }
      })
  }
}
