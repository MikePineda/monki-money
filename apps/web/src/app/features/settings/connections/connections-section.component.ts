import { DOCUMENT, Component, OnInit, computed, inject, signal } from '@angular/core'
import { TranslocoPipe, TranslocoService, provideTranslocoScope } from '@jsverse/transloco'
import type { OauthConnection } from '../../../core/api/api-types'
import { failureMessage } from '../../../core/api/error-messages'
import { hasStatus, toApiError } from '../../../core/api/http-errors'
import { ConfigStore } from '../../../core/auth/config.store'
import { SessionStore } from '../../../core/auth/session.store'
import { OauthApi } from '../../../core/oauth/oauth.api'
import { copyText } from '../../../core/platform/clipboard'
import { WINDOW } from '../../../core/platform/window.token'
import { ToastStore } from '../../../core/ui/toast.store'
import { formatDay } from '../../../domain/dates'
import { relativeTime } from '../../../domain/relative-time'
import { BottomSheetService } from '../../../shared/ui/bottom-sheet/bottom-sheet.service'
import { CardComponent } from '../../../shared/ui/card/card.component'
import { CheckboxComponent } from '../../../shared/ui/checkbox/checkbox.component'
import { openConfirmSheet } from '../../../shared/ui/confirm-sheet/confirm-sheet.component'
import { IconButtonComponent } from '../../../shared/ui/icon-button/icon-button.component'
import { ButtonComponent } from '../../../shared/ui/button/button.component'
import { APP_LOCALE } from '../../../shared/ui/app-locale.token'
import { SkeletonComponent } from '../../../shared/ui/skeleton/skeleton.component'
import { firstValueFrom } from 'rxjs'

type ListState = 'loading' | 'failed' | 'loaded'

/** The disconnect sheet's scoped keys (declared below for transloco-keys-manager). */
const SHEET_KEYS = {
  title: 'connections.sheet.title',
  body: 'connections.sheet.body',
  confirm: 'connections.sheet.confirm',
  cancel: 'connections.sheet.cancel',
}

/** The "add and edit" confirmation's scoped keys (declared below). */
const WRITE_SHEET_KEYS = {
  title: 'connections.writeSheet.title',
  body: 'connections.writeSheet.body',
  confirm: 'connections.writeSheet.confirm',
  cancel: 'connections.writeSheet.cancel',
}

/**
 * The write sheet's cancel on a connection that also imports: "Keep read
 * only" would not be true there.
 */
const WRITE_SHEET_CANCEL_IMPORTING = 'connections.writeSheet.cancelImporting'

/** The "import bank files" confirmation's scoped keys (declared below). */
const IMPORT_SHEET_KEYS = {
  title: 'connections.importSheet.title',
  body: 'connections.importSheet.body',
  confirm: 'connections.importSheet.confirm',
  cancel: 'connections.importSheet.cancel',
}

/** A switch on a connection: add and edit, or import bank files. */
type Scope = 'write' | 'import'

const SCOPE_SHEETS: Record<Scope, typeof WRITE_SHEET_KEYS> = {
  write: WRITE_SHEET_KEYS,
  import: IMPORT_SHEET_KEYS,
}

/** Whether a connection has one of the optional scopes (`write`, `import`). */
function hasScope(connection: OauthConnection, scope: Scope): boolean {
  return (connection.scopes as readonly string[]).includes(scope)
}

/**
 * What a connection may do, in one line: read only, or read plus edit
 * and/or import.
 * Scoped keys, declared for transloco-keys-manager:
 * t(connections.access.read, connections.access.write)
 * t(connections.access.import, connections.access.writeImport)
 */
function accessKey(write: boolean, imports: boolean): string {
  if (write && imports) {
    return 'connections.access.writeImport'
  }
  if (write) {
    return 'connections.access.write'
  }
  return imports ? 'connections.access.import' : 'connections.access.read'
}

