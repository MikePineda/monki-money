import Transaction from '#models/transaction'
import type { HouseholdRef } from '#models/mixins/household_scoped'

/**
 * The latest bank posting date per account (`bank_date`, set by imports):
 * how fresh each account's bank data is. Accounts never imported are absent.
 */
export async function lastBankDates(household: HouseholdRef): Promise<Map<number, string>> {
  const rows = await Transaction.query()
    .withScopes((scopes) => scopes.forHousehold(household))
    .whereNotNull('bank_date')
    .groupBy('account_id')
    .select('account_id')
    .max('bank_date as last_bank_date')
    .pojo<{ account_id: number; last_bank_date: string }>()
  return new Map(rows.map((row) => [row.account_id, row.last_bank_date]))
}
