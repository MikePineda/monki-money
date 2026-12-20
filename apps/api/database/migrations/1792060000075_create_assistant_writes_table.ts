import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * `assistant_writes`: one row per transaction an assistant (an MCP write
 * tool) created or changed, written in the same database transaction as
 * the change. It answers "Added with {name}" on the movement detail and
 * goes into the household export; it never holds what was written.
 *
 * - `client_name` is the connection's trusted display name at write time
 *   (the consent screen's rule: the known name, or the host), kept so the
 *   trace survives the grant being revoked and pruned
 *   (`oauth_grant_id` then becomes null).
 * - `action` is `created` | `updated` (varchar + CHECK, not a native enum:
 *   no type to drop, and a later value is one constraint change).
 * - Cascades from households and transactions, so deleting an account,
 *   a household or the row itself removes its trace.
 *
 * A separate table rather than a new `transactions.source` value: the
 * older app version running side by side during a deploy does not know a
 * new enum value, and `source` says where the money data came from.
 * Additive: older app versions never read it.
 */
export default class extends BaseSchema {
  protected tableName = 'assistant_writes'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id')
      table
        .integer('household_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('households')
        .onDelete('CASCADE')
      table
        .integer('transaction_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('transactions')
        .onDelete('CASCADE')
      table
        .integer('oauth_grant_id')
        .unsigned()
        .nullable()
        .references('id')
        .inTable('oauth_grants')
        .onDelete('SET NULL')
      table.string('client_name', 200).notNullable()
      table.string('tool', 64).notNullable()
      table.string('action', 16).notNullable()
      table.timestamp('created_at', { useTz: true }).notNullable()

      table.index(['transaction_id'])
      table.index(['household_id'])
      table.index(['oauth_grant_id'])
    })

    this.schema.raw(
      `ALTER TABLE assistant_writes
         ADD CONSTRAINT assistant_writes_action_known CHECK (action IN ('created', 'updated'))`
    )
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
