import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_MEMO_LENGTH,
  MAX_SPLIT_LINES,
  ontoCurrencyMismatch,
  ontoIssues,
  ontoOtherCents,
  ontoPatch,
  receiptOntoBreakdown,
  receiptOntoProblem,
  receiptTargetProblem,
  receiptTotalDiffers,
  type ReceiptOntoLine,
} from './receipt_onto.ts'

function line(n: number, amountCents: number, categoryId: number | null = 20): ReceiptOntoLine {
  return { categoryId, amountCents, memo: `Line ${n}` }
}

const ROW = {
  kind: 'expense' as const,
  isSplit: false,
  isMasked: false,
  transferId: null,
  payslipId: null,
  currencyCode: 'AUD',
}

test('the limits are the API validator limits', () => {
  assert.equal(MAX_SPLIT_LINES, 50)
  assert.equal(MAX_MEMO_LENGTH, 255)
})

test('only an unsplit expense of your own can take a receipt', () => {
  assert.equal(receiptTargetProblem(ROW), null)
  assert.equal(receiptTargetProblem({ ...ROW, isMasked: true }), 'private')
  assert.equal(receiptTargetProblem({ ...ROW, kind: 'transfer', transferId: 3 }), 'transfer')
  assert.equal(receiptTargetProblem({ ...ROW, transferId: 3 }), 'transfer')
  assert.equal(receiptTargetProblem({ ...ROW, payslipId: 4 }), 'payslip')
  assert.equal(receiptTargetProblem({ ...ROW, kind: 'income' }), 'notExpense')
  assert.equal(receiptTargetProblem({ ...ROW, isSplit: true }), 'split')
})

test('a private row is refused before anything about it is said', () => {
  assert.equal(
    receiptTargetProblem({ ...ROW, isMasked: true, isSplit: true, payslipId: 4 }),
    'private'
  )
})

test('a receipt in another currency than the row is never applied', () => {
  assert.deepEqual(ontoCurrencyMismatch('usd', ROW), { receipt: 'USD', row: 'AUD' })
  assert.equal(ontoCurrencyMismatch('AUD', ROW), null)
  assert.equal(ontoCurrencyMismatch(' aud ', ROW), null)
  // An unreadable currency is not a different one.
  assert.equal(ontoCurrencyMismatch(null, ROW), null)
  assert.equal(ontoCurrencyMismatch(undefined, ROW), null)
  assert.equal(ontoCurrencyMismatch('', ROW), null)
})

test('the combined problem names the row first, then the currency', () => {
  assert.equal(receiptOntoProblem(ROW, 'AUD'), null)
  assert.equal(receiptOntoProblem(ROW, 'usd'), 'currency')
  assert.equal(receiptOntoProblem({ ...ROW, isSplit: true }, 'USD'), 'split')
  assert.equal(receiptOntoProblem({ ...ROW, isMasked: true }, 'USD'), 'private')
})

test('what the lines leave of the bank amount goes on the other line', () => {
  assert.equal(ontoOtherCents(5000, [line(1, 3000), line(2, 1800)]), 200)
  assert.equal(ontoOtherCents(-5000, [line(1, 3000), line(2, 1800)]), 200)
  assert.equal(ontoOtherCents(5000, [line(1, 3000), line(2, 2000)]), 0)
  assert.equal(ontoOtherCents(5000, [line(1, 3000), line(2, 2100)]), -100)
})

test('the receipt total is compared with the bank amount', () => {
  assert.equal(receiptTotalDiffers(5000, -5000), false)
  assert.equal(receiptTotalDiffers(5100, 5000), true)
  // An unreadable total is not a difference: the lines tell the story.
  assert.equal(receiptTotalDiffers(null, 5000), false)
})

test('the issues name what blocks the save', () => {
  assert.deepEqual(ontoIssues(5000, [line(1, 3000), line(2, 1800)], 22), [])
  assert.deepEqual(ontoIssues(5000, [line(1, 3000), line(2, 1800)], null), ['missingCategory'])
  assert.deepEqual(ontoIssues(5000, [line(1, 3000, null), line(2, 2000)], 22), ['missingCategory'])
  assert.deepEqual(ontoIssues(5000, [line(1, 3000), line(2, 2100)], 22), ['overTotal'])
  assert.deepEqual(ontoIssues(5000, [line(1, 5100), line(2, -100)], 22), ['zeroLine'])
  assert.deepEqual(ontoIssues(5000, [line(1, 4000), line(2, 0)], 22), ['zeroLine'])
  assert.deepEqual(ontoIssues(5000, [], 22), ['tooFewLines'])
  const many = Array.from({ length: 51 }, (_, index) => line(index + 1, 98))
  assert.deepEqual(ontoIssues(5000, many, 22), ['tooManyLines'])
})

test('lines that leave something need room for the other line', () => {
  // 50 lines plus the other line is 51.
  const fifty = Array.from({ length: 50 }, (_, index) => line(index + 1, 99))
  assert.deepEqual(ontoIssues(5000, fifty, 22), ['tooManyLines'])
  const exact = Array.from({ length: 50 }, (_, index) => line(index + 1, 100))
  assert.deepEqual(ontoIssues(5000, exact, null), [])
})

