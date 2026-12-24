import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import { expect, signUpOwner, test } from '../support/fixtures.ts'
import { parkedRequest } from '../support/mcp-client.ts'

/**
 * Design QA captures for the wording of the write switch once an assistant
 * can add and edit (MCP edit parity): the consent screen with "It can also
 * add and edit" on, Settings > Connections with a read and a write
 * connection, and the confirmation before switching writing on. 390 x 844,
 * es-MX and en-AU, both themes, written to docs/design/qa/mcp-edit-parity/.
 * Synthetic data only: a fresh signed-up household; the connections are
 * route mocks.
 */
const OUT = fileURLToPath(new URL('../../docs/design/qa/mcp-edit-parity/', import.meta.url))

const THEMES = ['light', 'dark'] as const
const LANGS = [
  { lang: 'es', locale: 'es-MX', approve: 'edición' },
  { lang: 'en', locale: 'en-AU', approve: 'edit' },
] as const
const HOUR = 60 * 60 * 1000

test.describe.configure({ mode: 'parallel' })

for (const { lang, locale, approve } of LANGS) {
  for (const theme of THEMES) {
    test.describe(`${lang} ${theme}`, () => {
      test.use({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        colorScheme: theme,
        locale,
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
        await page.screenshot({ path: `${OUT}${name}-${lang}-${theme}.png`, caret: 'hide' })
      }

      test('consent screen with writing on', async ({ page, context, request }) => {
        await signUpOwner(context, { locale: lang, fullName: 'Alex Example' })

        await page.goto(
          await parkedRequest(request, 'https://claude.ai/api/mcp/auth_callback', 'Claude')
        )
        await expect(page.getByTestId('connect.who')).toContainText('Claude')
        const writeSwitch = page.getByTestId('connect.write').locator('input[type=checkbox]')
        await writeSwitch.click()
        await expect(writeSwitch).toBeChecked()
        await expect(page.getByTestId('connect.approve')).toContainText(approve)
        await shot(page, 'connect-write-on')
      })

      test('settings connections and the confirmation', async ({ page, context }) => {
        await signUpOwner(context, { locale: lang, fullName: 'Alex Example' })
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
    })
  }
}
