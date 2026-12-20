import { type MatchableRow, isLateCandidate, matchRow } from '#domain/importing/matcher'
import type { CandidateTx, MatchResult } from '#domain/importing/types'

/**
 * Matches a whole batch so no ledger transaction is claimed twice (two
 * identical phone bills against one manual entry), in two passes:
 *
 * 1. every row against the candidates inside its date window or proven by
 *    the bank reference;
 * 2. the rows left without a match against the late legs nobody took
 *    (`isLateCandidate`), which are only ever offered to a person. A late
 *    leg never leaves the row it belongs to by day without its match.
 */
export function assignMatches(
  rows: readonly MatchableRow[],
  candidates: readonly CandidateTx[]
): MatchResult[] {
  const results: MatchResult[] = []
  const claimed = new Set<number>()
  const everyRow = rows.map((_, index) => index)
  assignRounds(rows, everyRow, results, claimed, (row) =>
    candidates.filter((candidate) => !isLateCandidate(row, candidate))
  )
  const unmatched = everyRow.filter((index) => results[index].transactionId === null)
  assignRounds(rows, unmatched, results, claimed, (row) =>
    candidates.filter((candidate) => isLateCandidate(row, candidate))
  )
  return results
}

/**
 * Each round every open row proposes its best candidate; a contested
 * candidate goes to the row the bank reference proves, else the highest
 * score (then the earlier row), and the losers retry without it. Ends
 * because every round claims at least one candidate or closes all rows.
 * Writes `results` and `claimed`.
 */
function assignRounds(
  rows: readonly MatchableRow[],
  targets: readonly number[],
  results: MatchResult[],
  claimed: Set<number>,
  candidatesFor: (row: MatchableRow) => readonly CandidateTx[]
): void {
  const offered = new Map(targets.map((index) => [index, candidatesFor(rows[index])]))
  let open = [...targets]

  while (open.length > 0) {
    const proposals = new Map<number, number[]>()

    for (const index of open) {
      const available = offered.get(index)!.filter((candidate) => !claimed.has(candidate.id))
      const result = matchRow(rows[index], available)
      results[index] = result
      if (result.transactionId !== null) {
        proposals.set(result.transactionId, [...(proposals.get(result.transactionId) ?? []), index])
      }
    }

    open = []
    for (const [transactionId, contenders] of proposals) {
      // The row the bank reference proves wins its leg, whatever the other scores.
      const proven = (index: number) => Number(results[index].candidates[0]?.proven === true)
      contenders.sort(
        (a, b) =>
          proven(b) - proven(a) || (results[b].score ?? 0) - (results[a].score ?? 0) || a - b
      )
      claimed.add(transactionId)
      open.push(...contenders.slice(1))
    }
    open.sort((a, b) => a - b)
  }
}
