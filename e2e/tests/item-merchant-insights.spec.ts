import type { BrowserContext } from '@playwright/test'
import { TransactionsPage } from '../pages/transactions.page.ts'
import { expect, signUpOwner, test, xsrfToken } from '../support/fixtures.ts'

/** Category ids of the household's seeded taxonomy, by slug. */
async function categoryIds(context: BrowserContext): Promise<Record<string, number>> {
  const response = await context.request.get('/api/v1/categories')
  expect(response.ok(), await response.text()).toBe(true)
  const { data } = (await response.json()) as { data: { id: number; slug: string }[] }
  return Object.fromEntries(data.map((category) => [category.slug, category.id]))
}

/**
 * A synthetic Corner Grocer: one receipt split into three lines ($28.70)
 * and one purchase that was never itemised ($12.30), both today.
 */
async function seedCornerGrocer(context: BrowserContext): Promise<void> {
  const ids = await categoryIds(context)
  const accounts = await context.request.get('/api/v1/accounts')
  const accountId = ((await accounts.json()) as { data: { id: number }[] }).data[0]?.id
  const today = new Date().toISOString().slice(0, 10)
  const headers = { 'X-XSRF-TOKEN': await xsrfToken(context) }
  for (const data of [
    {
      accountId,
      kind: 'expense',
      date: today,
      amountCents: 2870,
      payee: 'Corner Grocer',
      splits: [
        { categoryId: ids['snacks'], amountCents: 650, memo: 'Corn chips' },
        { categoryId: ids['alcohol'], amountCents: 1800, memo: 'Lager six-pack' },
        { categoryId: ids['groceries'], amountCents: 420, memo: 'Bananas' },
      ],
    },
    {
      accountId,
      kind: 'expense',
      date: today,
      amountCents: 1230,
      payee: 'Corner Grocer',
      categoryId: ids['groceries'],
    },
  ]) {
    const created = await context.request.post('/api/v1/transactions', { headers, data })
    expect(created.status(), await created.text()).toBe(201)
  }
}

test.describe('item and merchant insights', () => {
  test('a split receipt leads to everything spent at its merchant', async ({ page, context }) => {
    await signUpOwner(context)
    await seedCornerGrocer(context)

    const transactions = new TransactionsPage(page)
    await transactions.goto()
    await transactions.row('Split').click()
    const link = page.getByTestId('transactions.edit.merchant')
    await expect(link).toHaveText('See everything at Corner Grocer')
    await link.click()

    await expect(page).toHaveURL(/\/merchants\/corner%20grocer$/)
    await expect(page.getByTestId('merchant.name')).toHaveText('Corner Grocer')
    await expect(page.getByTestId('merchant.total')).toHaveText('$41.00')
    await expect(page.getByTestId('merchant.purchases')).toHaveText('2 purchases')
    await expect(page.getByTestId('merchant.coverage')).toHaveText(
      'You itemised 1 of 2 purchases ($28.70 of $41.00).'
    )
    await expect(page.getByTestId('merchant.byCategory')).toContainText('Snacks')
    await expect(page.getByTestId('merchant.byCategory')).toContainText('$6.50')
  })

  test('searching a receipt line shows the matched memo and the item total', async ({
    page,
    context,
  }) => {
    await signUpOwner(context)
    await seedCornerGrocer(context)

    const transactions = new TransactionsPage(page)
    await transactions.goto()
    await page.getByTestId('transactions.search.toggle').click()
    await page.getByTestId('transactions.search').locator('input').fill('chips')

    const row = transactions.row('Corner Grocer')
    await expect(row).toHaveCount(1)
    await expect(row.getByTestId('transactions.row.matched')).toContainText('Corn chips')
    await expect(row.getByTestId('transactions.row.matched')).not.toContainText('Bananas')
    await expect(page.getByTestId('transactions.items.summary')).toHaveText(
      /^\s*Chips in \w+: \$6\.50 across 1 line in 1 purchase\.\s*$/
    )
  })

  test('the month lists its top merchants and opens one', async ({ page, context }) => {
    await signUpOwner(context)
    await seedCornerGrocer(context)

    await page.goto('/month')
    const merchants = page.getByTestId('month.merchants')
    await expect(merchants).toContainText('Corner Grocer')
    await merchants.getByText('Corner Grocer').click()

    await expect(page).toHaveURL(/\/merchants\/corner%20grocer$/)
    await expect(page.getByTestId('merchant.total')).toHaveText('$41.00')
  })
})