/**
 * Settings → Connections: the MCP connector, for people who want Claude
 * (or another assistant) to read their monkimoney. The server URL
 * (`<origin>/mcp`) with a copy button, three short steps for Claude, and
 * the person's own connections (name, host unless it is Claude, since
 * when, last used, whether it can only read or also edit and/or import)
 * with Disconnect behind a confirmation. Two independent switches per
 * connection let it also add and edit (`write`) and import bank files
 * (`import`); each one changes only its own scope. Turning one on asks
 * first (what it can and cannot do) and the box stays unticked until the
 * scope is saved; turning it off applies at once; a refusal puts the
 * switch back. Only the person's own: a connection is
 * a personal security setting, the partner never sees it. Hidden while the
 * API's kill switch is off (`mcpEnabled` in `GET /config`).
 *
 * Scoped keys used from TypeScript, declared for transloco-keys-manager:
 * t(connections.copied, connections.copyFailed, connections.disconnected)
 * t(connections.sheet.title, connections.sheet.body)
 * t(connections.sheet.confirm, connections.sheet.cancel)
 * t(connections.writeSheet.title, connections.writeSheet.body)
 * t(connections.writeSheet.confirm, connections.writeSheet.cancel)
 * t(connections.writeSheet.cancelImporting)
 * t(connections.importSheet.title, connections.importSheet.body)
 * t(connections.importSheet.confirm, connections.importSheet.cancel)
 */
@Component({
  selector: 'app-connections-section',
  imports: [
    ButtonComponent,
    CardComponent,
    CheckboxComponent,
    IconButtonComponent,
    SkeletonComponent,
    TranslocoPipe,
  ],
  providers: [
    provideTranslocoScope({
      scope: 'connections',
      loader: { en: () => import('./i18n/en.json'), es: () => import('./i18n/es.json') },
    }),
  ],
  template: `
    @if (enabled()) {
      <app-card class="gap-3!" data-testid="settings.connections">
        <h2 class="text-body text-ink-1">{{ 'connections.title' | transloco }}</h2>
        <p class="text-caption text-ink-2">{{ 'connections.intro' | transloco }}</p>

        <div class="flex flex-col gap-1">
          <span class="text-label text-ink-2" [id]="urlLabelId">{{
            'connections.url' | transloco
          }}</span>
          <div class="flex items-center gap-1 rounded-lg bg-surface-2 py-1 pr-1 pl-3">
            <span
              class="min-w-0 flex-1 text-body break-all text-ink-1 select-all"
              data-testid="connections.url"
              [attr.aria-labelledby]="urlLabelId"
              >{{ serverUrl }}</span
            >
            <button
              appIconButton
              type="button"
              icon="copy"
              data-testid="connections.copy"
              [label]="'connections.copy' | transloco"
              (click)="copy()"
            ></button>
          </div>
        </div>

        <div class="flex flex-col gap-1">
          <h3 class="text-label text-ink-2">{{ 'connections.steps.title' | transloco }}</h3>
          <ol
            class="list-decimal pl-5 text-caption text-ink-2 marker:text-ink-3"
            data-testid="connections.steps"
          >
            <li>{{ 'connections.steps.settings' | transloco }}</li>
            <li>{{ 'connections.steps.add' | transloco }}</li>
            <li>{{ 'connections.steps.approve' | transloco }}</li>
          </ol>
        </div>

        <p class="border-t border-line pt-3 text-eyebrow text-ink-2 uppercase">
          {{ 'connections.yours' | transloco }}
        </p>
        @switch (state()) {
          @case ('loading') {
            <div data-testid="connections.loading" role="status" class="flex flex-col gap-2">
              <span class="sr-only">{{ 'connections.loading' | transloco }}</span>
              <app-skeleton height="16px" />
              <app-skeleton width="60%" height="16px" />
            </div>
          }
          @case ('failed') {
            <div class="flex items-center justify-between gap-2" data-testid="connections.failed">
              <p class="text-caption text-ink-2">{{ 'connections.loadFailed' | transloco }}</p>
              <button appButton type="button" variant="link" class="-mr-3" (click)="load()">
                {{ 'errors.retry' | transloco }}
              </button>
            </div>
          }
          @default {
            @if (rows().length === 0) {
              <p class="text-caption text-ink-3" data-testid="connections.empty">
                {{ 'connections.empty' | transloco }}
              </p>
            } @else {
              <ul class="-mx-4 -mb-4" data-testid="connections.list">
                @for (row of rows(); track row.connection.id) {
                  <li
                    class="flex flex-col border-t border-line py-2 pr-1 pl-4"
                    [attr.data-testid]="'connections.item.' + row.connection.id"
                  >
                    <div class="flex items-center gap-1">
                      <span class="flex min-w-0 flex-1 flex-col">
                        <span class="truncate text-body text-ink-1">{{
                          row.connection.displayName
                        }}</span>
                        <span class="text-caption text-ink-3">
                          @if (row.host; as host) {
                            <span data-testid="connections.host">{{ host }}</span> ·
                          }
                          {{ 'connections.since' | transloco: { date: row.since } }} ·
                          @if (row.lastUsed; as when) {
                            {{ 'connections.lastUsed' | transloco: { when } }}
                          } @else {
                            {{ 'connections.neverUsed' | transloco }}
                          }
                        </span>
                      </span>
                      <button
                        appButton
                        type="button"
                        variant="link"
                        data-testid="connections.disconnect"
                        [disabled]="busy()"
                        (click)="disconnect(row.connection)"
                      >
                        {{ 'connections.disconnect' | transloco
                        }}<span class="sr-only">: {{ row.connection.displayName }}</span>
                      </button>
                    </div>
                    <span class="text-caption text-ink-2" data-testid="connections.access">{{
                      row.access | transloco
                    }}</span>
                    <!-- Keyed by revision: a declined or refused switch is drawn again from the saved value. -->
                    @for (revision of [revision()]; track revision) {
                      <app-checkbox
                        class="pr-3"
                        data-testid="connections.write"
                        [checked]="row.write"
                        [disabled]="busy()"
                        (click)="holdUntilConfirmed($event, row.connection, 'write')"
                        (checkedChange)="setScope(row.connection, 'write', $event)"
                      >
                        {{ 'connections.write' | transloco
                        }}<span class="sr-only">: {{ row.connection.displayName }}</span>
                      </app-checkbox>
                      <app-checkbox
                        class="pr-3"
                        data-testid="connections.import"
                        [checked]="row.import"
                        [disabled]="busy()"
                        (click)="holdUntilConfirmed($event, row.connection, 'import')"
                        (checkedChange)="setScope(row.connection, 'import', $event)"
                      >
                        {{ 'connections.import' | transloco
                        }}<span class="sr-only">: {{ row.connection.displayName }}</span>
                      </app-checkbox>
                    }
                  </li>
                }
              </ul>
            }
          }
        }
      </app-card>
    }
  `,
})
export class ConnectionsSectionComponent implements OnInit {
  private readonly api = inject(OauthApi)
  private readonly config = inject(ConfigStore)
  private readonly session = inject(SessionStore)
  private readonly sheets = inject(BottomSheetService)
  private readonly toasts = inject(ToastStore)
  private readonly transloco = inject(TranslocoService)
  private readonly window = inject(WINDOW)
  private readonly locale = inject(APP_LOCALE)

