/**
 * A scanned receipt applied to a transaction already in the ledger (the
 * bank imported the purchase as one row). Pure: no Angular.
 *
 * The row keeps its amount, account, date and bank link: the receipt only
 * brings the breakdown. Each receipt line becomes a split line with its
 * category and its words as the memo; whatever the lines leave of the
 * row's amount (rounding, a discount, a card surcharge) goes on one extra
 * line, "Other on this receipt", with a category of its own. Nothing is
 * absorbed silently and the amount is never changed.
 */
import type { Cents } from './money'
import {
  MAX_MEMO_LENGTH,
  type LinesIssue,
  type ReceiptLine,
  type ReceiptSplit,
} from './receipt-draft'
import { MAX_SPLIT_LINES } from './split'

/** The review's id for the "Other on this receipt" line (receipt lines count from 1). */
export const OTHER_LINE_ID = 0

/** Why a transaction cannot take a receipt's breakdown. */
export type ReceiptTargetProblem = 'private' | 'transfer' | 'payslip' | 'notExpense' | 'split'

/** The fields of a ledger row the rule reads. */
export interface ReceiptTarget {
  kind: 'expense' | 'income' | 'transfer'
  amountCents: Cents
  isSplit: boolean
  isMasked: boolean
  transferId: number | null
  payslipId: number | null
  payee: string | null
  status: 'pending' | 'cleared'
  /** The account's currency (ISO 4217). */
  currencyCode: string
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
 * The two currencies when the receipt's (as read, when readable) is not
 * the row's account currency, else null. Nothing is converted: such a
 * receipt never becomes the row's breakdown (the person categorises it
 * by hand).
 */
export function ontoCurrencyMismatch(
  receiptCurrency: string | null | undefined,
  row: Pick<ReceiptTarget, 'currencyCode'>
): { receipt: string; row: string } | null {
  const receipt = receiptCurrency?.trim().toUpperCase() ?? ''
  const own = row.currencyCode.trim().toUpperCase()
  return receipt !== '' && receipt !== own ? { receipt, row: own } : null
}

/** The row's amount minus the receipt lines (negative when the lines pass it). */
export function ontoOtherCents(amountCents: Cents, lines: readonly ReceiptLine[]): Cents {
  return Math.abs(amountCents) - lines.reduce((sum, item) => sum + item.amountCents, 0)
}

/** True when a readable receipt total is not the row's amount. */
export function receiptTotalDiffers(totalCents: Cents | null, amountCents: Cents): boolean {
  return totalCents !== null && totalCents !== Math.abs(amountCents)
}

/** Every rule the breakdown breaks (empty when it can be saved). */
export function ontoIssues(
  amountCents: Cents,
  lines: readonly ReceiptLine[],
  otherCategoryId: number | null
): LinesIssue[] {
  const issues: LinesIssue[] = []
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

export interface OntoInput {
  /** The row's amount (signed or not; its magnitude counts). */
  amountCents: Cents
  lines: readonly ReceiptLine[]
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
  splits?: ReceiptSplit[]
  categoryId?: number
  payee?: string
  needsReview?: boolean
}

/**
 * The request body: the lines (plus the "Other" line when the lines leave
 * something) as `splits`, or, when that makes a single line, its category.
 * The API takes a category for a review and clears the flag, which on a hold
 * would lose "the bank dropped or changed it": a single category on a hold
 * sends the flag as it is (a split keeps it by itself).
 * Throws while {@link ontoIssues} reports a problem.
 */
export function ontoPatch(input: OntoInput): OntoPatch {
  const { amountCents, lines, otherCategoryId } = input
  if (ontoIssues(amountCents, lines, otherCategoryId).length > 0) {
    throw new RangeError('The receipt lines do not fit the transaction')
  }
  const other = ontoOtherCents(amountCents, lines)
  const splits: ReceiptSplit[] = lines.map((item) => {
    const memo = item.description.trim().slice(0, MAX_MEMO_LENGTH)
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
      memo: input.otherMemo.slice(0, MAX_MEMO_LENGTH) || null,
    })
  }
  const payee = input.payee?.trim() ? { payee: input.payee.trim() } : {}
  const [only] = splits
  if (splits.length === 1 && only) {
    const flag = input.holdNeedsReview === null ? {} : { needsReview: input.holdNeedsReview }
    return { categoryId: only.categoryId, ...flag, ...payee }
  }
  return { splits, ...payee }
}
