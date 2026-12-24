import type User from '#models/user'
import db from '@adonisjs/lucid/services/db'
import type { TestHousehold } from '#tests/helpers/household'
import { connectMcp, createGrant } from '#tests/helpers/mcp'
import { resolveGrantPrincipal } from '#services/oauth/grant_access'
import type { McpServerOptions } from '#mcp/server_factory'
import type { AssistantWriteTargetType } from '#models/assistant_write'

/** Swallows the tool calls' log lines (a spec that makes a call fail on purpose). */
export const silentLogger = { info() {}, error() {} }

/**
 * A real SDK client for `user` through a real grant row, as the /mcp door
 * resolves it (`read` + `write` unless `scopes` says otherwise).
 */
export async function connectWriter(
  fixture: TestHousehold,
  user: User = fixture.owner,
  scopes: string[] = ['read', 'write'],
  options: McpServerOptions = {}
) {
  const grant = await createGrant(fixture, user, { scopes })
  const mcp = await connectMcp(await resolveGrantPrincipal(grant), options)
  return { grant, mcp }
}

/** The `assistant_writes` rows of the household, oldest first. */
export function assistantWrites(fixture: TestHousehold) {
  return db
    .from('assistant_writes')
    .where('household_id', fixture.household.id)
    .orderBy('id')
    .select('transaction_id', 'tool', 'action', 'oauth_grant_id')
}

/** The household's `assistant_writes` rows with their target (of one type if given), oldest first. */
export function assistantWritesOf(fixture: TestHousehold, targetType?: AssistantWriteTargetType) {
  const query = db
    .from('assistant_writes')
    .where('household_id', fixture.household.id)
    .orderBy('id')
    .select('target_type', 'target_id', 'transaction_id', 'tool', 'action', 'oauth_grant_id')
  if (targetType) query.where('target_type', targetType)
  return query
}