  protected readonly urlLabelId = 'connections-url-label'
  /** The connector URL people paste into Claude: this origin's /mcp. */
  protected readonly serverUrl = `${inject(DOCUMENT).location.origin}/mcp`

  protected readonly enabled = computed(() => this.config.config()?.mcpEnabled === true)
  protected readonly state = signal<ListState>('loading')
  private readonly connections = signal<OauthConnection[]>([])
  protected readonly busy = signal(false)
  /**
   * Bumped when a switch must be drawn again from the saved value: a
   * checkbox keeps the state the tap gave it when the bound value ends
   * where it started (a declined confirmation, a refusal).
   */
  protected readonly revision = signal(0)

  protected readonly rows = computed(() => {
    const timeZone = this.session.household()?.timezone ?? 'UTC'
    const locale = this.locale()
    const now = new Date()
    return this.connections().map((connection) => ({
      connection,
      write: hasScope(connection, 'write'),
      import: hasScope(connection, 'import'),
      access: accessKey(hasScope(connection, 'write'), hasScope(connection, 'import')),
      // A name anyone could pick: anything but Claude also shows its host.
      host:
        connection.trust !== 'known' && connection.host !== connection.displayName
          ? connection.host
          : null,
      since: formatDay(connection.createdAt, locale, timeZone),
      lastUsed: connection.lastUsedAt ? relativeTime(connection.lastUsedAt, now, locale) : null,
    }))
  })

  ngOnInit(): void {
    void this.config.load().then((config) => {
      if (config?.mcpEnabled) {
        void this.load()
      }
    })
  }

