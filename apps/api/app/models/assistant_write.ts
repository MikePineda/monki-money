import Transaction from '#models/transaction'
import OauthGrant from '#models/oauth_grant'
import { belongsTo } from '@adonisjs/lucid/orm'
import { compose } from '@adonisjs/core/helpers'
import { AssistantWriteSchema } from '#database/schema'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import { HouseholdScoped } from '#models/mixins/household_scoped'

export type AssistantWriteAction = AssistantWriteSchema['action']

/**
 * One transaction an assistant created or changed through an MCP write
 * tool (the trace; never what was written). `clientName` is the
 * connection's trusted name at write time; `oauthGrantId` becomes null
 * once the grant row is gone.
 */
export default class AssistantWrite extends compose(AssistantWriteSchema, HouseholdScoped) {
  @belongsTo(() => Transaction)
  declare transaction: BelongsTo<typeof Transaction>

  @belongsTo(() => OauthGrant)
  declare oauthGrant: BelongsTo<typeof OauthGrant>
}
