import { test } from '@japa/runner'
import { freezeClock } from '#tests/helpers/ledger'
import { ITEM_NOW, itemisedLedger } from '#tests/helpers/item_ledger'
import { TransactionFactory } from '#database/factories/transaction_factory'

test.group('Reports: merchants', (group) => {
  group.each.setup(() => freezeClock(ITEM_NOW))

  test('top merchants rank the last six months by spend, transfers and private rows aside', async ({
    client,
    assert,
  }) => {
    const ledger = await itemisedLedger()

    const response = await client.get('/api/v1/reports/merchants').actingAs(ledger.owner)

    response.assertStatus(200)
    // Corner Grocer: 100.00 receipt + 20.00 + Alex's own private 12.00.
    assert.deepEqual(response.body().data, [
      { key: 'corner grocer', name: 'Corner Grocer', totalCents: 13_200, purchaseCount: 3 },
      {
        key: 'harbour bottle shop',
        name: 'Harbour Bottle Shop',
        totalCents: 3_000,
        purchaseCount: 1,
      },
      { key: 'chips ahoy cafe', name: 'Chips Ahoy Cafe', totalCents: 900, purchaseCount: 1 },
    ])
  })

  test('the partner sees their own private merchant but never the other’s private rows', async ({
    client,
    assert,
  }) => {
    const ledger = await itemisedLedger()

    const response = await client.get('/api/v1/reports/merchants').actingAs(ledger.member)

    const merchants = response.body().data
    assert.deepInclude(merchants, {
      key: 'secret snacks co',
      name: 'Secret Snacks Co',
      totalCents: 5_000,
      purchaseCount: 1,
    })
    // Alex's private 12.00 is not part of Sam's Corner Grocer.
    assert.deepInclude(merchants, {
      key: 'corner grocer',
      name: 'Corner Grocer',
      totalCents: 12_000,
      purchaseCount: 2,
    })
  })

  test('a month narrows the top merchants to it', async ({ client, assert }) => {
    const ledger = await itemisedLedger()

    const response = await client
      .get('/api/v1/reports/merchants')
      .qs({ month: '2026-08' })
      .actingAs(ledger.owner)

    assert.deepEqual(
      response.body().data.map((merchant: any) => [merchant.key, merchant.totalCents]),
      [['harbour bottle shop', 3_000]]
    )
  })

  test('a merchant detail splits by line category and says how much was itemised', async ({
    client,
    assert,
  }) => {
    const ledger = await itemisedLedger()
    const { snacks, alcohol, groceries } = ledger.categories

    const response = await client
      .get('/api/v1/reports/merchants/detail')
      .qs({ key: 'corner grocer' })
      .actingAs(ledger.owner)

    response.assertStatus(200)
    assert.deepEqual(response.body().data, {
      key: 'corner grocer',
      name: 'Corner Grocer',
      totalCents: 13_200,
      purchaseCount: 3,
      itemisedCount: 1,
      itemisedCents: 10_000,
      byCategory: [
        { categoryId: groceries.id, name: 'Groceries', totalCents: 6_500 },
        { categoryId: snacks.id, name: 'Snacks & vending', totalCents: 4_000 },
        { categoryId: alcohol.id, name: 'Alcohol', totalCents: 1_500 },
        { categoryId: null, name: null, totalCents: 1_200 },
      ],
      points: [
        { month: '2026-05', totalCents: 0 },
        { month: '2026-06', totalCents: 0 },
        { month: '2026-07', totalCents: 0 },
        { month: '2026-08', totalCents: 0 },
        { month: '2026-09', totalCents: 2_000 },
        { month: '2026-10', totalCents: 11_200 },
      ],
    })
  })

  test('the window of a merchant detail is months ending at month', async ({ client, assert }) => {
    const ledger = await itemisedLedger()

    const response = await client
      .get('/api/v1/reports/merchants/detail')
      .qs({ key: 'corner grocer', months: 7, month: '2026-09' })
      .actingAs(ledger.owner)

    const data = response.body().data
    assert.equal(data.points[0].month, '2026-03')
    assert.equal(data.points.at(-1).month, '2026-09')
    // 7.00 in March and 20.00 in September.
    assert.include(data, { totalCents: 2_700, purchaseCount: 2, itemisedCount: 0 })
  })

  test('the partner’s private merchant answers zeros, as an unknown one does', async ({
    client,
    assert,
  }) => {
    const ledger = await itemisedLedger()

    const hidden = await client
      .get('/api/v1/reports/merchants/detail')
      .qs({ key: 'secret snacks co' })
      .actingAs(ledger.owner)
    const unknown = await client
      .get('/api/v1/reports/merchants/detail')
      .qs({ key: 'nobody at all' })
      .actingAs(ledger.owner)
    const own = await client
      .get('/api/v1/reports/merchants/detail')
      .qs({ key: 'secret snacks co' })
      .actingAs(ledger.member)

    hidden.assertStatus(200)
    assert.include(hidden.body().data, {
      name: null,
      totalCents: 0,
      purchaseCount: 0,
      itemisedCount: 0,
    })
    assert.deepEqual(hidden.body().data.byCategory, [])
    assert.deepEqual({ ...hidden.body().data, key: null }, { ...unknown.body().data, key: null })
    assert.include(own.body().data, {
      name: 'Secret Snacks Co',
      totalCents: 5_000,
      itemisedCount: 1,
    })
  })

  test('another household’s merchant with the same key contributes nothing', async ({
    client,
    assert,
  }) => {
    const ledger = await itemisedLedger()

    const theirs = await client
      .get('/api/v1/reports/merchants/detail')
      .qs({ key: 'corner grocer' })
      .actingAs(ledger.other.owner)
    const ours = await client.get('/api/v1/reports/merchants').actingAs(ledger.owner)

    assert.include(theirs.body().data, { totalCents: 99_900, purchaseCount: 1 })
    assert.equal(ours.body().data[0].totalCents, 13_200)
  })

  test('the merchant detail needs a key and at most 24 months', async ({ client }) => {
    const ledger = await itemisedLedger()

    for (const qs of [{}, { key: '' }, { key: 'corner grocer', months: 25 }]) {
      const response = await client
        .get('/api/v1/reports/merchants/detail')
        .qs(qs)
        .actingAs(ledger.owner)
      response.assertStatus(422)
    }
  })

  test('a transaction’s detail carries its merchant key, the merchant screen’s link', async ({
    client,
    assert,
  }) => {
    const ledger = await itemisedLedger()

    const receipt = await client
      .get(`/api/v1/transactions/${ledger.receipt.id}`)
      .actingAs(ledger.owner)
    const ownPrivate = await client
      .get(`/api/v1/transactions/${ledger.alexsSecret.id}`)
      .actingAs(ledger.owner)

    receipt.assertStatus(200)
    assert.equal(receipt.body().data.merchantKey, 'corner grocer')
    assert.equal(ownPrivate.body().data.merchantKey, 'corner grocer')
    // The key is the one the merchant report answers for that merchant.
    const detail = await client
      .get('/api/v1/reports/merchants/detail')
      .qs({ key: receipt.body().data.merchantKey })
      .actingAs(ledger.owner)
    assert.equal(detail.body().data.name, 'Corner Grocer')
  })

  test('a partner’s private transaction never gives its merchant key away', async ({
    client,
    assert,
  }) => {
    const ledger = await itemisedLedger()

    const masked = await client
      .get(`/api/v1/transactions/${ledger.samsSecret.id}`)
      .actingAs(ledger.owner)

    masked.assertStatus(200)
    assert.isTrue(masked.body().data.isMasked)
    assert.isNull(masked.body().data.merchantKey)
  })

  test('test_the_merchants_report_refuses_a_window_ending_before_it_starts_or_longer_than_24_months', async ({
    client,
  }) => {
    const ledger = await itemisedLedger()
    const get = (qs: Record<string, string>) =>
      client
        .get('/api/v1/reports/merchants')
        .qs({ ...qs })
        .actingAs(ledger.owner)

    const backwards = await get({ from: '2026-10-01', to: '2026-09-30' })
    const tooLong = await get({ from: '2024-10-01', to: '2026-10-01' })
    const openEnded = await get({ from: '2020-01-01' })
    const twoYears = await get({ from: '2024-10-01', to: '2026-09-30' })
    const sameDay = await get({ from: '2026-10-10', to: '2026-10-10' })
    const monthWins = await get({ month: '2026-09', from: '2026-10-01', to: '2020-01-01' })

    backwards.assertStatus(422)
    tooLong.assertStatus(422)
    openEnded.assertStatus(422)
    twoYears.assertStatus(200)
    sameDay.assertStatus(200)
    monthWins.assertStatus(200)
  })

  test('test_merchant_key_is_null_for_income_rows_and_transfer_legs', async ({
    client,
    assert,
  }) => {
    const ledger = await itemisedLedger()
    const base = {
      householdId: ledger.household.id,
      accountId: ledger.accounts[0].id,
      createdByUserId: ledger.owner.id,
      date: '2026-10-08',
      payee: 'Corner Grocer',
    }
    const income = await TransactionFactory.merge(base).apply('income').create()
    const leg = await TransactionFactory.merge(base).apply('transfer').create()

    for (const row of [income, leg]) {
      const response = await client.get(`/api/v1/transactions/${row.id}`).actingAs(ledger.owner)
      response.assertStatus(200)
      assert.isNull(response.body().data.merchantKey, `${row.kind} ${row.id}`)
    }
  })
})
