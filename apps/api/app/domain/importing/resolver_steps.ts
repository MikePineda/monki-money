import { assignMatches } from '#domain/importing/match_assignment'
import { matchRow } from '#domain/importing/matcher'
import {
  type CategorySuggester,
  suggestionInputFor,
} from '#domain/importing/suggesters/category_suggester'
import { daysBetween } from '#domain/importing/iso_days'
import {
  TRANSFER_LEG_WINDOW_DAYS,
  detectTransfer,
  isLateLeg,
} from '#domain/importing/transfer_detector'
import {
  holderCounterparts,
  knownLinkedHolderKeys,
  linkedHolderKey,
  sameInstitution,
} from '#domain/importing/linked_accounts'
import type {
  MatchResult,
  MerchantRule,
  ResolvedRow,
  ResolverContext,
  StagedRow,
  TransferDetection,
  TransferLeg,
} from '#domain/importing/types'

/**
 * Chain of responsibility over plain objects that decides what each staged
 * row of a batch is before the user reviews it:
 *
 *   DuplicateStep -> ZeroAmountStep -> TransferStep -> MatchStep -> SuggestCategoryStep
 *     -> TransferProofStep
 *
 * Steps work on the whole batch (matches and transfer legs are claimed once
 * per batch; the LLM link classifies in bulk) and skip settled rows. No
 * step touches the database: the import service loads `ResolverContext`
 * and stores the result in `import_rows`.
 */
export interface ResolverStep {
  run(
    rows: readonly ResolvedRow[],
    context: ResolverContext
  ): Promise<ResolvedRow[]> | ResolvedRow[]
}

/** How many other candidates a match a person confirms keeps for the review sheet. */
const MAX_MATCH_ALTERNATIVES = 4

/** Starting point: a new row, flagged for review when dated in the future. */
export function draftFor(row: StagedRow): ResolvedRow {
  return {
    row,
    resolution: 'new',
    matchTransactionId: null,
    matchScore: null,
    upgradesPendingTransaction: false,
    transfer: null,
    suggestion: null,
    paidByUserId: row.suggestedPaidByUserId,
    needsReview: row.isFutureDated,
    reasons: row.isFutureDated ? ['future_date'] : [],
    settled: false,
  }
}

/** Hash already stored for the account (any resolution, ignored included): never imported twice. */
export class DuplicateStep implements ResolverStep {
  run(rows: readonly ResolvedRow[], context: ResolverContext): ResolvedRow[] {
    return rows.map((resolved) =>
      resolved.settled || !context.existingHashes.has(resolved.row.externalHash)
        ? resolved
        : {
            ...resolved,
            resolution: 'duplicate',
            needsReview: false,
            reasons: ['duplicate_hash'],
            settled: true,
          }
    )
  }
}

/** A zero amount (card checks, cancelled holds) moves no money: ignored, the user may revive it. */
export class ZeroAmountStep implements ResolverStep {
  run(rows: readonly ResolvedRow[]): ResolvedRow[] {
    return rows.map((resolved) =>
      resolved.settled || resolved.row.amountCents !== 0
        ? resolved
        : {
            ...resolved,
            resolution: 'ignored',
            needsReview: false,
            reasons: ['zero_amount'],
            settled: true,
          }
    )
  }
}

/**
 * Internal transfers become `transfer_leg` when the other account is known
 * (opposite leg, rule, the one account the linked holder is known in, or
 * the only possible account), else `needs_confirmation` so the user picks
 * it (among the holder's known accounts, when it has several). Holders
 * NAB's own memo names anywhere in the batch count as known, so a memo
 * typed in capitals still ends at the holder. A guessed account (the only
 * possible one) is flagged for review and never auto-confirmed. Whether a
 * row that creates a transfer may do so without a person is decided once,
 * after every step: `TransferProofStep`.
 * Each opposite leg is claimed by one row only: the one whose reference the
 * leg's bank row carries, when the file has it. Late legs (`isLateLeg`) are
 * offered last, to transfers still without a leg, so a row never loses the
 * leg of its own days to one that could only take it as late.
 */
