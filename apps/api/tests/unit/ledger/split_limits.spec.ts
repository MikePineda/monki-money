import { test } from '@japa/runner'
import { MAX_MEMO_LENGTH, MAX_SPLIT_LINES as SHARED_MAX_SPLIT_LINES } from '@monkimoney/shared'
import { MAX_SPLIT_LINES } from '#domain/ledger/splits'
import { updateSplitsValidator } from '#validators/transactions'

function splitsBody(lines: number, memo: string | null = null) {
  return {
    params: { id: 1 },
    splits: Array.from({ length: lines }, () => ({ categoryId: 1, amountCents: -100, memo })),
  }
}

test.group('Ledger: split limits shared with the web and the assistant', () => {
  test('test_the_split_line_limit_is_the_shared_one', ({ assert }) => {
    assert.equal(MAX_SPLIT_LINES, SHARED_MAX_SPLIT_LINES)
  })

  test('test_a_split_memo_up_to_the_shared_limit_is_accepted', async ({ assert }) => {
    const body = await updateSplitsValidator.validate(splitsBody(2, 'x'.repeat(MAX_MEMO_LENGTH)))
    assert.lengthOf(body.splits, 2)
  })

  test('test_a_split_memo_over_the_shared_limit_is_refused', async ({ assert }) => {
    await assert.rejects(() =>
      updateSplitsValidator.validate(splitsBody(2, 'x'.repeat(MAX_MEMO_LENGTH + 1)))
    )
  })

  test('test_more_split_lines_than_the_shared_limit_are_refused', async ({ assert }) => {
    await updateSplitsValidator.validate(splitsBody(SHARED_MAX_SPLIT_LINES))
    await assert.rejects(() =>
      updateSplitsValidator.validate(splitsBody(SHARED_MAX_SPLIT_LINES + 1))
    )
  })
})
