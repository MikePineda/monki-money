import { Component, computed, signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed'
import { Router, provideRouter } from '@angular/router'
import { RouterTestingHarness } from '@angular/router/testing'
import { i18nTesting, i18nTestingProviders } from '../../../testing/i18n-testing'
import { AuthApi } from '../../core/auth/auth.api'
import { SessionStore } from '../../core/auth/session.store'
import { connectGuard } from '../../core/oauth/connect.guard'
import { PENDING_CONNECT_KEY } from '../../core/oauth/pending-connect'
import { ButtonHarness } from '../../shared/ui/button/button.harness'
import { TextFieldHarness } from '../../shared/ui/text-field/text-field.harness'
import LoginPage from '../auth/feature/login.page'

@Component({ template: '<p data-testid="consent">consent</p>' })
class ConsentStandIn {}

@Component({ template: '<p>landed</p>' })
class Landing {}

const REQUEST_ID = 'mm_rq_synthetic0123456789'

/**
 * The round trip of a signed-out person: Claude opens /connect, the guard
 * sends them to the existing login with a returnUrl, and logging in brings
 * them back to the same request.
 */
describe('/connect for a signed-out person', () => {
  async function setup() {
    const signedIn = signal(false)
    TestBed.configureTestingModule({
      imports: [i18nTesting()],
      providers: [
        i18nTestingProviders(),
        provideRouter([
          { path: 'connect', canActivate: [connectGuard], component: ConsentStandIn },
          { path: 'login', component: LoginPage },
          { path: '**', component: Landing },
        ]),
        {
          provide: AuthApi,
          useValue: {
            login: vi.fn(async () => undefined),
            config: vi.fn(async () => ({ registrationOpen: true, turnstileSiteKey: null })),
          },
        },
        {
          provide: SessionStore,
          useValue: {
            isAuthenticated: computed(() => signedIn()),
            homePath: computed(() => (signedIn() ? '/month' : '/login')),
            load: vi.fn(async () => signedIn.set(true)),
          },
        },
      ],
    })
    const harness = await RouterTestingHarness.create()
    return { harness }
  }

  afterEach(() => sessionStorage.clear())

  it('test_login_comes_back_to_the_same_request', async () => {
    const { harness } = await setup()
    const router = TestBed.inject(Router)

    await harness.navigateByUrl(`/connect?request=${REQUEST_ID}`)

    expect(router.url).toBe(`/login?returnUrl=%2Fconnect%3Frequest%3D${REQUEST_ID}`)
    const loader = TestbedHarnessEnvironment.loader(harness.fixture)
    await (
      await loader.getHarness(TextFieldHarness.with({ label: 'Email' }))
    ).setValue('sam@example.test')
    await (
      await loader.getHarness(TextFieldHarness.with({ label: 'Password' }))
    ).setValue('secret-password')
    await (await loader.getHarness(ButtonHarness.with({ text: 'Log in' }))).click()

    await vi.waitFor(() => expect(router.url).toBe(`/connect?request=${REQUEST_ID}`))
  })

  it('test_the_request_also_waits_in_this_tab_for_a_sign_up_instead', async () => {
    const { harness } = await setup()

    await harness.navigateByUrl(`/connect?request=${REQUEST_ID}`)

    expect(sessionStorage.getItem(PENDING_CONNECT_KEY)).toBe(REQUEST_ID)
  })
})
