import OauthGrant from '#models/oauth_grant'
import { ToolError } from '#mcp/tool_errors'
import AssistantWrite, {
  type AssistantEditAction,
  type AssistantWriteAction,
  type AssistantWriteTargetType,
} from '#models/assistant_write'
import type { McpPrincipal } from '#mcp/principal'
import { clientTrust } from '#domain/oauth/redirect_uri'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/** `assistant_writes.client_name` is varchar(200). */
const CLIENT_NAME_MAX = 200

interface TraceEntry {
  principal: McpPrincipal
  /** The MCP tool that made the change (e.g. `add_transaction`). */
  tool: string
  action: AssistantWriteAction
}

export interface AssistantWriteEntry extends TraceEntry {
  action: AssistantEditAction
  transactionIds: readonly number[]
}

/** Anything but a ledger row: those go through `record`, with their `transaction_id`. */
export type AssistantWriteEntityType = Exclude<AssistantWriteTargetType, 'transaction'>

export interface AssistantWriteTargetsEntry extends TraceEntry {
  action: AssistantEditAction
  targetType: AssistantWriteEntityType
  targetIds: readonly number[]
}

/** What an import-scope tool did to one or more import batches. */
export interface AssistantImportEntry extends TraceEntry {
  action: Exclude<AssistantWriteAction, 'created' | 'updated'>
  batchIds: readonly number[]
}

/** Which scope a write needs: `write` for edits, `import` for bank imports. */
type WriteScope = 'write' | 'import'

/**
 * The trace of what an assistant changed (`assistant_writes`): one row
 * per record (a ledger row, a goal, a category...), written inside the
 * caller's database transaction, so the trace and the change commit or
 * roll back together. Never the contents, only who (the connection's
 * trusted name and grant), which tool and whether it created or updated
 * the record. An import-scope tool leaves one `import_batch` row per
 * call per batch (`recordImport`, an `import_*` action). Every write passes here
 * last, so here the permission is read again too: see `writableGrant`.
 */
export default class AssistantWriteLog {
  /** One `transaction` row per ledger row (`transaction_id` and `target_id` both set). */
  static async record(trx: TransactionClientContract, entry: AssistantWriteEntry) {
    await this.write(trx, entry, 'transaction', entry.transactionIds)
  }

  /**
   * One row per record of `targetType` (a goal, a category, an account...),
   * `transaction_id` null. Same rules as `record`: duplicates count once,
   * an empty list writes nothing, and the grant is read again.
   */
  static async recordTargets(trx: TransactionClientContract, entry: AssistantWriteTargetsEntry) {
    await this.write(trx, entry, entry.targetType, entry.targetIds)
  }

  protected static async write(
    trx: TransactionClientContract,
    entry: TraceEntry,
    targetType: AssistantWriteTargetType,
    targetIds: readonly number[],
    scope: WriteScope = 'write'
  ) {
    const ids = [...new Set(targetIds)]
    if (ids.length === 0) return

    const clientName = this.connectionName(
      await this.writableGrant(trx, entry.principal.grantId, scope)
    )
    await AssistantWrite.createMany(
      ids.map((targetId) => ({
        householdId: entry.principal.household.id,
        transactionId: targetType === 'transaction' ? targetId : null,
        targetType,
        targetId,
        oauthGrantId: entry.principal.grantId,
        clientName,
        tool: entry.tool,
        action: entry.action,
      })),
      { client: trx }
    )
  }

  /**
   * The trace of an import-scope call: one row per batch it touched, in
   * the call's own transaction, after the grant is read again with the
   * `import` scope (`import_not_allowed` rolls the call back).
   */
  static async recordImport(trx: TransactionClientContract, entry: AssistantImportEntry) {
    await this.write(trx, entry, 'import_batch', entry.batchIds, 'import')
  }

  /**
   * The grant as it is now, if it still holds `scope`; otherwise throws
   * `write_not_allowed` (or `import_not_allowed`), which rolls the change
   * back. The call was let
   * through before its transaction began, and the person may have switched
   * writing off or disconnected while it waited for a row. FOR SHARE keeps
   * the grant as read until the commit, so once Settings answers "off" no
   * write can land. Taken last, after every ledger row: the switch and the
   * revokes lock grants and then wait for nothing a write holds, so the two
   * cannot deadlock.
   */
  protected static async writableGrant(
    trx: TransactionClientContract,
    grantId: number,
    scope: WriteScope
  ) {
    const grant = await OauthGrant.query({ client: trx })
      .where('id', grantId)
      .whereNull('revoked_at')
      .forShare()
      .preload('oauthClient')
      .first()
    if (!grant?.scopes.includes(scope)) {
      throw scope === 'import' ? ToolError.importNotAllowed() : ToolError.writeNotAllowed()
    }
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