export class TransferStep implements ResolverStep {
  run(rows: readonly ResolvedRow[], context: ResolverContext): ResolvedRow[] {
    const claimed = new Set<TransferLeg>()
    const references = new Set(
      rows.flatMap(({ settled, row }) => (settled ? [] : (row.transferReference ?? [])))
    )
    const linkedHolders = context.linkedHolders ?? []
    const holderKeys = knownLinkedHolderKeys(
      context.rules,
      linkedHolders,
      rows.map((resolved) => resolved.row)
    )
    const detect = ({ row }: ResolvedRow, late: boolean) => {
      const own = row.transferReference ?? null
      // A leg the reference proves belongs to another row of the file is kept for it.
      const legs = context.transferLegs.filter((leg) => {
        const reference = leg.bankRow?.reference ?? null
        const anothers = reference !== null && reference !== own && references.has(reference)
        return !claimed.has(leg) && !anothers && (late || !isLateLeg(row, leg))
      })
      const transfer = detectTransfer(row, {
        rules: context.rules,
        legs,
        accounts: context.accounts,
        linkedHolders,
        holderKeys,
      })
      if (transfer?.oppositeLeg) claimed.add(transfer.oppositeLeg)
      return transfer
    }
    const near = rows.map((resolved) => (resolved.settled ? null : detect(resolved, false)))
    const transfers = near.map((transfer, index) =>
      transfer && !transfer.oppositeLeg ? detect(rows[index], true) : transfer
    )
    return rows.map((resolved, index) => {
      const transfer = transfers[index]
      if (!transfer) return resolved

      const known = transfer.counterpartAccountId !== null
      const reason = !known
        ? 'transfer_destination_unknown'
        : transfer.guessed
          ? 'transfer_destination_guessed'
          : null
      return {
        ...resolved,
        transfer,
        resolution: known ? 'transfer_leg' : 'needs_confirmation',
        needsReview: resolved.needsReview || (known && transfer.guessed),
        reasons: reason ? [...resolved.reasons, reason] : resolved.reasons,
      }
    })
  }
}

/**
 * The bank's copy of something already in the ledger: `auto_matched` or
 * `needs_confirmation` (future-dated rows are never auto-matched). A match
 * against a pending import means "upgrade it and supersede its old row";
 * against a leg filed under another account (`parkedInAccountId`), "move
 * it here" (`transfer_filed_elsewhere`). No match leaves the previous resolution (new or transfer) untouched.
 */
export class MatchStep implements ResolverStep {
  run(rows: readonly ResolvedRow[], context: ResolverContext): ResolvedRow[] {
    const open = rows.flatMap((resolved, index) => (resolved.settled ? [] : [index]))
    const results = assignMatches(
      open.map((index) => rows[index].row),
      context.candidates
    )

    const next = [...rows]
    open.forEach((rowIndex, position) => {
      const result = results[position]
      const resolved = rows[rowIndex]
      if (result.resolution === 'new') return

      const auto = result.resolution === 'auto_matched' && !resolved.row.isFutureDated
      // A leg filed under another account: confirming moves it to this one.
      const parked =
        context.candidates.find((candidate) => candidate.id === result.transactionId)
          ?.parkedInAccountId !== undefined
      const reasons = auto ? resolved.reasons : [...resolved.reasons, 'possible_match' as const]
      next[rowIndex] = {
        ...resolved,
        resolution: auto ? 'auto_matched' : 'needs_confirmation',
        matchTransactionId: result.transactionId,
        matchScore: result.score,
        // A person chooses: the other candidates, each shown with its own other side.
        matchAlternativeIds: auto ? [] : alternativesOf(resolved.row, result, context),
        upgradesPendingTransaction: result.upgradesPending,
        reasons: parked ? [...reasons, 'transfer_filed_elsewhere'] : reasons,
      }
    })
    return next
  }
}

/**
 * Every other candidate eligible for `row` (best first), including those
 * the batch gave to another row: two equal transfers on one day each
 * propose one leg, and a person may swap them.
 */
function alternativesOf(row: StagedRow, result: MatchResult, context: ResolverContext): number[] {
  return matchRow(row, context.candidates)
    .candidates.map((candidate) => candidate.transactionId)
    .filter((id) => id !== result.transactionId)
    .slice(0, MAX_MATCH_ALTERNATIVES)
}

/**
 * Category (and payee/payer from a rule) for rows that will become new
 * spending or income: not settled, not transfers, not auto-matched. A
 * suggestion under review, or none at all, flags the row for review.
 */