test('receipt lines become the splits and the difference its own line', () => {
  const result = receiptOntoBreakdown({
    amountCents: -5000,
    lines: [line(1, 3000, 20), line(2, 1800, 21)],
    otherCategoryId: 22,
    otherMemo: 'Other on this receipt',
  })

  assert.deepEqual(result, {
    kind: 'splits',
    splits: [
      { categoryId: 20, amountCents: 3000, memo: 'Line 1' },
      { categoryId: 21, amountCents: 1800, memo: 'Line 2' },
      { categoryId: 22, amountCents: 200, memo: 'Other on this receipt' },
    ],
  })
})

test('memos are trimmed, empty ones become null and the other line may have none', () => {
  const result = receiptOntoBreakdown({
    amountCents: 5000,
    lines: [
      { categoryId: 20, amountCents: 3000, memo: '  Milk  ' },
      { categoryId: 21, amountCents: 1800, memo: '   ' },
    ],
    otherCategoryId: 22,
  })

  assert.deepEqual(result, {
    kind: 'splits',
    splits: [
      { categoryId: 20, amountCents: 3000, memo: 'Milk' },
      { categoryId: 21, amountCents: 1800, memo: null },
      { categoryId: 22, amountCents: 200, memo: null },
    ],
  })
})

test('a single line receipt categorises the row instead of splitting it', () => {
  assert.deepEqual(
    receiptOntoBreakdown({ amountCents: 5000, lines: [line(1, 5000, 21)], otherCategoryId: null }),
    { kind: 'category', categoryId: 21 }
  )
})

test('a receipt that does not fit reports its issues and how far over it is', () => {
  assert.deepEqual(
    receiptOntoBreakdown({
      amountCents: -5000,
      lines: [line(1, 3000), line(2, 2150)],
      otherCategoryId: null,
    }),
    { kind: 'issues', issues: ['overTotal'], overCents: 150 }
  )
  assert.deepEqual(
    receiptOntoBreakdown({ amountCents: 5000, lines: [line(1, 3000)], otherCategoryId: null }),
    { kind: 'issues', issues: ['missingCategory'], overCents: 0 }
  )
})

test('a long memo is cut by default and refused when asked', () => {
  const long = 'x'.repeat(MAX_MEMO_LENGTH + 1)
  const lines = [
    { categoryId: 20, amountCents: 3000, memo: long },
    { categoryId: 21, amountCents: 2000, memo: null },
  ]

  const cut = receiptOntoBreakdown({ amountCents: 5000, lines, otherCategoryId: null })
  assert.equal(cut.kind, 'splits')
  assert.equal(cut.kind === 'splits' && cut.splits[0]?.memo?.length, MAX_MEMO_LENGTH)

  assert.deepEqual(
    receiptOntoBreakdown({ amountCents: 5000, lines, otherCategoryId: null, memos: 'refuse' }),
    { kind: 'issues', issues: ['memoTooLong'], overCents: 0 }
  )
  // Spaces around a memo do not count.
  const padded = [{ ...lines[0]!, memo: ` ${'x'.repeat(MAX_MEMO_LENGTH)} ` }, lines[1]!]
  assert.equal(
    receiptOntoBreakdown({
      amountCents: 5000,
      lines: padded,
      otherCategoryId: null,
      memos: 'refuse',
    }).kind,
    'splits'
  )
})

test('the patch adds the payee and keeps a hold review flag on a single category', () => {
  const base = { amountCents: 5000, otherCategoryId: null, otherMemo: 'Other' }

  assert.deepEqual(
    ontoPatch({
      ...base,
      lines: [line(1, 3000), line(2, 2000)],
      payee: ' Corner Grocer ',
      holdNeedsReview: true,
    }),
    {
      splits: [
        { categoryId: 20, amountCents: 3000, memo: 'Line 1' },
        { categoryId: 20, amountCents: 2000, memo: 'Line 2' },
      ],
      payee: 'Corner Grocer',
    }
  )
  assert.deepEqual(
    ontoPatch({ ...base, lines: [line(1, 5000, 21)], payee: '  ', holdNeedsReview: null }),
    { categoryId: 21 }
  )
  assert.deepEqual(
    ontoPatch({ ...base, lines: [line(1, 5000, 21)], payee: null, holdNeedsReview: true }),
    { categoryId: 21, needsReview: true }
  )
  assert.deepEqual(
    ontoPatch({ ...base, lines: [line(1, 5000, 21)], payee: null, holdNeedsReview: false }),
    { categoryId: 21, needsReview: false }
  )
})

test('the patch throws while the lines do not fit', () => {
  assert.throws(
    () =>
      ontoPatch({
        amountCents: 5000,
        lines: [line(1, 3000)],
        otherCategoryId: null,
        otherMemo: 'Other',
        payee: null,
        holdNeedsReview: null,
      }),
    RangeError
  )
})
