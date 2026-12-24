import { test } from '@japa/runner'
import { payeeMerchantKey } from '#domain/recurring/merchant_key'
import { MAX_MERCHANTS, merchantDetail, topMerchants } from '#domain/reports/merchant_breakdown'
import { describedPosting, splitPurchase, transferLegs } from '#tests/helpers/postings'

const SNACKS = 10
const ALCOHOL = 11
const GROCERIES = 12
/** A merchant name per index with no digits (merchant keys drop them). */
function shopName(index: number) {
  return `Shop ${String.fromCharCode(97 + (index % 26))}${String.fromCharCode(97 + Math.floor(index / 26))}`
}

const GROCER = payeeMerchantKey('Corner Grocer')
const BOTTLE_SHOP = payeeMerchantKey('Harbour Bottle Shop')

function grocerReceipt(date: string) {
  return splitPurchase(
    [
      { memo: 'Potato chips', amountCents: -4_000, categoryId: SNACKS },
      { memo: 'Pale ale', amountCents: -1_500, categoryId: ALCOHOL },
      { memo: 'Fruit', amountCents: -4_500, categoryId: GROCERIES },
    ],
    { date, payee: 'Corner Grocer' }
  )
}

test.group('Reports: merchant breakdown', () => {
  test('top merchants add up their purchases, biggest first, refunds reduce the total', ({
    assert,
  }) => {
    const postings = [
      ...grocerReceipt('2026-10-01'),
      describedPosting({ payee: 'Corner Grocer', amountCents: -2_000, date: '2026-10-05' }),
      describedPosting({
        payee: 'Corner Grocer',
        kind: 'income',
        amountCents: 500,
        date: '2026-10-06',
      }),
      describedPosting({ payee: 'Harbour Bottle Shop', amountCents: -3_000, date: '2026-10-07' }),
      ...transferLegs(50_000).map((leg) => describedPosting({ ...leg, payee: 'Savings' })),
    ]

    assert.deepEqual(topMerchants(postings), [
      { key: GROCER, name: 'Corner Grocer', totalCents: 11_500, purchaseCount: 2 },
      { key: BOTTLE_SHOP, name: 'Harbour Bottle Shop', totalCents: 3_000, purchaseCount: 1 },
    ])
  })

  test('the imported bank key groups rows whatever the payee spelling, named by the latest', ({
    assert,
  }) => {
    const postings = [
      describedPosting({
        payee: 'corner grocer',
        bankMerchantKey: 'corner grocer',
        date: '2026-09-01',
      }),
      describedPosting({
        payee: 'Corner Grocer Co',
        bankMerchantKey: 'corner grocer',
        date: '2026-10-01',
      }),
    ]

    const [merchant] = topMerchants(postings)

    assert.include(merchant, { key: 'corner grocer', name: 'Corner Grocer Co', purchaseCount: 2 })
  })

  test('the list stops at the cap and leaves out merchants that only refunded', ({ assert }) => {
    const postings = [
      ...Array.from({ length: MAX_MERCHANTS + 3 }, (_, index) =>
        describedPosting({ payee: shopName(index), amountCents: -(100 + index) })
      ),
      describedPosting({ payee: 'Refund only', kind: 'income', amountCents: 900 }),
    ]

    const merchants = topMerchants(postings)

    assert.lengthOf(merchants, MAX_MERCHANTS)
    assert.equal(merchants[0].name, shopName(MAX_MERCHANTS + 2))
    assert.notInclude(
      merchants.map((merchant) => merchant.name),
      'Refund only'
    )
  })

  test('the detail splits by line category, counts itemised purchases and fills every month', ({
    assert,
  }) => {
    const postings = [
      ...grocerReceipt('2026-08-03'),
      describedPosting({
        payee: 'Corner Grocer',
        amountCents: -2_000,
        categoryId: GROCERIES,
        date: '2026-10-05',
      }),
      describedPosting({ payee: 'Harbour Bottle Shop', amountCents: -3_000, date: '2026-10-07' }),
    ]

    const detail = merchantDetail(postings, GROCER, ['2026-08', '2026-09', '2026-10'])

    assert.deepEqual(detail, {
      key: GROCER,
      name: 'Corner Grocer',
      totalCents: 12_000,
      purchaseCount: 2,
      itemisedCount: 1,
      itemisedCents: 10_000,
      byCategory: [
        { categoryId: GROCERIES, totalCents: 6_500 },
        { categoryId: SNACKS, totalCents: 4_000 },
        { categoryId: ALCOHOL, totalCents: 1_500 },
      ],
      points: [
        { month: '2026-08', totalCents: 10_000 },
        { month: '2026-09', totalCents: 0 },
        { month: '2026-10', totalCents: 2_000 },
      ],
    })
  })

  test('an unknown merchant answers zeros and no name', ({ assert }) => {
    const detail = merchantDetail(grocerReceipt('2026-10-01'), 'nobody', ['2026-10'])

    assert.deepEqual(detail, {
      key: 'nobody',
      name: null,
      totalCents: 0,
      purchaseCount: 0,
      itemisedCount: 0,
      itemisedCents: 0,
      byCategory: [],
      points: [{ month: '2026-10', totalCents: 0 }],
    })
  })
})