export class SuggestCategoryStep implements ResolverStep {
  constructor(private readonly suggester: CategorySuggester) {}

  async run(rows: readonly ResolvedRow[]): Promise<ResolvedRow[]> {
    const targets = rows.flatMap((resolved, index) =>
      resolved.settled || resolved.transfer !== null || resolved.resolution === 'auto_matched'
        ? []
        : [index]
    )
    const next = [...rows]
    if (targets.length === 0) return next

    const answers = await this.suggester.suggest(
      targets.map((index) => suggestionInputFor(rows[index].row))
    )
    targets.forEach((rowIndex, position) => {
      const suggestion = answers[position] ?? null
      const resolved = rows[rowIndex]
      const unsure = suggestion === null || suggestion.needsReview
      next[rowIndex] = {
        ...resolved,
        suggestion,
        paidByUserId: suggestion?.paidByUserId ?? resolved.paidByUserId,
        needsReview: resolved.needsReview || unsure,
        reasons: unsure ? [...resolved.reasons, 'category_needs_review'] : resolved.reasons,
      }
    })
    return next
  }
}

/**
 * The transfer proof invariant, the last word on every row (after every
 * step has spoken, so no detection signal can bypass it). It covers the
 * two ways a `transfer_leg` row moves money between accounts on confirm:
 *
 * 1. It PAIRS with a row already in the ledger (`oppositeLeg` with a
 *    `transactionId`), or with another account's row of the same upload:
 *    confirming turns that row into the other leg. That
 *    is a claim, filed without a person only when the reference proves it
 *    (both bank rows carry the same one), or when the ledger row is the
 *    bank's own internal transfer of the account the rule or the linked
 *    holder names, still waiting for its other side, and no reference
 *    disproves it. Any other pairing (a hand-typed expense, a row in
 *    another account, an income) asks: the ledger row stays as it is
 *    unless a person picks its account.
 * 2. It CREATES a transfer (no existing leg claimed: no opposite leg, no
 *    match). When another row of the file left a fitting leg over
 *    (`spareLegs`), it asks with that leg proposed, whatever the rule.
 *    Else it files without a person only when
 *    - (a) the row's account is an everyday one (`transaction`) already
 *      imported (a confirmed import batch), where the bank's defaults and
 *      learned rules were written, or
 *    - (b) the household has no confirmed import batch on any other
 *      account: nothing can have been filed elsewhere yet (its very first
 *      account),
 *    and the row is a DEBIT or its other account is not at the file's
 *    bank (a wallet, cash, another bank: no reference can prove those). A
 *    credit from an account at the same bank is the one an earlier import
 *    may have filed already: it asks. In both cases the rule that names the
 *    other account, if any, was not moved by a claim since a person last
 *    chose its account (`retargetedFromAccountId`);
 *    - (c) or a rule a person typed (`origin = 'user'`) decides it.
 *
 * A pairing with another row of the same upload (`externalHash`) needs the
 * same proof from that bank row (its reference and the bank's signal);
 * the import service then asks on both rows unless each ended as the
 * other's `transfer_leg` (`unpairedStagedLegs`).
 *
 * Any other such row is `needs_confirmation` with `transfer_rule_unproven`,
 * whatever detected it (learned or system rule, linked holder, the bank's
 * category, a guess): the proposed account is kept, and a phantom leg
 * never lands in another account without a person. A rule a claim moved
 * proposes its new account with the old one as the alternative
 * (`candidateAccountIds`), on every account.
 */
