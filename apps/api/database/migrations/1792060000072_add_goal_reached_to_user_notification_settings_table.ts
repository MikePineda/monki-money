import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * The "goal reached" push gets its own switch (`PATCH /me/notifications`,
 * `goalReached`); until now it followed `summary_ready`. Existing rows copy
 * `summary_ready`, so a person who turned the app's news off does not start
 * getting goal pushes. Additive: the previous app version never reads the
 * column, and its inserts take the default (on), as a new person would.
 */
export default class extends BaseSchema {
  protected tableName = 'user_notification_settings'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.boolean('goal_reached').notNullable().defaultTo(true)
    })
    this.schema.raw(`UPDATE ${this.tableName} SET goal_reached = summary_ready`)
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropColumn('goal_reached')
    })
  }
}
