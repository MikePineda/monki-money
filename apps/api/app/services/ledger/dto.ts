import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type {
  EntryKind,
  TransactionKind,
  TransactionSource,
  TransactionStatus,
} from '@monkimoney/shared'

/**
 * Inputs of the ledger services. Amounts arrive positive (`amountCents > 0`)
 * and the service applies the sign from `kind`: expenses are stored
 * negative, income positive. Dates are 'YYYY-MM-DD'.
 */

export interface SplitLineInput {
  categoryId: number
  /** Same direction as the parent when positive; negative goes the other way. */
  amountCents: number
  memo?: string | null
}

export interface CreateTransactionInput {
  /** Idempotency key of the client (uuid): a retry returns the first row. */
  clientId?: string
  accountId: number
  kind: EntryKind
  date: string
  amountCents: number
  /** Omit or null to leave it uncategorized. Not allowed with `splits`. */
  categoryId?: number | null
  splits?: SplitLineInput[]
  payee?: string | null
  description?: string | null
  /** null = joint. Omitted = account owner -> card suffix -> creator. */
  paidByUserId?: number | null
  status?: TransactionStatus
  isPrivate?: boolean
  tags?: string[]
  /** Default 'manual'. Over HTTP only 'manual' or 'receipt' (a scanned draft). */
  source?: TransactionSource
  /*
   * Internal fields (imports, bots). The HTTP validators never accept them.
   */
  bankDate?: string | null
  rawDescription?: string | null
  cardSuffix?: string | null
  needsReview?: boolean
}

/** `POST /transactions/quick`: account, kind and date get defaults. */
export type QuickTransactionInput = Omit<CreateTransactionInput, 'accountId' | 'kind' | 'date'> & {
  accountId?: number
  kind?: EntryKind
  date?: string
}

export interface UpdateTransactionInput {
  accountId?: number
  kind?: EntryKind
  date?: string
  amountCents?: number
  categoryId?: number | null
  /**
   * Replaces the split lines (at least two, adding up to the amount); a
   * scanned receipt applied to the row. Never with a `categoryId`.
   */
  splits?: SplitLineInput[]
  payee?: string | null
  description?: string | null
  paidByUserId?: number | null
  status?: TransactionStatus
  isPrivate?: boolean
  tags?: string[]
  needsReview?: boolean
  /**
   * With a new `categoryId` on an imported transaction: remember it for
   * this merchant (a learned merchant rule). Default false.
   */
  applyToFuture?: boolean
}

export interface UpdateSplitsInput {
  /** Empty = no longer split; then `categoryId` (optional) categorizes the whole. */
  splits: SplitLineInput[]
  categoryId?: number | null
}

export interface BulkCategorizeInput {
  ids: number[]
  /** null = back to uncategorized. */
  categoryId: number | null
}

export interface BulkTagsInput {
  ids: number[]
  add?: string[]
  remove?: string[]
}

export type TransactionSort = 'date' | '-date' | 'amount' | '-amount'

export interface TransactionFilters {
  /** 'YYYY-MM'; takes precedence over from/to. */
  month?: string
  from?: string
  to?: string
  accountId?: number[]
  categoryId?: number[]
  /** Only rows with nothing to report under (no category, not split, not a transfer). */
  uncategorized?: boolean
  paidByUserId?: number
  /** Only joint rows (no payer). */
  paidBy?: 'joint'
  kind?: TransactionKind
  status?: TransactionStatus
  source?: TransactionSource
  needsReview?: boolean
  /** Text search over payee, notes and the bank description. */
  q?: string
  /** Only rows carrying this exact tag (every date unless a month or range is given). */
  tag?: string
  page?: number
  perPage?: number
  sort?: TransactionSort
}

/** What a row must match, without the page, its size or the order (`GET /transactions/ids`). */
export type TransactionMatch = Omit<TransactionFilters, 'page' | 'perPage' | 'sort'>

/** `GET /transactions/ids`: the first selectable matches and how many there are. */
export interface SelectableIds {
  ids: number[]
  total: number
}

export interface CreateTransferInput {
  clientId?: string
  fromAccountId: number
  toAccountId: number
  date: string
  /** Positive; the outgoing leg gets the negative amount. */
  amountCents: number
  memo?: string | null
  /** Written on both legs; a leg landing in a savings account counts as set aside. */
  tags?: string[]
}

export type UpdateTransferInput = Partial<Omit<CreateTransferInput, 'clientId'>>

/**
 * What a caller of a bulk edit may ask for on top of the endpoint's
 * behaviour (the MCP write tools use it; the controllers pass nothing):
 * a selected row the reader may not see answers like a missing id, a row
 * the edit would leave exactly as it is stays untouched, and the hooks run
 * inside the edit's own DB transaction, so whatever they write commits or
 * rolls back with it.
 */
export interface BulkEditOptions {
  /** A partner's private row answers 422 `ids` `database.exists`, like a missing id. */
  hiddenAsMissing?: boolean
  /** Leave a row out (`unchanged`) when the edit would change nothing on it. */
  skipUnchanged?: boolean
  /** Once the rows are locked (a selected transfer leg brings its other leg), before any change. */
  locked?: (trx: TransactionClientContract, ids: number[]) => Promise<void>
  /** After the change: the rows it wrote. */
  written?: (trx: TransactionClientContract, ids: number[]) => Promise<void>
}

/** Why a bulk edit left a selected row as it was. */
export type BulkSkipReason = 'transfer' | 'split' | 'private' | 'unchanged' | 'tooManyTags'

/** What a bulk edit did with each selected row (`null`: it changed it). */
export interface BulkEditResult {
  updated: number
  skipped: number
  outcomes: Array<{ id: number; skipped: BulkSkipReason | null }>
}
