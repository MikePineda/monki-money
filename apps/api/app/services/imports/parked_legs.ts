import Transaction from '#models/transaction'
import { householdIdOf, type HouseholdRef } from '#models/mixins/household_scoped'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * Transfer legs the importer filed under the wrong account of a bank. When
 * the household had one NAB savings account, the everyday import sent every
 * internal transfer there; the other savings accounts' exports later show
 * where each one really landed. A leg is claimable by `accountId` when:
 *
 * - it is one leg of a transfer, created by an import (`source = import`),
 *   not private, in another active account of the same institution;
 * - no bank row of its own account is linked to it (that bank never showed
 *   it: once S1's export matched a leg, S2 can never claim it);
 * - its other leg is in a third account and does have a bank row there (the
 *   side the bank proved, typically the everyday debit).
 *
 * Claiming it moves the leg to `accountId` on confirm: never a second transfer.
 */
export default class ParkedLegs {
  query(household: HouseholdRef, accountId: number, client?: TransactionClientContract) {
    return Transaction.query({ client })
      .where('transactions.household_id', householdIdOf(household))
      .where('transactions.kind', 'transfer')
      .where('transactions.source', 'import')
      .where('transactions.is_private', false)
      .whereNotNull('transactions.transfer_id')
      .whereNot('transactions.account_id', accountId)
      .whereExists((sameBank) => {
        sameBank
          .from('accounts as parked_in')
          .whereColumn('parked_in.id', 'transactions.account_id')
          .where('parked_in.is_active', true)
          .whereRaw(
            `lower(trim(parked_in.institution)) = (
               SELECT lower(trim(importing.institution)) FROM accounts AS importing
                WHERE importing.id = ? AND trim(coalesce(importing.institution, '')) <> '')`,
            [accountId]
          )
      })
      .whereNotExists((ownBankRow) => {
        ownBankRow
          .from('import_rows')
          .whereColumn('import_rows.transaction_id', 'transactions.id')
          .whereColumn('import_rows.account_id', 'transactions.account_id')
          .whereNot('import_rows.resolution', 'superseded')
      })
      .whereExists((provenSide) => {
        provenSide
          .from('transactions as other_leg')
          .join('import_rows as other_row', (join) =>
            join
              .on('other_row.transaction_id', '=', 'other_leg.id')
              .andOn('other_row.account_id', '=', 'other_leg.account_id')
          )
          .whereColumn('other_leg.transfer_id', 'transactions.transfer_id')
          .whereColumn('other_leg.id', '<>', 'transactions.id')
          .whereNot('other_leg.account_id', accountId)
          .whereNot('other_row.resolution', 'superseded')
      })
  }
}
