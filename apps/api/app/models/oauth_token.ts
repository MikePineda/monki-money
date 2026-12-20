import OauthGrant from '#models/oauth_grant'
import { belongsTo } from '@adonisjs/lucid/orm'
import { OauthTokenSchema } from '#database/schema'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'

export type OauthTokenKind = 'access' | 'refresh'

/** An access or refresh token of a grant, stored as its SHA-256 only. */
export default class OauthToken extends OauthTokenSchema {
  @belongsTo(() => OauthGrant)
  declare oauthGrant: BelongsTo<typeof OauthGrant>
}
