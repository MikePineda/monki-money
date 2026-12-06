import { Component, computed, inject, signal } from '@angular/core'
import { TranslocoPipe } from '@jsverse/transloco'
import { INSTALL_CARD_DISMISSED_KEY } from '../../../core/pwa/install-card'
import { InstallService } from '../../../core/pwa/install.service'
import { readPreference, writePreference } from '../../../core/platform/local-preference'
import { WINDOW } from '../../../core/platform/window.token'
import { ButtonComponent } from '../../../shared/ui/button/button.component'
import { CardComponent } from '../../../shared/ui/card/card.component'
import { IconButtonComponent } from '../../../shared/ui/icon-button/icon-button.component'
import { provideMonthScope } from '../month.scope'

/**
 * The install card on the Month view (DESIGN.md, Card: "the install-app
 * card"). It uses the same InstallService as Settings' "Install app" row:
 * on Chromium it offers the browser's install dialog, on an iPhone or iPad
 * it explains Share, then Add to Home Screen. It never shows inside the
 * installed app or when there is nothing to offer, and once hidden it stays
 * hidden on this device (localStorage, kept across logouts).
 */
@Component({
  selector: 'app-install-card',
  imports: [ButtonComponent, CardComponent, IconButtonComponent, TranslocoPipe],
  providers: [provideMonthScope()],
  template: `
    @if (visible()) {
      <app-card data-testid="month.install">
        <div class="flex items-start gap-2">
          <div class="flex min-w-0 flex-1 flex-col gap-1">
            <h2 class="text-heading text-ink-1">{{ 'month.install.title' | transloco }}</h2>
            @if (install.canPrompt()) {
              <p class="text-body text-ink-2">{{ 'month.install.body' | transloco }}</p>
            } @else {
              <p class="text-body text-ink-2">{{ 'month.install.iosHint' | transloco }}</p>
            }
          </div>
          <button
            appIconButton
            type="button"
            icon="x"
            class="-mt-2.5 -mr-2.5"
            [label]="'month.install.dismiss' | transloco"
            (click)="dismiss()"
          ></button>
        </div>
        @if (install.canPrompt()) {
          <div>
            <button
              appButton
              type="button"
              variant="secondary"
              icon="download"
              data-testid="month.install.action"
              (click)="prompt()"
            >
              {{ 'month.install.action' | transloco }}
            </button>
          </div>
        }
      </app-card>
    }
  `,
  // No box of its own: hidden, it leaves no gap in the Month view's column.
  host: { class: 'contents' },
})
export class InstallCardComponent {
  protected readonly install = inject(InstallService)
  private readonly window = inject(WINDOW)

  private readonly dismissed = signal(
    readPreference(this.window, INSTALL_CARD_DISMISSED_KEY) === '1'
  )

  protected readonly visible = computed(
    () =>
      !this.dismissed() &&
      !this.install.installed() &&
      (this.install.canPrompt() || this.install.showIosHint())
  )

  protected async prompt(): Promise<void> {
    await this.install.prompt()
  }

  protected dismiss(): void {
    this.dismissed.set(true)
    writePreference(this.window, INSTALL_CARD_DISMISSED_KEY, '1')
  }
}
