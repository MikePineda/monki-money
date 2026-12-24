import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * `assistant_writes` also traces what an assistant did to a bank import
 * through the MCP `import` scope (upload, answers, confirm): one row per
 * tool call per batch, with `import_batch_id` set and no transaction.
 *
 * - `transaction_id` becomes nullable; a row names a transaction or an
 *   import batch (`assistant_writes_subject_known`).
 * - `import_batch_id` cascades from the batch, like `transaction_id` does
 *   from its transaction.
 * - `action` also takes `import_uploaded`, `import_answered` and
 *   `import_confirmed`. The readers of the trace ("Added with" on a
 *   movement, the household export) ask for `created` / `updated` only.
 *
 * Additive: the version running side by side during a deploy writes rows
 * this schema still accepts, and never reads the new ones.
 */
export default class extends BaseSchema {
  protected tableName = 'assistant_writes'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.integer('transaction_id').unsigned().nullable().alter()
      table
        .integer('import_batch_id')
        .unsigned()
        .nullable()
        .references('id')
        .inTable('import_batches')
        .onDelete('CASCADE')
      table.index(['import_batch_id'])
    })

    this.schema.raw(`ALTER TABLE assistant_writes DROP CONSTRAINT assistant_writes_action_known`)
    this.schema.raw(
      `ALTER TABLE assistant_writes
         ADD CONSTRAINT assistant_writes_action_known CHECK (action IN
           ('created', 'updated', 'import_uploaded', 'import_answered', 'import_confirmed'))`
    )
    this.schema.raw(
      `ALTER TABLE assistant_writes
         ADD CONSTRAINT assistant_writes_subject_known
         CHECK (transaction_id IS NOT NULL OR import_batch_id IS NOT NULL)`
    )
  }

  async down() {
    this.schema.raw(`DELETE FROM assistant_writes WHERE transaction_id IS NULL`)
    this.schema.raw(`ALTER TABLE assistant_writes DROP CONSTRAINT assistant_writes_subject_known`)
    this.schema.raw(`ALTER TABLE assistant_writes DROP CONSTRAINT assistant_writes_action_known`)
    this.schema.raw(
      `ALTER TABLE assistant_writes
         ADD CONSTRAINT assistant_writes_action_known CHECK (action IN ('created', 'updated'))`
    )
    this.schema.alterTable(this.tableName, (table) => {
      table.dropIndex(['import_batch_id'])
      table.dropForeign(['import_batch_id'])
      table.dropColumn('import_batch_id')
      table.integer('transaction_id').unsigned().notNullable().alter()
    })
  }
}
