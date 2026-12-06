import type { PayoutCandidate } from './payslip-draft'
import { payoutsInto } from './payslip-hint'

function payout(overrides: Partial<PayoutCandidate>): PayoutCandidate {
  return {
    transferId: 1,
    date: '2026-09-15',
    amountCents: 370_000,
    toAccountId: 1,
    memo: null,
    ...overrides,
  }
}

describe('payoutsInto', () => {
  const candidates = [
    payout({ transferId: 1, date: '2026-09-30' }),
    payout({ transferId: 2, date: '2026-09-01' }),
    payout({ transferId: 3, date: '2026-08-31' }),
    payout({ transferId: 4, date: '2026-09-10', toAccountId: 2 }),
  ]

  it('test_keeps_the_payouts_into_the_imported_account_within_the_files_dates', () => {
    const found = payoutsInto(candidates, 1, { from: '2026-09-01', to: '2026-09-30' })

    expect(found.map((candidate) => candidate.transferId)).toEqual([1, 2])
  })

  it('test_without_dates_every_payout_into_the_account_counts', () => {
    const found = payoutsInto(candidates, 1, { from: null, to: null })

    expect(found.map((candidate) => candidate.transferId)).toEqual([1, 2, 3])
  })

  it('test_payouts_into_another_account_never_count', () => {
    expect(payoutsInto(candidates, 9, { from: null, to: null })).toEqual([])
  })
})
