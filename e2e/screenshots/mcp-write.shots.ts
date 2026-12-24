import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import { expect, signUpOwner, test, xsrfToken } from '../support/fixtures.ts'
import { parkedRequest } from '../support/mcp-client.ts'

/**
 * Design QA captures for the MCP write permission: the consent screen with
 * "It can also add and categorise" off and on, Settings > Connections with a
 * read and a write connection, the confirmation before switching writing on,
 * and a movement's detail with the "Added with" and the "Changed with"
 * trace, at 390 x 844 in Spanish, both themes, written to docs/design/qa/mcp-write/. Synthetic data
 * only: a fresh signed-up household; the connections and the trace's name
 * are route mocks.
 */
const OUT = fileURLToPath(new URL('../../docs/design/qa/mcp-write/', import.meta.url))

const THEMES = ['light', 'dark'] as const
const HOUR = 60 * 60 * 1000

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
      // A sheet fades in even with reduced motion: wait until nothing animates.
      await page.waitForFunction(() =>
        document.getAnimations().every((animation) => animation.playState !== 'running')
      )
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await page.screenshot({ path: `${OUT}${name}-${theme}.png`, caret: 'hide' })
    }

    test('consent screen with writing off and on', async ({ page, context, request }) => {
      await signUpOwner(context, { locale: 'es', fullName: 'Alex Example' })

      await page.goto(
        await parkedRequest(request, 'https://claude.ai/api/mcp/auth_callback', 'Claude')
      )
      await expect(page.getByTestId('connect.who')).toContainText('Claude')
      const writeSwitch = page.getByTestId('connect.write').locator('input[type=checkbox]')
      await expect(writeSwitch).not.toBeChecked()
      await shot(page, 'connect-write-off')

      await writeSwitch.click()
      await expect(writeSwitch).toBeChecked()
      await expect(page.getByTestId('connect.approve')).toContainText('registro')
      await shot(page, 'connect-write-on')
    })

    test('settings connections and the confirmation', async ({ page, context }) => {
      await signUpOwner(context, { locale: 'es', fullName: 'Alex Example' })
      const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
      await page.route('**/api/v1/oauth/connections', (route) =>
        route.fulfill({
          json: {
            data: [
              {
                id: 31,
                displayName: 'Claude',
                trust: 'known',
                host: 'claude.ai',
                scopes: ['read', 'write'],
                createdAt: ago(9 * 24 * HOUR),
                lastUsedAt: ago(2 * HOUR),
              },
              {
                id: 32,
                displayName: 'assistant.example.com',
                trust: 'unknown',
                host: 'assistant.example.com',
                scopes: ['read'],
                createdAt: ago(30 * 24 * HOUR),
                lastUsedAt: null,
              },
            ],
          },
        })
      )

      await page.goto('/settings')
      const section = page.getByTestId('settings.connections')
      await expect(section.getByTestId('connections.item.32')).toBeVisible()
      await section
        .getByTestId('connections.list')
        .evaluate((element) => element.scrollIntoView({ block: 'center' }))
      await shot(page, 'connections-read-write')

      await section
        .getByTestId('connections.item.32')
        .getByTestId('connections.write')
        .locator('input[type=checkbox]')
        .click()
      await expect(page.getByTestId('confirm.yes')).toBeVisible()
      await shot(page, 'connections-write-confirm')
    })

    test('movement detail with the traces', async ({ page, context }) => {
      await signUpOwner(context, { locale: 'es', fullName: 'Alex Example' })
      const accounts = await context.request.get('/api/v1/accounts')
      const accountId = ((await accounts.json()) as { data: { id: number }[] }).data[0]?.id
      const created = await context.request.post('/api/v1/transactions', {
        headers: { 'X-XSRF-TOKEN': await xsrfToken(context) },
        data: {
          accountId,
          kind: 'expense',
          date: new Date().toISOString().slice(0, 10),
          amountCents: 1250,
          payee: 'Panadería de la esquina',
        },
      })
      expect(created.status(), await created.text()).toBe(201)
      const id = ((await created.json()) as { data: { id: number } }).data.id

      // The trace, as if Claude had added or changed it (the row itself is real).
      let trace: Record<string, unknown> = { addedWith: 'Claude' }
      await page.route(`**/api/v1/transactions/${id}`, async (route) => {
        if (route.request().method() !== 'GET') {
          return route.fallback()
        }
        const response = await route.fetch()
        const body = (await response.json()) as { data: Record<string, unknown> }
        await route.fulfill({ response, json: { data: { ...body.data, ...trace } } })
      })

      await page.goto(`/transactions/${id}`)
      const added = page.getByTestId('transactions.edit.addedWith')
      await expect(added).toHaveText('Registrado con Claude')
      // The trace sits right under the sheet's title: no scrolling needed.
      await expect(added).toBeInViewport()
      await shot(page, 'transaction-added-with')

      trace = { changedWith: { name: 'Claude', at: new Date().toISOString() } }
      await page.reload()
      const changed = page.getByTestId('transactions.edit.changedWith')
      await expect(changed).toHaveText(/^\s*Cambiado con Claude el \d+ [a-z]+ \d{4}\s*$/)
      await expect(changed).toBeInViewport()
      await shot(page, 'transaction-changed-with')
    })
  })
}
