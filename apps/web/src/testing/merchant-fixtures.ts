import type { ItemSpend, MerchantDetail, MerchantTotal } from '../app/core/ledger/reports.api'

/**
 * Corner Grocer over six months (synthetic): 9 purchases for $410.00, 3 of
 * them itemised for $120.00; snacks, groceries and an uncategorized line.
 */
export function aMerchantDetail(overrides: Partial<MerchantDetail> = {}): MerchantDetail {
  return {
    key: 'corner grocer',
    name: 'Corner Grocer',
    totalCents: 41_000,
    purchaseCount: 9,
    itemisedCount: 3,
    itemisedCents: 12_000,
    byCategory: [
      { categoryId: 11, name: 'Groceries', totalCents: 33_000 },
      { categoryId: 24, name: 'Snacks', totalCents: 6_000 },
      { categoryId: null, name: null, totalCents: 2_000 },
    ],
    points: [
      { month: '2026-07', totalCents: 5_000 },
      { month: '2026-08', totalCents: 6_000 },
      { month: '2026-09', totalCents: 0 },
      { month: '2026-10', totalCents: 12_000 },
      { month: '2026-11', totalCents: 8_000 },
      { month: '2026-12', totalCents: 10_000 },
    ],
    ...overrides,
  } as MerchantDetail
}

/** A merchant with nothing the reader can see in the window. */
export function anUnknownMerchant(key = 'nobody'): MerchantDetail {
  return aMerchantDetail({
    key,
    name: null,
    totalCents: 0,
    purchaseCount: 0,
    itemisedCount: 0,
    itemisedCents: 0,
    byCategory: [],
    points: [],
  })
}

/** One row of the top merchants list. */
export function aMerchantTotal(overrides: Partial<MerchantTotal> = {}): MerchantTotal {
  return {
    key: 'corner grocer',
    name: 'Corner Grocer',
    totalCents: 41_000,
    purchaseCount: 9,
    ...overrides,
  } as MerchantTotal
}

/** "chips" in December: two lines in two purchases, $40.00 in all. */
export function anItemSpend(overrides: Partial<ItemSpend> = {}): ItemSpend {
  return {
    query: 'chips',
    from: '2026-12-01',
    to: '2026-12-31',
    totalCents: 4_000,
    lineCount: 2,
    transactionCount: 2,
    byCategory: [{ categoryId: 24, name: 'Snacks', totalCents: 4_000 }],
    byMerchant: [{ merchant: 'Corner Grocer', totalCents: 4_000 }],
    lines: [],
    ...overrides,
  } as ItemSpend
}
