import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog'
import { Component, inject } from '@angular/core'
import { TranslocoPipe } from '@jsverse/transloco'
import { CATEGORY_ICON_CHOICES } from '../../../shared/icons/category-icons'
import { IconComponent } from '../../../shared/icons/icon.component'
import type { IconName } from '../../../shared/icons/icon-names'
import { BottomSheetComponent } from '../../../shared/ui/bottom-sheet/bottom-sheet.component'

/**
 * Keys picked at runtime, declared for transloco-keys-manager (one per
 * CATEGORY_ICON_CHOICES entry; the spec checks both catalogues name them all):
 * t(categories.icons.names.house, categories.icons.names.zap, categories.icons.names.smartphone)
 * t(categories.icons.names.sofa, categories.icons.names.shopping-cart)
 * t(categories.icons.names.utensils, categories.icons.names.pizza, categories.icons.names.beef)
 * t(categories.icons.names.drumstick, categories.icons.names.fish)
 * t(categories.icons.names.carrot, categories.icons.names.apple, categories.icons.names.banana)
 * t(categories.icons.names.cherry, categories.icons.names.milk, categories.icons.names.cookie)
 * t(categories.icons.names.coffee, categories.icons.names.cup-soda)
 * t(categories.icons.names.glass-water, categories.icons.names.wine)
 * t(categories.icons.names.beer, categories.icons.names.bus, categories.icons.names.train-front)
 * t(categories.icons.names.car-taxi-front, categories.icons.names.car)
 * t(categories.icons.names.fuel, categories.icons.names.bike, categories.icons.names.plane)
 * t(categories.icons.names.bed, categories.icons.names.luggage)
 * t(categories.icons.names.heart-pulse, categories.icons.names.dumbbell)
 * t(categories.icons.names.pill, categories.icons.names.stethoscope)
 * t(categories.icons.names.sparkles, categories.icons.names.scissors)
 * t(categories.icons.names.shopping-bag, categories.icons.names.shirt)
 * t(categories.icons.names.laptop, categories.icons.names.tv, categories.icons.names.gift)
 * t(categories.icons.names.ticket, categories.icons.names.gamepad-2)
 * t(categories.icons.names.music, categories.icons.names.film, categories.icons.names.users)
 * t(categories.icons.names.baby, categories.icons.names.paw-print)
 * t(categories.icons.names.graduation-cap, categories.icons.names.book-open)
 * t(categories.icons.names.landmark, categories.icons.names.receipt)
 * t(categories.icons.names.shield, categories.icons.names.heart-handshake)
 * t(categories.icons.names.heart, categories.icons.names.send, categories.icons.names.wrench)
 * t(categories.icons.names.package, categories.icons.names.store, categories.icons.names.wallet)
 * t(categories.icons.names.briefcase, categories.icons.names.banknote)
 * t(categories.icons.names.piggy-bank, categories.icons.names.hand-coins)
 * t(categories.icons.names.percent, categories.icons.names.circle-dollar-sign)
 * t(categories.icons.names.undo-2, categories.icons.names.rotate-ccw)
 * t(categories.icons.names.tag, categories.icons.names.ellipsis)
 */

export interface IconPickerData {
  title: string
  selected: IconName
}

/**
 * A grid of the category glyphs (one icon set: Lucide from the app's
 * sprite). Closes with the chosen icon name; the current one carries the
 * selection wash.
 */
@Component({
  selector: 'app-icon-picker-sheet',
  imports: [BottomSheetComponent, IconComponent, TranslocoPipe],
  template: `
    <app-bottom-sheet [title]="data.title" [closeLabel]="'ui.sheet.close' | transloco">
      <ul
        class="grid grid-cols-[repeat(auto-fill,minmax(48px,1fr))] gap-2 px-4 pb-4"
        role="listbox"
        [attr.aria-label]="data.title"
      >
        @for (icon of icons; track icon) {
          <li
            role="option"
            tabindex="0"
            class="grid h-12 place-items-center rounded-md border text-ink-1 active:bg-surface-2"
            [class]="
              icon === data.selected ? 'border-accent bg-accent-soft text-accent' : 'border-line'
            "
            [attr.aria-selected]="icon === data.selected"
            [attr.aria-label]="
              'categories.icons.option'
                | transloco: { name: 'categories.icons.names.' + icon | transloco }
            "
            [attr.data-icon-option]="icon"
            (click)="choose(icon)"
            (keydown.enter)="choose(icon)"
            (keydown.space)="$event.preventDefault(); choose(icon)"
          >
            <app-icon [name]="icon" />
          </li>
        }
      </ul>
    </app-bottom-sheet>
  `,
})
export class IconPickerSheetComponent {
  protected readonly data = inject<IconPickerData>(DIALOG_DATA)
  private readonly dialogRef = inject<DialogRef<IconName>>(DialogRef)

  protected readonly icons = CATEGORY_ICON_CHOICES

  protected choose(icon: IconName): void {
    this.dialogRef.close(icon)
  }
}
