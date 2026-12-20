import { signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { i18nTesting, i18nTestingProviders } from '../../../../testing/i18n-testing'
import { INSTALL_CARD_DISMISSED_KEY } from '../../../core/pwa/install-card'
import { InstallService } from '../../../core/pwa/install.service'
import { InstallCardComponent } from './install-card.component'

describe('InstallCardComponent', () => {
  interface Device {
    canPrompt?: boolean
    installed?: boolean
    ios?: boolean
    lang?: 'en' | 'es'
    /** The page has no other Eme on screen, so the card may show one. */
    mascot?: boolean
  }

  let install: {
    canPrompt: ReturnType<typeof signal<boolean>>
    installed: ReturnType<typeof signal<boolean>>
    showIosHint: ReturnType<typeof signal<boolean>>
    prompt: ReturnType<typeof vi.fn>
  }

  async function render(device: Device = {}) {
    install = {
      canPrompt: signal(device.canPrompt ?? false),
      installed: signal(device.installed ?? false),
      showIosHint: signal((device.ios ?? false) && !(device.installed ?? false)),
      prompt: vi.fn(async () => 'accepted'),
    }
    TestBed.configureTestingModule({
      imports: [i18nTesting({ lang: device.lang ?? 'en' })],
      providers: [i18nTestingProviders(), { provide: InstallService, useValue: install }],
    })
    const fixture = TestBed.createComponent(InstallCardComponent)
    if (device.mascot !== undefined) {
      fixture.componentRef.setInput('mascot', device.mascot)
    }
    await fixture.whenStable()
    const root = fixture.nativeElement as HTMLElement
    return { fixture, root, card: () => root.querySelector('[data-testid="month.install"]') }
  }

  function text(root: ParentNode | null | undefined, selector: string): string {
    return root?.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
  }

  afterEach(() => localStorage.removeItem(INSTALL_CARD_DISMISSED_KEY))

  it('test_offers_to_install_when_the_browser_can_prompt', async () => {
    const { fixture, card } = await render({ canPrompt: true })

    await vi.waitFor(() => expect(text(card(), 'h2')).toBe('Put monkimoney on your home screen'))
    const button = card()?.querySelector<HTMLButtonElement>('[data-testid="month.install.action"]')
    expect(button?.textContent?.trim()).toBe('Install app')

    button?.click()
    await fixture.whenStable()

    expect(install.prompt).toHaveBeenCalledTimes(1)
  })

  it('test_on_an_iphone_it_explains_add_to_home_screen_instead', async () => {
    const { card } = await render({ ios: true })

    await vi.waitFor(() =>
      expect(text(card(), 'p')).toBe('In Safari, tap Share, then Add to Home Screen.')
    )
    expect(card()?.querySelector('[data-testid="month.install.action"]')).toBeNull()
  })

  it('test_with_the_page_allowing_it_eme_says_hello_at_48px', async () => {
    const { card } = await render({ canPrompt: true, mascot: true })

    await vi.waitFor(() => expect(card()).not.toBeNull())
    const eme = card()?.querySelectorAll('app-mascot') ?? []
    expect(eme).toHaveLength(1)
    expect(eme[0].querySelector('svg')?.getAttribute('data-pose')).toBe('hello')
    expect(eme[0].querySelector('svg')?.getAttribute('width')).toBe('48')
    // Decorative: the heading says what the card is about.
    expect(eme[0].getAttribute('aria-hidden')).toBe('true')
  })

  it('test_without_the_page_allowing_it_the_card_has_no_eme', async () => {
    const withDefault = await render({ canPrompt: true })
    await vi.waitFor(() => expect(withDefault.card()).not.toBeNull())
    expect(withDefault.card()?.querySelector('app-mascot')).toBeNull()

    TestBed.resetTestingModule()
    const refused = await render({ ios: true, mascot: false })
    await vi.waitFor(() => expect(refused.card()).not.toBeNull())
    expect(refused.card()?.querySelector('app-mascot')).toBeNull()
  })

  it('test_never_shows_inside_the_installed_app', async () => {
    const { card } = await render({ installed: true, ios: true })

    expect(card()).toBeNull()
  })

  it('test_shows_nothing_when_there_is_nothing_to_offer', async () => {
    const { card } = await render()

    expect(card()).toBeNull()
  })

  it('test_dismissing_hides_it_and_the_device_remembers', async () => {
    const first = await render({ canPrompt: true })
    await vi.waitFor(() => expect(first.card()).not.toBeNull())

    first.card()?.querySelector<HTMLButtonElement>('button[aria-label="Hide"]')?.click()
    await first.fixture.whenStable()

    expect(first.card()).toBeNull()
    expect(localStorage.getItem(INSTALL_CARD_DISMISSED_KEY)).toBe('1')

    TestBed.resetTestingModule()
    const again = await render({ canPrompt: true })
    expect(again.card()).toBeNull()
  })

  it('test_copy_switches_to_spanish', async () => {
    const { card } = await render({ canPrompt: true, lang: 'es' })

    await vi.waitFor(() =>
      expect(text(card(), 'h2')).toBe('Ten monkimoney en tu pantalla de inicio')
    )
    expect(text(card(), '[data-testid="month.install.action"]')).toBe('Instalar la app')
  })
})
