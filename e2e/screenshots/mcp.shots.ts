import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { APIRequestContext, Page } from '@playwright/test'
import { expect, signUpOwner, test } from '../support/fixtures.ts'

/**
 * Design QA captures for the MCP connector: the consent screen for Claude,
 * for a host the app cannot vouch for and for an expired request, and
 * Settings > Connections empty and with two connections, at 390 x 844 in
 * Spanish, both themes, written to docs/design/qa/mcp/. Synthetic data
 * only: example.com hosts, a fresh signed-up household, and the two
 * connections are a route mock.
 */
const OUT = fileURLToPath(new URL('../../docs/design/qa/mcp/', import.meta.url))

const THEMES = ['light', 'dark'] as const
const HOUR = 60 * 60 * 1000

/** Registers a client for `redirectUri`, parks an authorize request, answers `/connect?request=`. */
async function parkedRequest(request: APIRequestContext, redirectUri: string, name: string) {
  const registered = await request.post('/api/oauth/register', {
    data: { client_name: name, redirect_uris: [redirectUri] },
  })
  expect(registered.status(), await registered.text()).toBe(201)
  const { client_id: clientId } = (await registered.json()) as { client_id: string }
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    code_challenge_method: 'S256',
    state: 'qa',
  })
  const parked = await request.get(`/api/oauth/authorize?${query}`, { maxRedirects: 0 })
  expect(parked.status()).toBe(302)
  const location = new URL(parked.headers()['location'] as string)
  return `${location.pathname}${location.search}`
}

test.describe.configure({ mode: 'parallel' })

for (const theme of THEMES) {
  test.describe(theme, () => {
    test.use({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      colorScheme: theme,
      locale: 'es-MX',
      reducedMotion: 'reduce',
      // page.route() must see every request, so no service worker in between.
      serviceWorkers: 'block',
    })

    async function shot(page: Page, name: string): Promise<void> {
      mkdirSync(OUT, { recursive: true })
      await page.evaluate(() => document.fonts.ready)
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await page.screenshot({ path: `${OUT}${name}-${theme}.png`, caret: 'hide' })
    }

    test('consent screen', async ({ page, context, request }) => {
      await signUpOwner(context, { locale: 'es', fullName: 'Alex Example' })

      await page.goto(
        await parkedRequest(request, 'https://claude.ai/api/mcp/auth_callback', 'Claude')
      )
      await expect(page.getByTestId('connect.who')).toContainText('Claude')
      await shot(page, 'connect-claude')

      await page.goto(
        await parkedRequest(request, 'https://assistant.example.com/callback', 'Claude')
      )
      await expect(page.getByTestId('connect.host')).toHaveText('assistant.example.com')
      await shot(page, 'connect-unknown')

      await page.goto('/connect?request=mm_rq_expired_example')
      await expect(page.getByTestId('connect.expired')).toBeVisible()
      await shot(page, 'connect-expired')
    })

    test('settings connections', async ({ page, context }) => {
      await signUpOwner(context, { locale: 'es', fullName: 'Alex Example' })
      const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
      let answer: unknown[] = []
      await page.route('**/api/v1/oauth/connections', (route) =>
        route.fulfill({ json: { data: answer } })
      )

      await page.goto('/settings')
      const section = page.getByTestId('settings.connections')
      await expect(section.getByTestId('connections.empty')).toBeVisible()
      await section.evaluate((element) => element.scrollIntoView({ block: 'start' }))
      await shot(page, 'connections-empty')

      answer = [
        {
          id: 21,
          displayName: 'Claude',
          trust: 'known',
          host: 'claude.ai',
          scopes: ['read'],
          createdAt: ago(9 * 24 * HOUR),
          lastUsedAt: ago(2 * HOUR),
        },
        {
          id: 22,
          displayName: 'Inspector',
          trust: 'local',
          host: '127.0.0.1',
          scopes: ['read'],
          createdAt: ago(30 * 24 * HOUR),
          lastUsedAt: null,
        },
      ]
      await page.goto('/settings')
      await expect(section.getByTestId('connections.item.22')).toBeVisible()
      await section.evaluate((element) => element.scrollIntoView({ block: 'start' }))
      await shot(page, 'connections')
    })
  })
}
