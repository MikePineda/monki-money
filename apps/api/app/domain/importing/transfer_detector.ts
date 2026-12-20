import { daysBetween } from '#domain/importing/iso_days'
import { PROVEN_LEG_SLACK_DAYS } from '#domain/importing/matcher'
import { findMatchingRule } from '#domain/importing/rule_matching'
import {
  type BankTransferSignal,
  bankTransferSignal,
  holderCounterparts,
  knownLinkedHolderKeys,
  linkedHolderKey,
  onlyInternalTransferCounterpart,
  sameInstitution,
} from '#domain/importing/linked_accounts'
import type {
  HouseholdAccount,
  LinkedHolderAccount,
  MerchantRule,
  StagedRow,
  TransferDetection,
  TransferLeg,
} from '#domain/importing/types'

/** The other leg of a transfer must land within this many days. */
export const TRANSFER_LEG_WINDOW_DAYS = 2

export type TransferSubject = Pick<
  StagedRow,
  | 'accountId'
  | 'amountCents'
  | 'date'
  | 'details'
  | 'nabCategory'
  | 'nabMerchant'
  | 'merchantKey'
  | 'merchantFullKey'
  | 'transferReference'
>

export interface TransferContext {
  rules: readonly MerchantRule[]
  /** Movements in the household's other accounts. */
  legs: readonly TransferLeg[]
  /** Every account of the household (the importing one included). */
  accounts: readonly HouseholdAccount[]
  /** Accounts each linked holder's transfers were confirmed to. */
  linkedHolders?: readonly LinkedHolderAccount[]
  /**
   * Linked holder keys the household knows (`knownLinkedHolderKeys`); worked
   * out from `rules` and `linkedHolders` when absent.
   */
  holderKeys?: ReadonlySet<string>
}

/**
 * How much says `leg` is the row's other side, strongest first: 0 the same
 * bank reference proves it, 1 within two days, 2 later (the bank may date
 * one side late, so it is only offered).
 */
function legStrength(row: TransferSubject, leg: TransferLeg): 0 | 1 | 2 {
  const own = row.transferReference ?? null
  if (own !== null && (leg.bankRow?.reference ?? null) === own) return 0
  return Math.abs(daysBetween(row.date, leg.date)) <= TRANSFER_LEG_WINDOW_DAYS ? 1 : 2
}

/** A leg only offered because the bank may date one side late: beyond two days, nothing proves it. */
export function isLateLeg(row: TransferSubject, leg: TransferLeg): boolean {
  return legStrength(row, leg) === 2
}

/**
 * Opposite amount, another account, within two days; closest first. A leg
 * whose bank row carries the row's own reference wins over every other
 * one, up to `PROVEN_LEG_SLACK_DAYS` away (the bank may date one side
 * later), and a leg whose bank row carries another reference is never
 * taken (the bank proves it is another transfer). A leg nothing proves is
 * taken that far too, after those inside two days: `TransferProofStep`
 * then asks a person, so a late other side is never filed a second time.
 * Then legs in `preferred` accounts (when any fits) win over the rest.
 */
function findOppositeLeg(
  row: TransferSubject,
  legs: readonly TransferLeg[],
  accountIds: readonly number[] | null,
  preferred: readonly number[] = []
): TransferLeg | null {
  const own = row.transferReference ?? null
  const theirs = (leg: TransferLeg) => leg.bankRow?.reference ?? null
  const distance = (leg: TransferLeg) => Math.abs(daysBetween(row.date, leg.date))
  const fits = legs.filter(
    (leg) =>
      leg.accountId !== row.accountId &&
      (accountIds === null || accountIds.includes(leg.accountId)) &&
      leg.amountCents === -row.amountCents &&
      distance(leg) <= PROVEN_LEG_SLACK_DAYS &&
      (own === null || theirs(leg) === null || theirs(leg) === own)
  )
  const strength = (leg: TransferLeg) => legStrength(row, leg)
  const rank = (leg: TransferLeg) => (preferred.includes(leg.accountId) ? 0 : 1)
  fits.sort((a, b) => strength(a) - strength(b) || rank(a) - rank(b) || distance(a) - distance(b))
  return fits[0] ?? null
}

/** The rule's account, when it names one other than the imported account. */
function transferTarget(rule: MerchantRule | null | undefined, row: TransferSubject) {
  const accountId = rule?.transferAccountId ?? null
  return accountId !== null && accountId !== row.accountId ? accountId : null
}

