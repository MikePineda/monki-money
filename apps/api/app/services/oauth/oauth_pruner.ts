import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import { REVOKED_GRANT_DAYS, UNGRANTED_CLIENT_HOURS } from '#services/oauth/oauth_config'

/**
 * Housekeeping of the OAuth tables, run opportunistically on client
 * registration, on authorize and on approval (the writes that make them
 * grow), so it
 * needs no scheduler and runs in every environment:
 *
 * - authorization requests whose request and code windows are both over;
 * - tokens past their expiry (a rotated refresh token is kept until then,
 *   so its replay is still recognised);
 * - grants left without any token (the code was never exchanged, or every
 *   token expired) and grants revoked more than REVOKED_GRANT_DAYS ago;
 * - clients registered more than UNGRANTED_CLIENT_HOURS ago that nobody
 *   ever approved (`last_granted_at` null). A client that once had a grant
 *   stays, so Claude can reuse its registration after a disconnect.
 *
 * Each statement is one indexed DELETE; nothing here is ever read by a
 * request in flight that would not reject the row anyway.
 */
export default class OauthPruner {
  async prune(now: DateTime = DateTime.now()) {
    const at = now.toJSDate()

    await db
      .from('oauth_authorization_requests')
      .where('expires_at', '<', at)
      .where((query) => query.whereNull('code_expires_at').orWhere('code_expires_at', '<', at))
      .delete()

    await db.from('oauth_tokens').where('expires_at', '<', at).delete()

    await db
      .from('oauth_grants')
      .where('created_at', '<', now.minus({ hours: 1 }).toJSDate())
      .whereNotExists((query) =>
        query.from('oauth_tokens').whereRaw('oauth_tokens.oauth_grant_id = oauth_grants.id')
      )
      .whereNotExists((query) =>
        query
          .from('oauth_authorization_requests')
          .whereRaw('oauth_authorization_requests.oauth_grant_id = oauth_grants.id')
          .whereNull('code_used_at')
          .where('code_expires_at', '>=', at)
      )
      .delete()

    await db
      .from('oauth_grants')
      .where('revoked_at', '<', now.minus({ days: REVOKED_GRANT_DAYS }).toJSDate())
      .delete()

    await db
      .from('oauth_clients')
      .whereNull('last_granted_at')
      .where('created_at', '<', now.minus({ hours: UNGRANTED_CLIENT_HOURS }).toJSDate())
      .delete()
  }
}
