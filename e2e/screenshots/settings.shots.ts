import { createECDH } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { BrowserContext, Page } from '@playwright/test'
import { expect, signUpOwner, test, xsrfToken } from '../support/fixtures.ts'

/**
 * Design QA captures for Settings: the linked holders under Settings ->
 * Rules (with holders and empty) and the notifications section with its
 * device list, at 390 x 844 in Spanish, both themes, written to
 * docs/design/qa/settings/. Synthetic data only: the holders and devices are
 * route mocks over a fresh signed-up household.
 */
const OUT = fileURLToPath(new URL('../../docs/design/qa/settings/', import.meta.url))

const THEMES = ['light', 'dark'] as const
type Theme = (typeof THEMES)[number]

/** A fresh P-256 public key (base64url, 65 bytes) per run; never used to send anything. */
const VAPID_KEY = createECDH('prime256v1').generateKeys('base64url')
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
      // No focus ring in the picture (a click could land on a full-width row).
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await page.screenshot({ path: `${OUT}${name}-${theme}.png`, caret: 'hide' })
    }

    async function account(context: BrowserContext, data: Record<string, unknown>) {
      const response = await context.request.post('/api/v1/accounts', {
        headers: { 'X-XSRF-TOKEN': await xsrfToken(context) },
        data,
      })
      expect(response.status(), await response.text()).toBe(201)
      return ((await response.json()) as { data: { id: number } }).data.id
    }

    test('linked holders', async ({ page, context }) => {
      await signUpOwner(context, { locale: 'es' })
      const everyday = await account(context, {
        name: 'NAB Diario',
        kind: 'transaction',
        externalAccountNumber: '555000111',
      })
      const savings = await account(context, { name: 'NAB Ahorro', kind: 'savings' })
      const at = (days: number) => new Date(Date.now() - days * 24 * HOUR).toISOString()
      const holders = [
        {
          holderKey: 'linked acc trns morrow aj',
          holderName: 'morrow aj',
          confirmedCount: 5,
          lastConfirmedAt: at(2),
          accounts: [
            { id: 901, accountId: savings, confirmedCount: 4, lastConfirmedAt: at(2) },
            { id: 902, accountId: everyday, confirmedCount: 1, lastConfirmedAt: at(40) },
          ],
        },
        {
          holderKey: 'linked acc trns quill rb',
          holderName: 'quill rb',
          confirmedCount: 1,
          lastConfirmedAt: at(9),
          accounts: [{ id: 903, accountId: savings, confirmedCount: 1, lastConfirmedAt: at(9) }],
        },
      ]
      let answer: unknown[] = holders
      await page.route('**/api/v1/household/linked-holders', (route) =>
        route.fulfill({ json: { data: answer } })
      )

      await page.goto('/settings/rules')
      const section = page.getByTestId('rules.holders')
      await expect(section.getByTestId('rules.holders.account')).toHaveCount(3)
      await page.evaluate(() => document.fonts.ready)
      await section.evaluate((element) => element.scrollIntoView({ block: 'start' }))
      await shot(page, 'holders')

      await section.getByTestId('rules.holders.forget').nth(1).click()
      await expect(page.getByTestId('confirm.yes')).toBeVisible()
      await shot(page, 'holders-forget')

      answer = []
      await page.goto('/settings/rules')
      await expect(page.getByTestId('rules.holders.empty')).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
      await shot(page, 'holders-empty')
    })

    test('notifications and devices', async ({ page, context }) => {
      await signUpOwner(context, { locale: 'es' })
      await context.grantPermissions(['notifications'])
      // A stand-in service worker whose push manager holds a subscription made
      // with VAPID_KEY: the section reads "on" without a real push service.
      await page.addInitScript((key) => {
        const raw = atob(key.replace(/-/g, '+').replace(/_/g, '/'))
        const serverKey = Uint8Array.from(raw, (char) => char.charCodeAt(0)).buffer
        const subscription = {
          endpoint: 'https://fcm.googleapis.com/fcm/send/qa-screenshot',
          expirationTime: null,
          options: { applicationServerKey: serverKey, userVisibleOnly: true },
          toJSON: () => ({
            endpoint: 'https://fcm.googleapis.com/fcm/send/qa-screenshot',
            expirationTime: null,
            keys: { p256dh: key, auth: 'AAAAAAAAAAAAAAAAAAAAAA' },
          }),
          unsubscribe: async () => true,
        }
        const registration = {
          scope: location.origin + '/',
          active: { postMessage: () => undefined },
          pushManager: {
            getSubscription: async () => subscription,
            subscribe: async () => subscription,
            permissionState: async () => 'granted',
          },
        }
        const worker = {
          controller: { postMessage: () => undefined },
          ready: Promise.resolve(registration),
          register: async () => registration,
          getRegistration: async () => registration,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }
        Object.defineProperty(Navigator.prototype, 'serviceWorker', { get: () => worker })
      }, VAPID_KEY)
      await page.route('**/api/v1/config', async (route) => {
        const response = await route.fetch()
        const body = (await response.json()) as { data: Record<string, unknown> }
        await route.fulfill({
          response,
          json: { ...body, data: { ...body.data, vapidPublicKey: VAPID_KEY } },
        })
      })
      await page.route('**/api/v1/push/subscriptions', (route) => {
        if (route.request().method() === 'POST') {
          return route.fulfill({ status: 200, json: { data: device(11, 'Safari', 'iPhone') } })
        }
        return route.fulfill({
          json: {
            data: [
              device(11, 'Safari', 'iPhone', 26 * HOUR, 0),
              device(12, 'Chrome', 'macOS', null, 3 * 24 * HOUR),
              device(13, null, null, null, null),
            ],
          },
        })
      })

      await page.goto('/settings')
      const section = page.getByTestId('settings.notifications')
      await expect(section.getByTestId('notifications.goalReached')).toBeVisible()
      await expect(section.getByTestId('notifications.device.13')).toBeVisible()
      await section.evaluate((element) => element.scrollIntoView({ block: 'start' }))
      await shot(page, 'notifications')
    })
  })
}

/** A synthetic device: `usedAgo`/`seenAgo` in milliseconds, null for never. */
function device(
  id: number,
  browser: string | null,
  platform: string | null,
  usedAgo: number | null = null,
  seenAgo: number | null = 0
) {
  const ago = (ms: number | null) => (ms === null ? null : new Date(Date.now() - ms).toISOString())
  return {
    id,
    browser,
    platform,
    lastUsedAt: ago(usedAgo),
    lastSeenAt: ago(seenAgo),
    createdAt: '2026-10-01T10:00:00.000Z',
  }
}
