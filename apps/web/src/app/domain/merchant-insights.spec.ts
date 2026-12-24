import {
  itemCoverage,
  matchedMemos,
  merchantCategoryBars,
  merchantTrend,
} from './merchant-insights'

describe('itemCoverage', () => {
  it('test_some_itemised_purchases_count_and_add_up', () => {
    expect(
      itemCoverage({
        purchaseCount: 9,
        totalCents: 41_000,
        itemisedCount: 3,
        itemisedCents: 12_000,
      })
    ).toEqual({
      kind: 'some',
      itemised: 3,
      purchases: 9,
      itemisedCents: 12_000,
      totalCents: 41_000,
    })
  })

  it('test_no_itemised_purchase_is_an_invitation_not_a_gap', () => {
    expect(
      itemCoverage({ purchaseCount: 4, totalCents: 8_000, itemisedCount: 0, itemisedCents: 0 }).kind
    ).toBe('none')
  })

  it('test_every_purchase_itemised_is_all', () => {
    expect(
      itemCoverage({ purchaseCount: 2, totalCents: 8_000, itemisedCount: 2, itemisedCents: 8_000 })
        .kind
    ).toBe('all')
  })

  it('test_no_purchase_at_all_is_empty', () => {
    expect(
      itemCoverage({ purchaseCount: 0, totalCents: 0, itemisedCount: 0, itemisedCents: 0 }).kind
    ).toBe('empty')
  })
})

describe('merchantCategoryBars', () => {
  it('test_categories_become_bars_and_uncategorized_takes_its_label', () => {
    expect(
      merchantCategoryBars(
        [
          { categoryId: 4, name: 'Snacks', totalCents: 4_000 },
          { categoryId: null, name: null, totalCents: 1_200 },
        ],
        'Uncategorised'
      )
    ).toEqual([
      { id: 'c4', label: 'Snacks', valueCents: 4_000 },
      { id: 'none', label: 'Uncategorised', valueCents: 1_200, other: true },
    ])
  })

  it('test_a_refunded_category_with_nothing_left_is_not_drawn', () => {
    expect(
      merchantCategoryBars([{ categoryId: 4, name: 'Snacks', totalCents: 0 }], 'Uncategorised')
    ).toEqual([])
  })
})

describe('merchantTrend', () => {
  it('test_month_points_become_one_neutral_series_oldest_first', () => {
    expect(
      merchantTrend(
        [
          { month: '2026-11', totalCents: 0 },
          { month: '2026-12', totalCents: 2_500 },
        ],
        'spent'
      )
    ).toEqual([
      { x: '2026-11', series: [{ id: 'spent', valueCents: 0 }] },
      { x: '2026-12', series: [{ id: 'spent', valueCents: 2_500 }] },
    ])
  })
})

describe('matchedMemos', () => {
  it('test_only_the_lines_the_search_matched_are_listed', () => {
    expect(
      matchedMemos({
        isMasked: false,
        splits: [
          { memo: 'Corn chips', matched: true },
          { memo: 'Bananas', matched: false },
          { memo: 'Chips and salsa', matched: true },
        ],
      })
    ).toEqual(['Corn chips', 'Chips and salsa'])
  })

  it('test_a_masked_row_or_an_empty_memo_lists_nothing', () => {
    expect(
      matchedMemos({ isMasked: true, splits: [{ memo: 'Corn chips', matched: true }] })
    ).toEqual([])
    expect(matchedMemos({ isMasked: false, splits: [{ memo: null, matched: true }] })).toEqual([])
  })
})
