import { test } from '@japa/runner'
import { freezeClock } from '#tests/helpers/ledger'
import { ITEM_NOW, itemisedLedger } from '#tests/helpers/item_ledger'

test.group('Reports: item spend', (group) => {
  group.each.setup(() => freezeClock(ITEM_NOW))

  test('item spend adds up matching line memos and notes over the last six months', async ({
    client,
    assert,
  }) => {
    const ledger = await itemisedLedger()
    const { snacks, groceries } = ledger.categories

    const response = await client
      .get('/api/v1/reports/items')
      .qs({ q: ' chips ' })
      .actingAs(ledger.owner)

    response.assertStatus(200)
    const data = response.body().data
    // 40.00 line + 20.00 note + 12.00 of Alex's own private row. Never the
    // cafe's payee, the transfer's memo, Sam's private line, March or the
    // other household.
    assert.include(data, {
      query: 'chips',
      from: '2026-05-01',
      to: '2026-10-31',
      totalCents: 7_200,
      lineCount: 3,
      transactionCount: 3,
    })
    assert.deepEqual(data.byCategory, [
      { categoryId: snacks.id, name: 'Snacks & vending', totalCents: 4_000 },
      { categoryId: groceries.id, name: 'Groceries', totalCents: 2_000 },
      { categoryId: null, name: null, totalCents: 1_200 },
    ])
    assert.deepEqual(data.byMerchant, [{ merchant: 'Corner Grocer', totalCents: 7_200 }])
    assert.deepEqual(data.lines, [
      {
        transactionId: ledger.alexsSecret.id,
        splitId: null,
        date: '2026-10-12',
        merchant: 'Corner Grocer',
        memo: 'chips for the surprise',
        amountCents: 1_200,
        categoryId: null,
      },
      {
        transactionId: ledger.receipt.id,
        splitId: data.lines[1].splitId,
        date: '2026-10-10',
        merchant: 'Corner Grocer',
        memo: 'Potato chips family pack',
        amountCents: 4_000,
        categoryId: snacks.id,
      },
      {
        transactionId: ledger.noted.id,
        splitId: null,
        date: '2026-09-05',
        merchant: 'Corner Grocer',
        memo: 'Chips and dip for the party',
        amountCents: 2_000,
        categoryId: groceries.id,
      },
    ])
    assert.isNumber(data.lines[1].splitId)
  })

  test('a partner’s private split row is left out entirely, the reader’s own counts', async ({
    client,
    assert,
  }) => {
    const ledger = await itemisedLedger()

    const alex = await client
      .get('/api/v1/reports/items')
      .qs({ q: 'vinegar' })
      .actingAs(ledger.owner)
    const sam = await client
      .get('/api/v1/reports/items')
      .qs({ q: 'vinegar' })
      .actingAs(ledger.member)

    assert.include(alex.body().data, { totalCents: 0, lineCount: 0, transactionCount: 0 })
    assert.deepEqual(alex.body().data.byMerchant, [])
    assert.include(sam.body().data, { totalCents: 2_000, lineCount: 1 })
    assert.deepEqual(sam.body().data.byMerchant, [
      { merchant: 'Secret Snacks Co', totalCents: 2_000 },
    ])
    // And Alex's private note stays out of Sam's chips.
    const samsChips = await client
      .get('/api/v1/reports/items')
      .qs({ q: 'chips' })
      .actingAs(ledger.member)
    assert.include(samsChips.body().data, { totalCents: 8_000, lineCount: 3 })
    assert.notInclude(
      samsChips.body().data.lines.map((line: any) => line.transactionId),
      ledger.alexsSecret.id
    )
  })

  test('a month wins over from and to, and from/to narrow the window', async ({
    client,
    assert,
  }) => {
    const ledger = await itemisedLedger()

    const september = await client
      .get('/api/v1/reports/items')
      .qs({ q: 'chips', month: '2026-09', from: '2026-01-01', to: '2026-12-31' })
      .actingAs(ledger.owner)
    const march = await client
      .get('/api/v1/reports/items')
      .qs({ q: 'chips', from: '2026-03-01', to: '2026-03-31' })
      .actingAs(ledger.owner)

    assert.include(september.body().data, {
      from: '2026-09-01',
      to: '2026-09-30',
      totalCents: 2_000,
    })
    assert.include(march.body().data, { totalCents: 700, lineCount: 1 })
  })

  test('another household’s items never count', async ({ client, assert }) => {
    const ledger = await itemisedLedger()

    const response = await client
      .get('/api/v1/reports/items')
      .qs({ q: 'chips' })
      .actingAs(ledger.other.owner)

    // Only its own noted row: none of the itemised household's lines.
    assert.include(response.body().data, { totalCents: 99_900, lineCount: 1 })
  })

  test('the item report needs a query of 1 to 100 characters', async ({ client }) => {
    const ledger = await itemisedLedger()

    for (const qs of [{}, { q: '   ' }, { q: 'x'.repeat(101) }, { q: 'chips', month: '2026-13' }]) {
      const response = await client.get('/api/v1/reports/items').qs(qs).actingAs(ledger.owner)
      response.assertStatus(422)
    }
  })

  test('test_the_item_report_refuses_a_window_ending_before_it_starts_or_longer_than_24_months', async ({
    client,
  }) => {
    const ledger = await itemisedLedger()
    const get = (qs: Record<string, string>) =>
      client
        .get('/api/v1/reports/items')
        .qs({ q: 'chips', ...qs })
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
})
