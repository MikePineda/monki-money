import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog'
import { Component, computed, inject, signal } from '@angular/core'
import { TranslocoPipe, translateSignal } from '@jsverse/transloco'
import type { IsoDate } from '../../../domain/month'
import { IconComponent } from '../../../shared/icons/icon.component'
import { BottomSheetComponent } from '../../../shared/ui/bottom-sheet/bottom-sheet.component'
import { ButtonComponent } from '../../../shared/ui/button/button.component'
import { tagRangeProblems, type TagRangeProblems } from '../tag-period'

/** The dates the sheet opens with, and what it closes with once applied. */
export interface TagRangeSheetData {
  from: IsoDate
  to: IsoDate
}

/**
 * Keys read from TypeScript, relative to the `tags` scope the host provides:
 * t(tags.range.missing, tags.range.order)
 * t(tags.range.from, tags.range.to)
 */
const PROBLEM_KEYS = ['range.missing', 'range.order']
const LABEL_KEYS = ['range.from', 'range.to']

type Field = keyof TagRangeProblems

/**
 * "Custom range" on the tags screens: two native date inputs (from and
 * to, both included). A missing date, or an end before the start, is named
 * under its input on submit and once the dates change after that. Closes
 * with the two dates, or nothing when dismissed. Open it with an injector
 * that reads the `tags` scope.
 */
@Component({
  selector: 'app-tag-range-sheet',
  imports: [BottomSheetComponent, ButtonComponent, IconComponent, TranslocoPipe],
  template: `
    <app-bottom-sheet
      [title]="'tags.range.title' | transloco"
      [closeLabel]="'ui.sheet.close' | transloco"
    >
      <div class="flex flex-col gap-5 px-4 pb-2" data-testid="tags.range">
        @for (field of fields; track field; let index = $index) {
          <label class="flex flex-col gap-2">
            <span class="text-label text-ink-2">{{ labels()[index] }}</span>
            <input
              type="date"
              class="h-12 w-full rounded-md border bg-surface-1 text-body text-ink-1 tnum focus-visible:outline-none"
              [attr.data-testid]="'tags.range.' + field"
              [attr.aria-invalid]="errorFor(field) ? 'true' : null"
              [attr.aria-describedby]="errorFor(field) ? 'tags-range-' + field + '-error' : null"
              [class]="
                errorFor(field)
                  ? 'border-2 border-status-critical px-[15px]'
                  : 'border-line-strong px-4 focus:border-2 focus:border-accent focus:px-[15px]'
              "
              [value]="draft()[field]"
              (change)="onDate(field, $event)"
            />
            @if (errorFor(field); as message) {
              <span
                class="flex items-center gap-1.5 text-label text-status-critical"
                [id]="'tags-range-' + field + '-error'"
                [attr.data-testid]="'tags.range.' + field + '.error'"
              >
                <app-icon name="circle-alert" [size]="16" />{{ message }}
              </span>
            }
          </label>
        }
      </div>
      <div sheetFooter class="flex flex-col gap-2">
        <button
          appButton
          type="button"
          size="block"
          data-testid="tags.range.apply"
          (click)="submit()"
        >
          {{ 'tags.range.apply' | transloco }}
        </button>
        <button appButton type="button" variant="ghost" (click)="dialogRef.close()">
          {{ 'tags.range.cancel' | transloco }}
        </button>
      </div>
    </app-bottom-sheet>
  `,
})
export class TagRangeSheetComponent {
  protected readonly dialogRef = inject<DialogRef<TagRangeSheetData>>(DialogRef)
  private readonly data = inject<TagRangeSheetData>(DIALOG_DATA)

  protected readonly fields: readonly Field[] = ['from', 'to']
  protected readonly draft = signal<TagRangeSheetData>({ from: this.data.from, to: this.data.to })
  private readonly tried = signal(false)

  private readonly problemWords = translateSignal(PROBLEM_KEYS)
  protected readonly labels = translateSignal(LABEL_KEYS)

  private readonly problems = computed<TagRangeProblems>(() =>
    this.tried() ? tagRangeProblems(this.draft()) : {}
  )

  protected errorFor(field: Field): string {
    const problem = this.problems()[field]
    const [missing = '', order = ''] = this.problemWords()
    return problem === undefined ? '' : problem === 'order' ? order : missing
  }

  protected onDate(field: Field, event: Event): void {
    const value = (event.target as HTMLInputElement).value
    this.draft.update((draft) => ({ ...draft, [field]: value }))
  }

  protected submit(): void {
    this.tried.set(true)
    if (Object.keys(tagRangeProblems(this.draft())).length > 0) {
      return
    }
    this.dialogRef.close(this.draft())
  }
}
