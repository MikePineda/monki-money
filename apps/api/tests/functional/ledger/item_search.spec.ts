import { test } from '@japa/runner'
import { freezeClock } from '#tests/helpers/ledger'
import { ITEM_NOW, itemisedLedger } from '#tests/helpers/item_ledger'

/** The rows of a `GET /transactions` page by id. */
function byId(body: any): Map<number, any> {
  return new Map(body.data.map((row: any) => [row.id, row]))
}

test.group('Ledger: item search below the bank row', (group) => {
  group.each.setup(() => freezeClock(ITEM_NOW))

  test('a split line memo matches the text search and says so', async ({ client, assert }) => {
    const ledger = await itemisedLedger()

    const response = await client
      .get('/api/v1/transactions')
      .qs({ q: 'CHIPS', month: '2026-10' })
      .actingAs(ledger.owner)

    response.assertStatus(200)
    const rows = byId(response.body())
    const receipt = rows.get(ledger.receipt.id)
    assert.exists(receipt, 'found by a line memo')
    assert.deepEqual(
      receipt.splits.map((line: any) => [line.memo, line.matched]),
      [
        ['Potato chips family pack', true],
        ['Pale ale 6 pack', false],
        ['Fruit and veg', false],
      ]
    )
    // Payee and notes keep matching as before.
    assert.isTrue(rows.has(ledger.cafe.id))
    assert.isTrue(rows.has(ledger.alexsSecret.id))
  })

  test('without a text filter no split line is marked as matched', async ({ client, assert }) => {
    const ledger = await itemisedLedger()

    const response = await client
      .get('/api/v1/transactions')
      .qs({ month: '2026-10' })
      .actingAs(ledger.owner)

    response.assertStatus(200)
    const receipt = byId(response.body()).get(ledger.receipt.id)
    assert.deepEqual(
      receipt.splits.map((line: any) => line.matched),
      [false, false, false]
    )
  })

  test('the wildcards of a search are taken literally in line memos too', async ({
    client,
    assert,
  }) => {
    const ledger = await itemisedLedger()

    const response = await client
      .get('/api/v1/transactions')
      .qs({ q: 'chips%pack' })
      .actingAs(ledger.owner)

    response.assertStatus(200)
    assert.deepEqual(response.body().data, [])
  })

  test('a partner’s private line memo never matches, the reader’s own does', async ({
    client,
    assert,
  }) => {
    const ledger = await itemisedLedger()

    const alex = await client
      .get('/api/v1/transactions')
      .qs({ q: 'vinegar' })
      .actingAs(ledger.owner)
    const sam = await client
      .get('/api/v1/transactions')
      .qs({ q: 'vinegar' })
      .actingAs(ledger.member)

    alex.assertStatus(200)
    assert.deepEqual(alex.body().data, [])
    const own = byId(sam.body()).get(ledger.samsSecret.id)
    assert.exists(own)
    assert.deepEqual(
      own.splits.map((line: any) => line.matched),
      [true, false]
    )
  })

  test('another household’s line memos never match', async ({ client, assert }) => {
    const ledger = await itemisedLedger()

    const response = await client
      .get('/api/v1/transactions')
      .qs({ q: 'Potato chips' })
      .actingAs(ledger.other.owner)

    response.assertStatus(200)
    assert.deepEqual(response.body().data, [])
  })
})
