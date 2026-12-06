import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * `import_rows.match_alternative_ids`: the other eligible ledger rows of a
 * match a person must confirm (best first, the proposed one excluded), so
 * the review sheet can show each candidate with its own other side (two
 * equal transfers on one day). Additive with a default: rows staged before
 * keep `[]`, and an older version running side by side never reads it.
 */
export default class extends BaseSchema {
  protected tableName = 'import_rows'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.jsonb('match_alternative_ids').notNullable().defaultTo('[]')
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('match_alternative_ids')
    })
  }
}
