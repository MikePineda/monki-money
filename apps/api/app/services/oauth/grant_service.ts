import { DateTime } from 'luxon'
import type User from '#models/user'
import db from '@adonisjs/lucid/services/db'
import OauthGrant from '#models/oauth_grant'
import { OAuthConnectionNotFound } from '#exceptions/errors'
import { grantScopes, MAX_GRANTS_PER_USER } from '#services/oauth/oauth_config'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * A person's grants ("connections" in Settings): listing, revoking, the cap
 * per person. A revoked grant keeps its row (with `revoked_at`) until the
 * pruner deletes it; nothing accepts its tokens any more.
 */
export default class GrantService {
  /** The person's active connections, newest first (own grants only, any household). */
  async connections(user: User) {
    return OauthGrant.query()
      .where('user_id', user.id)
      .whereNull('revoked_at')
      .preload('oauthClient')
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
  }

  /**
   * Switches `write` on or off on one of the person's own active grants and
   * answers it with its client; anyone else's (partner included), a revoked
   * or a missing one is 404. One conditional UPDATE: a grant revoked
   * meanwhile is not touched.
   */
  async setWrite(user: User, grantId: number, write: boolean) {
    const rows = await db
      .from('oauth_grants')
      .where('id', grantId)
      .where('user_id', user.id)
      .whereNull('revoked_at')
      .update(
        { scopes: JSON.stringify(grantScopes(write)), updated_at: DateTime.now().toJSDate() },
        ['id']
      )
    if (rows.length !== 1) throw new OAuthConnectionNotFound()
    return OauthGrant.query().where('id', grantId).preload('oauthClient').firstOrFail()
  }

  /** Revokes one of the person's own active grants; anyone else's (partner included) is 404. */
  async revokeConnection(user: User, grantId: number) {
    const revoked = await GrantService.revoke(grantId, { userId: user.id })
    if (!revoked) throw new OAuthConnectionNotFound()
  }

  /**
   * Revokes a grant (all its tokens stop working at once). True when this
   * call revoked it, false when it was already revoked or not found.
   */
  static async revoke(
    grantId: number,
    options: { userId?: number; client?: TransactionClientContract } = {}
  ): Promise<boolean> {
    const now = DateTime.now().toJSDate()
    const query = (options.client ?? db)
      .from('oauth_grants')
      .where('id', grantId)
      .whereNull('revoked_at')
    if (options.userId !== undefined) query.where('user_id', options.userId)
    const rows = await query.update({ revoked_at: now, updated_at: now }, ['id'])
    return rows.length === 1
  }

  /**
   * Ends every connection `userId` made for `householdId`, in the
   * transaction that ends their membership: joining the same household
   * again must not bring an old token back.
   */
  static async revokeForHousehold(
    userId: number,
    householdId: number,
    trx: TransactionClientContract
  ) {
    const now = DateTime.now().toJSDate()
    await trx
      .from('oauth_grants')
      .where('user_id', userId)
      .where('household_id', householdId)
      .whereNull('revoked_at')
      .update({ revoked_at: now, updated_at: now })
  }

  /**
   * At most MAX_GRANTS_PER_USER active grants per person: approving one
   * more revokes the least recently used ones (never `keepId`, the grant
   * just approved).
   */
  async enforceCap(userId: number, keepId: number, trx: TransactionClientContract) {
    const active = await trx
      .from('oauth_grants')
      .where('user_id', userId)
      .whereNull('revoked_at')
      .whereNot('id', keepId)
      .orderByRaw('COALESCE(last_used_at, created_at) DESC, id DESC')
      .forUpdate()
      .select('id')
    const evicted = active.slice(MAX_GRANTS_PER_USER - 1).map((row: { id: number }) => row.id)
    if (evicted.length === 0) return

    const now = DateTime.now().toJSDate()
    await trx
      .from('oauth_grants')
      .whereIn('id', evicted)
      .update({ revoked_at: now, updated_at: now })
  }
}
