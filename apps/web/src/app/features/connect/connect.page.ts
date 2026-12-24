import { Component, OnInit, computed, inject, signal } from '@angular/core'
import { ActivatedRoute, Router } from '@angular/router'
import { TranslocoPipe, provideTranslocoScope } from '@jsverse/transloco'
import { failureMessage, type Message } from '../../core/api/error-messages'
import { hasStatus, toApiError, type ApiError } from '../../core/api/http-errors'
import { SessionStore } from '../../core/auth/session.store'
import { OauthApi, type ConsentRequest } from '../../core/oauth/oauth.api'
import { clearPendingConnect, savePendingConnect } from '../../core/oauth/pending-connect'
import { LEAVE_APP, WINDOW } from '../../core/platform/window.token'
import { IconComponent } from '../../shared/icons/icon.component'
import type { IconName } from '../../shared/icons/icon-names'
import { BannerComponent } from '../../shared/ui/banner/banner.component'
import { ButtonComponent } from '../../shared/ui/button/button.component'
import { CardComponent } from '../../shared/ui/card/card.component'
import { CheckboxComponent } from '../../shared/ui/checkbox/checkbox.component'
import { EmptyStateComponent } from '../../shared/ui/empty-state/empty-state.component'
import { consentAccess, whoIsAsking } from './consent-copy'

/** What stands between the person and approving: fixed elsewhere, then back here. */
type Blocker = 'verify' | 'household' | 'inactive'

type View = 'loading' | 'failed' | 'expired' | 'ready' | Blocker

/** The household chain's 403 codes on approve (the request stays pending). */
const BLOCKER_CODES: Record<string, Blocker> = {
  E_EMAIL_NOT_VERIFIED: 'verify',
  E_NO_HOUSEHOLD: 'household',
  E_HOUSEHOLD_PENDING_DELETION: 'inactive',
  E_HOUSEHOLD_SUSPENDED: 'inactive',
}

/** Where each blocker is fixed. `inactive` has no fix here: home explains it. */
const BLOCKER_PATHS: Record<Exclude<Blocker, 'inactive'>, string> = {
  verify: '/verify-email',
  household: '/household/new',
}

/** What the assistant can read, one line each (icons already in the sprite). */
const SCOPE_LINES: readonly { icon: IconName; key: string }[] = [
  { icon: 'eye', key: 'connect.canSee.ledger' },
  { icon: 'users', key: 'connect.canSee.shared' },
]

/**
 * The MCP connector's consent screen (`/connect?request=<opaque id>`), where
 * the authorize endpoint sends the browser. It says who asks (judged by the
 * redirect URI: Claude, a program on this device, or a host the app cannot
 * vouch for, shown plainly), where the answer goes, and what the assistant
 * will be able to read, in plain words. Two independent switches, off by
 * default, also let it add and categorise (the grant gets `write`) and
 * import bank files (`import`); the last line and the approve button follow
 * both so they stay true for every combination (consent-copy.ts). A request is bound to no browser
 * (anyone can send someone its link), so it always says to continue only if
 * the person started it. Approve and Cancel both end with a
 * full navigation to the client's redirect URI; nothing is ever approved
 * without the tap. The two stay together at the bottom of the screen, so
 * saying no never takes more scrolling than saying yes.
 *
 * A person who cannot approve yet (email not verified, no household) gets
 * the way forward; those screens come back here (pending-connect.ts). An
 * unknown, expired or already answered request (404) says to start again
 * from the assistant. The API serves this page with X-Frame-Options: DENY.
 * No Eme here: this is a security decision, not a moment.
 *
 * Scoped keys used from TypeScript, declared for transloco-keys-manager:
 * t(connect.canSee.ledger, connect.canSee.shared)
 */
