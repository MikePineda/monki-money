import Transaction from '#models/transaction'
import OauthGrant from '#models/oauth_grant'
import ImportBatch from '#models/import_batch'
import { belongsTo } from '@adonisjs/lucid/orm'
import { compose } from '@adonisjs/core/helpers'
import { AssistantWriteSchema } from '#database/schema'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import { HouseholdScoped } from '#models/mixins/household_scoped'

export type AssistantWriteAction = AssistantWriteSchema['action']

/**
 * One transaction an assistant created or changed through an MCP write
 * tool, or one import batch an import-scope tool uploaded, answered or
 * confirmed (`transactionId` null, `importBatchId` set, an `import_*`
 * action): the trace, never what was written. `clientName` is the
 * connection's trusted name at write time; `oauthGrantId` becomes null
 * once the grant row is gone.
 */
export default class AssistantWrite extends compose(AssistantWriteSchema, HouseholdScoped) {
  @belongsTo(() => Transaction)
  declare transaction: BelongsTo<typeof Transaction>

  @belongsTo(() => ImportBatch)
  declare importBatch: BelongsTo<typeof ImportBatch>

  @belongsTo(() => OauthGrant)
  declare oauthGrant: BelongsTo<typeof OauthGrant>
}
