import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * The OAuth 2.1 authorization server behind the remote MCP endpoint
 * (`/mcp`, docs/CONTRACTS.md "MCP connector").
 *
 * - `oauth_clients`: dynamically registered public clients (RFC 7591).
 *   `client_id` is public; `last_granted_at` tells a client someone
 *   approved from one that never got a grant (pruned after 24 hours).
 * - `oauth_grants`: one approved connection of a person to a client, for
 *   the household they were in. `session_version` is the person's
 *   `users.session_version` at approval: "log out everywhere", a password
 *   change or reset end the grant like they end sessions.
 * - `oauth_authorization_requests`: a parked `GET /api/oauth/authorize`
 *   (15 minutes) and, once approved, its one-time code (5 minutes).
 * - `oauth_tokens`: access (1 hour) and refresh (60 days, rotated) tokens.
 *   A rotated refresh token keeps its row (`used_at`) so a replay is
 *   recognised: a retry within a minute gets another pair (`retry_count`
 *   bounds how many), a later one revokes the grant.
 *
 * Request ids, codes and tokens are stored only as their SHA-256 (hex).
 * Everything cascades from users, households and clients, so deleting an
 * account or a household removes its grants and tokens. Additive: older app
 * versions never read these tables.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('oauth_clients', (table) => {
      table.increments('id')
      table.string('client_id', 64).notNullable().unique()
      table.string('client_name', 200).nullable()
      table.jsonb('redirect_uris').notNullable()
      table.timestamp('last_granted_at', { useTz: true }).nullable()
      table.timestamp('created_at', { useTz: true }).notNullable()
      table.timestamp('updated_at', { useTz: true }).notNullable()

      table.index(['created_at'])
    })

    this.schema.createTable('oauth_grants', (table) => {
      table.increments('id')
      table
        .integer('user_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')
      table
        .integer('household_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('households')
        .onDelete('CASCADE')
      table
        .integer('oauth_client_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('oauth_clients')
        .onDelete('CASCADE')
      table.text('redirect_uri').notNullable()
      table.jsonb('scopes').notNullable()
      table.integer('session_version').notNullable()
      table.timestamp('last_used_at', { useTz: true }).nullable()
      table.timestamp('revoked_at', { useTz: true }).nullable()
      table.timestamp('created_at', { useTz: true }).notNullable()
      table.timestamp('updated_at', { useTz: true }).notNullable()

      table.index(['user_id', 'revoked_at'])
      table.index(['household_id'])
      table.index(['oauth_client_id'])
    })

    this.schema.createTable('oauth_authorization_requests', (table) => {
      table.increments('id')
      table.string('request_hash', 64).notNullable().unique()
      table
        .integer('oauth_client_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('oauth_clients')
        .onDelete('CASCADE')
      table.text('redirect_uri').notNullable()
      table.text('state').nullable()
      table.string('code_challenge', 128).notNullable()
      table.jsonb('scopes').notNullable()
      table.text('resource').nullable()
      table.timestamp('expires_at', { useTz: true }).notNullable()
      table.string('decision', 16).nullable()
      table.timestamp('decided_at', { useTz: true }).nullable()
      table
        .integer('user_id')
        .unsigned()
        .nullable()
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')
      table
        .integer('oauth_grant_id')
        .unsigned()
        .nullable()
        .references('id')
        .inTable('oauth_grants')
        .onDelete('CASCADE')
      table.string('code_hash', 64).nullable().unique()
      table.timestamp('code_expires_at', { useTz: true }).nullable()
      table.timestamp('code_used_at', { useTz: true }).nullable()
      table.timestamp('created_at', { useTz: true }).notNullable()
      table.timestamp('updated_at', { useTz: true }).notNullable()

      table.index(['expires_at'])
      // Authorize keeps at most 20 pending requests per client.
      table.index(['oauth_client_id', 'expires_at'])
      table.index(['oauth_grant_id'])
    })

    this.schema.createTable('oauth_tokens', (table) => {
      table.increments('id')
      table
        .integer('oauth_grant_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('oauth_grants')
        .onDelete('CASCADE')
      table.string('kind', 16).notNullable()
      table.string('token_hash', 64).notNullable().unique()
      table.timestamp('expires_at', { useTz: true }).notNullable()
      table.timestamp('used_at', { useTz: true }).nullable()
      table.integer('retry_count').notNullable().defaultTo(0)
      table.timestamp('created_at', { useTz: true }).notNullable()

      table.index(['oauth_grant_id'])
      table.index(['expires_at'])
    })
  }

  async down() {
    this.schema.dropTable('oauth_tokens')
    this.schema.dropTable('oauth_authorization_requests')
    this.schema.dropTable('oauth_grants')
    this.schema.dropTable('oauth_clients')
  }
}
