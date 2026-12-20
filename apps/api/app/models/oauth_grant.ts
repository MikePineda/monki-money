import User from '#models/user'
import Household from '#models/household'
import OauthClient from '#models/oauth_client'
import { belongsTo } from '@adonisjs/lucid/orm'
import { OauthGrantSchema } from '#database/schema'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'

/**
 * A person's approved connection of an OAuth client to their household
 * (Settings > Connections). Tokens hang from it; revoking it (or a change
 * of `users.session_version`) ends them all.
 */
export default class OauthGrant extends OauthGrantSchema {
  @belongsTo(() => OauthClient)
  declare oauthClient: BelongsTo<typeof OauthClient>

  @belongsTo(() => User)
  declare user: BelongsTo<typeof User>

  @belongsTo(() => Household)
  declare household: BelongsTo<typeof Household>
}