/**
 * Is the row one leg of a transfer between two accounts of the household?
 *
 * 1. The winning merchant rule decides first: a rule with
 *    `transferAccountId` makes it a transfer to/from that account (system
 *    rule: `Hnry ...` rows come from the Hnry account); a category rule
 *    makes it spending or income. On a row carrying the bank's transfer
 *    signal, a rule nobody typed (learned, or the bank defaults such as
 *    `Linked Acc Trns` -> savings) yields to the opposite leg when that
 *    sits in another account at the same bank and the rule's holds none, or
 *    a weaker one (`legStrength`: the bank reference proves the other, or
 *    only the other is within two days).
 *    When NAB's own memo names a holder the household knows, the holder
 *    decides instead of the bank's generic rules (step 2): its key is the
 *    row's merchant key, the most specific rule level.
 * 2. Otherwise NAB's signals: category `Internal transfers` or the
 *    `Linked Acc Trns` memo. The other account is, in order: the one
 *    holding the opposite amount within two days (in one of the holder's
 *    accounts first); the one account the linked holder's transfers were
 *    confirmed to (`linkedHolders`, plus the account of an older rule on the
 *    holder's key; the memo the person typed varies, the holder does not);
 *    when the holder is known in several accounts, none: the row waits for
 *    a person with them as `candidateAccountIds`; as a `guessed` proposal,
 *    the only other account at the same institution when it is a savings
 *    or transaction account of the same owner (`onlyInternalTransferCounterpart`).
 *    A rule on the holder's key naming a category calls its movements
 *    spending: nothing is proposed. When none decides, the review screen
 *    asks for it.
 *
 * Transfers to or from other people (PayID "hot pot", NAB's `Transfers
 * in/out`) carry neither signal: they are spending/income with the person
 * as payee, even when an equal and opposite amount happens to exist or the
 * person shares a linked holder's name.
 */
export function detectTransfer(
  row: TransferSubject,
  context: TransferContext
): TransferDetection | null {
  const direction = row.amountCents < 0 ? 'out' : 'in'
  const signal = bankTransferSignal(row)
  const byRule = (
    rule: MerchantRule,
    accountId: number,
    oppositeLeg = findOppositeLeg(row, context.legs, [accountId])
  ): TransferDetection => ({
    signal: 'rule',
    direction,
    counterpartAccountId: accountId,
    oppositeLeg,
    ruleId: rule.id,
    guessed: false,
  })
  const byBank = (
    bankSignal: BankTransferSignal,
    details: Partial<TransferDetection> = {}
  ): TransferDetection => ({
    signal: bankSignal,
    direction,
    counterpartAccountId: null,
    oppositeLeg: null,
    ruleId: null,
    guessed: false,
    ...details,
  })

  const holderKeys =
    context.holderKeys ?? knownLinkedHolderKeys(context.rules, context.linkedHolders ?? [])
  const holderKey = signal ? linkedHolderKey(row, holderKeys) : null
  const holder = holderKey === null ? null : holderCounterparts(holderKey, row.accountId, context)
  const holderKnown = holder !== null && (holder.rule !== null || holder.accountIds.length > 0)
  // NAB's own memo names the holder: the holder's key is the row's merchant key.
  const holderDecides = holderKnown && row.merchantFullKey === holderKey

  const rule = holderDecides ? null : (findMatchingRule(context.rules, row)?.rule ?? null)
  const ruleAccountId = transferTarget(rule, row)
  if (rule && ruleAccountId !== null) {
    const ruleLeg = findOppositeLeg(row, context.legs, [ruleAccountId])
    const found =
      signal && rule.createdBy !== 'user' ? findOppositeLeg(row, context.legs, null) : null
    const elsewhere =
      found && (!ruleLeg || legStrength(row, found) < legStrength(row, ruleLeg)) ? found : null
    if (elsewhere && sameInstitution(context.accounts, row.accountId, elsewhere.accountId)) {
      return byBank(signal!, { counterpartAccountId: elsewhere.accountId, oppositeLeg: elsewhere })
    }
    return byRule(rule, ruleAccountId, ruleLeg)
  }
  if (rule && rule.categoryId !== null) return null
  if (!signal) return null

  // A holder rule naming a category calls the holder's movements spending or
  // income: on NAB's own memo that is the rule's answer, else a person decides.
  const holderSpends = holder?.rule?.categoryId !== null && holder?.rule?.categoryId !== undefined
  if (holderSpends && holderDecides) return null

  const candidates = holder?.accountIds ?? []
  const oppositeLeg = findOppositeLeg(row, context.legs, null, candidates)
  if (oppositeLeg) {
    return byBank(signal, { counterpartAccountId: oppositeLeg.accountId, oppositeLeg })
  }
  if (holderSpends) return byBank(signal)

  if (candidates.length === 1) {
    const [accountId] = candidates
    const legacy = holder?.rule ?? null
    return legacy && transferTarget(legacy, row) === accountId
      ? byRule(legacy, accountId, null)
      : byBank(signal, { counterpartAccountId: accountId })
  }
  if (candidates.length > 1) return byBank(signal, { candidateAccountIds: candidates })

  const only = onlyInternalTransferCounterpart(row.accountId, context.accounts)
  return byBank(signal, { counterpartAccountId: only?.id ?? null, guessed: only !== null })
}
