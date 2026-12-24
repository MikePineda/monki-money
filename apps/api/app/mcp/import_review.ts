import type { ImportDecision, ImportResolution, ImportSplitLine } from '@monkimoney/shared'
import type ImportRowTransformer from '#transformers/import_row_transformer'

/**
 * The web review screen's rules (apps/web/src/app/domain/import-row.ts:
 * `toneOf`, `isBlocking`, `acceptChange`, `restoreChange`,
 * `allowedActions`, and the triage sheet's choices), over the same row the
 * web reads (`ImportRowTransformer`, so a partner's private row arrives
 * already masked). The assistant is offered exactly what a person is
 * offered on the screen for that row, as ready `PATCH /imports/:id/rows`
 * changes. Pure.
 */

/** One row as `GET /imports/:id` answers it. */
export type ReviewedRow = ReturnType<ImportRowTransformer['toObject']>

/** The web's visual state of a row. */
export type ReviewTone = 'auto' | 'doubtful' | 'new' | 'duplicate' | 'transfer' | 'ignored'

/** A row change (`decideRowsValidator`'s fields, without `rowId`). */
export interface OptionChange {
  reset?: boolean
  resolution?: ImportDecision
  categoryId?: number | null
  transferAccountId?: number | null
  matchTransactionId?: number | null
  paidByUserId?: number | null
  splits?: ImportSplitLine[]
  learnRule?: boolean
}

/** A field the person picks before the option's change can be sent. */
export type OptionFill = 'categoryId' | 'splits' | 'transferAccountId' | 'paidByUserId'

export type OptionAction =
  | 'accept'
  | 'link'
  | 'link_other'
  | 'pick_transfer_account'
  | 'category'
  | 'split'
  | 'transfer'
  | 'not_transfer'
  | 'payer'
  | 'create'
  | 'learn_rule'
  | 'ignore'
  | 'restore'

export interface RowOption {
  action: OptionAction
  /** The change to send for this row (plus `fill`, when it names one). */
  change: OptionChange
  fill: OptionFill | null
  /** The ledger row a `link` / `link_other` option links. */
  transactionId: number | null
  /** The account a `pick_transfer_account` option (or an `accept` of a transfer) names. */
  accountId: number | null
  /** The category an `accept` option takes. */
  categoryId: number | null
}

export interface RowReview {
  tone: ReviewTone
  /** Confirm refuses the batch while this row waits for a decision. */
  blocking: boolean
  decided: boolean
  categoryId: number | null
  splitCount: number
  transferAccountId: number | null
  matchTransactionId: number | null
  paidByUserId: number | null
  payee: string | null
  learnRule: boolean
}

const GUESSED_TRANSFER = 'transfer_destination_guessed'

type DecisionKey = keyof NonNullable<ReviewedRow['decision']>

function has(row: ReviewedRow, key: DecisionKey): boolean {
  return row.decision !== null && Object.hasOwn(row.decision, key)
}

/** A decision value when the person set it (even to null), else the proposal. */
function pick<Value>(row: ReviewedRow, key: DecisionKey, proposal: Value): Value {
  return has(row, key) ? (row.decision![key] as Value) : proposal
}

export function isOpen(row: ReviewedRow): boolean {
  return (
    row.confirmedAt === null && row.resolution !== 'superseded' && row.resolution !== 'duplicate'
  )
}

function splitsOf(row: ReviewedRow): ImportSplitLine[] {
  return row.decision?.splits ?? []
}

function effectiveCategory(row: ReviewedRow): number | null {
  return pick(row, 'categoryId', row.suggestion?.categoryId ?? null)
}

function categoryDecided(row: ReviewedRow): boolean {
  return has(row, 'categoryId') || splitsOf(row).length > 0
}

function effectiveTransferAccount(row: ReviewedRow): number | null {
  return pick(row, 'transferAccountId', row.transfer?.accountId ?? null)
}

function effectiveMatch(row: ReviewedRow): number | null {
  return pick(row, 'matchTransactionId', row.match?.transactionId ?? null)
}

export function isGuessedTransfer(row: ReviewedRow): boolean {
  return (
    row.resolution === 'transfer_leg' &&
    isOpen(row) &&
    row.decidedAt === null &&
    row.reasons.includes(GUESSED_TRANSFER) &&
    effectiveTransferAccount(row) !== null
  )
}

