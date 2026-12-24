import { signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { i18nTesting, i18nTestingProviders } from '../../../../testing/i18n-testing'
import { aHousehold, httpError, networkError } from '../../../../testing/session-fixtures'
import type { OauthConnection } from '../../../core/api/api-types'
import { ConfigStore } from '../../../core/auth/config.store'
import { SessionStore } from '../../../core/auth/session.store'
import { OauthApi } from '../../../core/oauth/oauth.api'
import { WINDOW } from '../../../core/platform/window.token'
import { ToastStore } from '../../../core/ui/toast.store'
import { APP_LOCALE } from '../../../shared/ui/app-locale.token'
import { BottomSheetService } from '../../../shared/ui/bottom-sheet/bottom-sheet.service'
import { ConnectionsSectionComponent } from './connections-section.component'

const HOUR = 60 * 60 * 1000

/** Claude, approved on 1 Dec and used two hours ago, and a local tool never used. */
const CONNECTIONS: OauthConnection[] = [
  {
    id: 7,
    displayName: 'Claude',
    trust: 'known',
    host: 'claude.ai',
    scopes: ['read'],
    createdAt: '2026-12-01T03:00:00.000Z',
    lastUsedAt: new Date(Date.now() - 2 * HOUR).toISOString(),
  },
  {
    id: 8,
    displayName: 'Inspector',
    trust: 'local',
    host: '127.0.0.1',
    scopes: ['read', 'write'],
    createdAt: '2026-11-20T03:00:00.000Z',
    lastUsedAt: null,
  },
] as OauthConnection[]

interface Render {
  mcpEnabled?: boolean
  list?: () => Promise<OauthConnection[]>
  disconnect?: () => Promise<void>
  setWrite?: (id: number, write: boolean) => Promise<OauthConnection>
  clipboard?: Partial<Clipboard>
  lang?: 'en' | 'es'
}

describe('ConnectionsSectionComponent', () => {
  let api: Record<'connections' | 'disconnect' | 'setWrite', ReturnType<typeof vi.fn>>
  let toasts: { show: ReturnType<typeof vi.fn> }

  async function render(options: Render = {}) {
    api = {
      connections: vi.fn(options.list ?? (async () => CONNECTIONS)),
      disconnect: vi.fn(options.disconnect ?? (async () => undefined)),
      setWrite: vi.fn(
        options.setWrite ??
          (async (id: number, write: boolean) => {
            const connection = CONNECTIONS.find((listed) => listed.id === id) as OauthConnection
            return { ...connection, scopes: write ? ['read', 'write'] : ['read'] }
          })
      ),
    }
    toasts = { show: vi.fn() }
    const config = signal({ registrationOpen: false, mcpEnabled: options.mcpEnabled ?? true })
    const view = {
      navigator: { clipboard: options.clipboard ?? { writeText: vi.fn(async () => undefined) } },
    }
    TestBed.configureTestingModule({
      imports: [i18nTesting({ lang: options.lang ?? 'en' })],
      providers: [
        i18nTestingProviders(),
        { provide: OauthApi, useValue: api },
        { provide: ToastStore, useValue: toasts },
        { provide: WINDOW, useValue: view },
        { provide: APP_LOCALE, useValue: signal(options.lang === 'es' ? 'es-MX' : 'en-AU') },
        { provide: SessionStore, useValue: { household: signal(aHousehold()) } },
        {
          provide: ConfigStore,
          useValue: { config, load: vi.fn(async () => config()) },
        },
      ],
    })
    const fixture = TestBed.createComponent(ConnectionsSectionComponent)
    fixture.detectChanges()
    await fixture.whenStable()
    const root = fixture.nativeElement as HTMLElement
    const find = (id: string) => root.querySelector<HTMLElement>(`[data-testid="${id}"]`)
    const all = (id: string) => [...root.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)]
    if (options.mcpEnabled !== false) {
      await vi.waitFor(() => {
        expect(find('settings.connections')).not.toBeNull()
        expect(find('connections.loading')).toBeNull()
      })
    }
    return { fixture, root, find, all, view }
  }

  const toggle = (root: HTMLElement, id: number) =>
    root.querySelector<HTMLInputElement>(
      `[data-testid="connections.item.${id}"] [data-testid="connections.write"] input[type="checkbox"]`
    )
  const access = (root: HTMLElement, id: number) =>
    root
      .querySelector(`[data-testid="connections.item.${id}"] [data-testid="connections.access"]`)
      ?.textContent?.trim()

  const confirmButton = (answer: 'yes' | 'no') =>
    document.querySelector<HTMLButtonElement>(`[data-testid="confirm.${answer}"]`)

  afterEach(() => TestBed.inject(BottomSheetService).closeAll())

  it('test_hidden_and_silent_while_the_connector_is_switched_off', async () => {
    const { find } = await render({ mcpEnabled: false })

    expect(find('settings.connections')).toBeNull()
    expect(api.connections).not.toHaveBeenCalled()
  })

  it('test_shows_the_server_url_of_this_origin_and_the_steps_for_claude', async () => {
    const { find } = await render()

    expect(find('connections.url')?.textContent?.trim()).toBe(`${location.origin}/mcp`)
    const steps = find('connections.steps')?.querySelectorAll('li') ?? []
    expect(steps).toHaveLength(3)
    expect(steps[0]?.textContent).toContain('Settings > Connectors')
    expect(steps[1]?.textContent).toContain('Add custom connector')
  })

  it('test_copy_puts_the_url_on_the_clipboard_and_says_so', async () => {
    const { find, view, fixture } = await render()

    find('connections.copy')?.click()
    await fixture.whenStable()

    await vi.waitFor(() =>
      expect(toasts.show).toHaveBeenCalledWith({ messageKey: 'connections.copied', status: 'good' })
    )
    expect(view.navigator.clipboard.writeText).toHaveBeenCalledWith(`${location.origin}/mcp`)
  })

  it('test_a_refused_copy_says_to_copy_by_hand', async () => {
    const { find } = await render({
      clipboard: {
        writeText: vi.fn(async () => {
          throw new Error('denied')
        }),
      },
    })

    find('connections.copy')?.click()

    await vi.waitFor(() =>
      expect(toasts.show).toHaveBeenCalledWith({
        messageKey: 'connections.copyFailed',
        status: 'warning',
      })
    )
  })

  it('test_lists_each_connection_with_since_when_and_last_used', async () => {
    const { find } = await render()

    const claude = find('connections.item.7')?.textContent ?? ''
    expect(claude).toContain('Claude')
    expect(claude).toContain('Connected 1 Dec 2026')
    expect(claude).toContain('used 2 hours ago')
    expect(find('connections.item.8')?.textContent).toContain('not used yet')
  })

  it('test_anything_but_claude_also_shows_its_host_beside_the_name_it_picked', async () => {
    const { find } = await render()

    expect(find('connections.item.7')?.querySelector('[data-testid="connections.host"]')).toBeNull()
    expect(
      find('connections.item.8')?.querySelector('[data-testid="connections.host"]')?.textContent
    ).toBe('127.0.0.1')
  })

  it('test_an_empty_list_says_nothing_is_connected_yet', async () => {
    const { find } = await render({ list: async () => [] })

    expect(find('connections.empty')?.textContent).toContain('No assistant connected yet.')
  })

  it('test_a_failed_load_offers_a_retry', async () => {
    let calls = 0
    const { find, fixture } = await render({
      list: async () => {
        calls += 1
        if (calls === 1) {
          throw networkError()
        }
        return CONNECTIONS
      },
    })
    expect(find('connections.failed')).not.toBeNull()

    find('connections.failed')?.querySelector<HTMLButtonElement>('button')?.click()
    await fixture.whenStable()

    await vi.waitFor(() => expect(find('connections.item.7')).not.toBeNull())
  })

  it('test_disconnect_asks_first_and_keeps_the_connection_when_declined', async () => {
    const { all, find } = await render()

    all('connections.disconnect')[0]?.click()
    await vi.waitFor(() =>
      // The title never carries the name: a long host would be cut there.
      expect(document.querySelector('.mm-sheet-panel h2')?.textContent?.trim()).toBe(
        'Disconnect this assistant?'
      )
    )
    expect(document.querySelector('[data-testid="confirm.body"]')?.textContent).toContain(
      'Claude loses access to your monkimoney at once.'
    )
    confirmButton('no')?.click()

    await vi.waitFor(() => expect(confirmButton('no')).toBeNull())
    expect(api.disconnect).not.toHaveBeenCalled()
    expect(find('connections.item.7')).not.toBeNull()
  })

  it('test_confirmed_disconnect_revokes_and_drops_the_row', async () => {
    const { all, find, fixture } = await render()

    all('connections.disconnect')[0]?.click()
    await vi.waitFor(() =>
      expect(confirmButton('yes')?.getAttribute('data-variant')).toBe('destructive')
    )
    confirmButton('yes')?.click()

    await vi.waitFor(() => expect(api.disconnect).toHaveBeenCalledWith(7))
    await fixture.whenStable()
    await vi.waitFor(() => expect(find('connections.item.7')).toBeNull())
    expect(find('connections.item.8')).not.toBeNull()
    expect(toasts.show).toHaveBeenCalledWith({
      messageKey: 'connections.disconnected',
      params: { name: 'Claude' },
      status: 'good',
    })
  })

  it('test_a_connection_already_gone_just_leaves_the_list', async () => {
    const { all, find, fixture } = await render({
      disconnect: async () => {
        throw httpError(404, { code: 'E_OAUTH_CONNECTION_NOT_FOUND' })
      },
    })

    all('connections.disconnect')[0]?.click()
    await vi.waitFor(() => expect(confirmButton('yes')).not.toBeNull())
    confirmButton('yes')?.click()

    await vi.waitFor(() => expect(api.disconnect).toHaveBeenCalled())
    await fixture.whenStable()
    await vi.waitFor(() => expect(find('connections.item.7')).toBeNull())
    expect(toasts.show).not.toHaveBeenCalledWith(expect.objectContaining({ status: 'critical' }))
  })

  it('test_speaks_spanish', async () => {
    const { find, root } = await render({ lang: 'es' })

    expect(find('settings.connections')?.querySelector('h2')?.textContent).toContain('Conexiones')
    expect(find('connections.item.7')?.textContent).toContain('Conectado el 1 dic 2026')
    expect(access(root, 7)).toBe('Solo puede leer')
    expect(access(root, 8)).toBe('Puede leer y editar')
    expect(find('connections.item.7')?.textContent).toContain('También puede registrar y editar')
  })

  it('test_each_connection_says_whether_it_can_only_read_or_also_edit', async () => {
    const { root } = await render()

    expect(access(root, 7)).toBe('Can only read')
    expect(toggle(root, 7)?.checked).toBe(false)
    expect(access(root, 8)).toBe('Can read and edit')
    expect(toggle(root, 8)?.checked).toBe(true)
    expect(root.querySelector('[data-testid="connections.item.7"]')?.textContent).toContain(
      'It can also add and edit'
    )
  })

  it('test_switching_on_asks_first_and_patches_only_after_confirming', async () => {
    const { root, fixture } = await render()

    toggle(root, 7)?.click()
    await vi.waitFor(() =>
      expect(document.querySelector('.mm-sheet-panel h2')?.textContent?.trim()).toBe(
        'Allow adding and editing?'
      )
    )
    const body = document.querySelector('[data-testid="confirm.body"]')?.textContent
    expect(body?.trim()).toBe(
      "Claude can add and edit movements, transfers, payslips, goals, accounts, categories, rules, recurring payments and tags, on your movements and the household's shared ones, plus your own profile and notifications. It can never delete anything or change passwords, email, sign-in, connections or people."
    )
    expect(api.setWrite).not.toHaveBeenCalled()
    confirmButton('yes')?.click()

    await vi.waitFor(() => expect(api.setWrite).toHaveBeenCalledWith(7, true))
    await fixture.whenStable()
    await vi.waitFor(() => expect(access(root, 7)).toBe('Can read and edit'))
    expect(toggle(root, 7)?.checked).toBe(true)
  })

  it('test_the_switch_stays_off_while_the_confirmation_is_open', async () => {
    const { root, fixture } = await render()

    toggle(root, 7)?.click()
    await vi.waitFor(() => expect(confirmButton('yes')).not.toBeNull())
    await fixture.whenStable()

    expect(toggle(root, 7)?.checked).toBe(false)
    expect(
      root.querySelector(
        '[data-testid="connections.item.7"] [data-testid="connections.write"] app-icon'
      )
    ).toBeNull()
  })

  it('test_the_confirmation_names_the_connection_in_spanish_without_putting_it_in_the_title', async () => {
    const { root } = await render({ lang: 'es' })

    toggle(root, 7)?.click()
    await vi.waitFor(() =>
      expect(document.querySelector('.mm-sheet-panel h2')?.textContent?.trim()).toBe(
        '¿Permitir registrar y editar?'
      )
    )
    expect(document.querySelector('[data-testid="confirm.body"]')?.textContent?.trim()).toBe(
      'Claude podrá registrar y editar movimientos, transferencias, recibos de pago, metas, cuentas, categorías, reglas, pagos recurrentes y etiquetas, en tus movimientos y en los compartidos del hogar, además de tu perfil y tus notificaciones. Nunca podrá borrar nada ni cambiar contraseñas, correo, inicio de sesión, conexiones ni personas.'
    )
  })

  it('test_declining_the_confirmation_keeps_it_read_only', async () => {
    const { root, fixture } = await render()

    toggle(root, 7)?.click()
    await vi.waitFor(() => expect(confirmButton('no')).not.toBeNull())
    confirmButton('no')?.click()

    await vi.waitFor(() => expect(confirmButton('no')).toBeNull())
    await fixture.whenStable()
    expect(api.setWrite).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(toggle(root, 7)?.checked).toBe(false))
    expect(access(root, 7)).toBe('Can only read')
  })

  it('test_switching_off_applies_at_once_without_asking', async () => {
    const { root, fixture } = await render()

    toggle(root, 8)?.click()

    await vi.waitFor(() => expect(api.setWrite).toHaveBeenCalledWith(8, false))
    expect(confirmButton('yes')).toBeNull()
    await fixture.whenStable()
    await vi.waitFor(() => expect(access(root, 8)).toBe('Can only read'))
    expect(toggle(root, 8)?.checked).toBe(false)
  })

  it('test_a_refused_change_puts_the_switch_back_and_says_why', async () => {
    const { root, fixture } = await render({
      setWrite: async () => {
        throw networkError()
      },
    })

    toggle(root, 8)?.click()

    await vi.waitFor(() =>
      expect(toasts.show).toHaveBeenCalledWith(expect.objectContaining({ status: 'critical' }))
    )
    await fixture.whenStable()
    await vi.waitFor(() => expect(toggle(root, 8)?.checked).toBe(true))
    expect(access(root, 8)).toBe('Can read and edit')
  })

  it('test_a_connection_gone_meanwhile_leaves_the_list_when_switched', async () => {
    const { root, fixture, find } = await render({
      setWrite: async () => {
        throw httpError(404, { code: 'E_OAUTH_CONNECTION_NOT_FOUND' })
      },
    })

    toggle(root, 8)?.click()

    await vi.waitFor(() => expect(api.setWrite).toHaveBeenCalled())
    await fixture.whenStable()
    await vi.waitFor(() => expect(find('connections.item.8')).toBeNull())
    expect(toasts.show).not.toHaveBeenCalledWith(expect.objectContaining({ status: 'critical' }))
  })
})