export class TransferProofStep implements ResolverStep {
  run(rows: readonly ResolvedRow[], context: ResolverContext): ResolvedRow[] {
    const holderKeys = knownLinkedHolderKeys(
      context.rules,
      context.linkedHolders ?? [],
      rows.map((resolved) => resolved.row)
    )
    const spare = spareLegs(rows, context)
    return rows.map((resolved) => {
      if (!isTransferProposal(resolved)) return resolved
      const transfer = resolved.transfer!
      const rule =
        transfer.signal === 'rule'
          ? (context.rules.find((candidate) => candidate.id === transfer.ruleId) ?? null)
          : null
      const leg = transfer.oppositeLeg
      if (leg !== null) {
        return pairingProven(resolved.row, leg, rule, context, holderKeys)
          ? resolved
          : asked(resolved, transfer)
      }
      const spareLeg = takeSpareLeg(spare, resolved.row, transfer)
      const proposed = { ...transfer, oppositeLeg: spareLeg }
      const movedFrom = rule?.retargetedFromAccountId ?? null
      if (movedFrom !== null && rule?.createdBy !== 'user') {
        return asked(resolved, {
          ...proposed,
          candidateAccountIds: [...new Set([transfer.counterpartAccountId!, movedFrom])]
            .filter((id) => id !== resolved.row.accountId)
            .sort((a, b) => a - b),
        })
      }
      return spareLeg === null && filesAlone(resolved.row, transfer, rule, context)
        ? resolved
        : asked(resolved, proposed)
    })
  }
}

/**
 * Ledger rows of other accounts left with no row of this file: the row that
 * held each as its opposite leg ended matched to a transfer already in the
 * ledger, which has its own leg over there. So one of the two is the other
 * side of some other transfer, whatever the references say. A match that is
 * not a transfer (a typed expense) put nothing in the other account and
 * leaves no leg over; a staged row is its own batch's to decide.
 */
function spareLegs(rows: readonly ResolvedRow[], context: ResolverContext): Set<TransferLeg> {
  const transfers = new Set(
    context.candidates.flatMap((candidate) => (candidate.transferLeg ? [candidate.id] : []))
  )
  return new Set(
    rows.flatMap(({ transfer, matchTransactionId }) => {
      const leg = transfer?.oppositeLeg ?? null
      if (leg === null || leg.transactionId === null || matchTransactionId === null) return []
      return transfers.has(matchTransactionId) ? [leg] : []
    })
  )
}

/** The closest spare leg within two days that fits a transfer about to be created; taken once. */
function takeSpareLeg(
  spare: Set<TransferLeg>,
  row: StagedRow,
  transfer: TransferDetection
): TransferLeg | null {
  const distance = (leg: TransferLeg) => Math.abs(daysBetween(row.date, leg.date))
  const [leg = null] = [...spare]
    .filter(
      (candidate) =>
        candidate.accountId === transfer.counterpartAccountId &&
        candidate.amountCents === -row.amountCents &&
        distance(candidate) <= TRANSFER_LEG_WINDOW_DAYS
    )
    .sort((a, b) => distance(a) - distance(b))
  if (leg !== null) spare.delete(leg)
  return leg
}

/** `transfer_leg` that claims no match: confirming creates a transfer or pairs with its leg. */
function isTransferProposal(resolved: ResolvedRow): boolean {
  return (
    resolved.resolution === 'transfer_leg' &&
    resolved.transfer !== null &&
    resolved.matchTransactionId === null
  )
}

/**
 * Case 1 of `TransferProofStep`: the ledger row `leg` is this row's other
 * side. The same reference on both bank rows proves it, a different one
 * disproves it, and so does a reference on one side only (the bank writes
 * it on both sides of its own transfers: the other row is something else).
 * With no reference on either side, only the bank's own internal transfer
 * row in the account the rule or the linked holder names counts, and only
 * within two days (a later one is offered to a person).
 */
function pairingProven(
  row: StagedRow,
  leg: TransferLeg,
  rule: MerchantRule | null,
  context: ResolverContext,
  holderKeys: ReadonlySet<string>
): boolean {
  const own = row.transferReference ?? null
  const theirs = leg.bankRow?.reference ?? null
  if (own !== null || theirs !== null) return own === theirs
  // Further than two days apart, only the reference proves it.
  if (Math.abs(daysBetween(row.date, leg.date)) > TRANSFER_LEG_WINDOW_DAYS) return false
  if (!leg.bankRow?.internalTransfer) return false
  return namedAccounts(row, rule, context, holderKeys).includes(leg.accountId)
}

/** The accounts the row's rule (when it decides) or its linked holder name. */
function namedAccounts(
  row: StagedRow,
  rule: MerchantRule | null,
  context: ResolverContext,
  holderKeys: ReadonlySet<string>
): number[] {
  if (rule?.transferAccountId !== null && rule?.transferAccountId !== undefined) {
    return [rule.transferAccountId]
  }
  const holderKey = linkedHolderKey(row, holderKeys)
  return holderKey === null ? [] : holderCounterparts(holderKey, row.accountId, context).accountIds
}