@Component({
  selector: 'app-connect-page',
  imports: [
    BannerComponent,
    ButtonComponent,
    CardComponent,
    CheckboxComponent,
    EmptyStateComponent,
    IconComponent,
    TranslocoPipe,
  ],
  providers: [
    provideTranslocoScope({
      scope: 'connect',
      loader: { en: () => import('./i18n/en.json'), es: () => import('./i18n/es.json') },
    }),
  ],
  template: `
    @switch (view()) {
      @case ('loading') {
        <p
          role="status"
          class="py-8 text-center text-body text-ink-2"
          data-testid="connect.loading"
        >
          {{ 'connect.loading' | transloco }}
        </p>
      }
      @case ('failed') {
        <h1 class="text-title text-ink-1">{{ 'connect.title' | transloco }}</h1>
        <app-banner
          class="mt-6"
          data-testid="connect.failed"
          status="critical"
          [message]="failure()?.key ?? '' | transloco: failure()?.params ?? {}"
          [actionLabel]="'errors.retry' | transloco"
          (action)="load()"
        />
      }
      @case ('expired') {
        <app-empty-state
          data-testid="connect.expired"
          icon="circle-alert"
          [title]="'connect.expired.title' | transloco"
          [body]="'connect.expired.body' | transloco"
        />
        <button
          appButton
          type="button"
          size="block"
          variant="secondary"
          class="mt-auto"
          data-testid="connect.home"
          (click)="goHome()"
        >
          {{ 'connect.home' | transloco }}
        </button>
      }
      @case ('verify') {
        <app-empty-state
          data-testid="connect.verify"
          icon="lock"
          [title]="'connect.verify.title' | transloco"
          [body]="'connect.verify.body' | transloco"
        />
        <button
          appButton
          type="button"
          size="block"
          class="mt-auto"
          data-testid="connect.verifyAction"
          (click)="fix('verify')"
        >
          {{ 'connect.verify.action' | transloco }}
        </button>
      }
      @case ('household') {
        <app-empty-state
          data-testid="connect.household"
          icon="house"
          [title]="'connect.household.title' | transloco"
          [body]="'connect.household.body' | transloco"
        />
        <button
          appButton
          type="button"
          size="block"
          class="mt-auto"
          data-testid="connect.householdAction"
          (click)="fix('household')"
        >
          {{ 'connect.household.action' | transloco }}
        </button>
      }
      @case ('inactive') {
        <app-empty-state
          data-testid="connect.inactive"
          icon="circle-alert"
          [title]="'connect.inactive.title' | transloco"
          [body]="'connect.inactive.body' | transloco"
        />
        <button
          appButton
          type="button"
          size="block"
          variant="secondary"
          class="mt-auto"
          data-testid="connect.home"
          (click)="goHome()"
        >
          {{ 'connect.home' | transloco }}
        </button>
      }
      @default {
        <h1 class="text-title text-ink-1">{{ 'connect.title' | transloco }}</h1>

        @if (who(); as asking) {
          <app-card class="mt-4 gap-2!" data-testid="connect.request">
            <p
              class="flex items-start gap-2 text-body-strong text-ink-1"
              data-testid="connect.who"
              [attr.data-trust]="request()?.trust"
            >
              @if (asking.caution) {
                <app-icon name="triangle-alert" class="mt-0.5 shrink-0 text-status-warning" />
              }
              <span>{{ asking.key | transloco: asking.params }}</span>
            </p>
            @if (!asking.caution) {
              <p class="text-body text-ink-2" data-testid="connect.started">
                {{ 'connect.started' | transloco }}
              </p>
            }
            <div class="flex flex-wrap items-baseline gap-x-2 border-t border-line pt-2">
              <span class="text-caption text-ink-3">{{ 'connect.host' | transloco }}</span>
              <span class="text-body break-all text-ink-1" data-testid="connect.host">{{
                request()?.redirectHost
              }}</span>
            </div>
          </app-card>
        }

        <h2 class="mt-4 text-body-strong text-ink-1" data-testid="connect.canSee">
          {{ access().heading | transloco }}
        </h2>
        <ul class="mt-2 flex flex-col gap-2" data-testid="connect.scopes">
          @for (line of scopeLines; track line.key) {
            <li class="flex items-start gap-3 text-body text-ink-1">
              <app-icon [name]="line.icon" class="mt-0.5 shrink-0 text-ink-2" />
              <span>{{ line.key | transloco }}</span>
            </li>
          }
          <li class="flex items-start gap-3 text-body text-ink-1" data-testid="connect.access">
            <app-icon [name]="access().icon" class="mt-0.5 shrink-0 text-ink-2" />
            <span>{{ access().line | transloco }}</span>
          </li>
        </ul>
        <app-checkbox
          class="mt-2 border-t border-line"
          data-testid="connect.write"
          [disabled]="busy() !== null || leaving()"
          [(checked)]="write"
        >
          <span class="flex flex-col">
            <span>{{ 'connect.write.label' | transloco }}</span>
            <span class="text-caption text-ink-3" data-testid="connect.writeHint">{{
              'connect.write.hint' | transloco
            }}</span>
          </span>
        </app-checkbox>
        <app-checkbox
          class="border-t border-line"
          data-testid="connect.import"
          [disabled]="busy() !== null || leaving()"
          [(checked)]="allowImport"
        >
          <span class="flex flex-col">
            <span>{{ 'connect.import.label' | transloco }}</span>
            <span class="text-caption text-ink-3" data-testid="connect.importHint">{{
              'connect.import.hint' | transloco
            }}</span>
          </span>
        </app-checkbox>
        <p class="mt-1 text-caption text-ink-2" data-testid="connect.provider">
          {{ access().provider | transloco }}
        </p>
        @if (email(); as address) {
          <p class="mt-1 text-caption text-ink-3" data-testid="connect.account">
            {{ 'connect.account' | transloco: { email: address } }}
          </p>
        }

        <!-- Both answers in one bar: on a screen too short for the facts they scroll
             above it, and Cancel stays as easy to reach as Allow. -->
        <div class="min-h-2 flex-1"></div>
        <div
          class="sticky bottom-0 mb-[calc(-1*max(24px,var(--safe-bottom)))] flex flex-col gap-1 border-t border-line bg-surface-0 pt-2 pb-[max(16px,var(--safe-bottom))]"
          data-testid="connect.actions"
        >
          @if (failure(); as message) {
            <app-banner
              class="mb-1"
              data-testid="connect.error"
              status="critical"
              [message]="message.key | transloco: message.params ?? {}"
            />
          }
          @if (leaving()) {
            <p role="status" class="sr-only">{{ 'connect.leaving' | transloco }}</p>
          }
          <button
            appButton
            type="button"
            size="block"
            data-testid="connect.approve"
            [disabled]="busy() !== null || leaving()"
            [loading]="busy() === 'approve'"
            (click)="decide('approve')"
          >
            {{ access().approve | transloco }}
          </button>
          <button
            appButton
            type="button"
            variant="ghost"
            data-testid="connect.cancel"
            [disabled]="busy() !== null || leaving()"
            [loading]="busy() === 'deny'"
            (click)="decide('deny')"
          >
            {{ 'connect.cancel' | transloco }}
          </button>
        </div>
      }
    }
  `,
  host: { class: 'flex flex-1 flex-col' },
})
export default class ConnectPage implements OnInit {
  private readonly api = inject(OauthApi)
  private readonly session = inject(SessionStore)
  private readonly router = inject(Router)
  private readonly route = inject(ActivatedRoute)
  private readonly window = inject(WINDOW)
  private readonly leaveApp = inject(LEAVE_APP)

