import { test } from '@japa/runner'
import { assignMatches } from '#domain/importing/match_assignment'
import {
  AUTO_MATCH_SCORE,
  CONFIRM_MATCH_SCORE,
  isMatchCandidate,
  matchRow,
} from '#domain/importing/matcher'
import { stageRows } from '#domain/importing/staging'
import { NabCsvParser } from '#importers/nab/parser'
import { candidate, nabFixture, stagedRow } from '#tests/helpers/importing'
import { internalTransferReference } from '#importers/nab/transfer_reference'
import type { CandidateTx, StagedRow } from '#domain/importing/types'

/** A savings credit of an internal transfer, its reference read like the parser does. */
function transferCredit(overrides: Partial<StagedRow> = {}): StagedRow {
  const details = overrides.details ?? 'ONLINE B1234567890 Bills'
  return stagedRow({
    accountId: 5,
    amountCents: 9331,
    date: '2026-09-06',
    bankDate: '2026-09-06',
    transactionType: 'TRANSFER CREDIT',
    descriptionNormalized: details,
    nabCategory: 'Internal transfers',
    nabMerchant: null,
    cardSuffix: null,
    suggestedPaidByUserId: 7,
    ...overrides,
    details,
    transferReference: internalTransferReference(details),
  })
}

/** A transfer leg another account's import filed under savings account 4, offered to account 5. */
function parkedLeg(overrides: Partial<CandidateTx> = {}): CandidateTx {
  return candidate({
    id: 300,
    accountId: 5,
    amountCents: 9331,
    date: '2026-09-06',
    payee: null,
    description: null,
    paidByUserId: 7,
    transferLeg: true,
    parkedInAccountId: 4,
    provenReference: null,
    ...overrides,
  })
}

