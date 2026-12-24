import type { DescribedPosting, Posting } from '#domain/ledger/posting'

let nextTransactionId = 1
let nextTransferId = 1

/**
 * A synthetic posting for unit tests: a cleared 10.00 expense on
 * 2026-10-10 in category 10 (group 1, expense), paid by user 1.
 */
export function posting(overrides: Partial<Posting> = {}): Posting {
  return {
    transactionId: nextTransactionId++,
    splitId: null,
    transferId: null,
    accountId: 1,
    accountKind: 'transaction',
    date: '2026-10-10',
    amountCents: -1_000,
    kind: 'expense',
    status: 'cleared',
    categoryId: 10,
    groupId: 1,
    groupKind: 'expense',
    paidByUserId: 1,
    createdByUserId: 1,
    isPrivate: false,
    tags: [],
    hidden: false,
    ...overrides,
  }
}

/** Both legs of a transfer between two accounts (never income or expense). */
export function transferLegs(amountCents: number, overrides: Partial<Posting> = {}): Posting[] {
  const shared = {
    kind: 'transfer' as const,
    transferId: nextTransferId++,
    categoryId: null,
    groupId: null,
    groupKind: null,
    ...overrides,
  }
  return [
    posting({ ...shared, accountId: 1, amountCents: -amountCents }),
    posting({ ...shared, accountId: 2, amountCents }),
  ]
}

/**
 * A synthetic posting with the text reports read (item search, merchants):
 * the {@link posting} defaults, payee 'Corner Grocer', no note, memo or
 * bank text, not split.
 */
export function describedPosting(overrides: Partial<DescribedPosting> = {}): DescribedPosting {
  const base = posting(overrides)
  return {
    payee: 'Corner Grocer',
    note: null,
    rawDescription: null,
    memo: null,
    bankMerchantKey: null,
    isSplit: base.splitId !== null,
    transactionAmountCents: base.amountCents,
    ...base,
    ...overrides,
  }
}

/**
 * The lines of one split purchase (same transaction id), each with its
 * memo, amount and category; the parent's amount is their sum.
 */
export function splitPurchase(
  lines: Array<{ memo: string | null; amountCents: number; categoryId?: number }>,
  overrides: Partial<DescribedPosting> = {}
): DescribedPosting[] {
  const transactionId = nextTransactionId++
  const total = lines.reduce((sum, line) => sum + line.amountCents, 0)
  return lines.map((line, index) =>
    describedPosting({
      ...overrides,
      transactionId,
      splitId: transactionId * 100 + index,
      isSplit: true,
      transactionAmountCents: total,
      memo: line.memo,
      amountCents: line.amountCents,
      ...(line.categoryId === undefined ? {} : { categoryId: line.categoryId }),
    })
  )
}
