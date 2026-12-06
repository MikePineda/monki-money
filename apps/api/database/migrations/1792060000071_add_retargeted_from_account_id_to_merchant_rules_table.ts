import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * `merchant_rules.retargeted_from_account_id`: set when a proven claim moved
 * a learned transfer rule to another account (`ImportConfirmer.retarget`),
 * naming the account it named before; cleared once a person confirms a row
 * the rule proposed, or edits the rule. While set, the rule only proposes
 * (the new account, the old one as the alternative). Additive and nullable:
 * an older version running side by side never reads it.
 */
export default class extends BaseSchema {
  protected tableName = 'merchant_rules'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table
        .integer('retargeted_from_account_id')
        .nullable()
        .references('id')
        .inTable('accounts')
        .onDelete('SET NULL')
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('retargeted_from_account_id')
    })
  }
}
