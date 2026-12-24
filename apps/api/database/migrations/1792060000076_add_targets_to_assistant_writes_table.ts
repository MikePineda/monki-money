import { BaseSchema } from '@adonisjs/lucid/schema'

/** `ASSISTANT_WRITE_TARGET_TYPES` (`#models/assistant_write`) as this migration knows them. */
const TARGET_TYPES = [
  'transaction',
  'transfer',
  'payslip',
  'goal',
  'goal_contribution',
  'category',
  'category_group',
  'account',
  'account_card',
  'merchant_rule',
  'recurring',
  'insight',
  'user',
  'notification_settings',
  'import_batch',
  'import_row',
] as const

/**
 * `assistant_writes` traces more than transactions: an assistant can now
 * change goals, categories, accounts, rules and the rest, so each row says
 * what it touched with `target_type` + `target_id`.
 *
 * - `transaction_id` becomes nullable (FK and cascade kept): a ledger row's
 *   trace still has it, and the movement detail's "Added with" / "Changed
 *   with" keep reading it.
 * - `target_type` is varchar + CHECK (not a native enum, like `action`):
 *   a later value is one constraint change, and nothing survives
 *   `migration:fresh`. It defaults to `'transaction'` because the older app
 *   version, running side by side during a deploy, inserts only the old
 *   columns, always with a `transaction_id`: its rows are transaction
 *   traces. Their `target_id` stays null (the rows already there are
 *   backfilled here), so readers that need the id of a transaction trace
 *   use `transaction_id`.
 * - `target_id` has no FK: targets live in many tables. The household
 *   cascade removes the trace with the household.
 * - `assistant_writes_transaction_target`: a transaction trace always
 *   carries its `transaction_id`.
 *
 * Additive: the older version never reads the new columns and its inserts
 * still pass every constraint. `down()` deletes the rows without a
 * transaction first, since the restored NOT NULL could not hold them.
 */
export default class extends BaseSchema {
  protected tableName = 'assistant_writes'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.integer('transaction_id').unsigned().nullable().alter()
      table.string('target_type', 32).notNullable().defaultTo('transaction')
      table.integer('target_id').nullable()
      table.index(['household_id', 'target_type', 'target_id'])
    })

    const known = TARGET_TYPES.map((type) => `'${type}'`).join(', ')
    this.schema.raw(
      `ALTER TABLE assistant_writes
         ADD CONSTRAINT assistant_writes_target_type_known CHECK (target_type IN (${known})),
         ADD CONSTRAINT assistant_writes_transaction_target
           CHECK (target_type <> 'transaction' OR transaction_id IS NOT NULL)`
    )
    this.defer(async (db) => {
      await db
        .from(this.tableName)
        .whereNull('target_id')
        .update({ target_id: db.raw('transaction_id') })
    })
  }

  async down() {
    this.defer(async (db) => {
      await db.from(this.tableName).whereNull('transaction_id').delete()
    })
    this.schema.raw(
      `ALTER TABLE assistant_writes
         DROP CONSTRAINT assistant_writes_transaction_target,
         DROP CONSTRAINT assistant_writes_target_type_known`
    )
    this.schema.alterTable(this.tableName, (table) => {
      table.dropIndex(['household_id', 'target_type', 'target_id'])
      table.dropColumn('target_id')
      table.dropColumn('target_type')
      table.integer('transaction_id').unsigned().notNullable().alter()
    })
  }
}