  protected readonly scopeLines = SCOPE_LINES

  private readonly requestId = signal<string | null>(null)
  protected readonly request = signal<ConsentRequest | null>(null)
  private readonly phase = signal<'loading' | 'failed' | 'expired' | 'loaded'>('loading')
  /** A 403 on approve that the session did not show yet (a stale session). */
  private readonly refused = signal<Blocker | null>(null)
  protected readonly failure = signal<Message | null>(null)
  protected readonly busy = signal<'approve' | 'deny' | null>(null)
  /** Approved or cancelled: the browser is on its way to the client. */
  protected readonly leaving = signal(false)
  /** The "add and categorise" switch: off unless the person turns it on. */
  protected readonly write = signal(false)
  /** The "import bank files" switch: off unless the person turns it on. */
  protected readonly allowImport = signal(false)
  protected readonly access = computed(() => consentAccess(this.write(), this.allowImport()))

  private readonly sessionBlocker = computed<Blocker | null>(() => {
    if (!this.session.isVerified()) {
      return 'verify'
    }
    if (!this.session.hasHousehold()) {
      return 'household'
    }
    return this.session.isPendingDeletion() ? 'inactive' : null
  })

  protected readonly view = computed<View>(() => {
    const phase = this.phase()
    if (phase !== 'loaded') {
      return phase
    }
    return this.refused() ?? this.sessionBlocker() ?? 'ready'
  })

  protected readonly who = computed(() => {
    const request = this.request()
    return request ? whoIsAsking(request, this.write(), this.allowImport()) : null
  })

  protected readonly email = computed(() => this.session.user()?.email ?? '')

  ngOnInit(): void {
    this.requestId.set(this.route.snapshot.queryParamMap.get('request'))
    void this.load()
  }

  protected async load(): Promise<void> {
    const requestId = this.requestId()
    if (!requestId) {
      this.expire()
      return
    }
    this.phase.set('loading')
    this.failure.set(null)
    try {
      this.request.set(await this.api.request(requestId))
      this.phase.set('loaded')
    } catch (error) {
      const failure = toApiError(error)
      if (hasStatus(failure, 404)) {
        this.expire()
        return
      }
      this.failure.set(failureMessage(failure))
      this.phase.set('failed')
    }
  }

  /** Approve or cancel; either way the browser goes back to the client. */
  protected async decide(decision: 'approve' | 'deny'): Promise<void> {
    const requestId = this.requestId()
    if (!requestId || this.busy() || this.leaving()) {
      return
    }
    this.busy.set(decision)
    this.failure.set(null)
    try {
      const redirectUrl =
        decision === 'approve'
          ? await this.api.approve(requestId, { write: this.write(), import: this.allowImport() })
          : await this.api.deny(requestId)
      clearPendingConnect(this.window)
      this.leaving.set(true)
      this.leaveApp(redirectUrl)
    } catch (error) {
      this.refuse(toApiError(error))
    } finally {
      this.busy.set(null)
    }
  }

  /** Goes where the blocker is fixed; that screen comes back here afterwards. */
  protected async fix(blocker: Exclude<Blocker, 'inactive'>): Promise<void> {
    const requestId = this.requestId()
    if (requestId) {
      savePendingConnect(this.window, requestId)
    }
    await this.router.navigateByUrl(BLOCKER_PATHS[blocker])
  }

  protected async goHome(): Promise<void> {
    clearPendingConnect(this.window)
    await this.router.navigateByUrl(this.session.homePath())
  }

  private refuse(failure: ApiError): void {
    if (hasStatus(failure, 404)) {
      this.expire()
      return
    }
    const blocker =
      failure.kind === 'forbidden' && failure.code ? BLOCKER_CODES[failure.code] : null
    if (blocker) {
      this.refused.set(blocker)
      // The session on screen was stale: read it again for the next screens.
      void this.session.refresh()
      return
    }
    this.failure.set(failureMessage(failure))
  }

  private expire(): void {
    clearPendingConnect(this.window)
    this.phase.set('expired')
  }
}
