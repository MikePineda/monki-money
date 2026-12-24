// The rule itself is specified in packages/shared/src/receipt_onto.test.ts;
// this spec covers the review's glue only.
import type { ReceiptLine } from './receipt-draft'
import { MAX_MEMO_LENGTH } from './receipt-draft'
import { OTHER_LINE_ID, ontoIssues, ontoPatch } from './receipt-onto'

function line(id: number, amountCents: number, categoryId: number | null = 20): ReceiptLine {
  return { id, description: `Line ${id}`, amountCents, quantity: null, categoryId }
}

describe('receipt onto a transaction (review glue)', () => {
  it('test_receipt_lines_become_the_splits_and_the_difference_its_own_line', () => {
    const patch = ontoPatch({
      amountCents: -5000,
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

  it('test_a_review_line_words_are_its_memo_trimmed_and_cut', () => {
    const patch = ontoPatch({
      amountCents: 5000,
      lines: [
        { ...line(1, 3000), description: `  ${'x'.repeat(MAX_MEMO_LENGTH + 5)}` },
        { ...line(2, 2000), description: '   ' },
      ],
      otherCategoryId: null,
      otherMemo: 'Other',
      payee: 'Corner Grocer',
      holdNeedsReview: null,
    })

    expect(patch.splits?.map((split) => split.memo)).toEqual(['x'.repeat(MAX_MEMO_LENGTH), null])
    expect(patch.payee).toBe('Corner Grocer')
  })

  it('test_a_single_line_receipt_on_a_pending_hold_sends_its_review_flag_as_it_is', () => {
    expect(
      ontoPatch({
        amountCents: 5000,
        lines: [line(1, 5000, 21)],
        otherCategoryId: null,
        otherMemo: 'Other',
        payee: null,
        holdNeedsReview: true,
      })
    ).toEqual({ categoryId: 21, needsReview: true })
  })

  it('test_review_lines_are_checked_by_the_shared_rule', () => {
    expect(ontoIssues(5000, [line(1, 3000), line(2, 2100)], 22)).toEqual(['overTotal'])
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

  it('test_the_other_line_id_never_collides_with_a_receipt_line', () => {
    expect(OTHER_LINE_ID).toBeLessThan(1)
  })
})
