import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { BrowserContext, Page } from '@playwright/test'
import { ImportPage } from '../pages/import.page.ts'
import { expect, signUpOwner, test, xsrfToken } from '../support/fixtures.ts'

const OUT = fileURLToPath(new URL('../../docs/design/qa/eme/', import.meta.url))
const NAB = fileURLToPath(new URL('../tests/fixtures/nab/journey.csv', import.meta.url))

const THEMES = ['light', 'dark'] as const
const LANGS = ['en', 'es'] as const
type Theme = (typeof THEMES)[number]
type Lang = (typeof LANGS)[number]

test.describe.configure({ mode: 'parallel' })

for (const theme of THEMES) {
  for (const lang of LANGS) {
    test.describe(`${theme} ${lang}`, () => {
      test.use({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        colorScheme: theme,
        locale: lang === 'es' ? 'es-MX' : 'en-AU',
        reducedMotion: 'reduce',
        // page.route() must see every request, so no service worker in between.
        serviceWorkers: 'block',
      })

      async function shot(page: Page, name: string): Promise<void> {
        mkdirSync(OUT, { recursive: true })
        // Fonts and the sprite in, focus rings and carets out of the picture.
        await page.evaluate(() => document.fonts.ready)
        await page.locator('app-mascot svg').first().waitFor()
        await page.mouse.click(1, 1)
        await page.screenshot({ path: `${OUT}${name}-${theme}-${lang}.png`, caret: 'hide' })
      }

      async function owner(context: BrowserContext): Promise<void> {
        await signUpOwner(context, { locale: lang })
      }

      test('sign-in and sign-up', async ({ page }) => {
        await page.addInitScript((value) => localStorage.setItem('mm:lang', value), lang)
        await page.goto('/login')
        await shot(page, 'sign-in')
        await page.goto('/signup')
        await shot(page, 'sign-up')
      })

      test('invalid invitation', async ({ page }) => {
        await page.addInitScript((value) => localStorage.setItem('mm:lang', value), lang)
        await page.goto('/invite/not-a-real-invitation')
        await expect(page.getByTestId('invite.invalid')).toBeVisible()
        await shot(page, 'error-invite')
      })

      test('empty month, ledger and goals', async ({ page, context }) => {
        await owner(context)
        await page.goto('/month')
        await expect(page.getByTestId('month.empty')).toBeVisible()
        await shot(page, 'month-empty')
        await page.goto('/transactions')
        await expect(page.getByTestId('transactions.empty')).toBeVisible()
        await shot(page, 'ledger-empty')
        await page.goto('/goals')
        await expect(page.getByTestId('goals.empty')).toBeVisible()
        await shot(page, 'goals-empty')
      })

      test('offline state', async ({ page, context }) => {
        await owner(context)
        await page.route('**/api/v1/goals**', (route) => route.abort('internetdisconnected'))
        await page.goto('/goals')
        await expect(page.getByTestId('goals.error')).toBeVisible()
        await shot(page, 'offline')
      })

      test('goal at its target', async ({ page, context }) => {
        await owner(context)
        const goal = await context.request.post('/api/v1/goals', {
          headers: { 'X-XSRF-TOKEN': await xsrfToken(context) },
          data: {
            name: lang === 'es' ? 'Viaje' : 'Holiday',
            targetCents: 150_000,
            startingCents: 150_000,
          },
        })
        expect(goal.status(), await goal.text()).toBe(201)
        const { data } = (await goal.json()) as { data: { id: number } }
        await page.goto(`/goals/${data.id}`)
        await expect(page.getByTestId('goal.atTarget')).toBeVisible()
        await page.getByTestId('goal.atTarget').scrollIntoViewIfNeeded()
        await shot(page, 'goal-reached')
      })

      test('import upload, result and the summary being written', async ({ page, context }) => {
        await owner(context)
        const account = await context.request.post('/api/v1/accounts', {
          headers: { 'X-XSRF-TOKEN': await xsrfToken(context) },
          data: { name: 'NAB Everyday', kind: 'transaction', externalAccountNumber: '555000111' },
        })
        expect(account.status(), await account.text()).toBe(201)

        const imports = new ImportPage(page)
        await imports.goto()
        await shot(page, 'import-upload')

        await imports.upload(NAB)
        // Language-neutral triage: accept the suggestion, give the new row
        // the first category on offer, confirm.
        await page.getByTestId('import.review.acceptAll').click()
        await expect(page.getByTestId('import.review.acceptAll')).toBeHidden()
        await imports.open('GARDEN NOOK')
        await page.getByTestId('import.triage.category').click()
        await page.getByRole('option').first().click()
        await imports.closeSheet()
        await imports.confirm()
        await expect(imports.created).toHaveText('4')
        await shot(page, 'import-result')

        // The summary request never answers, so the card stays on "writing".
        await page.route(/\/api\/v1\/insights\/.*\/generate/, () => undefined)
        await page.goto('/month/2026-09')
        await page.getByTestId('month.summary.generate').click()
        await expect(page.getByTestId('month.summary.generating')).toBeVisible()
        await page
          .getByTestId('month.summary.generating')
          .locator('app-mascot')
          .scrollIntoViewIfNeeded()
        await shot(page, 'summary-writing')
      })
    })
  }
}
