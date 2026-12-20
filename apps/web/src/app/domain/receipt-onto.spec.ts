import type { ReceiptLine } from './receipt-draft'
import {
  OTHER_LINE_ID,
  ontoIssues,
  ontoOtherCents,
  ontoCurrencyMismatch,
  ontoPatch,
  receiptTargetProblem,
  receiptTotalDiffers,
} from './receipt-onto'

function line(id: number, amountCents: number, categoryId: number | null = 20): ReceiptLine {
  return { id, description: `Line ${id}`, amountCents, quantity: null, categoryId }
}

const ROW = {
  kind: 'expense' as const,
  amountCents: -5000,
  isSplit: false,
  isMasked: false,
  transferId: null,
  payslipId: null,
  payee: null,
  status: 'cleared' as const,
  currencyCode: 'AUD',
}

describe('receipt onto a transaction', () => {
  it('test_only_an_unsplit_expense_of_your_own_can_take_a_receipt', () => {
    expect(receiptTargetProblem(ROW)).toBeNull()
    expect(receiptTargetProblem({ ...ROW, isMasked: true })).toBe('private')
    expect(receiptTargetProblem({ ...ROW, kind: 'transfer', transferId: 3 })).toBe('transfer')
    expect(receiptTargetProblem({ ...ROW, payslipId: 4 })).toBe('payslip')
    expect(receiptTargetProblem({ ...ROW, kind: 'income', amountCents: 5000 })).toBe('notExpense')
    expect(receiptTargetProblem({ ...ROW, isSplit: true })).toBe('split')
  })

  it('test_a_pending_bank_hold_can_take_a_receipt', () => {
    // Its posted copy with the same amount upgrades it and keeps the lines.
    expect(receiptTargetProblem({ ...ROW, status: 'pending' })).toBeNull()
  })

  it('test_a_receipt_in_another_currency_than_the_row_is_never_applied', () => {
    expect(ontoCurrencyMismatch('usd', ROW)).toEqual({ receipt: 'USD', row: 'AUD' })
    expect(ontoCurrencyMismatch('AUD', ROW)).toBeNull()
    expect(ontoCurrencyMismatch(' aud ', ROW)).toBeNull()
    // An unreadable currency is not a different one.
    expect(ontoCurrencyMismatch(null, ROW)).toBeNull()
    expect(ontoCurrencyMismatch('', ROW)).toBeNull()
  })

  it('test_what_the_lines_leave_of_the_bank_amount_goes_on_the_other_line', () => {
    expect(ontoOtherCents(5000, [line(1, 3000), line(2, 1800)])).toBe(200)
    expect(ontoOtherCents(5000, [line(1, 3000), line(2, 2000)])).toBe(0)
    expect(ontoOtherCents(5000, [line(1, 3000), line(2, 2100)])).toBe(-100)
  })

  it('test_receipt_lines_become_the_splits_and_the_difference_its_own_line', () => {
    const patch = ontoPatch({
      amountCents: 5000,
      lines: [line(1, 3000, 20), line(2, 1800, 21)],
      otherCategoryId: 22,
      otherMemo: 'Other on this receipt',
      payee: null,
      holdNeedsReview: null,
    })

    expect(patch).toEqual({
      splits: [
        { categoryId: 20, amountCents: 3000, memo: 'Line 1' },
        { categoryId: 21, amountCents: 1800, memo: 'Line 2' },
        { categoryId: 22, amountCents: 200, memo: 'Other on this receipt' },
      ],
    })
  })

  it('test_lines_that_match_the_amount_need_no_other_line', () => {
    const patch = ontoPatch({
      amountCents: 5000,
      lines: [line(1, 3000), line(2, 2000)],
      otherCategoryId: null,
      otherMemo: 'Other',
      payee: 'Corner Grocer',
      holdNeedsReview: null,
    })

    expect(patch.splits).toHaveLength(2)
    expect(patch.payee).toBe('Corner Grocer')
  })

  it('test_a_single_line_receipt_categorises_the_row_instead_of_splitting_it', () => {
    expect(
      ontoPatch({
        amountCents: 5000,
        lines: [line(1, 5000, 21)],
        otherCategoryId: null,
        otherMemo: 'Other',
        payee: null,
        holdNeedsReview: null,
      })
    ).toEqual({ categoryId: 21 })
  })

  it('test_a_single_line_receipt_on_a_pending_hold_sends_its_review_flag_as_it_is', () => {
    const hold = {
      amountCents: 5000,
      lines: [line(1, 5000, 21)],
      otherCategoryId: null,
      otherMemo: 'Other',
      payee: null,
    }

    // The API clears the flag on any category unless the request says otherwise.
    expect(ontoPatch({ ...hold, holdNeedsReview: true })).toEqual({
      categoryId: 21,
      needsReview: true,
    })
    expect(ontoPatch({ ...hold, holdNeedsReview: false })).toEqual({
      categoryId: 21,
      needsReview: false,
    })
  })

  it('test_a_split_on_a_pending_hold_leaves_the_review_flag_to_the_api', () => {
    const patch = ontoPatch({
      amountCents: 5000,
      lines: [line(1, 3000), line(2, 2000)],
      otherCategoryId: null,
      otherMemo: 'Other',
      payee: null,
      holdNeedsReview: true,
    })

    expect(patch).not.toHaveProperty('needsReview')
  })

  it('test_the_issues_name_what_blocks_the_save', () => {
    expect(ontoIssues(5000, [line(1, 3000), line(2, 1800)], 22)).toEqual([])
    expect(ontoIssues(5000, [line(1, 3000), line(2, 1800)], null)).toEqual(['missingCategory'])
    expect(ontoIssues(5000, [line(1, 3000, null), line(2, 2000)], 22)).toEqual(['missingCategory'])
    expect(ontoIssues(5000, [line(1, 3000), line(2, 2100)], 22)).toEqual(['overTotal'])
    expect(ontoIssues(5000, [line(1, 5100), line(2, -100)], 22)).toEqual(['zeroLine'])
    expect(ontoIssues(5000, [], 22)).toEqual(['tooFewLines'])
    const many = Array.from({ length: 51 }, (_, index) => line(index + 1, 98))
    expect(ontoIssues(5000, many, 22)).toEqual(['tooManyLines'])
    expect(() =>
      ontoPatch({
        amountCents: 5000,
        lines: [line(1, 3000)],
        otherCategoryId: null,
        otherMemo: 'Other',
        payee: null,
        holdNeedsReview: null,
      })
    ).toThrow(RangeError)
  })

  it('test_the_receipt_total_is_compared_with_the_bank_amount', () => {
    expect(receiptTotalDiffers(5000, 5000)).toBe(false)
    expect(receiptTotalDiffers(5100, 5000)).toBe(true)
    // An unreadable total is not a difference: the lines tell the story.
    expect(receiptTotalDiffers(null, 5000)).toBe(false)
  })

  it('test_the_other_line_id_never_collides_with_a_receipt_line', () => {
    expect(OTHER_LINE_ID).toBeLessThan(1)
  })
})
