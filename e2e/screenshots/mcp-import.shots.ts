import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import { expect, signUpOwner, test } from '../support/fixtures.ts'
import { parkedRequest } from '../support/mcp-client.ts'

/**
 * Design QA captures for the MCP import permission: the consent screen with
 * "It can also import bank files and confirm them" off and on (and with both
 * switches on, top and end of the screen), Settings > Connections with a read + import connection, and
 * the confirmation before switching import on, at 390 x 844 in Spanish, both
 * themes, written to docs/design/qa/mcp-imports/. Synthetic data only: a
 * fresh signed-up household; the connections are a route mock.
 */
const OUT = fileURLToPath(new URL('../../docs/design/qa/mcp-imports/', import.meta.url))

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

    test('consent screen with importing off and on', async ({ page, context, request }) => {
      await signUpOwner(context, { locale: 'es', fullName: 'Alex Example' })

      await page.goto(
        await parkedRequest(request, 'https://claude.ai/api/mcp/auth_callback', 'Claude')
      )
      await expect(page.getByTestId('connect.who')).toContainText('Claude')
      const importSwitch = page.getByTestId('connect.import').locator('input[type=checkbox]')
      await expect(importSwitch).not.toBeChecked()
      await shot(page, 'connect-import-off')

      await importSwitch.click()
      await expect(importSwitch).toBeChecked()
      await expect(page.getByTestId('connect.approve')).toHaveText('Permitir lectura e importación')
      await shot(page, 'connect-import-on')

      await page.getByTestId('connect.write').locator('input[type=checkbox]').click()
      await expect(page.getByTestId('connect.approve')).toHaveText(
        'Permitir lectura, registro e importación'
      )
      await shot(page, 'connect-write-import-on')

      // The facts are longer than one screen: their end scrolls clear of the bar.
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
      await expect(page.getByTestId('connect.account')).toBeInViewport({ ratio: 1 })
      await shot(page, 'connect-write-import-on-end')
    })

    test('settings connections and the import confirmation', async ({ page, context }) => {
      await signUpOwner(context, { locale: 'es', fullName: 'Alex Example' })
      const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
      await page.route('**/api/v1/oauth/connections', (route) =>
        route.fulfill({
          json: {
            data: [
              {
                id: 41,
                displayName: 'Claude',
                trust: 'known',
                host: 'claude.ai',
                scopes: ['read', 'import'],
                createdAt: ago(9 * 24 * HOUR),
                lastUsedAt: ago(2 * HOUR),
              },
              {
                id: 42,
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
      await expect(section.getByTestId('connections.item.42')).toBeVisible()
      await expect(
        section.getByTestId('connections.item.41').getByTestId('connections.access')
      ).toHaveText('Puede leer e importar')
      await section
        .getByTestId('connections.list')
        .evaluate((element) => element.scrollIntoView({ block: 'center' }))
      await shot(page, 'connections-read-import')

      await section
        .getByTestId('connections.item.42')
        .getByTestId('connections.import')
        .locator('input[type=checkbox]')
        .click()
      await expect(page.getByTestId('confirm.yes')).toBeVisible()
      await shot(page, 'connections-import-confirm')
    })
  })
}