/** Cases (a), (b) and (c) of `TransferProofStep`. */
function filesAlone(
  row: StagedRow,
  transfer: TransferDetection,
  rule: MerchantRule | null,
  context: ResolverContext
): boolean {
  if (rule?.createdBy === 'user') return true
  const sameBank = sameInstitution(context.accounts, row.accountId, transfer.counterpartAccountId!)
  if (row.amountCents > 0 && sameBank) return false
  const importedElsewhere = [...context.importedAccountIds].some((id) => id !== row.accountId)
  if (!importedElsewhere) return true
  const own = context.accounts.find((account) => account.id === row.accountId)
  return own?.kind === 'transaction' && context.importedAccountIds.has(row.accountId)
}

/** The row waits for a person, its proposed transfer kept (`transfer_rule_unproven`). */
export function asked(resolved: ResolvedRow, transfer: TransferDetection): ResolvedRow {
  return {
    ...resolved,
    transfer,
    resolution: 'needs_confirmation',
    needsReview: true,
    reasons: resolved.reasons.includes('transfer_rule_unproven')
      ? resolved.reasons
      : [...resolved.reasons, 'transfer_rule_unproven'],
  }
}

/**
 * Rows of one upload that pair with another account's row of the same
 * upload (`oppositeLeg.externalHash`) file only as two halves of one
 * transfer: each a `transfer_leg` pointing at the other. Any other row
 * pointing at a staged row, or pointed at by one it does not point back
 * to, asks, until nothing changes. `plans` holds each account's rows;
 * the answer has the same shape.
 */
export function unpairedStagedLegs(plans: readonly (readonly ResolvedRow[])[]): ResolvedRow[][] {
  const next = plans.map((rows) => [...rows])
  const byHash = () =>
    new Map(next.flat().map((resolved) => [resolved.row.externalHash, resolved] as const))
  const filing = (resolved: ResolvedRow) => resolved.resolution === 'transfer_leg'
  const stagedHash = (resolved: ResolvedRow) => resolved.transfer?.oppositeLeg?.externalHash ?? null
  let changed = true
  while (changed) {
    changed = false
    const rows = byHash()
    const pointedAt = new Map<string, ResolvedRow[]>()
    for (const resolved of next.flat()) {
      const hash = stagedHash(resolved)
      if (hash !== null) pointedAt.set(hash, [...(pointedAt.get(hash) ?? []), resolved])
    }
    const halves = (resolved: ResolvedRow): boolean => {
      const hash = stagedHash(resolved)
      const other = hash === null ? undefined : rows.get(hash)
      return (
        other !== undefined &&
        filing(other) &&
        stagedHash(other) === resolved.row.externalHash &&
        other.transfer?.counterpartAccountId === resolved.row.accountId &&
        resolved.transfer?.counterpartAccountId === other.row.accountId
      )
    }
    for (const rowsOfPlan of next) {
      rowsOfPlan.forEach((resolved, index) => {
        if (!filing(resolved) || resolved.matchTransactionId !== null) return
        const pairs = stagedHash(resolved) !== null
        const unanswered = (pointedAt.get(resolved.row.externalHash) ?? []).some(
          (other) => stagedHash(resolved) !== other.row.externalHash
        )
        if ((pairs && !halves(resolved)) || unanswered) {
          rowsOfPlan[index] = asked(resolved, resolved.transfer!)
          changed = true
        }
      })
    }
  }
  return next
}

/** The standard chain; the suggester decides which suggestion links run (LLM only when classifying). */
export function defaultResolverSteps(suggester: CategorySuggester): ResolverStep[] {
  return [
    new DuplicateStep(),
    new ZeroAmountStep(),
    new TransferStep(),
    new MatchStep(),
    new SuggestCategoryStep(suggester),
    new TransferProofStep(),
  ]
}

/** Runs the steps over a batch of staged rows (one account, file order). */
export async function resolveRows(
  rows: readonly StagedRow[],
  context: ResolverContext,
  steps: readonly ResolverStep[]
): Promise<ResolvedRow[]> {
  let resolved = rows.map(draftFor)
  for (const step of steps) {
    resolved = await step.run(resolved, context)
  }
  return resolved
}
