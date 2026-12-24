import { test } from '@japa/runner'
import { containsText } from '#domain/text/contains_text'
import { itemSpend, MAX_ITEM_LINES } from '#domain/reports/item_spend'
import { describedPosting, splitPurchase, transferLegs } from '#tests/helpers/postings'

const SNACKS = 10
const ALCOHOL = 11
const GROCERIES = 12
const SALARY = { categoryId: 90, groupId: 9, groupKind: 'income' as const }

/** The 100.00 supermarket receipt: snacks 40, alcohol 15, groceries 45. */
function supermarketReceipt(date = '2026-10-10') {
  return splitPurchase(
    [
      { memo: 'Potato chips family pack', amountCents: -4_000, categoryId: SNACKS },
      { memo: 'Pale ale 6 pack', amountCents: -1_500, categoryId: ALCOHOL },
      { memo: 'Fruit and veg', amountCents: -4_500, categoryId: GROCERIES },
    ],
    { date, payee: 'Corner Grocer' }
  )
}

test.group('Reports: item spend', () => {
  test('a text matches whatever its letter case, and empty text never matches', ({ assert }) => {
    assert.isTrue(containsText('Potato CHIPS', 'chips'))
    assert.isTrue(containsText('50% off', '%'))
    assert.isFalse(containsText('Pale ale', 'chips'))
    assert.isFalse(containsText(null, 'chips'))
  })

  test('only the split lines whose memo matches count, positive on the expense side', ({
    assert,
  }) => {
    const report = itemSpend(supermarketReceipt(), 'chips')

    assert.include(report, { totalCents: 4_000, lineCount: 1, transactionCount: 1 })
    assert.deepEqual(report.byCategory, [{ categoryId: SNACKS, totalCents: 4_000 }])
    assert.deepEqual(report.byMerchant, [{ merchant: 'Corner Grocer', totalCents: 4_000 }])
    assert.deepInclude(report.lines[0], {
      memo: 'Potato chips family pack',
      amountCents: 4_000,
      categoryId: SNACKS,
      merchant: 'Corner Grocer',
      date: '2026-10-10',
    })
    assert.isNotNull(report.lines[0].splitId)
  })

  test('an unsplit row counts by its note, never by its payee or bank text', ({ assert }) => {
    const postings = [
      describedPosting({ payee: 'Chips Ahoy Cafe', amountCents: -900 }),
      describedPosting({ rawDescription: 'CHIPS WAREHOUSE SYDNEY', amountCents: -800 }),
      describedPosting({ note: 'Chips for the party', amountCents: -700, categoryId: SNACKS }),
    ]

    const report = itemSpend(postings, 'chips')

    assert.include(report, { totalCents: 700, lineCount: 1, transactionCount: 1 })
    assert.equal(report.lines[0].memo, 'Chips for the party')
    assert.isNull(report.lines[0].splitId)
  })

  test('the note of a split row does not count: its lines say what was bought', ({ assert }) => {
    const postings = splitPurchase(
      [
        { memo: 'Sparkling water', amountCents: -300 },
        { memo: 'Bread', amountCents: -500 },
      ],
      { note: 'chips run' }
    )

    assert.equal(itemSpend(postings, 'chips').lineCount, 0)
  })

  test('a refund line reduces the total, and income or transfers never count', ({ assert }) => {
    const postings = [
      ...supermarketReceipt('2026-10-01'),
      // Returned one bag of chips: an income row in an expense category.
      describedPosting({
        kind: 'income',
        amountCents: 1_000,
        categoryId: SNACKS,
        note: 'Chips refund',
      }),
      describedPosting({ ...SALARY, kind: 'income', amountCents: 50_000, note: 'chips bonus' }),
      ...transferLegs(2_000).map((leg) => describedPosting({ ...leg, note: 'chips money' })),
    ]

    const report = itemSpend(postings, 'chips')

    assert.include(report, { totalCents: 3_000, lineCount: 2, transactionCount: 2 })
  })

  test('lines come newest first and stop at the cap, while totals cover every match', ({
    assert,
  }) => {
    const postings = Array.from({ length: MAX_ITEM_LINES + 5 }, (_, index) =>
      describedPosting({
        date: `2026-${String(1 + (index % 12)).padStart(2, '0')}-01`,
        note: 'chips',
        amountCents: -100,
      })
    )

    const report = itemSpend(postings, 'chips')

    assert.equal(report.totalCents, 100 * (MAX_ITEM_LINES + 5))
    assert.equal(report.lineCount, MAX_ITEM_LINES + 5)
    assert.lengthOf(report.lines, MAX_ITEM_LINES)
    const dates = report.lines.map((line) => line.date)
    assert.deepEqual(dates, [...dates].sort().reverse())
  })

  test('categories and merchants come biggest first, uncategorized under a null id', ({
    assert,
  }) => {
    const postings = [
      describedPosting({ payee: 'Harbour Bottle Shop', note: 'ale', amountCents: -2_000 }),
      describedPosting({
        payee: 'Corner Grocer',
        note: 'ale',
        amountCents: -500,
        categoryId: null,
      }),
    ]

    const report = itemSpend(postings, 'ale')

    assert.deepEqual(report.byMerchant, [
      { merchant: 'Harbour Bottle Shop', totalCents: 2_000 },
      { merchant: 'Corner Grocer', totalCents: 500 },
    ])
    assert.deepEqual(report.byCategory, [
      { categoryId: 10, totalCents: 2_000 },
      { categoryId: null, totalCents: 500 },
    ])
  })

  test('test_a_row_with_no_payee_is_named_by_its_merchant_key_never_by_its_bank_text', ({
    assert,
  }) => {
    const postings = [
      describedPosting({
        payee: null,
        rawDescription: 'V0000 01/01 HARBOUR BOTTLE 0000000000',
        note: 'ale',
      }),
    ]

    const spend = itemSpend(postings, 'ale')

    assert.equal(spend.lines[0].merchant, 'harbour bottle')
    assert.deepEqual(spend.byMerchant, [
      { merchant: 'harbour bottle', totalCents: spend.totalCents },
    ])
  })
})
