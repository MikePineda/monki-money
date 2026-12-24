import Transaction from '#models/transaction'
import OauthGrant from '#models/oauth_grant'
import { belongsTo } from '@adonisjs/lucid/orm'
import { compose } from '@adonisjs/core/helpers'
import { AssistantWriteSchema } from '#database/schema'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import { HouseholdScoped } from '#models/mixins/household_scoped'

export type AssistantWriteAction = AssistantWriteSchema['action']
/** What a `write` tool did to a record (the `import_*` actions belong to the import scope). */
export type AssistantEditAction = Extract<AssistantWriteAction, 'created' | 'updated'>
export type AssistantWriteTargetType = AssistantWriteSchema['targetType']

/**
 * What a trace row can point at (`target_type`, CHECK
 * `assistant_writes_target_type_known`, migration 076). `transaction`
 * rows also carry `transaction_id`; every other target leaves it null and
 * keeps its id in `target_id` (no FK: the targets live in many tables).
 */
export const ASSISTANT_WRITE_TARGET_TYPES = [
  'transaction',
  'transfer',
  'payslip',
  'goal',
  'goal_contribution',
  'category',
  'category_group',
  'account',
  'account_card',
  'merchant_rule',
  'recurring',
  'insight',
  'user',
  'notification_settings',
  'import_batch',
  'import_row',
] as const satisfies readonly AssistantWriteTargetType[]

/**
 * One record an assistant created or changed through an MCP write tool,
 * or one import batch an import-scope tool uploaded, answered or
 * confirmed (`targetType` `import_batch`, an `import_*` action, migration
 * 077): the trace, never what was written. `targetType` + `targetId`, and
 * `transactionId` for a ledger row. `clientName` is the connection's
 * trusted name at write time; `oauthGrantId` becomes null once the grant
 * row is gone.
 */
export default class AssistantWrite extends compose(AssistantWriteSchema, HouseholdScoped) {
  @belongsTo(() => Transaction)
  declare transaction: BelongsTo<typeof Transaction>

  @belongsTo(() => OauthGrant)
  declare oauthGrant: BelongsTo<typeof OauthGrant>
}