  protected async load(): Promise<void> {
    this.state.set('loading')
    try {
      this.connections.set(await this.api.connections())
      this.state.set('loaded')
    } catch {
      this.state.set('failed')
    }
  }

  protected async copy(): Promise<void> {
    const copied = await copyText(this.window, this.serverUrl)
    this.toasts.show(
      copied
        ? { messageKey: 'connections.copied', status: 'good' }
        : { messageKey: 'connections.copyFailed', status: 'warning' }
    )
  }

  /** Asks first; a connection already gone (404) just leaves the list. */
  protected async disconnect(connection: OauthConnection): Promise<void> {
    if (this.busy()) {
      return
    }
    const name = connection.displayName
    const confirmed = await firstValueFrom(
      openConfirmSheet(this.sheets, {
        // The name goes in the body: a long host would be cut in the title.
        title: this.transloco.translate(SHEET_KEYS.title),
        body: this.transloco.translate(SHEET_KEYS.body, { name }),
        confirmLabel: this.transloco.translate(SHEET_KEYS.confirm),
        cancelLabel: this.transloco.translate(SHEET_KEYS.cancel),
        destructive: true,
      })
    )
    if (!confirmed) {
      return
    }
    this.busy.set(true)
    try {
      await this.api.disconnect(connection.id)
      this.forget(connection.id)
      this.toasts.show({ messageKey: 'connections.disconnected', params: { name }, status: 'good' })
    } catch (error) {
      const failure = toApiError(error)
      if (hasStatus(failure, 404)) {
        this.forget(connection.id)
        return
      }
      const message = failureMessage(failure)
      this.toasts.show({ messageKey: message.key, params: message.params, status: 'critical' })
    } finally {
      this.busy.set(false)
    }
  }

  /**
   * Turning on must not tick the box before the person confirms: the tap's
   * click is cancelled (the browser then leaves the box as it was and sends
   * no change), and the confirmation runs instead. The box ticks only once
   * the API has saved the scope. Clicks on the label text are let through:
   * the browser forwards them to the input, which lands here.
   */
  protected holdUntilConfirmed(event: MouseEvent, connection: OauthConnection, scope: Scope): void {
    if (!(event.target instanceof HTMLInputElement) || hasScope(connection, scope)) {
      return
    }
    event.preventDefault()
    void this.setScope(connection, scope, true)
  }

  /**
   * Turning a scope on asks first; turning it off applies at once. Only
   * that scope changes (the other stays as saved). The API's answer
   * replaces the row; a refusal puts the switch back and says why, and a
   * connection already gone (404) just leaves the list.
   */
  protected async setScope(connection: OauthConnection, scope: Scope, on: boolean): Promise<void> {
    if (this.busy() || on === hasScope(connection, scope)) {
      this.redraw()
      return
    }
    if (on && !(await this.confirmScope(scope, connection))) {
      this.redraw()
      return
    }
    this.busy.set(true)
    try {
      const updated =
        scope === 'write'
          ? await this.api.setWrite(connection.id, on)
          : await this.api.setImport(connection.id, on)
      this.connections.update((list) =>
        list.map((listed) => (listed.id === updated.id ? updated : listed))
      )
    } catch (error) {
      const failure = toApiError(error)
      if (hasStatus(failure, 404)) {
        this.forget(connection.id)
        return
      }
      this.redraw()
      const message = failureMessage(failure)
      this.toasts.show({ messageKey: message.key, params: message.params, status: 'critical' })
    } finally {
      this.busy.set(false)
    }
  }

  private confirmScope(scope: Scope, connection: OauthConnection): Promise<boolean> {
    const keys = SCOPE_SHEETS[scope]
    const name = connection.displayName
    const cancel =
      scope === 'write' && hasScope(connection, 'import')
        ? WRITE_SHEET_CANCEL_IMPORTING
        : keys.cancel
    return firstValueFrom(
      openConfirmSheet(this.sheets, {
        title: this.transloco.translate(keys.title),
        body: this.transloco.translate(keys.body, { name }),
        confirmLabel: this.transloco.translate(keys.confirm),
        cancelLabel: this.transloco.translate(cancel),
      })
    )
  }

  private redraw(): void {
    this.revision.update((value) => value + 1)
  }

  private forget(id: number): void {
    this.connections.update((list) => list.filter((listed) => listed.id !== id))
  }
}
