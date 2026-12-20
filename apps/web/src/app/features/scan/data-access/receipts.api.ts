import { Injectable, inject } from '@angular/core'
import { API } from '../../../core/api/api'
import type { Transaction } from '../../../core/api/api-types'
import { UploadService, type UploadResponse } from '../../../core/api/upload.service'
import type { OptimizedImageType } from '../../../domain/image-optimizer'
import type { ReceiptDraft, ReceiptSplit } from '../../../domain/receipt-draft'
import type { OntoPatch } from '../../../domain/receipt-onto'

/** `POST /uploads/presign`: where and how to PUT the photo, until `expiresAt`. */
export interface PresignedUpload {
  key: string
  url: string
  /** Signed headers: send them verbatim with the PUT. */
  headers: Record<string, string>
  expiresAt: string
}

/** `POST /transactions` for a reviewed receipt (`source: 'receipt'`). */
export interface ReceiptTransactionInput {
  clientId: string
  kind: 'expense' | 'income'
  accountId: number
  date: string
  amountCents: number
  /** One category, or `splits` (never both). */
  categoryId?: number | null
  splits?: ReceiptSplit[]
  payee: string | null
  description: string | null
  paidByUserId: number | null
  isPrivate: boolean
  tags: string[]
  source: 'receipt'
}

/** `GET /receipts/matches`: the rows offered, and how far the bank data reaches. */
export interface ReceiptMatches {
  rows: Transaction[]
  /** The latest bank date the reader may see (YYYY-MM-DD), null before any import. */
  bankThrough: string | null
  /** A row the reader may see matches but has its breakdown already. */
  alreadySplit: boolean
}

export interface PutOptions {
  onProgress?: (fraction: number | null) => void
  signal?: AbortSignal
}

/**
 * Data access for the receipt scanner (docs/CONTRACTS.md, "Receipts and
 * uploads"): presign a direct upload, PUT the photo to the bucket through
 * the XHR upload service (real progress, no session cookies), scan the
 * uploaded key, and save the reviewed transaction (or apply it to one
 * already in the ledger, found by `receipts.matches`). Thin: every API call is
 * one typed Tuyau call.
 */
@Injectable({ providedIn: 'root' })
export class ReceiptsApi {
  private readonly api = inject(API)
  private readonly uploads = inject(UploadService)

  async presign(contentType: OptimizedImageType, byteSize: number): Promise<PresignedUpload> {
    const { data } = await (
      await this.api()
    ).request('uploads.presign', { body: { kind: 'receipt', contentType, byteSize } })
    return data
  }

  /** PUTs the photo; every HTTP answer resolves (network failures and aborts reject). */
  put(upload: PresignedUpload, blob: Blob, options: PutOptions = {}): Promise<UploadResponse> {
    return this.uploads.putToUrl(upload.url, blob, upload.headers, options)
  }

  /** Reads the uploaded photo into a draft; the API deletes the photo whatever happens. */
  async scan(key: string, signal?: AbortSignal): Promise<ReceiptDraft> {
    const { data } = await (await this.api()).request('receipts.scan', { body: { key }, signal })
    return data
  }

  async save(body: ReceiptTransactionInput): Promise<Transaction> {
    const { data } = await (await this.api()).request('transactions.store', { body })
    return data
  }

  /** The transaction a receipt is about to be applied to (`/scan?transaction=<id>`). */
  async transaction(id: number): Promise<Transaction> {
    const { data } = await (await this.api()).request('transactions.show', { params: { id } })
    return data
  }

  /**
   * Expenses already in the ledger this receipt probably belongs to (the
   * exact total first, then up to 3% above it), in its currency when it was
   * read (null = any), how far the bank data reaches and whether a match is
   * split already. An older API (during a deploy or after a rollback) may
   * answer without some or all of `meta`: the rows still count.
   */
  async matches(
    totalCents: number,
    date: string,
    currencyCode: string | null,
    signal?: AbortSignal
  ): Promise<ReceiptMatches> {
    const query = currencyCode ? { totalCents, date, currencyCode } : { totalCents, date }
    const answer = await (await this.api()).request('receipts.matches', { query, signal })
    const meta: Partial<typeof answer.meta> | undefined = answer.meta
    return {
      rows: answer.data,
      bankThrough: meta?.bankThrough ?? null,
      alreadySplit: meta?.alreadySplit ?? false,
    }
  }

  /** Applies the receipt's breakdown to an existing transaction (one `PATCH`). */
  async apply(id: number, body: OntoPatch): Promise<Transaction> {
    const { data } = await (
      await this.api()
    ).request('transactions.update', { params: { id }, body })
    return data
  }
}
