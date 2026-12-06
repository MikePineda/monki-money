import type { ReceiptExtraction } from '#llm/types'

/** `POST /receipts/scan`: the key `POST /uploads/presign` handed out. */
export interface ScanReceiptInput {
  key: string
}

/**
 * The draft of a transaction read from the photo (nothing is stored):
 * amounts in integer cents, `date` as YYYY-MM-DD, null when unreadable.
 * `categoryId` is the household's category for `categorySlug`.
 */
export interface ScannedReceipt extends ReceiptExtraction {
  categoryId: number | null
  key: string
}

/** `GET /receipts/matches`: the scanned receipt's total (positive cents) and date. */
export interface ReceiptMatchesInput {
  totalCents: number
  date: string
  /** The receipt's ISO 4217 currency: only rows in it are offered. Absent = any. */
  currencyCode?: string
}
