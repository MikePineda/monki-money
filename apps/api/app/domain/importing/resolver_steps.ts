import { assignMatches } from '#domain/importing/match_assignment'
import { matchRow } from '#domain/importing/matcher'
import {
  type CategorySuggester,
  suggestionInputFor,
} from '#domain/importing/suggesters/category_suggester'
import { detectTransfer } from '#domain/importing/transfer_detector'
import { knownLinkedHolderKeys, sameInstitution } from '#domain/importing/linked_accounts'
import type {
  MatchResult,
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
 * possible one) is flagged for review and never auto-confirmed. On an
 * account that is not an everyday one, or that is imported for the first
 * time, a rule nobody typed that names another account of the same bank,
 * with no movement there to prove it, only proposes that account
 * (`transfer_rule_unproven`): it was learned on the other side's memo, and
 * a phantom leg would land in the wrong account.
 * Each opposite leg is claimed by one row only.
 */
export class TransferStep implements ResolverStep {
  run(rows: readonly ResolvedRow[], context: ResolverContext): ResolvedRow[] {
    const claimed = new Set<TransferLeg>()
    const linkedHolders = context.linkedHolders ?? []
    const holderKeys = knownLinkedHolderKeys(
      context.rules,
      linkedHolders,
      rows.map((resolved) => resolved.row)
    )
    return rows.map((resolved) => {
      if (resolved.settled) return resolved
      const legs = context.transferLegs.filter((leg) => !claimed.has(leg))
      const transfer = detectTransfer(resolved.row, {
        rules: context.rules,
        legs,
        accounts: context.accounts,
        linkedHolders,
        holderKeys,
      })
      if (!transfer) return resolved
      if (transfer.oppositeLeg) claimed.add(transfer.oppositeLeg)

      if (unprovenRuleOffEveryday(resolved.row, transfer, context)) {
        return {
          ...resolved,
          transfer,
          resolution: 'needs_confirmation',
          needsReview: true,
          reasons: [...resolved.reasons, 'transfer_rule_unproven'],
        }
      }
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
 * A rule nobody typed proposed the other account of a row, that account is
 * at the same bank, and no movement there proves the transfer, while the
 * row's own account is not where such rules are learned:
 *
 * - any account that is not an everyday one (savings, wallet...): a
 *   learned or bank default rule was written for the everyday side's memo;
 * - an everyday account's first import (no opening balance yet): a learned
 *   rule was learned on another account's memo, and a "new account" may
 *   really be a savings one. The bank's default rules are written for the
 *   everyday memo, so they still file it.
 *
 * An everyday account already imported files as before.
 */
function unprovenRuleOffEveryday(
  row: StagedRow,
  transfer: TransferDetection,
  context: ResolverContext
): boolean {
  if (transfer.signal !== 'rule' || transfer.oppositeLeg !== null) return false
  if (transfer.counterpartAccountId === null) return false
  const rule = context.rules.find((candidate) => candidate.id === transfer.ruleId)
  if (!rule || rule.createdBy === 'user') return false
  const own = context.accounts.find((account) => account.id === row.accountId)
  if (!own) return false
  const unproven =
    own.kind !== 'transaction' || (own.openingBalanceDate === null && rule.origin === 'learned')
  return unproven && sameInstitution(context.accounts, row.accountId, transfer.counterpartAccountId)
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
      // A rule's unproven account no longer matters once the match is settled.
      const settledRule = auto && resolved.reasons.includes('transfer_rule_unproven')
      const kept = settledRule
        ? resolved.reasons.filter((reason) => reason !== 'transfer_rule_unproven')
        : resolved.reasons
      const reasons = auto ? kept : [...kept, 'possible_match' as const]
      next[rowIndex] = {
        ...resolved,
        ...(settledRule ? { needsReview: resolved.row.isFutureDated } : {}),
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

/** The standard chain; the suggester decides which suggestion links run (LLM only when classifying). */
export function defaultResolverSteps(suggester: CategorySuggester): ResolverStep[] {
  return [
    new DuplicateStep(),
    new ZeroAmountStep(),
    new TransferStep(),
    new MatchStep(),
    new SuggestCategoryStep(suggester),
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
