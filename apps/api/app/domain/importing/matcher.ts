import { addDays, daysBetween } from '#domain/importing/iso_days'
import { tokenSimilarity } from '#domain/importing/similarity'
import { bankTransferSignal } from '#domain/importing/linked_accounts'
import type { CandidateTx, MatchResult, ScoredCandidate, StagedRow } from '#domain/importing/types'

/**
 * Is an imported row the bank's copy of a transaction already in the
 * ledger (typed by hand, scanned from a receipt, or imported while still
 * pending)? Pure scoring over candidates the import service loaded.
 *
 * Score (0-100): date +40 exact / +30 within 2 days / +15 within 3 days
 * (distance to the purchase or the posting date, whichever is closer);
 * payee vs bank text similarity up to +40 (a transfer leg: +40 to a row
 * with the bank's transfer signal, +20 to any other); same card or payer +5; only
 * candidate +15 (`uniqueCandidate`). Tiers: >= 80 auto_matched, 50-79 needs_confirmation,
 * < 50 new; two candidates >= 80 are ambiguous (needs_confirmation).
 *
 * A transfer leg is never linked without a person unless the bank proves
 * it: a row without the bank's transfer signal stays below the auto tier,
 * and so does a leg filed under another account (`parkedInAccountId`).
 * The proof is the bank reference both sides of an internal transfer
 * carry (`transferReference` vs the leg's `provenReference`): equal, the
 * leg is the row's (`auto_matched` whatever the date or the score);
 * different, it is another transfer (a parked leg is not offered at all, a
 * leg of this account stays below the auto tier).
 */

export const MATCH_POINTS = {
  exactDate: 40,
  withinTwoDays: 30,
  withinThreeDays: 15,
  similarity: 40,
  samePerson: 5,
  uniqueCandidate: 15,
} as const

export const AUTO_MATCH_SCORE = 80
export const CONFIRM_MATCH_SCORE = 50

/** Candidate dates go from 3 days before the purchase to 1 day after the posting. */
export const DAYS_BEFORE_PURCHASE = 3
export const DAYS_AFTER_POSTING = 1

/**
 * Days beyond the date window in which a transfer leg is still looked at:
 * the bank may date one side of its own transfer days after the other. The
 * same bank reference proves such a leg; without it, a person decides.
 */
export const PROVEN_LEG_SLACK_DAYS = 7

export type MatchableRow = Pick<
  StagedRow,
  | 'accountId'
  | 'amountCents'
  | 'date'
  | 'bankDate'
  | 'descriptionNormalized'
  | 'nabMerchant'
  | 'cardSuffix'
  | 'suggestedPaidByUserId'
  | 'details'
  | 'nabCategory'
  | 'transferReference'
>

type ReferenceCheck = 'equal' | 'different' | 'unknown'

/** The row's bank reference against the one proving a transfer leg's other side. */
function referenceCheck(row: MatchableRow, candidate: CandidateTx): ReferenceCheck {
  const own = row.transferReference ?? null
  const proven = candidate.provenReference ?? null
  if (!candidate.transferLeg || own === null || proven === null) return 'unknown'
  return own === proven ? 'equal' : 'different'
}

/** Inside the date window, widened on both sides by `slack` days. */
function inWindow(row: MatchableRow, candidate: CandidateTx, slack = 0): boolean {
  return (
    candidate.date >= addDays(row.date, -DAYS_BEFORE_PURCHASE - slack) &&
    candidate.date <= addDays(row.bankDate, DAYS_AFTER_POSTING + slack)
  )
}

/**
 * Same account, same amount, inside the date window, and either an entry
 * made outside the importer or an import that was still pending. Cleared
 * imports never match: re-imports are caught by the hash instead. A
 * transfer leg the bank reference proves is the row's needs no date window;
 * a leg filed under another account whose reference differs is not offered.
 * A transfer leg nothing proves or disproves is still offered (below the
 * auto tier) up to `PROVEN_LEG_SLACK_DAYS` beyond the window: the other
 * side of a transfer the bank dated late, which a person confirms.
 */
export function isMatchCandidate(row: MatchableRow, candidate: CandidateTx): boolean {
  if (
    candidate.accountId !== row.accountId ||
    candidate.amountCents !== row.amountCents ||
    (candidate.source === 'import' && candidate.status !== 'pending')
  ) {
    return false
  }
  const reference = referenceCheck(row, candidate)
  if (reference === 'equal') return true
  if (reference === 'different' && candidate.parkedInAccountId !== undefined) return false
  if (inWindow(row, candidate)) return true
  return (
    candidate.transferLeg === true &&
    reference === 'unknown' &&
    inWindow(row, candidate, PROVEN_LEG_SLACK_DAYS)
  )
}

/** A candidate only the slack lets in: outside the date window, and nothing proves it. */
export function isLateCandidate(row: MatchableRow, candidate: CandidateTx): boolean {
  return (
    isMatchCandidate(row, candidate) &&
    !inWindow(row, candidate) &&
    referenceCheck(row, candidate) !== 'equal'
  )
}

