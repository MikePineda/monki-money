/**
 * A receipt's breakdown applied to a transaction already in the ledger
 * (the bank imported the purchase as one row). Pure: the web's receipt
 * review and the API's assistant tool `save_receipt` both run this rule.
 *
 * The row keeps its amount, account, date and bank link: the receipt only
 * brings the breakdown. Each receipt line becomes a split line with its
 * category and its words as the memo; whatever the lines leave of the
 * row's amount (rounding, a discount, a card surcharge) goes on one extra
 * line, "Other on this receipt", with a category of its own. Nothing is
 * absorbed silently and the amount is never changed. Amounts are integer
 * cents; the lines are positive magnitudes, the row's amount may be signed
 * (its magnitude counts).
 */

/** The API's limit on split lines (the transaction validators cap bodies with it). */
export const MAX_SPLIT_LINES = 50

/** The API's limit on a split line's memo. */
export const MAX_MEMO_LENGTH = 255

/** Why a transaction cannot take a receipt's breakdown. */
export type ReceiptTargetProblem = 'private' | 'transfer' | 'payslip' | 'notExpense' | 'split'

/** {@link ReceiptTargetProblem}, or the receipt's currency is not the row's account currency. */
export type ReceiptOntoProblem = ReceiptTargetProblem | 'currency'

/** The fields of a ledger row the target rule reads. */
export interface ReceiptTarget {
  kind: 'expense' | 'income' | 'transfer'
  isSplit: boolean
  /** True when the row is the partner's private row (shown masked). */
  isMasked: boolean
  transferId: number | null
  payslipId: number | null
}

/**
 * Null when the row can take a receipt: an expense of the household that
 * is not the partner's private row, a transfer leg, a payslip line or
 * already split (the API refuses these; a split row is changed in the
 * split editor). A pending bank hold can take one: its posted copy with the
 * same amount upgrades it and keeps the lines.
 */
export function receiptTargetProblem(row: ReceiptTarget): ReceiptTargetProblem | null {
  if (row.isMasked) {
    return 'private'
  }
  if (row.transferId !== null || row.kind === 'transfer') {
    return 'transfer'
  }
  if (row.payslipId !== null) {
    return 'payslip'
  }
  if (row.kind !== 'expense') {
    return 'notExpense'
  }
  if (row.isSplit) {
    return 'split'
  }
  return null
}

/**
 * The two currencies (ISO 4217, upper case) when the receipt's (as read,
 * when readable) is not the row's account currency, else null. An empty or
 * missing receipt currency is not a different one. Nothing is converted:
 * such a receipt never becomes the row's breakdown.
 */
export function ontoCurrencyMismatch(
  receiptCurrency: string | null | undefined,
  row: { currencyCode: string }
): { receipt: string; row: string } | null {
  const receipt = receiptCurrency?.trim().toUpperCase() ?? ''
  const own = row.currencyCode.trim().toUpperCase()
  return receipt !== '' && receipt !== own ? { receipt, row: own } : null
}

/**
 * Everything that stops the row from taking this receipt, the row's own
 * problem first (a private row says nothing else), then the currency.
 */
export function receiptOntoProblem(
  row: ReceiptTarget & { currencyCode: string },
  receiptCurrency: string | null | undefined
): ReceiptOntoProblem | null {
  return (
    receiptTargetProblem(row) ?? (ontoCurrencyMismatch(receiptCurrency, row) ? 'currency' : null)
  )
}

/** The row's amount minus the receipt lines (negative when the lines pass it). */
export function ontoOtherCents(
  amountCents: number,
  lines: readonly { amountCents: number }[]
): number {
  return Math.abs(amountCents) - lines.reduce((sum, item) => sum + item.amountCents, 0)
}

/** True when a readable receipt total is not the row's amount. */
export function receiptTotalDiffers(totalCents: number | null, amountCents: number): boolean {
  return totalCents !== null && totalCents !== Math.abs(amountCents)
}

/** Why the lines cannot become the row's breakdown (the web review's words). */
export type OntoLinesIssue =
  'tooFewLines' | 'missingCategory' | 'zeroLine' | 'overTotal' | 'tooManyLines'

/** {@link OntoLinesIssue}, or a memo over {@link MAX_MEMO_LENGTH} when memos are refused. */
export type ReceiptOntoIssue = OntoLinesIssue | 'memoTooLong'

/**
 * Every rule the breakdown breaks (empty when it can be saved): no lines;
 * a line without a category, or a remainder without `otherCategoryId`;
 * lines over the amount, else a line of zero or less; more split lines
 * (the remainder line included) than {@link MAX_SPLIT_LINES}.
 */
