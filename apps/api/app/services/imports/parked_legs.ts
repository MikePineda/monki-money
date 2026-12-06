import db from '@adonisjs/lucid/services/db'
import Transaction from '#models/transaction'
import type ImportRow from '#models/import_row'
import { decodeHtmlEntities } from '#importers/html_entities'
import { internalTransferReference } from '#importers/nab/transfer_reference'
import { canonicalInstitutionSql } from '#domain/importing/institutions'
import { householdIdOf, type HouseholdRef } from '#models/mixins/household_scoped'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * The side of a transfer a bank proved: the other leg of a transfer leg,
 * with the bank row of its own account that it was confirmed from.
 */
export interface ProvenSide {
  /** The transfer leg whose other side this is. */
  legId: number
  accountId: number
  date: string
  /** The bank's text on that row (entities decoded): plain text, never HTML. */
  details: string
  /** The bank reference the row carries (`ONLINE <ref> ...`), null when none. */
  reference: string | null
  isPrivate: boolean
  paidByUserId: number | null
  createdByUserId: number | null
}

/**
 * Transfer legs the importer filed under the wrong account of a bank. When
 * the household had one NAB savings account, the everyday import sent every
 * internal transfer there; the other savings accounts' exports later show
 * where each one really landed. A leg is claimable by `accountId` when:
 *
 * - it is one leg of a transfer, created by an import (`source = import`),
 *   not private, in another active account of the same institution (any
 *   spelling the importer knows: `NAB`, `National Australia Bank`);
 * - no bank row of its own account is linked to it (that bank never showed
 *   it: once S1's export matched a leg, S2 can never claim it);
 * - its other leg is in a third account and does have a bank row there (the
 *   side the bank proved, typically the everyday debit);
 * - it is not a payslip's (its transfer is the payslip's wallet -> bank
 *   payment, whose account the payslip names).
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
      .whereNull('transactions.payslip_id')
      .whereNotExists((payslip) => {
        payslip
          .from('payslips')
          .whereColumn('payslips.transfer_id', 'transactions.transfer_id')
          .where('payslips.household_id', householdIdOf(household))
      })
      .whereExists((sameBank) => {
        const parkedIn = canonicalInstitutionSql('parked_in.institution')
        const importing = canonicalInstitutionSql('importing.institution')
        sameBank
          .from('accounts as parked_in')
          .whereColumn('parked_in.id', 'transactions.account_id')
          .where('parked_in.household_id', householdIdOf(household))
          .where('parked_in.is_active', true)
          .whereRaw(
            `${parkedIn.sql} = (
               SELECT ${importing.sql} FROM accounts AS importing
                WHERE importing.id = ? AND importing.household_id = ?
                  AND trim(coalesce(importing.institution, '')) <> '')`,
            [...parkedIn.bindings, ...importing.bindings, accountId, householdIdOf(household)]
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

  /**
   * The proven side of each transfer leg in `legIds` (household-scoped): the
   * other leg's bank row in its own account, still standing (not
   * superseded). Legs without one are absent from the map.
   */
  async provenSides(
    household: HouseholdRef,
    legIds: readonly number[],
    client?: TransactionClientContract
  ): Promise<Map<number, ProvenSide>> {
    const sides = new Map<number, ProvenSide>()
    if (legIds.length === 0) return sides
    const householdId = householdIdOf(household)
    const rows: Array<{
      leg_id: number
      account_id: number
      date: string
      description_raw: string
      is_private: boolean
      paid_by_user_id: number | null
      created_by_user_id: number | null
    }> = await (client ?? db)
      .from('transactions as leg')
      .join('transactions as other_leg', 'other_leg.transfer_id', 'leg.transfer_id')
      .join('import_rows as other_row', (join) =>
        join
          .on('other_row.transaction_id', '=', 'other_leg.id')
          .andOn('other_row.account_id', '=', 'other_leg.account_id')
      )
      .where('leg.household_id', householdId)
      .where('other_leg.household_id', householdId)
      .where('other_row.household_id', householdId)
      .whereIn('leg.id', [...legIds])
      .whereColumn('other_leg.id', '<>', 'leg.id')
      .whereNot('other_row.resolution', 'superseded')
      .orderBy('other_row.id')
      .select(
        'leg.id as leg_id',
        'other_leg.account_id',
        db.raw(`to_char(other_leg.date, 'YYYY-MM-DD') as date`),
        'other_leg.is_private',
        'other_leg.paid_by_user_id',
        'other_leg.created_by_user_id',
        'other_row.description_raw'
      )
    for (const row of rows) {
      if (sides.has(row.leg_id)) continue
      const details = decodeHtmlEntities(row.description_raw)
      sides.set(row.leg_id, {
        legId: row.leg_id,
        accountId: row.account_id,
        date: row.date,
        details,
        reference: internalTransferReference(details),
        isPrivate: row.is_private,
        paidByUserId: row.paid_by_user_id,
        createdByUserId: row.created_by_user_id,
      })
    }
    return sides
  }

  /**
   * How many transfer legs dated up to `asOf` sit in `accountId` without a
   * bank row of their own there while their other side has one: the
   * importer filed them here, but this account's bank never showed them
   * (they belong to another account of the bank, maybe one never exported).
   */
  async countIn(
    household: HouseholdRef,
    accountId: number,
    asOf: string,
    client?: TransactionClientContract
  ): Promise<number> {
    const householdId = householdIdOf(household)
    const row = await Transaction.query({ client })
      .where('transactions.household_id', householdId)
      .where('transactions.account_id', accountId)
      .where('transactions.kind', 'transfer')
      .where('transactions.source', 'import')
      .whereNotNull('transactions.transfer_id')
      .where('transactions.date', '<=', asOf)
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
          .where('other_leg.household_id', householdId)
          .whereColumn('other_leg.transfer_id', 'transactions.transfer_id')
          .whereColumn('other_leg.id', '<>', 'transactions.id')
          .whereNot('other_row.resolution', 'superseded')
      })
      .count('* as total')
      .first()
    return Number(row?.$extras['total'] ?? 0)
  }

  /**
   * Puts on each row matched to a transfer leg (`matchTransaction`
   * preloaded) the leg's proven side, as `$extras.provenSide`, so the
   * review screen shows the other account, date and memo a person chooses
   * by. The row's other candidates (`match_alternative_ids`) come as
   * `$extras.matchAlternatives` (household-scoped, in the stored order),
   * each with its own proven side.
   */
  async attachProvenSides(household: HouseholdRef, rows: readonly ImportRow[]): Promise<void> {
    const alternativeIds = [...new Set(rows.flatMap((row) => row.matchAlternativeIds ?? []))]
    const alternatives =
      alternativeIds.length === 0
        ? []
        : await Transaction.query()
            .where('household_id', householdIdOf(household))
            .whereIn('id', alternativeIds)
    const byId = new Map(alternatives.map((transaction) => [transaction.id, transaction]))
    const legIds = [
      ...rows.flatMap((row) =>
        row.matchTransaction?.kind === 'transfer' ? [row.matchTransaction.id] : []
      ),
      ...alternatives.filter((leg) => leg.kind === 'transfer').map((leg) => leg.id),
    ]
    const sides = await this.provenSides(household, legIds)
    for (const row of rows) {
      const leg = row.matchTransaction
      row.$extras['provenSide'] = leg ? (sides.get(leg.id) ?? null) : null
      row.$extras['matchAlternatives'] = (row.matchAlternativeIds ?? []).flatMap((id) => {
        const transaction = byId.get(id)
        return transaction ? [{ transaction, provenSide: sides.get(id) ?? null }] : []
      })
    }
  }
}
