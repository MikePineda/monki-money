import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Authorize keeps at most 20 pending requests per client
 * (AuthorizationService.evictOldestPending): index the lookup.
 */
export default class extends BaseSchema {
  protected tableName = 'oauth_authorization_requests'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.index(['oauth_client_id', 'expires_at'])
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropIndex(['oauth_client_id', 'expires_at'])
    })
  }
}
