import type User from '#models/user'
import { inject } from '@adonisjs/core'
import type Household from '#models/household'
import type { TransactionFilters } from '#services/ledger/dto'
import TransactionService from '#services/ledger/transaction_service'
import { ledgerViewer, privacyViewer } from '#services/ledger/privacy_viewer'

/**
 * One page of `GET /transactions` for a reader, ready for
 * TransactionTransformer: the matching rows (filters never match what is
 * hidden from the reader) and the reader as the masking needs it, with
 * the private payslip memos on the page's transfers. The API list and the
 * MCP `search_transactions` tool both read the ledger through here.
 */
@inject()
export default class TransactionPages {
  constructor(protected transactions: TransactionService) {}

  async page(household: Household, user: User, filters: TransactionFilters) {
    const page = await this.transactions.list(
      household,
      await privacyViewer(household, user),
      filters
    )
    const rows = page.all()
    const viewer = await ledgerViewer(
      household,
      user,
      rows.map((row) => row.transferId)
    )
    return { page, rows, viewer }
  }
}
