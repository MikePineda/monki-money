import OauthGrant from '#models/oauth_grant'
import { ToolError } from '#mcp/tool_errors'
import AssistantWrite, { type AssistantWriteAction } from '#models/assistant_write'
import type { McpPrincipal } from '#mcp/principal'
import { clientTrust } from '#domain/oauth/redirect_uri'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/** `assistant_writes.client_name` is varchar(200). */
const CLIENT_NAME_MAX = 200

export interface AssistantWriteEntry {
  principal: McpPrincipal
  /** The MCP tool that made the change (e.g. `add_transaction`). */
  tool: string
  action: AssistantWriteAction
  transactionIds: readonly number[]
}

/**
 * The trace of what an assistant changed (`assistant_writes`): one row
 * per transaction, written inside the caller's database transaction, so
 * the trace and the change commit or roll back together. Never the
 * contents, only who (the connection's trusted name and grant), which
 * tool and whether it created or updated the row. Every write passes here
 * last, so here the permission is read again too: see `writableGrant`.
 */
export default class AssistantWriteLog {
  static async record(trx: TransactionClientContract, entry: AssistantWriteEntry) {
    const ids = [...new Set(entry.transactionIds)]
    if (ids.length === 0) return

    const clientName = this.connectionName(await this.writableGrant(trx, entry.principal.grantId))
    await AssistantWrite.createMany(
      ids.map((transactionId) => ({
        householdId: entry.principal.household.id,
        transactionId,
        oauthGrantId: entry.principal.grantId,
        clientName,
        tool: entry.tool,
        action: entry.action,
      })),
      { client: trx }
    )
  }

  /**
   * The grant as it is now, if it may still write; otherwise throws
   * `write_not_allowed`, which rolls the change back. The call was let
   * through before its transaction began, and the person may have switched
   * writing off or disconnected while it waited for a row. FOR SHARE keeps
   * the grant as read until the commit, so once Settings answers "off" no
   * write can land. Taken last, after every ledger row: the switch and the
   * revokes lock grants and then wait for nothing a write holds, so the two
   * cannot deadlock.
   */
  protected static async writableGrant(trx: TransactionClientContract, grantId: number) {
    const grant = await OauthGrant.query({ client: trx })
      .where('id', grantId)
      .whereNull('revoked_at')
      .forShare()
      .preload('oauthClient')
      .first()
    if (!grant?.scopes.includes('write')) throw ToolError.writeNotAllowed()
    return grant
  }

  /**
   * The name Settings > Connections and the consent screen show for the
   * grant (`clientTrust`: the known name, a local program's own name, or
   * the host for anyone else), never an unknown client's self-chosen name.
   * Cut to the column's 200 characters: a long host plus its port can pass
   * them, and the write must not fail for it.
   */
  protected static connectionName(grant: OauthGrant) {
    return clientTrust(grant.redirectUri, grant.oauthClient.clientName).displayName.slice(
      0,
      CLIENT_NAME_MAX
    )
  }
}
