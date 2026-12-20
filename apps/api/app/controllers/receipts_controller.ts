import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import { receiptMatchesValidator, scanReceiptValidator } from '#validators/receipts'
import ReceiptScanner from '#services/receipts/receipt_scanner'
import ReceiptMatches from '#services/receipts/receipt_matches'
import { ledgerViewer, privacyViewer } from '#services/ledger/privacy_viewer'
import TransactionTransformer from '#transformers/transaction_transformer'

/** Receipt scanning (any member of the household). */
@inject()
export default class ReceiptsController {
  constructor(
    protected scanner: ReceiptScanner,
    protected matches: ReceiptMatches
  ) {}

  /**
   * POST /receipts/scan (`{ key }` from `POST /uploads/presign`): the
   * transaction draft read from the photo; the photo is deleted afterwards.
   */
  async scan(ctx: HttpContext) {
    const payload = await ctx.request.validateUsing(scanReceiptValidator)

    const receipt = await this.scanner.scan(ctx.household, ctx.auth.getUserOrFail(), payload)

    return { data: receipt }
  }

  /**
   * GET /receipts/matches?totalCents=&date=&currencyCode=: the expenses already in the
   * ledger this receipt probably belongs to (exact total first, then up to 3% above;
   * at most 5), and `meta.bankThrough`, the latest bank date the reader may see
   * (null before any import), so the review can say why nothing was found.
   */
  async matching(ctx: HttpContext) {
    const payload = await ctx.request.validateUsing(receiptMatchesValidator)
    const user = ctx.auth.getUserOrFail()
    const reader = await privacyViewer(ctx.household, user)

    const [rows, bankThrough] = await Promise.all([
      this.matches.find(ctx.household, reader, payload),
      this.matches.bankThrough(ctx.household, reader),
    ])
    const viewer = await ledgerViewer(ctx.household, user, [])
    const data = await ctx.serialize.withoutWrapping(
      TransactionTransformer.transform(rows, viewer),
      ctx.containerResolver
    )

    return { data, meta: { bankThrough } }
  }
}
