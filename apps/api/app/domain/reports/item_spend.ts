import { flowAmount, flowOf, type DescribedPosting } from '#domain/ledger/posting'
import { containsText } from '#domain/text/contains_text'
import { transactionMerchantKey } from '#domain/recurring/merchant_key'

/**
 * What was spent on an item ("chips", "beer"): the evidence below the bank
 * row. Pure: it receives postings the reader may see in full (the
 * partner's private rows are left out by the caller, not masked: a total
 * per merchant would give the payee away) and never touches the database.
 *
 * Only item-level text counts: the memo of a split line (as printed on
 * the receipt) or, for a row that is not split, the note a person wrote
 * on it. Payee and bank text never match here (a "Chips Cafe" sells more
 * than chips). Only the expense side counts, positive: an expense line of
 * -15.00 adds 15.00 and a refund in an expense category takes it back;
 * income and transfers never count.
 */

/** The most lines a report lists; its totals cover every match. */
export const MAX_ITEM_LINES = 100

export type ItemLine = {
  transactionId: number
  /** The split line; null when the match is the note of a row that is not split. */
  splitId: number | null
  date: string
  /** Who was paid: the payee, else the merchant key; null when neither is known. */
  merchant: string | null
  /** The text that matched (the line's memo or the row's note). */
  memo: string
  /** Positive on the expense side (a refund is negative). */
  amountCents: number
  categoryId: number | null
}

export type ItemSpend = {
  totalCents: number
  /** Matching lines (a split line, or a whole row matched by its note). */
  lineCount: number
  /** Distinct transactions with a matching line. */
  transactionCount: number
  byCategory: Array<{ categoryId: number | null; totalCents: number }>
  byMerchant: Array<{ merchant: string | null; totalCents: number }>
  /** Newest first, at most {@link MAX_ITEM_LINES}. */
  lines: ItemLine[]
}

/**
 * The display name of the row a posting belongs to: its payee, else its
 * merchant key (which drops every token with a digit). Never the bank's
 * text: reports reach the assistant, and rawDescription (card digits
 * included) never does (docs/CONTRACTS.md).
 */
export function merchantOf(posting: DescribedPosting): string | null {
  return posting.payee ?? (transactionMerchantKey(posting) || null)
}

/** The item text of a posting that matches `query`, else null. */
function evidenceOf(posting: DescribedPosting, query: string): string | null {
  const text = posting.splitId === null ? posting.note : posting.memo
  return text !== null && containsText(text, query) ? text : null
}

function compareIds(a: number | null, b: number | null) {
  if (a === b) return 0
  if (a === null) return 1
  if (b === null) return -1
  return a - b
}

/** Totals by key, biggest first (ties by key). */
function ranked<K extends string | number | null>(
  totals: Map<K, number>,
  compare: (a: K, b: K) => number
) {
  return [...totals.entries()].sort(([a, x], [b, y]) => y - x || compare(a, b))
}

function add<K>(totals: Map<K, number>, key: K, cents: number) {
  totals.set(key, (totals.get(key) ?? 0) + cents)
}

export function itemSpend(postings: readonly DescribedPosting[], query: string): ItemSpend {
  const lines: ItemLine[] = []
  const transactions = new Set<number>()
  const byCategory = new Map<number | null, number>()
  const byMerchant = new Map<string | null, number>()
  let totalCents = 0

  for (const posting of postings) {
    if (flowOf(posting) !== 'expense') continue
    const memo = evidenceOf(posting, query)
    if (memo === null) continue

    const amountCents = flowAmount(posting, 'expense')
    const merchant = merchantOf(posting)
    totalCents += amountCents
    transactions.add(posting.transactionId)
    add(byCategory, posting.categoryId, amountCents)
    add(byMerchant, merchant, amountCents)
    lines.push({
      transactionId: posting.transactionId,
      splitId: posting.splitId,
      date: posting.date,
      merchant,
      memo,
      amountCents,
      categoryId: posting.categoryId,
    })
  }

  // Newest first; the lines of one row keep their receipt order (stable sort).
  const newest = [...lines].sort(
    (a, b) => b.date.localeCompare(a.date) || b.transactionId - a.transactionId
  )

  return {
    totalCents,
    lineCount: lines.length,
    transactionCount: transactions.size,
    byCategory: ranked(byCategory, compareIds).map(([categoryId, cents]) => ({
      categoryId,
      totalCents: cents,
    })),
    byMerchant: ranked(byMerchant, (a, b) => (a ?? '\uffff').localeCompare(b ?? '\uffff')).map(
      ([merchant, cents]) => ({ merchant, totalCents: cents })
    ),
    lines: newest.slice(0, MAX_ITEM_LINES),
  }
}
