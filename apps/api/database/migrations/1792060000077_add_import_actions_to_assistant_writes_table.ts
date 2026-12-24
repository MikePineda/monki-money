import { BaseSchema } from '@adonisjs/lucid/schema'

/** The actions of the MCP `import` scope (`AssistantImportEntry`). */
const IMPORT_ACTIONS = ['import_uploaded', 'import_answered', 'import_confirmed'] as const

/**
 * `assistant_writes` also traces what an assistant did to a bank import
 * through the MCP `import` scope (upload, answers, confirm): one row per
 * tool call per batch, through migration 076's targets: `target_type`
 * `'import_batch'`, `target_id` the batch id, `transaction_id` null.
 *
 * - `action` also takes `import_uploaded`, `import_answered` and
 *   `import_confirmed`. The readers of the trace ("Added with" on a
 *   movement, the household export) read `transaction` targets only.
 * - `assistant_writes_import_target`: an `import_*` action always names an
 *   import batch.
 * - `import_batch` is already a known `target_type` (076), so that CHECK
 *   stays as it is. Like every other target, the id has no FK: the trace
 *   of a batch the person later discards stays, and goes with the
 *   household.
 *
 * Additive: the version running side by side during a deploy (076) only
 * inserts `created` / `updated` rows, which every new constraint accepts,
 * and never reads the new ones. `down()` deletes the import rows first,
 * since the restored CHECK could not hold them.
 */
export default class extends BaseSchema {
  protected tableName = 'assistant_writes'

  async up() {
    const actions = ['created', 'updated', ...IMPORT_ACTIONS].map((a) => `'${a}'`).join(', ')
    const imports = IMPORT_ACTIONS.map((a) => `'${a}'`).join(', ')
    this.schema.raw(
      `ALTER TABLE assistant_writes
         DROP CONSTRAINT assistant_writes_action_known,
         ADD CONSTRAINT assistant_writes_action_known CHECK (action IN (${actions})),
         ADD CONSTRAINT assistant_writes_import_target
           CHECK (action NOT IN (${imports}) OR target_type = 'import_batch')`
    )
  }

  async down() {
    const imports = IMPORT_ACTIONS.map((a) => `'${a}'`).join(', ')
    this.schema.raw(`DELETE FROM assistant_writes WHERE action IN (${imports})`)
    this.schema.raw(
      `ALTER TABLE assistant_writes
         DROP CONSTRAINT assistant_writes_import_target,
         DROP CONSTRAINT assistant_writes_action_known,
         ADD CONSTRAINT assistant_writes_action_known CHECK (action IN ('created', 'updated'))`
    )
  }
}
