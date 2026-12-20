import type { BrowserContext } from '@playwright/test'
import { TransactionsPage } from '../pages/transactions.page.ts'
import { expect, signUpOwner, test, xsrfToken } from '../support/fixtures.ts'

interface CategoryLine {
  bucket: string
  categoryId: number | null
  kind: string
  amountCents: number
}

/** Category ids of the household's seeded taxonomy, by slug. */
async function categoryIds(context: BrowserContext): Promise<Record<string, number>> {
  const response = await context.request.get('/api/v1/categories')
  expect(response.ok(), await response.text()).toBe(true)
  const { data } = (await response.json()) as { data: { id: number; slug: string }[] }
  return Object.fromEntries(data.map((category) => [category.slug, category.id]))
}

/** This month's spending per category (`GET /reports/month`), positive cents. */
async function spentByCategory(context: BrowserContext): Promise<Map<number, number>> {
  const response = await context.request.get('/api/v1/reports/month')
  expect(response.ok(), await response.text()).toBe(true)
  const { data } = (await response.json()) as { data: { byCategory: CategoryLine[] } }
  return new Map(
    data.byCategory
      .filter((line) => line.bucket === 'category' && line.kind === 'expense')
      .map((line) => [line.categoryId as number, Math.abs(line.amountCents)])
  )
}

test.describe('journey 4: edit an amount and split it into two categories', () => {
  test('the new amount and the split land in the month report per category', async ({
    page,
    context,
  }) => {
    await signUpOwner(context)
    const ids = await categoryIds(context)
    const groceries = ids['groceries'] as number
    const restaurants = ids['restaurants-takeaway'] as number

    // One grocery expense today (quick add: the household's only account, today).
    const created = await context.request.post('/api/v1/transactions/quick', {
      headers: { 'X-XSRF-TOKEN': await xsrfToken(context) },
      data: { amountCents: 4250, categoryId: groceries, payee: 'Corner Grocer' },
    })
    expect(created.status(), await created.text()).toBe(201)

    const transactions = new TransactionsPage(page)
    await transactions.goto()
    await expect(transactions.row('Corner Grocer')).toContainText('−$42.50')

    // Edit the amount: $42.50 → $60.00.
    await transactions.open('Corner Grocer')
    await transactions.typeAmount('6000')
    await transactions.save()
    await expect(transactions.toast).toContainText('Changes saved.')
    await expect(page).toHaveURL(/\/transactions$/)
    await expect(transactions.row('Corner Grocer')).toContainText('−$60.00')

    // Split it: $40.00 groceries, the rest ($20.00) restaurants.
    await transactions.open('Corner Grocer')
    await transactions.openSplit()
    await transactions.typeSplitAmount('4000')
    await transactions.chooseSplitCategory(1, 'Restaurants & takeaway')
    await expect(transactions.splitStatus).toHaveText('The lines add up to $60.00.')
    await transactions.saveSplit()
    await expect(transactions.toast).toContainText('Split saved.')
    await transactions.closeSheet()
    await expect(transactions.row('Corner Grocer')).toContainText('Split')
    await expect(transactions.row('Corner Grocer')).toContainText('−$60.00')

    // The month report counts each line in its own category.
    await expect
      .poll(async () => Object.fromEntries(await spentByCategory(context)))
      .toEqual({ [groceries]: 4000, [restaurants]: 2000 })
  })
})

test.describe('journey: who paid', () => {
  test('the person chip offers everyone, you and joint, and joint keeps the shared rows', async ({
    page,
    context,
  }) => {
    await signUpOwner(context)
    const headers = { 'X-XSRF-TOKEN': await xsrfToken(context) }
    for (const data of [
      { amountCents: 120_000, payee: 'Shared Rent', paidByUserId: null },
      { amountCents: 1_800, payee: 'Solo Lunch' },
    ]) {
      const created = await context.request.post('/api/v1/transactions/quick', { headers, data })
      expect(created.status(), await created.text()).toBe(201)
    }

    const transactions = new TransactionsPage(page)
    await transactions.goto()
    await expect(transactions.row('Shared Rent')).toBeVisible()
    await expect(transactions.row('Solo Lunch')).toBeVisible()

    await transactions.filterChip('person').click()
    const options = page.getByRole('option')
    // A household of one: no partner between "You" and "Joint".
    await expect(options).toHaveText(['Everyone', 'You', 'Joint'])
    await page.getByRole('option', { name: 'Joint' }).click()

    await expect(transactions.filterChip('person')).toContainText('Joint')
    await expect(transactions.row('Shared Rent')).toBeVisible()
    await expect(transactions.row('Solo Lunch')).toHaveCount(0)

    await transactions.filterChip('person').click()
    await page.getByRole('option', { name: 'You' }).click()
    await expect(transactions.row('Solo Lunch')).toBeVisible()
    await expect(transactions.row('Shared Rent')).toHaveCount(0)
  })
})

test.describe('journey: select every matching transaction', () => {
  test('select all reaches the rows not loaded yet and recovers when one is gone', async ({
    page,
    context,
  }) => {
    test.slow()
    await signUpOwner(context)
    const headers = { 'X-XSRF-TOKEN': await xsrfToken(context) }
    // 55 rows: the list loads 50, so five are only reachable through "select all".
    const created: number[] = []
    for (let index = 0; index < 55; index++) {
      const response = await context.request.post('/api/v1/transactions/quick', {
        headers,
        data: { amountCents: 1_000 + index, payee: `Market stall ${index + 1}` },
      })
      expect(response.status(), await response.text()).toBe(201)
      created.push(((await response.json()) as { data: { id: number } }).data.id)
    }

    const transactions = new TransactionsPage(page)
    await transactions.goto()
    await expect(transactions.row('Market stall 55')).toBeVisible()
    await expect(page.getByTestId('transactions.loadMore')).toBeVisible()

    const bulk = page.getByTestId('transactions.bulk')
    const selectAll = page.getByTestId('transactions.bulk.all')
    await page.getByTestId('transactions.select.start').click()
    await expect(bulk).toContainText('0 selected')
    await expect(selectAll).toHaveText('Select all 55')
    await selectAll.click()
    await expect(bulk.locator('[aria-live="polite"]')).toHaveText('55 selected')
    await expect(selectAll).toHaveCount(0)

    // A filter change drops the selection.
    await page.getByTestId('transactions.search.toggle').click()
    await page.getByTestId('transactions.search').locator('input').fill('stall 1')
    await expect(bulk).toContainText('0 selected')
    await expect(selectAll).toHaveText('Select all 11')
    await page.getByTestId('transactions.search.toggle').click()
    await expect(selectAll).toHaveText('Select all 55')
    await selectAll.click()
    await expect(bulk).toContainText('55 selected')

    // One row deleted elsewhere: the API refuses the whole call, the
    // selection is read again and the person is told.
    const gone = await context.request.delete(`/api/v1/transactions/${created[0]}`, { headers })
    expect(gone.status(), await gone.text()).toBe(204)
    await transactions.bulkTag('market')
    await expect(transactions.toast).toContainText(
      'Some selected transactions are gone. Selection updated; try again.'
    )
    await expect(bulk).toContainText('54 selected')

    await transactions.bulkTag('market')
    await expect(transactions.toast).toContainText('Tags changed on 54 transactions.')
    await expect(bulk).toHaveCount(0)
    const tagged = await context.request.get('/api/v1/transactions?tag=market&perPage=100')
    expect(((await tagged.json()) as { metadata: { total: number } }).metadata.total).toBe(54)
  })
})
