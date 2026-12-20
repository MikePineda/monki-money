import { mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import { ImportPage } from '../pages/import.page.ts'
import { expect, signUpOwner, test, xsrfToken } from '../support/fixtures.ts'

/**
 * Design QA for the Eme voice and install work: the install card with and
 * without its Eme, the category icon picker with the food glyphs, and the
 * push notification icon beside its badge. es-MX, 390 x 844, both themes,
 * synthetic data only. Written to docs/design/qa/eme-voice/.
 */
const OUT = fileURLToPath(new URL('../../docs/design/qa/eme-voice/', import.meta.url))
const NAB = fileURLToPath(new URL('../tests/fixtures/nab/journey.csv', import.meta.url))
const ICONS = new URL('../../apps/web/public/icons/', import.meta.url)

const THEMES = ['light', 'dark'] as const

test.describe.configure({ mode: 'parallel' })

/** Chromium only fires beforeinstallprompt for a real install offer: fake one. */
async function offerInstall(page: Page): Promise<void> {
  await page.evaluate(() => {
    const event = Object.assign(new Event('beforeinstallprompt'), {
      prompt: async () => undefined,
      userChoice: Promise.resolve({ outcome: 'dismissed', platform: 'web' }),
    })
    window.dispatchEvent(event)
  })
  await expect(page.getByTestId('month.install')).toBeVisible()
}

for (const theme of THEMES) {
  test.describe(theme, () => {
    test.use({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      colorScheme: theme,
      locale: 'es-MX',
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    })

    async function shot(page: Page, name: string): Promise<void> {
      mkdirSync(OUT, { recursive: true })
      await page.evaluate(() => document.fonts.ready)
      // Blur rather than click away: a click outside would close the sheet.
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await page.screenshot({ path: `${OUT}${name}-${theme}.png`, caret: 'hide' })
    }

    test('empty month: the install card without a second Eme', async ({ page, context }) => {
      await signUpOwner(context, { locale: 'es' })
      await page.goto('/month')
      await expect(page.getByTestId('month.empty')).toBeVisible()
      await offerInstall(page)
      await expect(page.locator('app-mascot')).toHaveCount(1)
      await expect(page.getByTestId('month.install').locator('app-mascot')).toHaveCount(0)
      await page.locator('app-mascot svg').first().waitFor()
      await shot(page, 'month-empty-install')
    })

    test('month with activity: the install card with Eme', async ({ page, context }) => {
      await signUpOwner(context, { locale: 'es' })
      const account = await context.request.post('/api/v1/accounts', {
        headers: { 'X-XSRF-TOKEN': await xsrfToken(context) },
        data: { name: 'NAB Everyday', kind: 'transaction', externalAccountNumber: '555000111' },
      })
      expect(account.status(), await account.text()).toBe(201)
      const imports = new ImportPage(page)
      await imports.goto()
      await imports.upload(NAB)
      await page.getByTestId('import.review.acceptAll').click()
      await expect(page.getByTestId('import.review.acceptAll')).toBeHidden()
      await imports.open('GARDEN NOOK')
      await page.getByTestId('import.triage.category').click()
      await page.getByRole('option').first().click()
      await imports.closeSheet()
      await imports.confirm()
      await expect(imports.created).toHaveText('4')

      await page.goto('/month/2026-09')
      await expect(page.getByTestId('month.content')).toBeVisible()
      await offerInstall(page)
      await expect(page.locator('app-mascot')).toHaveCount(1)
      await page.getByTestId('month.install').locator('app-mascot svg').waitFor()
      await shot(page, 'month-install')
    })

    test('category icon picker with the food glyphs', async ({ page, context }) => {
      await signUpOwner(context, { locale: 'es' })
      await page.goto('/categories')
      await page.getByTestId('categories.icon').first().click()
      await expect(page.locator('[data-icon-option="glass-water"]')).toBeVisible()
      await expect(page.locator('[data-icon-option="beef"]')).toHaveAttribute(
        'aria-label',
        'Ícono: Carne'
      )
      await shot(page, 'icon-picker')
    })
  })
}

test.describe('notification icon', () => {
  test.use({ viewport: { width: 720, height: 240 }, deviceScaleFactor: 1 })

  test('at 192 px on light and dark shades, beside the badge', async ({ page }) => {
    const data = (file: string) =>
      `data:image/png;base64,${readFileSync(new URL(file, ICONS)).toString('base64')}`
    const icon = data('notification-192.png')
    const badge = data('icon-monochrome-512.png')
    // Android paints the badge from its alpha channel in one colour of its own.
    const panel = (background: string, ink: string) => `
      <div style="background:${background};padding:24px;display:flex;align-items:center;gap:24px">
        <img src="${icon}" width="192" height="192" alt="" />
        <div style="width:96px;height:96px;background:${ink};
          -webkit-mask:url(${badge}) center/contain no-repeat;mask:url(${badge}) center/contain no-repeat"></div>
      </div>`
    // The suite's mobile emulation would scale a page without a viewport meta.
    await page.setContent(`<!doctype html>
      <meta name="viewport" content="width=device-width" />
      <body style="margin:0;display:flex">
        ${panel('#f1f3f4', '#5f6368')}
        ${panel('#202124', '#e8eaed')}
      </body>`)
    await page
      .locator('img')
      .first()
      .evaluate((img: HTMLImageElement) => img.decode())
    mkdirSync(OUT, { recursive: true })
    await page.screenshot({ path: `${OUT}notification-icon.png` })
  })
})