export function toneOf(row: ReviewedRow): ReviewTone {
  switch (row.resolution as ImportResolution) {
    case 'duplicate':
      return 'duplicate'
    case 'ignored':
    case 'superseded':
      return 'ignored'
    case 'transfer_leg':
      return isGuessedTransfer(row) ? 'doubtful' : 'transfer'
    case 'auto_matched':
      return 'auto'
  }
  if (row.confirmedAt !== null) return 'auto'
  if (row.resolution === 'needs_confirmation') return 'doubtful'
  if (splitsOf(row).length > 0) return 'auto'
  if (effectiveCategory(row) === null) return 'new'
  if (categoryDecided(row)) return 'auto'
  return row.suggestion?.needsReview ? 'doubtful' : 'auto'
}

function isBlocking(row: ReviewedRow): boolean {
  if (!isOpen(row)) return false
  switch (row.resolution) {
    case 'needs_confirmation':
      return true
    case 'transfer_leg':
      return effectiveTransferAccount(row) === null
    case 'auto_matched':
      return effectiveMatch(row) === null && row.decidedAt !== null
    default:
      return false
  }
}

export function reviewOf(row: ReviewedRow): RowReview {
  return {
    tone: toneOf(row),
    blocking: isBlocking(row),
    decided: row.decidedAt !== null,
    categoryId: effectiveCategory(row),
    splitCount: splitsOf(row).length,
    transferAccountId: effectiveTransferAccount(row),
    matchTransactionId: effectiveMatch(row),
    paidByUserId: pick(row, 'paidByUserId', row.suggestedPaidByUserId),
    payee: row.isMasked ? null : pick(row, 'payee', row.suggestion?.payee ?? null),
    learnRule: row.decision?.learnRule !== false,
  }
}

/**
 * A row the assistant asks the person about: open and still doubtful (a
 * suggestion to check, a guessed transfer), new without a category, or
 * blocking confirm. The web lists the same rows under "To review" / "New".
 */
export function needsAnswer(row: ReviewedRow): boolean {
  if (!isOpen(row)) return false
  const { tone, blocking } = reviewOf(row)
  return blocking || tone === 'doubtful' || tone === 'new'
}

/** The change "Accept" makes (web `acceptChange`), or null. */
export function acceptChange(row: ReviewedRow): OptionChange | null {
  if (row.isMasked || !isOpen(row)) return null
  if (row.resolution === 'needs_confirmation') {
    if (row.match) {
      return { resolution: 'auto_matched', matchTransactionId: row.match.transactionId }
    }
    const categoryId = row.suggestion?.categoryId ?? null
    return categoryId === null ? null : { resolution: 'new', categoryId }
  }
  if (row.resolution === 'new' && toneOf(row) === 'doubtful') {
    const categoryId = row.suggestion?.categoryId ?? null
    return categoryId === null ? null : { categoryId }
  }
  if (isGuessedTransfer(row)) {
    return { resolution: 'transfer_leg', transferAccountId: effectiveTransferAccount(row) }
  }
  return null
}

/** The change "Restore" makes (web `restoreChange`). */
export function restoreChange(row: ReviewedRow): OptionChange {
  if (row.proposedResolution !== null && row.proposedResolution !== 'ignored') {
    return { reset: true }
  }
  const matchTransactionId = effectiveMatch(row)
  if (matchTransactionId !== null) return { resolution: 'auto_matched', matchTransactionId }
  const transferAccountId = effectiveTransferAccount(row)
  if (transferAccountId !== null) return { resolution: 'transfer_leg', transferAccountId }
  return { resolution: 'new' }
}

type Action = 'accept' | 'category' | 'split' | 'transfer' | 'link' | 'create' | 'payer'
type SheetAction = Action | 'ignore' | 'restore'

