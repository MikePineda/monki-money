import type { BrowserContext, Page } from '@playwright/test'
import { ScanPage } from '../pages/scan.page.ts'
import { expect, signUpOwner, test, xsrfToken } from '../support/fixtures.ts'
import { receiptPng } from '../support/png.ts'

/**
 * The E2E API runs the fake model, whose receipt answer is
 * apps/api/tests/fixtures/llm/receipt.json: Corner Grocer, 14 Sep 2026,
 * $23.45 in Groceries over three lines ($3.90, $16.55, $3.00).
 */
const MONTH = '2026-09'

interface LedgerRow {
  id: number
  date: string
  categoryId: number | null
  payee: string | null
  amountCents: number
  isSplit: boolean
  splits: { categoryId: number; amountCents: number; memo: string | null }[]
}

/** The month's ledger rows (`GET /transactions`). */
async function rowsIn(context: BrowserContext, month: string): Promise<LedgerRow[]> {
  const response = await context.request.get(`/api/v1/transactions?month=${month}`)
  expect(response.ok(), await response.text()).toBe(true)
  return ((await response.json()) as { data: LedgerRow[] }).data
}

/** Category ids of the household's seeded taxonomy, by slug. */
async function categoryIds(context: BrowserContext): Promise<Record<string, number>> {
  const response = await context.request.get('/api/v1/categories')
  expect(response.ok(), await response.text()).toBe(true)
  const { data } = (await response.json()) as { data: { id: number; slug: string }[] }
  return Object.fromEntries(data.map((category) => [category.slug, category.id]))
}

/** The month's expenses per category (`GET /reports/month`), positive cents. */
async function spentByCategory(context: BrowserContext, month: string) {
  const response = await context.request.get(`/api/v1/reports/month?month=${month}`)
  expect(response.ok(), await response.text()).toBe(true)
  const { data } = (await response.json()) as {
    data: { byCategory: { categoryId: number | null; kind: string; amountCents: number }[] }
  }
  return new Map(
    data.byCategory
      .filter((line) => line.kind === 'expense' && line.categoryId !== null)
      .map((line) => [line.categoryId as number, Math.abs(line.amountCents)])
  )
}

/**
 * The purchase as one row already in the ledger, the way a bank import
 * leaves it: one category, no payee (created by hand: only the server
 * writes `import` rows).
 */
async function bankRow(
  context: BrowserContext,
  data: { date: string; amountCents: number; categoryId: number; status?: 'pending' }
): Promise<LedgerRow> {
  const accounts = await context.request.get('/api/v1/accounts')
  const [account] = ((await accounts.json()) as { data: { id: number }[] }).data
  const created = await context.request.post('/api/v1/transactions', {
    headers: { 'X-XSRF-TOKEN': await xsrfToken(context) },
    data: { ...data, accountId: account?.id, kind: 'expense', description: 'SUPERMARKET 0042' },
  })
  expect(created.status(), await created.text()).toBe(201)
  return ((await created.json()) as { data: LedgerRow }).data
}

/**
 * One bank row imported and confirmed through the API (a synthetic NAB
 * CSV built in memory), so the household's bank data reaches `date`.
 */
