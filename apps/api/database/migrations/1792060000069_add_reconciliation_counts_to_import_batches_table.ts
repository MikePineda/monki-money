import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * What a confirm found, so a reloaded result page tells the same story:
 * `parked_leg_count` (transfer legs filed in the account that its bank
 * never showed, measured at the last confirm; null until one) and
 * `retargeted_rule_count` (learned transfer rules that proven claims moved
 * to this account, over every confirm of the batch). Additive: an older
 * version running side by side never reads them.
 */
export default class extends BaseSchema {
  protected tableName = 'import_batches'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.integer('parked_leg_count').nullable()
      table.integer('retargeted_rule_count').notNullable().defaultTo(0)
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('parked_leg_count')
      table.dropColumn('retargeted_rule_count')
    })
  }
}