/** What the triage sheet offers (web `allowedActions`); nothing for masked or closed rows. */
function allowedActions(row: ReviewedRow): Set<SheetAction> {
  const actions = new Set<SheetAction>()
  if (row.isMasked || !isOpen(row)) return actions
  if (row.resolution === 'ignored') {
    if (row.amountCents !== 0) actions.add('restore')
    return actions
  }
  if (row.amountCents !== 0) {
    if (acceptChange(row)) actions.add('accept')
    if (row.resolution !== 'auto_matched') {
      actions.add('category')
      actions.add('split')
      actions.add('payer')
    }
    actions.add('transfer')
    if (row.match && row.resolution !== 'auto_matched') actions.add('link')
    if (row.resolution !== 'new') actions.add('create')
  }
  actions.add('ignore')
  return actions
}

function option(
  action: OptionAction,
  change: OptionChange,
  extra: Partial<Pick<RowOption, 'fill' | 'transactionId' | 'accountId' | 'categoryId'>> = {}
): RowOption {
  return {
    action,
    change,
    fill: extra.fill ?? null,
    transactionId: extra.transactionId ?? null,
    accountId: extra.accountId ?? null,
    categoryId: extra.categoryId ?? null,
  }
}

export interface OptionContext {
  /** The batch's own account (never a transfer's other side). */
  batchAccountId: number
  /** The household's active accounts (the web's `activeAccounts`). */
  activeAccountIds: ReadonlySet<number>
  /** The batch is still staged (a closed one offers nothing). */
  staged: boolean
}

/**
 * Every choice the triage sheet shows for `row`, in its order: accept,
 * link (and the other candidates), category, split, the candidate
 * accounts of a transfer, transfer (pick an account) or "not a
 * transfer", payer, create, learning, ignore, restore.
 */
export function optionsFor(row: ReviewedRow, context: OptionContext): RowOption[] {
  if (!context.staged) return []
  const actions = allowedActions(row)
  const review = reviewOf(row)
  const options: RowOption[] = []

  const accept = actions.has('accept') ? acceptChange(row) : null
  if (accept) {
    options.push(
      option('accept', accept, {
        transactionId: accept.matchTransactionId ?? null,
        accountId: accept.transferAccountId ?? null,
        categoryId: accept.categoryId ?? null,
      })
    )
  }
  if (actions.has('link') && row.match) {
    options.push(
      option(
        'link',
        { resolution: 'auto_matched', matchTransactionId: row.match.transactionId },
        { transactionId: row.match.transactionId }
      )
    )
    for (const alternative of row.match.alternatives) {
      options.push(
        option(
          'link_other',
          { resolution: 'auto_matched', matchTransactionId: alternative.transactionId },
          { transactionId: alternative.transactionId }
        )
      )
    }
  }
  if (actions.has('category')) {
    const change: OptionChange = row.resolution === 'new' ? {} : { resolution: 'new' }
    if (review.splitCount > 0) change.splits = []
    options.push(option('category', change, { fill: 'categoryId' }))
  }
  if (actions.has('split')) {
    const change: OptionChange = { categoryId: null }
    if (row.resolution !== 'new') change.resolution = 'new'
    options.push(option('split', change, { fill: 'splits' }))
  }
  if (actions.has('transfer')) {
    const picked = row.resolution === 'transfer_leg' ? review.transferAccountId : null
    for (const accountId of row.transfer?.candidateAccountIds ?? []) {
      if (accountId === context.batchAccountId || !context.activeAccountIds.has(accountId)) continue
      if (accountId === picked) continue
      options.push(
        option(
          'pick_transfer_account',
          { resolution: 'transfer_leg', transferAccountId: accountId },
          { accountId }
        )
      )
    }
    options.push(option('transfer', { resolution: 'transfer_leg' }, { fill: 'transferAccountId' }))
    if (row.resolution === 'transfer_leg') {
      options.push(option('not_transfer', { resolution: 'new' }))
    }
  }
  if (actions.has('payer')) options.push(option('payer', {}, { fill: 'paidByUserId' }))
  if (actions.has('create')) options.push(option('create', { resolution: 'new' }))
  if (
    actions.has('category') &&
    row.resolution !== 'ignored' &&
    row.resolution !== 'auto_matched'
  ) {
    options.push(option('learn_rule', { learnRule: !review.learnRule }))
  }
  if (actions.has('ignore')) options.push(option('ignore', { resolution: 'ignored' }))
  if (actions.has('restore')) options.push(option('restore', restoreChange(row)))
  return options
}
