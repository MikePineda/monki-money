import { Component, signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { Router, provideRouter } from '@angular/router'
import { RouterTestingHarness } from '@angular/router/testing'
import { i18nTesting, i18nTestingProviders } from '../../../testing/i18n-testing'
import { aMe, httpError, networkError, type SessionKind } from '../../../testing/session-fixtures'
import type { Me } from '../../core/auth/auth.api'
import { SessionStore } from '../../core/auth/session.store'
import { OauthApi, type ConsentRequest } from '../../core/oauth/oauth.api'
import { PENDING_CONNECT_KEY } from '../../core/oauth/pending-connect'
import { LEAVE_APP } from '../../core/platform/window.token'
import ConnectPage from './connect.page'

@Component({ template: '<p>landed</p>' })
class Landing {}

const REQUEST_ID = 'mm_rq_synthetic0123456789'

function aRequest(overrides: Partial<ConsentRequest> = {}): ConsentRequest {
  return {
    clientName: 'Claude',
    displayName: 'Claude',
    trust: 'known',
    redirectHost: 'claude.ai',
    scopes: ['read'],
    expiresAt: '2026-12-20T10:15:00.000Z',
    ...overrides,
  } as ConsentRequest
}

interface Setup {
  request?: () => Promise<ConsentRequest>
  approve?: () => Promise<string>
  kind?: SessionKind
  lang?: 'en' | 'es'
  url?: string
}

describe('ConnectPage', () => {
  let api: Record<'request' | 'approve' | 'deny', ReturnType<typeof vi.fn>>
  let leave: ReturnType<typeof vi.fn>
  let me: ReturnType<typeof signal<Me>>
  let refresh: ReturnType<typeof vi.fn>

  async function setup(options: Setup = {}) {
    api = {
      request: vi.fn(options.request ?? (async () => aRequest())),
      approve: vi.fn(options.approve ?? (async () => 'https://claude.ai/cb?code=mm_ac_x')),
      deny: vi.fn(async () => 'https://claude.ai/cb?error=access_denied'),
    }
    leave = vi.fn()
    me = signal(aMe(options.kind ?? 'owner'))
    refresh = vi.fn(async () => undefined)
    const session = {
      user: () => me().user,
      isVerified: () => Boolean(me().user.emailVerifiedAt),
      hasHousehold: () => me().household !== null,
      isPendingDeletion: () => me().household?.status === 'pending_deletion',
      homePath: () => '/month',
      refresh,
    }
    TestBed.configureTestingModule({
      imports: [i18nTesting({ lang: options.lang ?? 'en' })],
      providers: [
        i18nTestingProviders(),
        provideRouter([
          { path: 'connect', component: ConnectPage },
          { path: '**', component: Landing },
        ]),
        { provide: OauthApi, useValue: api },
        { provide: SessionStore, useValue: session },
        { provide: LEAVE_APP, useValue: leave },
      ],
    })
    const harness = await RouterTestingHarness.create(
      options.url ?? `/connect?request=${REQUEST_ID}`
    )
    const root = harness.fixture.nativeElement as HTMLElement
    const find = (id: string) => root.querySelector<HTMLElement>(`[data-testid="connect.${id}"]`)
    const settled = () => vi.waitFor(() => expect(find('loading')).toBeNull(), { timeout: 2000 })
    await settled()
    await harness.fixture.whenStable()
    return { harness, root, find }
  }

  afterEach(() => sessionStorage.clear())

  it('test_claude_is_named_with_where_the_answer_goes_and_what_it_can_read', async () => {
    const { find } = await setup()

    expect(api.request).toHaveBeenCalledWith(REQUEST_ID)
    expect(find('who')?.textContent).toContain('Claude wants to read your monkimoney.')
    expect(find('host')?.textContent?.trim()).toBe('claude.ai')
    const scopes = find('scopes')?.textContent ?? ''
    expect(scopes).toContain('Household movements, balances and goals')
    expect(scopes).toContain('Your own private movements in full')
    expect(scopes).toContain(
      "of your partner's, only the date, amount, account and who paid, never what it was for"
    )
    expect(scopes).toContain('Read only')
    expect(find('provider')?.textContent).toContain("that assistant's provider")
    expect(find('account')?.textContent).toContain('sam@example.test')
  })

  it('test_a_client_it_recognises_still_asks_whether_the_person_started_this', async () => {
    const started = 'Only continue if you started this yourself.'
    const { find } = await setup()
    expect(find('started')?.textContent?.trim()).toBe(started)

    TestBed.resetTestingModule()
    const local = await setup({
      request: async () =>
        aRequest({ trust: 'local', displayName: 'Inspector', redirectHost: '127.0.0.1' }),
    })
    expect(local.find('started')?.textContent?.trim()).toBe(started)

    // An unknown host's warning already says it: once, not twice.
    TestBed.resetTestingModule()
    const unknown = await setup({
      request: async () => aRequest({ trust: 'unknown', redirectHost: 'evil.example.com' }),
    })
    expect(unknown.find('who')?.textContent).toContain(started)
    expect(unknown.find('started')).toBeNull()
  })

  it('test_a_loopback_client_is_a_program_on_this_device', async () => {
    const { find } = await setup({
      request: async () =>
        aRequest({ trust: 'local', displayName: 'Inspector', redirectHost: '127.0.0.1' }),
    })

    expect(find('who')?.textContent).toContain('A program on this device')
    expect(find('host')?.textContent?.trim()).toBe('127.0.0.1')
  })

  it('test_an_unknown_host_is_shown_plainly_and_never_by_its_claimed_name', async () => {
    const { find } = await setup({
      request: async () =>
        aRequest({ trust: 'unknown', displayName: 'Claude', redirectHost: 'evil.example.com' }),
    })

    expect(find('who')?.textContent).toContain('monkimoney cannot confirm who is asking')
    expect(find('who')?.textContent).not.toContain('Claude')
    expect(find('who')?.querySelector('app-icon')).not.toBeNull()
    expect(find('host')?.textContent?.trim()).toBe('evil.example.com')
  })

  it('test_nothing_is_approved_without_the_tap', async () => {
    await setup()

    expect(api.approve).not.toHaveBeenCalled()
    expect(api.deny).not.toHaveBeenCalled()
    expect(leave).not.toHaveBeenCalled()
  })

  it('test_approve_goes_to_the_clients_redirect_and_forgets_the_waiting_request', async () => {
    sessionStorage.setItem(PENDING_CONNECT_KEY, REQUEST_ID)
    const { find } = await setup()

    find('approve')?.click()

    await vi.waitFor(() => expect(leave).toHaveBeenCalledWith('https://claude.ai/cb?code=mm_ac_x'))
    expect(api.approve).toHaveBeenCalledWith(REQUEST_ID, { write: false, import: false })
    expect(sessionStorage.getItem(PENDING_CONNECT_KEY)).toBeNull()
    expect(find('approve')?.hasAttribute('disabled')).toBe(true)
  })

  it('test_cancel_denies_and_goes_back_to_the_client', async () => {
    const { find } = await setup()

    find('cancel')?.click()

    await vi.waitFor(() =>
      expect(leave).toHaveBeenCalledWith('https://claude.ai/cb?error=access_denied')
    )
    expect(api.deny).toHaveBeenCalledWith(REQUEST_ID)
    expect(api.approve).not.toHaveBeenCalled()
  })

  it('test_an_unknown_or_expired_request_says_to_start_again_from_the_assistant', async () => {
    sessionStorage.setItem(PENDING_CONNECT_KEY, REQUEST_ID)
    const { find } = await setup({
      request: async () => {
        throw httpError(404, { code: 'E_OAUTH_REQUEST_NOT_FOUND' })
      },
    })

    expect(find('expired')?.textContent).toContain('Start again from the assistant.')
    expect(find('approve')).toBeNull()
    expect(sessionStorage.getItem(PENDING_CONNECT_KEY)).toBeNull()
  })

  it('test_a_missing_request_id_is_the_same_dead_end', async () => {
    const { find } = await setup({ url: '/connect' })

    expect(find('expired')).not.toBeNull()
    expect(api.request).not.toHaveBeenCalled()
  })

  it('test_a_request_answered_meanwhile_turns_into_the_dead_end_on_approve', async () => {
    const { find } = await setup({
      approve: async () => {
        throw httpError(404, { code: 'E_OAUTH_REQUEST_NOT_FOUND' })
      },
    })

    find('approve')?.click()

    await vi.waitFor(() => expect(find('expired')).not.toBeNull())
    expect(leave).not.toHaveBeenCalled()
  })

  it('test_no_connection_offers_a_retry', async () => {
    let calls = 0
    const { find, harness } = await setup({
      request: async () => {
        calls += 1
        if (calls === 1) {
          throw networkError()
        }
        return aRequest()
      },
    })
    expect(find('failed')).not.toBeNull()

    find('failed')?.querySelector<HTMLButtonElement>('button')?.click()
    await harness.fixture.whenStable()

    await vi.waitFor(() => expect(find('approve')).not.toBeNull())
  })

  it('test_a_failed_answer_is_explained_next_to_the_two_buttons', async () => {
    const { find, harness } = await setup({
      approve: async () => {
        throw networkError()
      },
    })

    find('approve')?.click()
    await harness.fixture.whenStable()

    // In the bar that stays on screen, never scrolled away under it.
    await vi.waitFor(() => expect(find('error')).not.toBeNull())
    expect(find('actions')?.contains(find('error'))).toBe(true)
    expect(find('actions')?.contains(find('cancel'))).toBe(true)
  })

  it('test_an_unverified_email_leads_to_verification_and_remembers_the_request', async () => {
    const { find } = await setup({ kind: 'unverified' })
    expect(find('approve')).toBeNull()

    find('verifyAction')?.click()

    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/verify-email'))
    expect(sessionStorage.getItem(PENDING_CONNECT_KEY)).toBe(REQUEST_ID)
  })

  it('test_no_household_leads_to_creating_one_and_remembers_the_request', async () => {
    const { find } = await setup({ kind: 'noHousehold' })

    find('householdAction')?.click()

    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/household/new'))
    expect(sessionStorage.getItem(PENDING_CONNECT_KEY)).toBe(REQUEST_ID)
  })

  it('test_a_household_scheduled_for_deletion_cannot_connect', async () => {
    const { find } = await setup({ kind: 'pendingDeletion' })

    expect(find('inactive')).not.toBeNull()
    expect(find('approve')).toBeNull()
  })

  it('test_a_403_from_a_stale_session_shows_the_way_forward_and_rereads_it', async () => {
    const { find } = await setup({
      approve: async () => {
        throw httpError(403, { code: 'E_NO_HOUSEHOLD' })
      },
    })

    find('approve')?.click()

    await vi.waitFor(() => expect(find('household')).not.toBeNull())
    expect(refresh).toHaveBeenCalled()
    expect(leave).not.toHaveBeenCalled()
  })

  it('test_speaks_spanish', async () => {
    const { find } = await setup({ lang: 'es' })

    expect(find('who')?.textContent).toContain('Claude quiere leer tu monkimoney.')
    expect(find('started')?.textContent).toContain('Continúa solo si tú lo iniciaste.')
    expect(find('scopes')?.textContent).toContain(
      'Tus movimientos privados completos; de los de tu pareja, solo fecha, monto, cuenta y quién pagó, nunca en qué fue'
    )
    expect(find('approve')?.textContent).toContain('Permitir lectura')
    expect(find('write')?.textContent).toContain('También puede registrar y editar')
    expect(find('writeHint')?.textContent?.trim()).toBe(
      'Puede registrar y editar movimientos, transferencias, recibos de pago, metas, cuentas, categorías, reglas, pagos recurrentes, etiquetas, tu perfil y tus notificaciones. Nunca puede borrar nada ni cambiar contraseñas, correo, inicio de sesión, conexiones ni personas.'
    )
  })

  it('test_in_spanish_the_switch_on_says_it_will_read_and_edit', async () => {
    const { find, harness } = await setup({ lang: 'es' })

    find('write')?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click()
    await harness.fixture.whenStable()

    expect(find('who')?.textContent?.trim()).toBe('Claude quiere leer y editar tu monkimoney.')
    expect(find('canSee')?.textContent?.trim()).toBe('Podrá ver, registrar y editar')
    expect(find('provider')?.textContent).toContain('Lo que lea o cambie')
  })

  it('test_the_switch_to_add_and_edit_starts_off_and_approve_asks_for_read_only', async () => {
    const { find } = await setup()
    const toggle = find('write')?.querySelector<HTMLInputElement>('input[type="checkbox"]')

    expect(toggle).not.toBeNull()
    expect(toggle?.checked).toBe(false)
    expect(find('write')?.textContent).toContain('It can also add and edit')
    expect(find('writeHint')?.textContent?.trim()).toBe(
      'It can add and edit movements, transfers, payslips, goals, accounts, categories, rules, recurring payments, tags, your profile and your notifications. It can never delete anything or change passwords, email, sign-in, connections or people.'
    )
    expect(find('scopes')?.textContent).toContain(
      'Read only: it cannot add, change or delete anything'
    )
    expect(find('approve')?.textContent?.trim()).toBe('Allow read access')
    expect(find('who')?.textContent?.trim()).toBe('Claude wants to read your monkimoney.')
    expect(find('canSee')?.textContent?.trim()).toBe('It will be able to see')
    expect(find('access')?.querySelector('[data-icon]')?.getAttribute('data-icon')).toBe('lock')
    expect(find('provider')?.textContent?.trim()).toBe(
      "What it reads goes to that assistant's provider, under its terms. You can disconnect it any time in Settings."
    )

    find('approve')?.click()

    await vi.waitFor(() => expect(leave).toHaveBeenCalled())
    expect(api.approve).toHaveBeenCalledWith(REQUEST_ID, { write: false, import: false })
  })

  it('test_switching_it_on_drops_read_only_and_approve_asks_to_edit_too', async () => {
    const { find, harness } = await setup()
    const toggle = find('write')?.querySelector<HTMLInputElement>('input[type="checkbox"]')

    toggle?.click()
    await harness.fixture.whenStable()

    expect(toggle?.checked).toBe(true)
    const scopes = find('scopes')?.textContent ?? ''
    expect(scopes).not.toContain('Read only')
    expect(scopes).toContain('Read and edit: it can never delete anything')
    expect(find('approve')?.textContent?.trim()).toBe('Allow read and edit')
    expect(find('who')?.textContent?.trim()).toBe('Claude wants to read and edit your monkimoney.')
    expect(find('canSee')?.textContent?.trim()).toBe('It will be able to see, add and edit')
    expect(find('access')?.querySelector('[data-icon]')?.getAttribute('data-icon')).toBe('pencil')
    expect(find('provider')?.textContent?.trim()).toBe(
      "What it reads or changes goes through that assistant's provider, under its terms. You can disconnect it any time in Settings."
    )

    find('approve')?.click()

    await vi.waitFor(() => expect(leave).toHaveBeenCalled())
    expect(api.approve).toHaveBeenCalledWith(REQUEST_ID, { write: true, import: false })
  })

  const IMPORT_HINT =
    "It can upload a bank file, answer the import's questions and confirm the import once you say yes in the chat. To do that it sees each row's bank text, including the card's last digits. It can never delete, discard or undo an import."

  it('test_the_import_switch_starts_off_with_its_own_hint', async () => {
    const { find } = await setup()
    const toggle = find('import')?.querySelector<HTMLInputElement>('input[type="checkbox"]')

    expect(toggle).not.toBeNull()
    expect(toggle?.checked).toBe(false)
    expect(find('import')?.textContent).toContain('It can also import bank files and confirm them')
    expect(find('importHint')?.textContent?.trim()).toBe(IMPORT_HINT)
  })

  it('test_switching_only_import_on_says_read_and_import_and_approve_sends_import_alone', async () => {
    const { find, harness } = await setup()

    find('import')?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click()
    await harness.fixture.whenStable()

    const scopes = find('scopes')?.textContent ?? ''
    expect(scopes).not.toContain('Read only')
    expect(scopes).not.toContain('Read and edit')
    expect(scopes).toContain('Read and import: it can never delete, discard or undo an import')
    expect(find('approve')?.textContent?.trim()).toBe('Allow read and import')
    expect(find('who')?.textContent?.trim()).toBe(
      'Claude wants to read your monkimoney and import bank files.'
    )
    expect(find('canSee')?.textContent?.trim()).toBe('It will be able to see and import')
    expect(find('access')?.querySelector('[data-icon]')?.getAttribute('data-icon')).toBe('file-up')
    expect(find('provider')?.textContent?.trim()).toBe(
      "What it reads or imports goes through that assistant's provider, under its terms. You can disconnect it any time in Settings."
    )

    find('approve')?.click()

    await vi.waitFor(() => expect(leave).toHaveBeenCalled())
    expect(api.approve).toHaveBeenCalledWith(REQUEST_ID, { write: false, import: true })
  })

  it('test_both_switches_on_say_read_edit_and_import_and_approve_sends_both', async () => {
    const { find, harness } = await setup()

    find('write')?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click()
    find('import')?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click()
    await harness.fixture.whenStable()

    expect(find('scopes')?.textContent).toContain(
      'Read, edit and import: it can never delete anything, or discard or undo an import'
    )
    expect(find('approve')?.textContent?.trim()).toBe('Allow read, edit and import')
    expect(find('who')?.textContent?.trim()).toBe(
      'Claude wants to read and edit your monkimoney and import bank files.'
    )
    expect(find('canSee')?.textContent?.trim()).toBe('It will be able to see, add, edit and import')
    expect(find('provider')?.textContent).toContain('What it reads, changes or imports')

    find('approve')?.click()

    await vi.waitFor(() => expect(leave).toHaveBeenCalled())
    expect(api.approve).toHaveBeenCalledWith(REQUEST_ID, { write: true, import: true })
  })

  it('test_switching_import_off_again_goes_back_to_the_wording_of_the_write_switch', async () => {
    const { find, harness } = await setup()
    const importToggle = find('import')?.querySelector<HTMLInputElement>('input[type="checkbox"]')

    importToggle?.click()
    await harness.fixture.whenStable()
    importToggle?.click()
    await harness.fixture.whenStable()

    expect(find('approve')?.textContent?.trim()).toBe('Allow read access')
    expect(find('scopes')?.textContent).toContain('Read only')
  })

  it('test_in_spanish_the_import_switch_reads_in_the_apps_voice', async () => {
    const { find, harness } = await setup({ lang: 'es' })

    expect(find('import')?.textContent).toContain(
      'También puede importar archivos del banco y confirmarlos'
    )
    expect(find('importHint')?.textContent?.trim()).toBe(
      'Puede subir un archivo del banco, responder las preguntas de la importación y confirmarla cuando digas que sí en el chat. Para eso ve el texto del banco de cada fila, incluidos los últimos dígitos de la tarjeta. Nunca puede borrar, descartar ni deshacer una importación.'
    )

    find('import')?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click()
    await harness.fixture.whenStable()

    expect(find('who')?.textContent?.trim()).toBe(
      'Claude quiere leer tu monkimoney e importar archivos del banco.'
    )
    expect(find('canSee')?.textContent?.trim()).toBe('Podrá ver e importar')
    expect(find('approve')?.textContent?.trim()).toBe('Permitir lectura e importación')
    expect(find('scopes')?.textContent).toContain(
      'Lectura e importación: nunca puede borrar, descartar ni deshacer una importación'
    )
  })

  it('test_in_spanish_every_switch_combination_has_its_own_summary_and_allow_button', async () => {
    const { find, harness } = await setup({ lang: 'es' })
    const toggle = (name: string) =>
      find(name)?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click()
    const shown = () => ({
      approve: find('approve')?.textContent?.trim(),
      scopes: find('scopes')?.textContent ?? '',
    })

    expect(shown().approve).toBe('Permitir lectura')
    expect(shown().scopes).toContain('Solo lectura: no puede agregar, cambiar ni borrar nada')

    toggle('write')
    await harness.fixture.whenStable()
    expect(shown().approve).toBe('Permitir lectura y edición')
    expect(shown().scopes).toContain('Lectura y edición: nunca puede borrar nada')

    toggle('import')
    await harness.fixture.whenStable()
    expect(shown().approve).toBe('Permitir lectura, edición e importación')
    expect(shown().scopes).toContain(
      'Lectura, edición e importación: nunca puede borrar nada, ni descartar o deshacer una importación'
    )
    expect(find('who')?.textContent?.trim()).toBe(
      'Claude quiere leer y editar tu monkimoney e importar archivos del banco.'
    )
  })
})
