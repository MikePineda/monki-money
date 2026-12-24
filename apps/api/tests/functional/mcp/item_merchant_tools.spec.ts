import { test } from '@japa/runner'
import { freezeClock } from '#tests/helpers/ledger'
import { connectMcp, principalFor } from '#tests/helpers/mcp'
import { ITEM_NOW, itemisedLedger } from '#tests/helpers/item_ledger'
import { TransactionFactory } from '#database/factories/transaction_factory'

test.group('MCP: items and merchants', (group) => {
  group.each.setup(() => freezeClock(ITEM_NOW))

  test('search_transactions says which split line matched the text', async ({ assert }) => {
    const ledger = await itemisedLedger()
    const mcp = await connectMcp(principalFor(ledger, ledger.owner))

    const { transactions } = await mcp.data('search_transactions', { text: 'chips' })
    const receipt = transactions.find((row: any) => row.id === ledger.receipt.id)

    assert.deepEqual(
      receipt.splits.map((line: any) => [line.memo, line.matched]),
      [
        ['Potato chips family pack', true],
        ['Pale ale 6 pack', false],
        ['Fruit and veg', false],
      ]
    )
    await mcp.close()
  })

  test('get_item_spend matches the API report and leaves out the partner’s private rows', async ({
    client,
    assert,
  }) => {
    const ledger = await itemisedLedger()
    const alex = await connectMcp(principalFor(ledger, ledger.owner))
    const sam = await connectMcp(principalFor(ledger, ledger.member))

    const chips = await alex.data('get_item_spend', { query: 'chips' })
    const api = await client.get('/api/v1/reports/items').qs({ q: 'chips' }).actingAs(ledger.owner)
    const hidden = await alex.data('get_item_spend', { query: 'vinegar' })
    const own = await sam.data('get_item_spend', { query: 'vinegar' })

    assert.equal(chips.total.cents, api.body().data.totalCents)
    assert.equal(chips.total.cents, 7_200)
    assert.deepEqual(
      chips.lines.map((line: any) => [line.transactionId, line.amount.cents]),
      api.body().data.lines.map((line: any) => [line.transactionId, line.amountCents])
    )
    assert.include(hidden, { lineCount: 0, transactionCount: 0 })
    assert.equal(hidden.total.cents, 0)
    assert.deepEqual(hidden.byMerchant, [])
    assert.notInclude(JSON.stringify(hidden), 'Secret Snacks')
    assert.equal(own.total.cents, 2_000)
    assert.equal(own.byMerchant[0].merchant, 'Secret Snacks Co')
    await alex.close()
    await sam.close()
  })

  test('get_merchant_breakdown lists the top merchants and details one', async ({ assert }) => {
    const ledger = await itemisedLedger()
    const mcp = await connectMcp(principalFor(ledger, ledger.owner))

    const { merchants } = await mcp.data('get_merchant_breakdown', {})
    const { merchant } = await mcp.data('get_merchant_breakdown', { key: merchants[0].key })

    assert.deepInclude(merchants[0], {
      key: 'corner grocer',
      name: 'Corner Grocer',
      purchaseCount: 3,
    })
    assert.equal(merchants[0].total.cents, 13_200)
    assert.include(merchant, { name: 'Corner Grocer', purchaseCount: 3, itemisedCount: 1 })
    assert.equal(merchant.itemised.cents, 10_000)
    assert.lengthOf(merchant.points, 6)
    assert.deepEqual(
      merchant.byCategory.map((line: any) => [line.name, line.total.cents]),
      [
        ['Groceries', 6_500],
        ['Snacks & vending', 4_000],
        ['Alcohol', 1_500],
        [null, 1_200],
      ]
    )
    await mcp.close()
  })

  test('test_a_row_without_payee_is_named_by_its_merchant_key_never_by_its_bank_text', async ({
    assert,
  }) => {
    const ledger = await itemisedLedger()
    const bankText = 'V0000 01/01 SAMPLE SHOP 0000000000'
    await TransactionFactory.merge({
      householdId: ledger.household.id,
      accountId: ledger.accounts[0].id,
      createdByUserId: ledger.owner.id,
      date: '2026-10-11',
      amountCents: -700,
      payee: null,
      rawDescription: bankText,
      description: 'Crisps',
    }).create()
    const mcp = await connectMcp(principalFor(ledger, ledger.owner))

    const crisps = await mcp.call('get_item_spend', { query: 'crisps' })
    const top = await mcp.call('get_merchant_breakdown', {})
    const detail = await mcp.call('get_merchant_breakdown', { key: 'sample shop' })

    assert.deepEqual(crisps.data.byMerchant[0].merchant, 'sample shop')
    assert.equal(crisps.data.lines[0].merchant, 'sample shop')
    assert.deepInclude(
      top.data.merchants.map((line: any) => [line.key, line.name]),
      ['sample shop', 'sample shop']
    )
    assert.equal(detail.data.merchant.name, 'sample shop')
    for (const answer of [crisps, top, detail]) {
      for (const leak of [bankText, 'V0000', '0000000000', 'SAMPLE SHOP']) {
        assert.notInclude(JSON.stringify(answer.result), leak)
      }
    }
    await mcp.close()
  })

  test('get_merchant_breakdown never shows the partner’s private merchant', async ({ assert }) => {
    const ledger = await itemisedLedger()
    const alex = await connectMcp(principalFor(ledger, ledger.owner))
    const sam = await connectMcp(principalFor(ledger, ledger.member))

    const { merchants } = await alex.data('get_merchant_breakdown', {})
    const { merchant: hidden } = await alex.data('get_merchant_breakdown', {
      key: 'secret snacks co',
    })
    const { merchants: samsMerchants } = await sam.data('get_merchant_breakdown', {})

    assert.notInclude(
      merchants.map((line: any) => line.key),
      'secret snacks co'
    )
    assert.include(hidden, { name: null, purchaseCount: 0, itemisedCount: 0 })
    assert.equal(hidden.total.cents, 0)
    assert.deepEqual(hidden.byCategory, [])
    assert.include(
      samsMerchants.map((line: any) => line.key),
      'secret snacks co'
    )
    await alex.close()
    await sam.close()
  })

  test('another household’s merchant with the same key adds nothing to the tools', async ({
    assert,
  }) => {
    const ledger = await itemisedLedger()
    const outsider = await connectMcp(principalFor(ledger.other, ledger.other.owner))

    const { merchant } = await outsider.data('get_merchant_breakdown', { key: 'corner grocer' })
    const chips = await outsider.data('get_item_spend', { query: 'Potato chips' })

    assert.equal(merchant.total.cents, 99_900)
    assert.equal(merchant.itemisedCount, 0)
    assert.equal(chips.lineCount, 0)
    await outsider.close()
  })

  test('get_merchant_breakdown refuses mixed arguments', async ({ assert }) => {
    const ledger = await itemisedLedger()
    const mcp = await connectMcp(principalFor(ledger, ledger.owner))

    const monthsWithoutKey = await mcp.call('get_merchant_breakdown', { months: 3 })
    const rangeWithKey = await mcp.call('get_merchant_breakdown', {
      key: 'corner grocer',
      from: '2026-01-01',
    })

    assert.isTrue(monthsWithoutKey.isError)
    assert.isTrue(rangeWithKey.isError)
    assert.match(rangeWithKey.text, /invalid input/i)
    await mcp.close()
  })

  test('test_both_tools_refuse_a_window_ending_before_it_starts_or_longer_than_24_months', async ({
    assert,
  }) => {
    const ledger = await itemisedLedger()
    const mcp = await connectMcp(principalFor(ledger, ledger.owner))

    const answers = [
      await mcp.call('get_item_spend', { query: 'chips', from: '2026-10-01', to: '2026-09-30' }),
      await mcp.call('get_item_spend', { query: 'chips', from: '2024-10-01', to: '2026-10-01' }),
      await mcp.call('get_merchant_breakdown', { from: '2026-10-01', to: '2026-09-30' }),
      await mcp.call('get_merchant_breakdown', { from: '2020-01-01' }),
    ]

    for (const answer of answers) {
      assert.isTrue(answer.isError)
      assert.match(answer.text, /invalid input/i)
    }
    await mcp.close()
  })
})
