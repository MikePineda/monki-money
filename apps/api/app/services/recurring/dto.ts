import type { RecurringCadence, RecurringStatus } from '@monkimoney/shared'
import type RecurringItem from '#models/recurring_item'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/** Inputs of RecurringService. Amounts are positive integer cents, dates 'YYYY-MM-DD'. */

/** `POST /recurring`: a recurring payment typed by a person. */
export interface CreateRecurringInput {
  payee: string
  /**
   * The merchant key of a suggestion (`GET /recurring/merchants`), so the
   * item matches the bank's rows; omitted = the payee's own key.
   */
  merchantKey?: string
  cadence: RecurringCadence
  amountCents: number
  nextExpectedDate: string
  /** Default 15. */
  amountTolerancePct?: number
  categoryId?: number | null
  accountId?: number | null
  /** null or omitted = joint. */
  paidByUserId?: number | null
}

/**
 * `PATCH /recurring/:id`: only the given fields change; each one becomes a
 * person's edit that detection keeps. `status` pauses, resumes or dismisses.
 * `merchantKey` links an item typed by hand to the bank merchant a person
 * picked from the suggestions (a detected item's key never changes).
 */
export interface UpdateRecurringInput extends Partial<CreateRecurringInput> {
  status?: RecurringStatus
}

/** A merchant the household paid lately, offered when adding an item by hand. */
export interface MerchantSuggestion {
  merchantKey: string
  /** The latest payee name of its payments. */
  payee: string
  /** The latest amount paid, positive cents. */
  amountCents: number
  lastPaidDate: string
  /** Payments in the period. */
  count: number
}

/** `POST /recurring/detect`: how many items the run created and changed. */
export interface DetectionResult {
  created: number
  updated: number
}

/**
 * Optional hooks of a recurring write for a caller that records it (the
 * MCP write tools' trace), run inside the write's DB transaction under the
 * household's recurring lock. The web never passes them.
 */
export interface RecurringWriteOptions {
  /** After the item is stored: the item as it is now. */
  written?: (trx: TransactionClientContract, item: RecurringItem) => Promise<void>
}

/** Hooks of a detection run (the web and the import never pass them). */
export interface DetectionOptions {
  /** Under the lock, before any change: the household's items as they are. */
  locked?: (trx: TransactionClientContract, items: RecurringItem[]) => Promise<void>
  /** After the changes: the items the run created and the ones it changed. */
  written?: (
    trx: TransactionClientContract,
    items: { created: RecurringItem[]; updated: RecurringItem[] }
  ) => Promise<void>
}