test.group('Importing / matcher', () => {
  test('test_matcher_auto_matches_exact_amount_same_day_unique_candidate', ({ assert }) => {
    const result = matchRow(stagedRow(), [candidate({ id: 100 })])
    assert.equal(result.resolution, 'auto_matched')
    assert.equal(result.transactionId, 100)
    assert.equal(result.score, 95)
    assert.isFalse(result.upgradesPending)
    assert.deepEqual(result.candidates[0].points, {
      date: 40,
      similarity: 40,
      samePerson: 0,
      unique: 15,
    })
  })

  test('test_matcher_demotes_to_confirmation_when_two_candidates_tie', ({ assert }) => {
    const result = matchRow(stagedRow(), [candidate({ id: 101 }), candidate({ id: 100 })])
    assert.equal(result.resolution, 'needs_confirmation')
    assert.equal(result.transactionId, 100)
    assert.deepEqual(
      result.candidates.map((scored) => [scored.transactionId, scored.score]),
      [
        [100, 80],
        [101, 80],
      ]
    )
  })

  test('test_matcher_never_matches_different_account', ({ assert }) => {
    const result = matchRow(stagedRow({ accountId: 1 }), [candidate({ accountId: 2 })])
    assert.equal(result.resolution, 'new')
    assert.isNull(result.transactionId)
    assert.deepEqual(result.candidates, [])
  })

  test('test_matcher_requires_the_exact_amount', ({ assert }) => {
    for (const amountCents of [-4521, 4520, -4519]) {
      assert.isFalse(isMatchCandidate(stagedRow(), candidate({ amountCents })))
    }
  })

  test('test_candidate_window_is_three_days_before_purchase_to_one_after_posting', ({ assert }) => {
    const row = stagedRow({ date: '2026-09-19', bankDate: '2026-09-21' })
    const eligible = (date: string) => isMatchCandidate(row, candidate({ date }))
    assert.isFalse(eligible('2026-09-15'))
    assert.isTrue(eligible('2026-09-16'))
    assert.isTrue(eligible('2026-09-22'))
    assert.isFalse(eligible('2026-09-23'))
  })

  test('test_candidates_are_manual_entries_or_pending_imports_only', ({ assert }) => {
    const row = stagedRow()
    assert.isTrue(isMatchCandidate(row, candidate({ source: 'receipt' })))
    assert.isTrue(isMatchCandidate(row, candidate({ source: 'telegram' })))
    assert.isTrue(isMatchCandidate(row, candidate({ source: 'import', status: 'pending' })))
    assert.isFalse(isMatchCandidate(row, candidate({ source: 'import', status: 'cleared' })))
  })

  test('test_matcher_scores_date_distance_and_lands_in_tiers', ({ assert }) => {
    const row = stagedRow({ date: '2026-09-19', bankDate: '2026-09-21' })
    const unnamed = { payee: null }
    const score = (date: string) =>
      matchRow(row, [candidate({ ...unnamed, date })]).candidates[0]?.score

    assert.equal(score('2026-09-19'), 55)
    assert.equal(score('2026-09-18'), 45)
    assert.equal(score('2026-09-21'), 55)
    assert.equal(score('2026-09-16'), 30)

    assert.equal(matchRow(row, [candidate({ ...unnamed })]).resolution, 'needs_confirmation')
    const tooWeak = matchRow(row, [candidate({ ...unnamed, date: '2026-09-16' })])
    assert.equal(tooWeak.resolution, 'new')
    assert.isNull(tooWeak.transactionId)
    assert.isNull(tooWeak.score)
    assert.lengthOf(tooWeak.candidates, 1)
  })

  test('test_matcher_adds_points_for_the_same_card_or_person', ({ assert }) => {
    const row = stagedRow({ cardSuffix: '2222', suggestedPaidByUserId: 2 })
    assert.equal(matchRow(row, [candidate({ cardSuffix: '2222' })]).score, 100)
    assert.equal(matchRow(row, [candidate({ paidByUserId: 2 })]).score, 100)
    assert.equal(matchRow(row, [candidate({ paidByUserId: 1 })]).score, 95)
  })

  test('test_a_transfer_leg_without_text_is_matched_by_amount_and_date', ({ assert }) => {
    // The savings leg another account's import created: no payee, no bank text.
    const row = stagedRow({
      amountCents: 4520,
      date: '2026-08-27',
      bankDate: '2026-08-27',
      details: 'INTERNET TRANSFER A2000002006 Everyday to savings',
      descriptionNormalized: 'INTERNET TRANSFER Everyday to savings',
      nabCategory: 'Internal transfers',
      nabMerchant: null,
      cardSuffix: null,
    })
    const leg = { amountCents: 4520, payee: null, description: null, transferLeg: true }

    const sameDay = matchRow(row, [candidate({ ...leg, date: '2026-08-27' })])
    assert.equal(sameDay.resolution, 'auto_matched')
    assert.equal(sameDay.score, 95)
    assert.equal(sameDay.candidates[0].points.similarity, 40)
    const dayLater = matchRow(row, [candidate({ ...leg, date: '2026-08-26' })])
    assert.equal(dayLater.resolution, 'auto_matched', 'the bank shows the other side a day later')
    // Two equal legs on one day: a person picks, never a new row.
    const twins = matchRow(row, [
      candidate({ ...leg, id: 100, date: '2026-08-27' }),
      candidate({ ...leg, id: 101, date: '2026-08-27' }),
    ])
    assert.equal(twins.resolution, 'needs_confirmation')
    assert.equal(twins.transactionId, 100)
    // An ordinary entry without text still needs its payee to auto-match.
    const unnamed = matchRow(row, [candidate({ ...leg, transferLeg: false, date: '2026-08-27' })])
    assert.equal(unnamed.score, 55)
  })

  test('test_a_row_without_the_transfer_signal_only_proposes_a_transfer_leg', ({ assert }) => {
    // Rent the day after a transfer of the same amount, or the bank's copy
    // of the transfer written without NAB's category: a person decides.
    const leg = { amountCents: -50000, payee: null, description: null, transferLeg: true }
    const rent = stagedRow({
      amountCents: -50000,
      date: '2026-10-11',
      bankDate: '2026-10-11',
      details: 'DEFT PAYMENTS RENT 0010',
      descriptionNormalized: 'DEFT PAYMENTS RENT 0010',
      nabCategory: 'Mortgage & rent',
      nabMerchant: null,
      cardSuffix: null,
    })

    const dayBefore = matchRow(rent, [candidate({ ...leg, date: '2026-10-10' })])
    assert.equal(dayBefore.resolution, 'needs_confirmation')
    assert.equal(dayBefore.candidates[0].points.similarity, 20)
    const sameDay = matchRow(rent, [candidate({ ...leg, date: '2026-10-11' })])
    assert.equal(sameDay.resolution, 'needs_confirmation', 'never linked without a person')
    const twins = matchRow(rent, [
      candidate({ ...leg, id: 100, date: '2026-10-10' }),
      candidate({ ...leg, id: 101, date: '2026-10-10' }),
    ])
    assert.equal(twins.resolution, 'needs_confirmation', 'still never a silent new row')
  })

  test('test_an_ordinary_row_never_auto_matches_a_transfer_leg_even_with_the_same_payer', ({
    assert,
  }) => {
    // Rent on the day of an unlinked transfer leg of the same amount, both
    // paid by the account's owner: 40 + 20 + 5 + 15 used to reach 80.
    const rent = stagedRow({
      amountCents: -50000,
      date: '2026-10-11',
      bankDate: '2026-10-11',
      details: 'DEFT PAYMENTS RENT 0010',
      descriptionNormalized: 'DEFT PAYMENTS RENT 0010',
      nabCategory: 'Mortgage & rent',
      nabMerchant: null,
      cardSuffix: null,
      suggestedPaidByUserId: 7,
    })
    const leg = candidate({
      amountCents: -50000,
      payee: null,
      description: null,
      transferLeg: true,
      paidByUserId: 7,
      date: '2026-10-11',
    })

    const result = matchRow(rent, [leg])

    assert.equal(result.resolution, 'needs_confirmation', 'never linked without a person')
    assert.isBelow(result.score!, AUTO_MATCH_SCORE)
    assert.isAtLeast(result.score!, CONFIRM_MATCH_SCORE)
  })

  test('test_a_near_date_claim_on_another_accounts_leg_is_not_automatic', ({ assert }) => {
    // S2's credit of 06 Sept from a source the ledger lacks, and S3's parked
    // leg of 05 Sept: same amount, one day apart, nothing proves it.
    const credit = transferCredit({ details: 'ONLINE B9999999999 From rainy day' })
    const parked = parkedLeg({ date: '2026-09-05', provenReference: null })

    for (const leg of [parked, { ...parked, provenReference: undefined }]) {
      const result = matchRow(credit, [leg])
      assert.equal(result.resolution, 'needs_confirmation')
      assert.equal(result.transactionId, parked.id)
    }
    const sameDay = matchRow(credit, [{ ...parked, date: '2026-09-06' }])
    assert.equal(sameDay.resolution, 'needs_confirmation', 'not even on the same day')
    const unreferenced = matchRow(transferCredit({ details: 'INTERNET TRANSFER From rainy day' }), [
      { ...parked, date: '2026-09-06', provenReference: 'B9999999999' },
    ])
    assert.equal(unreferenced.resolution, 'needs_confirmation', 'the row carries no reference')
  })

  test('test_an_equal_reference_claims_another_accounts_leg_across_a_two_day_gap', ({ assert }) => {
    const credit = transferCredit({ details: 'ONLINE B1234567890 Bills' })
    for (const date of ['2026-09-04', '2026-09-08', '2026-09-06']) {
      const result = matchRow(credit, [parkedLeg({ date, provenReference: 'B1234567890' })])
      assert.equal(result.resolution, 'auto_matched', date)
      assert.equal(result.transactionId, 300)
    }
    // Without the transfer category too: the reference is the proof.
    const uncategorised = matchRow(
      transferCredit({ details: 'online  b1234567890 Bills', nabCategory: null }),
      [parkedLeg({ date: '2026-09-04', provenReference: 'B1234567890' })]
    )
    assert.equal(uncategorised.resolution, 'auto_matched')
  })

  test('test_a_leg_whose_proven_side_carries_another_reference_is_not_offered', ({ assert }) => {
    const credit = transferCredit({ details: 'ONLINE B1234567890 Bills' })

    const result = matchRow(credit, [parkedLeg({ provenReference: 'B0000000001' })])

    assert.equal(result.resolution, 'new')
    assert.isNull(result.transactionId)
    assert.deepEqual(result.candidates, [])
  })

  test('test_equal_amounts_on_one_day_to_two_destinations_resolve_by_reference', ({ assert }) => {
    const legs = [
      parkedLeg({ id: 301, provenReference: 'B0000000301' }),
      parkedLeg({ id: 302, provenReference: 'B0000000302' }),
    ]
    const rows = [
      transferCredit({ details: 'ONLINE B0000000302 Holiday' }),
      transferCredit({ details: 'ONLINE B0000000301 Bills' }),
    ]

    const results = assignMatches(rows, legs)

    assert.deepEqual(
      results.map((result) => [result.resolution, result.transactionId]),
      [
        ['auto_matched', 302],
        ['auto_matched', 301],
      ]
    )
  })

  test('test_the_row_the_reference_proves_wins_a_contested_leg', ({ assert }) => {
    // Same account: one row proven by its reference, another without one
    // that scores higher on the same leg.
    const leg = parkedLeg({ parkedInAccountId: undefined, provenReference: 'B0000000401' })
    const unreferenced = transferCredit({ details: 'INTERNET TRANSFER Bills' })
    const proven = transferCredit({ details: 'ONLINE B0000000401 Bills', date: '2026-09-04' })

    const [first, second] = assignMatches([unreferenced, proven], [leg])

    assert.equal(second.resolution, 'auto_matched')
    assert.equal(second.transactionId, leg.id)
    assert.isNull(first.transactionId)
  })

  test('test_a_same_account_leg_with_another_reference_is_never_auto_matched', ({ assert }) => {
    const credit = transferCredit({ details: 'ONLINE B1234567890 Bills' })
    const leg = parkedLeg({ parkedInAccountId: undefined, provenReference: 'B0000000001' })

    const result = matchRow(credit, [leg])

    assert.equal(result.resolution, 'needs_confirmation')
    const proven = matchRow(credit, [
      { ...leg, id: 310, provenReference: 'B1234567890' },
      { ...leg, id: 311, provenReference: null },
    ])
    assert.equal(proven.resolution, 'auto_matched', 'the equal reference breaks the tie')
    assert.equal(proven.transactionId, 310)
  })

  test('test_an_old_unrelated_leg_never_takes_the_unique_points_from_a_candidate_in_the_window', ({
    assert,
  }) => {
    // Typed by hand the same day with another text; the leg is six days older.
    const purchase = stagedRow({ date: '2026-10-10', bankDate: '2026-10-10' })
    const typed = candidate({ id: 500, date: '2026-10-10', payee: 'Zephyr' })
    const oldLeg = candidate({ id: 501, date: '2026-10-04', payee: null, transferLeg: true })

    const alone = matchRow(purchase, [typed])
    const beside = matchRow(purchase, [typed, oldLeg])

    assert.equal(alone.resolution, 'needs_confirmation')
    assert.include(beside, { resolution: 'needs_confirmation', transactionId: 500 })
    assert.equal(beside.score, alone.score)
    assert.equal(
      beside.candidates.find((scored) => scored.transactionId === 501)?.points.unique,
      0,
      'the leg outside the window is not the only candidate'
    )
  })

  test('test_weekly_equal_transfers_dated_a_day_apart_still_match_alone', ({ assert }) => {
    const row = transferCredit({
      details: 'Linked Acc Trns MORROW AJ',
      suggestedPaidByUserId: null,
    })
    const leg = (id: number, date: string) =>
      parkedLeg({ id, date, parkedInAccountId: undefined, paidByUserId: null })
    const legs = [leg(400, '2026-09-05'), leg(401, '2026-08-29'), leg(402, '2026-09-12')]

    const result = matchRow(row, legs)

    assert.include(result, { resolution: 'auto_matched', transactionId: 400, score: 85 })
  })

  test('test_a_late_leg_nothing_else_competes_with_is_still_offered_to_a_person', ({ assert }) => {
    const row = transferCredit({
      details: 'Linked Acc Trns MORROW AJ',
      suggestedPaidByUserId: null,
    })
    const late = (id: number, date: string) =>
      parkedLeg({ id, date, parkedInAccountId: undefined, paidByUserId: null })

    assert.include(matchRow(row, [late(400, '2026-08-31')]), {
      resolution: 'needs_confirmation',
      transactionId: 400,
      score: 55,
    })
  })

  test('test_matcher_upgrades_pending_import_when_posted_row_arrives', ({ assert }) => {
    // Two exports of the same purchase: pending first, posted (new type, details, date) later.
    const [pending, posted] = stageRows(
      new NabCsvParser().parse(nabFixture('pending-then-posted.csv')),
      {
        accountId: 1,
        today: '2026-10-15',
      }
    )
    assert.isTrue(pending.isPending)
    assert.isFalse(posted.isPending)
    assert.notEqual(pending.externalHash, posted.externalHash)

    const pendingTransaction = candidate({
      id: 42,
      amountCents: pending.amountCents,
      date: pending.date,
      payee: pending.nabMerchant,
      description: pending.descriptionNormalized,
      source: 'import',
      status: 'pending',
    })
    const result = matchRow(posted, [pendingTransaction])
    assert.equal(result.resolution, 'auto_matched')
    assert.equal(result.transactionId, 42)
    assert.isTrue(result.upgradesPending)
  })
})

