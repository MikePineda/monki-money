/**
 * Merchant and item insights (the merchant screen, item search): pure
 * shaping of `reports.merchants.detail` and the list's matched split lines
 * into what the charts and rows draw. No Angular.
 */
import type { BarListDatum } from './charts/bar-list'

/** How much of a merchant's spend was split into receipt lines. */
export type CoverageKind = 'empty' | 'none' | 'some' | 'all'

export interface ItemCoverage {
  kind: CoverageKind
  itemised: number
  purchases: number
  itemisedCents: number
  totalCents: number
}

export function itemCoverage(detail: {
  purchaseCount: number
  totalCents: number
  itemisedCount: number
  itemisedCents: number
}): ItemCoverage {
  const kind: CoverageKind =
    detail.purchaseCount === 0
      ? 'empty'
      : detail.itemisedCount === 0
        ? 'none'
        : detail.itemisedCount >= detail.purchaseCount
          ? 'all'
          : 'some'
  return {
    kind,
    itemised: detail.itemisedCount,
    purchases: detail.purchaseCount,
    itemisedCents: detail.itemisedCents,
    totalCents: detail.totalCents,
  }
}

/**
 * A merchant's spend by category as bar-list rows, biggest first as the
 * API answers them; uncategorized lines take `uncategorized` as their label
 * and the muted "other" mark. Categories netted to nothing are left out.
 */
export function merchantCategoryBars(
  byCategory: readonly { categoryId: number | null; name: string | null; totalCents: number }[],
  uncategorized: string
): BarListDatum[] {
  return byCategory
    .filter((line) => line.totalCents > 0)
    .map((line) =>
      line.categoryId === null
        ? { id: 'none', label: uncategorized, valueCents: line.totalCents, other: true }
        : {
            id: `c${line.categoryId}`,
            label: line.name ?? uncategorized,
            valueCents: line.totalCents,
          }
    )
}

/** The merchant's months as one series for the trend line, oldest first. */
export function merchantTrend(
  points: readonly { month: string; totalCents: number }[],
  seriesId: string
): { x: string; series: { id: string; valueCents: number }[] }[] {
  return points.map((point) => ({
    x: point.month,
    series: [{ id: seriesId, valueCents: point.totalCents }],
  }))
}

/** The memos of the split lines the list's text search matched (`splits[].matched`). */
export function matchedMemos(row: {
  isMasked: boolean
  splits: readonly { memo: string | null; matched: boolean }[]
}): string[] {
  if (row.isMasked) {
    return []
  }
  return row.splits
    .filter((line) => line.matched && !!line.memo?.trim())
    .map((line) => (line.memo as string).trim())
}