async function importOneBankRow(context: BrowserContext, day: string): Promise<void> {
  const headers = { 'X-XSRF-TOKEN': await xsrfToken(context) }
  const account = await context.request.post('/api/v1/accounts', {
    headers,
    data: { name: 'Everyday', kind: 'transaction', externalAccountNumber: '555000222' },
  })
  expect(account.status(), await account.text()).toBe(201)
  const csv = [
    'Date,Amount,Account Number,,Transaction Type,Transaction Details,Balance,Category,Merchant Name,Processed On',
    `${day},-12.00,555000222,,EFTPOS DEBIT,POS SAMPLE BAKERY NORTHVALE,988.00,Takeaway,Sample Bakery,${day}`,
  ].join('\n')
  const staged = await context.request.post('/api/v1/imports', {
    headers,
    multipart: {
      file: { name: 'statement.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) },
    },
  })
  expect(staged.status(), await staged.text()).toBe(201)
  const [batch] = ((await staged.json()) as { data: { id: number }[] }).data
  const confirmed = await context.request.post(`/api/v1/imports/${batch?.id}/confirm`, {
    headers,
    data: {},
  })
  expect(confirmed.status(), await confirmed.text()).toBe(200)
}

test.describe('journey 6: scan a receipt', () => {
  // The photo goes straight to the bucket: the stack needs S3 (MinIO in docker-compose.test.yml).
  test.skip(
    process.env.DRIVE_DISK !== 's3' || !process.env.S3_ENDPOINT,
    'The E2E API has no S3 bucket (DRIVE_DISK=s3 and S3_* in e2e/e2e.env), so receipts cannot be uploaded'
  )

  test('photo, review, split by lines and save as one split expense', async ({ page, context }) => {
    await signUpOwner(context)
    expect(await rowsIn(context, MONTH)).toHaveLength(0)

    // Capture: a generated photo goes up through the presigned URL and is read.
    const scan = new ScanPage(page)
    await scan.goto()
    await scan.upload({ name: 'receipt.png', mimeType: 'image/png', buffer: receiptPng() })

    // Review: the fixture's merchant, total and category fill the form.
    await expect(scan.payee).toHaveValue('Corner Grocer')
    await expect(scan.amount).toHaveText('$23.45')
    await expect(scan.category).toHaveText('Groceries')
    await expect(scan.confidence).toHaveAttribute('data-level', 'high')

    // The reduced photo stays in memory while reviewing, to compare with the fields.
    await scan.showPhoto()
    await expect(scan.photo).toHaveAttribute('src', /^blob:/)
    await expect
      .poll(() => scan.photo.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBeGreaterThan(0)

    // Split by lines: one line per printed item, all in the receipt's category.
    await scan.splitByLines()
    await expect(scan.lines).toHaveCount(3)
    await expect(scan.lines.first()).toContainText('Bananas 1kg')
    await expect(scan.saveButton).toHaveText('Save −$23.45')
    await scan.save()

    // The ledger holds one split expense whose lines add up to the total.
    const rows = await rowsIn(context, MONTH)
    expect(rows).toHaveLength(1)
    const [row] = rows
    expect(row).toMatchObject({ payee: 'Corner Grocer', amountCents: -2345, isSplit: true })
    expect(row?.splits.map((split) => Math.abs(split.amountCents))).toEqual([390, 1655, 300])
    expect(row?.splits.map((split) => split.memo)).toEqual([
      'Bananas 1kg',
      'Coffee beans 500g',
      'Sourdough loaf',
    ])
  })

  test('a receipt of a purchase already in the ledger becomes its breakdown, not a second row', async ({
    page,
    context,
  }) => {
    await signUpOwner(context)
    const ids = await categoryIds(context)
    const restaurants = ids['restaurants-takeaway'] as number
    const groceries = ids['groceries'] as number
    // The bank row: same total, a day after the receipt, in the wrong category.
    const row = await bankRow(context, {
      date: '2026-09-15',
      amountCents: 2345,
      categoryId: restaurants,
    })
    expect((await spentByCategory(context, MONTH)).get(restaurants)).toBe(2345)

    const scan = new ScanPage(page)
    await scan.goto()
    await scan.uploadExpectingMatch({
      name: 'receipt.png',
      mimeType: 'image/png',
      buffer: receiptPng(),
    })

    // Offered first, with "Save as new" as the other choice.
    await expect(page.getByTestId('scan.match.one')).toContainText(
      'This is already in your month: No payee'
    )
    await expect(page.getByTestId('scan.match.new')).toHaveText('Save as new')
    await page.getByTestId('scan.match.add').click()

    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Add the breakdown')
    await expect(scan.lines).toHaveCount(3)
    await expect(scan.saveButton).toHaveText('Add breakdown')
    await scan.applyBreakdown(row.id)
    await expect(page).toHaveURL(/\/month$/)

    // Still one row: the same id, amount and date, now split by the receipt's lines.
    const rows = await rowsIn(context, MONTH)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: row.id,
      date: '2026-09-15',
      amountCents: -2345,
      payee: 'Corner Grocer',
      isSplit: true,
      categoryId: null,
    })
    expect(rows[0]?.splits.map((split) => split.memo)).toEqual([
      'Bananas 1kg',
      'Coffee beans 500g',
      'Sourdough loaf',
    ])
    // The month's totals moved from the single category to the lines' one.
    const spent = await spentByCategory(context, MONTH)
    expect(spent.get(restaurants) ?? 0).toBe(0)
    expect(spent.get(groceries)).toBe(2345)
  })

  test('scan receipt from a transaction: the difference to the bank amount gets its own line', async ({
    page,
    context,
  }) => {
    await signUpOwner(context)
    const ids = await categoryIds(context)
    const groceries = ids['groceries'] as number
    const restaurants = ids['restaurants-takeaway'] as number
    // The bank charged $25.00 (a card surcharge the receipt does not list).
    const row = await bankRow(context, {
      date: '2026-09-14',
      amountCents: 2500,
      categoryId: restaurants,
    })

    await page.goto(`/transactions/${row.id}`)
    await page.getByTestId('transactions.edit.scanReceipt').click()
    await expect(page).toHaveURL(new RegExp(`/scan\\?transaction=${row.id}$`))
    await expect(page.getByTestId('scan.onto.for')).toContainText('Receipt for No payee')
    await scan(page).upload({ name: 'receipt.png', mimeType: 'image/png', buffer: receiptPng() })

    // The receipt says $23.45, the bank $25.00: said before saving.
    await expect(page.getByTestId('scan.onto.totalDiffers')).toContainText(
      'The receipt says $23.45 and the transaction says $25.00.'
    )
    await expect(scan(page).saveButton).toBeDisabled()
    await page.getByTestId('scan.onto.totalDiffers.continue').click()
    await expect(scan(page).otherLine).toContainText('−$1.55')
    await scan(page).applyBreakdown(row.id)

    const [saved] = await rowsIn(context, MONTH)
    expect(saved).toMatchObject({ id: row.id, amountCents: -2500, isSplit: true })
    expect(saved?.splits.map((split) => [split.categoryId, Math.abs(split.amountCents)])).toEqual([
      [groceries, 390],
      [groceries, 1655],
      [groceries, 300],
      [restaurants, 155],
    ])
    expect(await rowsIn(context, MONTH)).toHaveLength(1)
  })

  test('a pending hold is offered, says it is pending at the bank and takes the breakdown', async ({
    page,
    context,
  }) => {
    await signUpOwner(context)
    const ids = await categoryIds(context)
    const hold = await bankRow(context, {
      date: '2026-09-14',
      amountCents: 2345,
      categoryId: ids['restaurants-takeaway'] as number,
      status: 'pending',
    })

    const scanner = scan(page)
    await scanner.goto()
    await scanner.uploadExpectingMatch({
      name: 'receipt.png',
      mimeType: 'image/png',
      buffer: receiptPng(),
    })

    await expect(page.getByTestId('scan.match.pending')).toHaveText('Pending at the bank')
    await page.getByTestId('scan.match.add').click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Add the breakdown')
    await scanner.applyBreakdown(hold.id)

    const rows = await rowsIn(context, MONTH)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: hold.id, amountCents: -2345, isSplit: true })
  })

  test('a bank row a card surcharge above the receipt is offered with the difference', async ({
    page,
    context,
  }) => {
    await signUpOwner(context)
    const ids = await categoryIds(context)
    const restaurants = ids['restaurants-takeaway'] as number
    // $24.00 is $0.55 above $23.45, within 3%.
    const row = await bankRow(context, {
      date: '2026-09-15',
      amountCents: 2400,
      categoryId: restaurants,
    })

    const scanner = scan(page)
    await scanner.goto()
    await scanner.uploadExpectingMatch({
      name: 'receipt.png',
      mimeType: 'image/png',
      buffer: receiptPng(),
    })

    await expect(page.getByTestId('scan.match.surcharge')).toHaveText(
      '$0.55 more than the receipt, maybe a card surcharge. It goes on its own line.'
    )
    await page.getByTestId('scan.match.add').click()
    await page.getByTestId('scan.onto.totalDiffers.continue').click()
    await expect(scanner.otherLine).toContainText('−$0.55')
    await scanner.applyBreakdown(row.id)

    const [saved] = await rowsIn(context, MONTH)
    expect(saved).toMatchObject({ id: row.id, amountCents: -2400, isSplit: true })
    const lines = saved?.splits.map((split) => Math.abs(split.amountCents)) ?? []
    expect(lines).toEqual([390, 1655, 300, 55])
    expect(lines.reduce((sum, cents) => sum + cents, 0)).toBe(2400)
    expect(await rowsIn(context, MONTH)).toHaveLength(1)
  })

  test('nothing found says how far the bank data reaches and the receipt still saves', async ({
    page,
    context,
  }) => {
    await signUpOwner(context)
    await importOneBankRow(context, '10 Sept 26')

    const scanner = scan(page)
    await scanner.goto()
    await scanner.upload({ name: 'receipt.png', mimeType: 'image/png', buffer: receiptPng() })

    const notice = page.getByTestId('scan.review.lookup')
    await expect(notice).toHaveAttribute('data-state', 'notFound')
    await expect(notice).toContainText(
      'No expense without a breakdown matches this receipt. Your bank data reaches Thu 10 Sept'
    )
    await scanner.save()

    const rows = await rowsIn(context, MONTH)
    expect(rows.map((row) => row.amountCents).sort((a, b) => a - b)).toEqual([-2345, -1200])
  })

  test.describe('when the match lookup fails', () => {
    // page.route() cannot see requests the service worker makes.
    test.use({ serviceWorkers: 'block' })

    test('a lookup that fails says the month could not be checked and the receipt still saves', async ({
      page,
      context,
    }) => {
      await signUpOwner(context)
      await page.route('**/api/v1/receipts/matches**', (route) =>
        route.fulfill({ status: 503, contentType: 'application/json', body: '{}' })
      )

      const scanner = scan(page)
      await scanner.goto()
      await scanner.upload({ name: 'receipt.png', mimeType: 'image/png', buffer: receiptPng() })

      const notice = page.getByTestId('scan.review.lookup')
      await expect(notice).toHaveAttribute('data-state', 'failed')
      await expect(notice).toContainText('Your month could not be checked for this purchase')
      await scanner.save()

      expect(await rowsIn(context, MONTH)).toHaveLength(1)
    })
  })
})

function scan(page: Page): ScanPage {
  return new ScanPage(page)
}
