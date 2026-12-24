import type Account from '#models/account'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type { TransactionStatus } from '@monkimoney/shared'
import { accountBalance } from '#domain/ledger/balances'
import type { AccountBalance } from '#services/accounts/dto'

/**
 * Balances per account: opening balance + SUM(amount_cents) of the
 * account's ledger rows (transfer legs included). `openingBalanceCents` is
 * the balance at the end of `openingBalanceDate`, so when that date is set
 * only rows dated after it count (earlier ones are already inside it);
 * without a date every row counts. `cleared` counts settled rows only,
 * `available` pending ones too. One grouped query for all the accounts
 * (inside `trx` when one is given).
 */
export default class AccountBalances {
  async forAccounts(
    accounts: Account[],
    trx?: TransactionClientContract
  ): Promise<Map<number, AccountBalance>> {
    if (accounts.length === 0) return new Map()

    const totals: Array<{ account_id: number; status: TransactionStatus; total: number }> = await (
      trx ?? db
    )
      .from('transactions')
      .join('accounts', 'accounts.id', 'transactions.account_id')
      .whereIn(
        'transactions.account_id',
        accounts.map((account) => account.id)
      )
      .where((rows) =>
        rows
          .whereNull('accounts.opening_balance_date')
          .orWhereColumn('transactions.date', '>', 'accounts.opening_balance_date')
      )
      .groupBy('transactions.account_id', 'transactions.status')
      .select('transactions.account_id', 'transactions.status')
      .sum('transactions.amount_cents as total')

    return new Map(
      accounts.map((account) => [
        account.id,
        accountBalance(
          account.openingBalanceCents,
          totals
            .filter((row) => row.account_id === account.id)
            .map((row) => ({ amountCents: Number(row.total), status: row.status }))
        ),
      ])
    )
  }
}
