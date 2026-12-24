import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { BrowserContext, Page } from '@playwright/test'
import { expect, signUpOwner, test, xsrfToken } from '../support/fixtures.ts'

/**
 * Design QA captures for item and merchant insights: the merchant screen,
 * the transactions search with the matched receipt lines and their total,
 * the transaction sheet with "Ver todo en …" and the Month view's top
 * merchants, at 390 x 844 in Spanish, both themes, written to
 * docs/design/qa/item-merchant-insights/. Synthetic data only: a fresh
 * signed-up household with a few Corner Grocer purchases.
 */
const OUT = fileURLToPath(new URL('../../docs/design/qa/item-merchant-insights/', import.meta.url))

const THEMES = ['light', 'dark'] as const

/** Days ago, as YYYY-MM-DD. */
function daysAgo(days: number): string {
  const date = new Date()
  date.setUTCDate(date.getUTCDate() - days)
  return date.toISOString().slice(0, 10)
}

/** Earlier this month (never before its first day), as YYYY-MM-DD. */
function thisMonth(days: number): string {
  return daysAgo(Math.min(days, new Date().getUTCDate() - 1))
}

/** Two itemised receipts and three plain purchases at Corner Grocer, plus a bottle shop. */
async function seed(context: BrowserContext): Promise<void> {
  const categories = await context.request.get('/api/v1/categories')
  const ids = Object.fromEntries(
    ((await categories.json()) as { data: { id: number; slug: string }[] }).data.map((category) => [
      category.slug,
      category.id,
    ])
  )
  const accounts = await context.request.get('/api/v1/accounts')
  const accountId = ((await accounts.json()) as { data: { id: number }[] }).data[0]?.id
  const headers = { 'X-XSRF-TOKEN': await xsrfToken(context) }
  const expense = (date: string, amountCents: number, payee: string, extra: object) => ({
    accountId,
    kind: 'expense',
    date,
    amountCents,
    payee,
    ...extra,
  })
  for (const data of [
    expense(thisMonth(0), 2870, 'Corner Grocer', {
      splits: [
        { categoryId: ids['snacks'], amountCents: 650, memo: 'Corn chips' },
        { categoryId: ids['alcohol'], amountCents: 1800, memo: 'Lager six-pack' },
        { categoryId: ids['groceries'], amountCents: 420, memo: 'Bananas' },
      ],
    }),
    expense(thisMonth(3), 4150, 'Corner Grocer', {
      splits: [
        { categoryId: ids['snacks'], amountCents: 900, memo: 'Tortilla chips' },
        { categoryId: ids['groceries'], amountCents: 3250, memo: 'Fruit and veg box' },
      ],
    }),
    expense(thisMonth(1), 1230, 'Corner Grocer', { categoryId: ids['groceries'] }),
    expense(daysAgo(36), 5640, 'Corner Grocer', { categoryId: ids['groceries'] }),
    expense(daysAgo(70), 3810, 'Corner Grocer', { categoryId: ids['groceries'] }),
    expense(thisMonth(2), 3600, 'Harbour Bottle Shop', { categoryId: ids['alcohol'] }),
  ]) {
    const created = await context.request.post('/api/v1/transactions', { headers, data })
    expect(created.status(), await created.text()).toBe(201)
  }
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

    test('merchant screen', async ({ page, context }) => {
      await signUpOwner(context, { locale: 'es', fullName: 'Alex Example' })
      await seed(context)

      await page.goto('/merchants/corner%20grocer')
      await expect(page.getByTestId('merchant.coverage')).toContainText('Desglosaste 2 de 5')
      await expect(page.getByTestId('merchant.trend').locator('svg').first()).toBeVisible()
      await shot(page, 'merchant')

      await page.getByTestId('merchant.trend').scrollIntoViewIfNeeded()
      await shot(page, 'merchant-trend')
    })

    test('transactions search with the item total', async ({ page, context }) => {
      await signUpOwner(context, { locale: 'es', fullName: 'Alex Example' })
      await seed(context)

      await page.goto('/transactions')
      await page.getByTestId('transactions.search.toggle').click()
      await page.getByTestId('transactions.search').locator('input').fill('chips')
      await expect(page.getByTestId('transactions.items.summary')).toContainText('2 líneas')
      await expect(page.getByTestId('transactions.row.matched')).toHaveCount(2)
      await shot(page, 'search-items')
    })

    test('transaction sheet with the merchant link', async ({ page, context }) => {
      await signUpOwner(context, { locale: 'es', fullName: 'Alex Example' })
      await seed(context)

      await page.goto('/transactions')
      await page.getByTestId('transactions.row').filter({ hasText: 'Dividido' }).first().click()
      const link = page.getByTestId('transactions.edit.merchant')
      await expect(link).toHaveText('Ver todo en Corner Grocer')
      await link.scrollIntoViewIfNeeded()
      await shot(page, 'sheet-merchant-link')
    })

    test('month top merchants', async ({ page, context }) => {
      await signUpOwner(context, { locale: 'es', fullName: 'Alex Example' })
      await seed(context)

      await page.goto('/month')
      const merchants = page.getByTestId('month.merchants')
      await expect(merchants).toContainText('Corner Grocer')
      await merchants.evaluate((element) => element.scrollIntoView({ block: 'center' }))
      await shot(page, 'month-top-merchants')
    })
  })
}