test.group('Importing / match assignment', () => {
  test('test_identical_rows_never_claim_the_same_manual_entry', ({ assert }) => {
    const twin = stagedRow()
    const results = assignMatches(
      [twin, { ...twin, externalHash: 'hash-2' }],
      [candidate({ id: 100 })]
    )
    assert.deepEqual(
      results.map((result) => [result.resolution, result.transactionId]),
      [
        ['auto_matched', 100],
        ['new', null],
      ]
    )
  })

  test('test_the_best_scoring_row_wins_a_contested_candidate', ({ assert }) => {
    const weak = stagedRow({ nabMerchant: null, descriptionNormalized: 'SOMETHING ELSE' })
    const strong = stagedRow({ externalHash: 'hash-2' })
    const results = assignMatches([weak, strong], [candidate({ id: 100 })])
    assert.equal(results[0].resolution, 'new')
    assert.equal(results[1].resolution, 'auto_matched')
    assert.equal(results[1].transactionId, 100)
  })

  test('test_a_losing_row_falls_back_to_its_next_candidate', ({ assert }) => {
    const rows = [stagedRow(), stagedRow({ externalHash: 'hash-2' })]
    const results = assignMatches(rows, [candidate({ id: 100 }), candidate({ id: 101 })])
    assert.sameMembers(
      results.map((result) => result.transactionId),
      [100, 101]
    )
  })

  test('test_a_late_leg_is_offered_only_after_every_row_took_its_own ({label})')
    .with([
      { label: 'no references, 9 October typed first', referenced: false, typed: [9, 8] },
      { label: 'no references, 8 October typed first', referenced: false, typed: [8, 9] },
      { label: 'references, 9 October typed first', referenced: true, typed: [9, 8] },
      { label: 'references, 8 October typed first', referenced: true, typed: [8, 9] },
    ])
    .run(({ assert }, { referenced, typed }) => {
      // Typed on 8 and 9 October, dated 9 and 10 by the bank; nobody typed the 5 October one.
      const day = (number: number) => `2026-10-${String(number).padStart(2, '0')}`
      const row = (date: number) =>
        transferCredit({
          details: `${referenced ? `ONLINE B00000000${String(date).padStart(2, '0')} ` : ''}Bills`,
          externalHash: `row-${date}`,
          date: day(date),
          bankDate: day(date),
          suggestedPaidByUserId: null,
        })
      const legs = typed.map((date, index) =>
        parkedLeg({
          id: 400 + index,
          date: day(date),
          parkedInAccountId: undefined,
          paidByUserId: null,
        })
      )
      const idOf = (date: number) => legs.find((leg) => leg.date === day(date))!.id

      const outcome = (results: ReturnType<typeof assignMatches>) =>
        results.map((result) => [result.resolution, result.transactionId])
      assert.deepEqual(outcome(assignMatches([row(10), row(9), row(5)], legs)), [
        // Both legs are two days or less from it: alone or asked, it is the 8 October one.
        [typed[0] === 9 ? 'auto_matched' : 'needs_confirmation', idOf(8)],
        ['auto_matched', idOf(9)],
        ['new', null],
      ])
      // Left over, the late leg is still offered to a person.
      assert.deepEqual(outcome(assignMatches([row(9), row(5)], legs)), [
        ['auto_matched', idOf(9)],
        ['needs_confirmation', idOf(8)],
      ])
    })

  test('test_a_late_leg_of_this_account_is_proven_by_the_reference_or_offered_to_a_person', ({
    assert,
  }) => {
    // The everyday import filed the leg here five days before the bank's credit.
    const ownLeg = candidate({
      id: 400,
      accountId: 5,
      amountCents: 9331,
      date: '2026-09-01',
      source: 'manual',
      transferLeg: true,
      provenReference: 'B1234567890',
    })
    const row = transferCredit()

    assert.equal(matchRow(row, [ownLeg]).resolution, 'auto_matched', 'the same reference')

    const unknown = matchRow(transferCredit({ details: 'Linked Acc Trns MORROW AJ' }), [ownLeg])
    assert.equal(unknown.transactionId, 400, 'no reference on the row: offered')
    assert.isBelow(unknown.candidates[0].score, AUTO_MATCH_SCORE)
    assert.notEqual(unknown.resolution, 'auto_matched')

    const other = { ...ownLeg, provenReference: 'B0000000001' }
    assert.isFalse(isMatchCandidate(row, other), 'another reference, outside the window')
    const tooLate = { ...ownLeg, date: '2026-08-20', provenReference: null }
    assert.isFalse(isMatchCandidate(row, tooLate), 'beyond the week of slack')
    // A hand-typed row (not a transfer leg) keeps the plain window.
    assert.isFalse(isMatchCandidate(row, { ...ownLeg, transferLeg: false, provenReference: null }))
  })
})