export function ontoIssues(
  amountCents: number,
  lines: readonly { categoryId: number | null; amountCents: number }[],
  otherCategoryId: number | null
): OntoLinesIssue[] {
  const issues: OntoLinesIssue[] = []
  const other = ontoOtherCents(amountCents, lines)
  const count = lines.length + (other > 0 ? 1 : 0)
  if (lines.length === 0) {
    issues.push('tooFewLines')
  }
  if (lines.some((item) => item.categoryId === null) || (other > 0 && otherCategoryId === null)) {
    issues.push('missingCategory')
  }
  if (other < 0) {
    issues.push('overTotal')
  } else if (lines.some((item) => item.amountCents <= 0)) {
    issues.push('zeroLine')
  }
  if (count > MAX_SPLIT_LINES) {
    issues.push('tooManyLines')
  }
  return issues
}

/** A receipt line as a caller gives it: positive cents, its category and its words. */
export interface ReceiptOntoLine {
  categoryId: number | null
  amountCents: number
  memo?: string | null
}

/** One `splits[]` line of `PATCH /transactions/:id` (positive cents, like the body). */
export interface ReceiptSplitLine {
  categoryId: number
  amountCents: number
  memo: string | null
}

export interface ReceiptOntoInput {
  /** The row's amount (signed or not; its magnitude counts). */
  amountCents: number
  lines: readonly ReceiptOntoLine[]
  /** The remainder line's category; needed only when the lines leave something. */
  otherCategoryId?: number | null
  /** The remainder line's memo (cut to the limit, never refused); none by default. */
  otherMemo?: string | null
  /**
   * A line memo over {@link MAX_MEMO_LENGTH} once trimmed: `'cut'` (the
   * default, the web review's behaviour) cuts it, `'refuse'` reports
   * `memoTooLong` instead.
   */
  memos?: 'cut' | 'refuse'
}

/**
 * What to save: the split lines, or the single category when the breakdown
 * is one line (the caller then keeps a pending hold's review flag, see
 * {@link ontoPatch}), or the issues. `overCents` is how far the lines pass
 * the row's amount (0 unless `overTotal`).
 */
export type ReceiptOntoBreakdown =
  | { kind: 'splits'; splits: ReceiptSplitLine[] }
  | { kind: 'category'; categoryId: number }
  | { kind: 'issues'; issues: ReceiptOntoIssue[]; overCents: number }

export function receiptOntoBreakdown(input: ReceiptOntoInput): ReceiptOntoBreakdown {
  const { amountCents, lines } = input
  const otherCategoryId = input.otherCategoryId ?? null
  const other = ontoOtherCents(amountCents, lines)
  const issues: ReceiptOntoIssue[] = ontoIssues(amountCents, lines, otherCategoryId)
  if (
    input.memos === 'refuse' &&
    lines.some((item) => (item.memo ?? '').trim().length > MAX_MEMO_LENGTH)
  ) {
    issues.push('memoTooLong')
  }
  if (issues.length > 0) {
    return { kind: 'issues', issues, overCents: Math.max(0, -other) }
  }
  const splits: ReceiptSplitLine[] = lines.map((item) => {
    const memo = (item.memo ?? '').trim().slice(0, MAX_MEMO_LENGTH)
    return {
      categoryId: item.categoryId as number,
      amountCents: item.amountCents,
      memo: memo || null,
    }
  })
  if (other > 0) {
    splits.push({
      categoryId: otherCategoryId as number,
      amountCents: other,
      memo: (input.otherMemo ?? '').slice(0, MAX_MEMO_LENGTH) || null,
    })
  }
  const [only] = splits
  if (splits.length === 1 && only) {
    return { kind: 'category', categoryId: only.categoryId }
  }
  return { kind: 'splits', splits }
}

export interface OntoInput {
  /** The row's amount (signed or not; its magnitude counts). */
  amountCents: number
  lines: readonly ReceiptOntoLine[]
  otherCategoryId: number | null
  /** The "Other on this receipt" line's memo, in the person's language. */
  otherMemo: string
  /** The receipt's merchant when the row has no payee yet, else null (never overwritten). */
  payee: string | null
  /** The row's review flag when it is a pending bank hold, else null. */
  holdNeedsReview: boolean | null
}

/** `PATCH /transactions/:id` for the breakdown. */
export interface OntoPatch {
  splits?: ReceiptSplitLine[]
  categoryId?: number
  payee?: string
  needsReview?: boolean
}

/**
 * The request body: the lines (plus the "Other" line when the lines leave
 * something) as `splits`, or, when that makes a single line, its category.
 * The API takes a category for a review and clears the flag, which on a hold
 * would lose "the bank dropped or changed it": a single category on a hold
 * sends the flag as it is (a split keeps it by itself). Memos are cut.
 * Throws while {@link ontoIssues} reports a problem.
 */
export function ontoPatch(input: OntoInput): OntoPatch {
  const breakdown = receiptOntoBreakdown(input)
  if (breakdown.kind === 'issues') {
    throw new RangeError('The receipt lines do not fit the transaction')
  }
  const payee = input.payee?.trim() ? { payee: input.payee.trim() } : {}
  if (breakdown.kind === 'category') {
    const flag = input.holdNeedsReview === null ? {} : { needsReview: input.holdNeedsReview }
    return { categoryId: breakdown.categoryId, ...flag, ...payee }
  }
  return { splits: breakdown.splits, ...payee }
}
