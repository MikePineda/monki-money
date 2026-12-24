import { monthOf, type Month } from '#domain/calendar/month'
import { transactionMerchantKey } from '#domain/recurring/merchant_key'
import { flowAmount, flowOf, type DescribedPosting } from '#domain/ledger/posting'

/**
 * Where the money goes by merchant, and what is inside one merchant's
 * spend. Pure: it receives postings the reader may see in full (the
 * partner's private rows are left out by the caller, since a total per
 * merchant would give the payee away) and never touches the database.
 *
 * A merchant is the merchant key of recurring payments
 * (`transactionMerchantKey`, app/domain/recurring/merchant_key.ts): the
 * bank row's key for an imported row, else its payee's (or bank text's).
 * Only the expense side counts, positive: a refund in an expense category
 * reduces the merchant's total but is not a purchase; income and transfers
 * never count. A purchase is an expense row (money out), counted once
 * however many lines it is split into.
 */

/** The most merchants the top list answers. */
export const MAX_MERCHANTS = 50

export type MerchantTotal = {
  key: string
  /** The most recent payee spelling of the merchant, else the key (never the bank text). */
  name: string
  totalCents: number
  purchaseCount: number
}

export type MerchantDetail = {
  key: string
  /** null when the reader has nothing of this merchant in the window. */
  name: string | null
  totalCents: number
  purchaseCount: number
  /** Purchases split into lines (a receipt applied), and what they add up to. */
  itemisedCount: number
  itemisedCents: number
  /** Split rows by their lines' categories, the others by their own; biggest first. */
  byCategory: Array<{ categoryId: number | null; totalCents: number }>
  /** One per month of the window, oldest first, quiet months at zero. */
  points: Array<{ month: Month; totalCents: number }>
}

type Merchant = {
  key: string
  name: string | null
  /** Date and id of the posting `name` comes from (the latest wins). */
  namedAt: [string, number] | null
  totalCents: number
  purchases: Set<number>
  itemised: Set<number>
  itemisedCents: number
  byCategory: Map<number | null, number>
  byMonth: Map<Month, number>
}

/** True for a posting of a purchase: an expense row taking money out. */
function isPurchase(posting: DescribedPosting): boolean {
  return posting.kind === 'expense' && posting.transactionAmountCents < 0
}

function laterThan(posting: DescribedPosting, at: [string, number] | null) {
  if (at === null) return true
  const [date, id] = at
  return posting.date > date || (posting.date === date && posting.transactionId >= id)
}

/** Merchants of the expense-side postings, keyed by merchant key ('' = unknown, left out). */
function merchantsOf(postings: readonly DescribedPosting[]): Map<string, Merchant> {
  const merchants = new Map<string, Merchant>()
  for (const posting of postings) {
    if (flowOf(posting) !== 'expense') continue
    const key = transactionMerchantKey(posting)
    if (key === '') continue

    let merchant = merchants.get(key)
    if (!merchant) {
      merchant = {
        key,
        name: null,
        namedAt: null,
        totalCents: 0,
        purchases: new Set(),
        itemised: new Set(),
        itemisedCents: 0,
        byCategory: new Map(),
        byMonth: new Map(),
      }
      merchants.set(key, merchant)
    }

    const cents = flowAmount(posting, 'expense')
    merchant.totalCents += cents
    merchant.byCategory.set(
      posting.categoryId,
      (merchant.byCategory.get(posting.categoryId) ?? 0) + cents
    )
    const month = monthOf(posting.date)
    merchant.byMonth.set(month, (merchant.byMonth.get(month) ?? 0) + cents)
    if (isPurchase(posting)) {
      merchant.purchases.add(posting.transactionId)
      if (posting.splitId !== null) {
        merchant.itemised.add(posting.transactionId)
        merchant.itemisedCents += cents
      }
    }
    // Never the bank text: these reports reach the assistant (docs/CONTRACTS.md).
    const name = posting.payee
    if (name && laterThan(posting, merchant.namedAt)) {
      merchant.name = name
      merchant.namedAt = [posting.date, posting.transactionId]
    }
  }
  return merchants
}

/** Merchants by what was spent there, biggest first; merchants that only refunded are left out. */
export function topMerchants(postings: readonly DescribedPosting[]): MerchantTotal[] {
  return [...merchantsOf(postings).values()]
    .filter((merchant) => merchant.totalCents > 0)
    .sort((a, b) => b.totalCents - a.totalCents || a.key.localeCompare(b.key))
    .slice(0, MAX_MERCHANTS)
    .map((merchant) => ({
      key: merchant.key,
      name: merchant.name ?? merchant.key,
      totalCents: merchant.totalCents,
      purchaseCount: merchant.purchases.size,
    }))
}

function compareIds(a: number | null, b: number | null) {
  if (a === b) return 0
  if (a === null) return 1
  if (b === null) return -1
  return a - b
}

/** One merchant over `months` (the postings may cover more: only these months count). */
export function merchantDetail(
  postings: readonly DescribedPosting[],
  key: string,
  months: readonly Month[]
): MerchantDetail {
  const window = new Set(months)
  const inWindow = postings.filter((posting) => window.has(monthOf(posting.date)))
  const merchant = merchantsOf(inWindow).get(key)

  return {
    key,
    name: merchant?.name ?? (merchant ? key : null),
    totalCents: merchant?.totalCents ?? 0,
    purchaseCount: merchant?.purchases.size ?? 0,
    itemisedCount: merchant?.itemised.size ?? 0,
    itemisedCents: merchant?.itemisedCents ?? 0,
    byCategory: [...(merchant?.byCategory ?? new Map<number | null, number>()).entries()]
      .sort(([a, x], [b, y]) => y - x || compareIds(a, b))
      .map(([categoryId, totalCents]) => ({ categoryId, totalCents })),
    points: months.map((month) => ({ month, totalCents: merchant?.byMonth.get(month) ?? 0 })),
  }
}