function datePoints(row: MatchableRow, candidate: CandidateTx): number {
  const distance = Math.min(
    Math.abs(daysBetween(row.date, candidate.date)),
    Math.abs(daysBetween(row.bankDate, candidate.date))
  )
  if (distance === 0) return MATCH_POINTS.exactDate
  if (distance <= 2) return MATCH_POINTS.withinTwoDays
  if (distance <= 3) return MATCH_POINTS.withinThreeDays
  return 0
}

/**
 * Payee vs bank text. A transfer leg has no payee of its own (the other
 * account's bank wrote the memo), so the transfer stands for the text: a
 * full match when the row carries the bank's transfer signal, so the other
 * account's export never adds the transfer a second time; half otherwise,
 * so a row without it (rent the day after a transfer of the same amount)
 * only proposes the leg to a person, and never silently becomes new.
 */
function similarityPoints(row: MatchableRow, candidate: CandidateTx): number {
  if (candidate.transferLeg) {
    return bankTransferSignal(row) === null ? MATCH_POINTS.similarity / 2 : MATCH_POINTS.similarity
  }
  const bankText = `${row.nabMerchant ?? ''} ${row.descriptionNormalized}`
  const similarity = Math.max(
    tokenSimilarity(candidate.payee ?? '', bankText),
    tokenSimilarity(candidate.description ?? '', bankText)
  )
  return Math.round(MATCH_POINTS.similarity * similarity)
}

function samePersonPoints(row: MatchableRow, candidate: CandidateTx): number {
  const sameCard = row.cardSuffix !== null && candidate.cardSuffix === row.cardSuffix
  const samePayer =
    row.suggestedPaidByUserId !== null && candidate.paidByUserId === row.suggestedPaidByUserId
  return sameCard || samePayer ? MATCH_POINTS.samePerson : 0
}

function scoreCandidate(
  row: MatchableRow,
  candidate: CandidateTx,
  unique: boolean
): ScoredCandidate {
  const points = {
    date: datePoints(row, candidate),
    similarity: similarityPoints(row, candidate),
    samePerson: samePersonPoints(row, candidate),
    unique: unique ? MATCH_POINTS.uniqueCandidate : 0,
  }
  const total = points.date + points.similarity + points.samePerson + points.unique
  const reference = referenceCheck(row, candidate)
  if (reference === 'equal') {
    return { transactionId: candidate.id, score: total, points, proven: true }
  }
  // Nothing the bank says proves this leg is the row's: a person decides.
  const unproven =
    candidate.transferLeg === true &&
    (candidate.parkedInAccountId !== undefined ||
      reference === 'different' ||
      bankTransferSignal(row) === null ||
      !inWindow(row, candidate))
  return {
    transactionId: candidate.id,
    score: unproven ? Math.min(total, AUTO_MATCH_SCORE - 1) : total,
    points,
  }
}

/**
 * The only candidate, if there is one. A leg looked at only because of the
 * slack (outside the date window, nothing proves it) never competes with
 * one inside the window or proven: an old transfer of the same amount says
 * nothing about today's purchase. It counts when there is no other.
 */
function uniqueCandidate(row: MatchableRow, eligible: readonly CandidateTx[]): CandidateTx | null {
  const close = eligible.filter((candidate) => !isLateCandidate(row, candidate))
  const counted = close.length > 0 ? close : eligible
  return counted.length === 1 ? counted[0] : null
}

const provenFirst = (a: ScoredCandidate, b: ScoredCandidate) =>
  Number(b.proven === true) - Number(a.proven === true)

/** Best match for one row among `candidates` (filtered with `isMatchCandidate`). */
export function matchRow(row: MatchableRow, candidates: readonly CandidateTx[]): MatchResult {
  const eligible = candidates.filter((candidate) => isMatchCandidate(row, candidate))
  const unique = uniqueCandidate(row, eligible)
  const scored = eligible
    .map((candidate) => scoreCandidate(row, candidate, candidate === unique))
    .sort((a, b) => provenFirst(a, b) || b.score - a.score || a.transactionId - b.transactionId)

  const [best, runnerUp] = scored
  const bestCandidate = eligible.find((candidate) => candidate.id === best?.transactionId)
  if (best?.proven) {
    return {
      resolution: runnerUp?.proven ? 'needs_confirmation' : 'auto_matched',
      transactionId: best.transactionId,
      score: best.score,
      upgradesPending: bestCandidate?.source === 'import',
      candidates: scored,
    }
  }
  if (!best || best.score < CONFIRM_MATCH_SCORE) {
    return {
      resolution: 'new',
      transactionId: null,
      score: null,
      upgradesPending: false,
      candidates: scored,
    }
  }

  const ambiguous = runnerUp !== undefined && runnerUp.score >= AUTO_MATCH_SCORE
  const resolution =
    best.score >= AUTO_MATCH_SCORE && !ambiguous ? 'auto_matched' : 'needs_confirmation'

  return {
    resolution,
    transactionId: best.transactionId,
    score: best.score,
    upgradesPending: bestCandidate?.source === 'import',
    candidates: scored,
  }
}
