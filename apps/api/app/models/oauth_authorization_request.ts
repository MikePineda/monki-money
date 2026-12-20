import OauthClient from '#models/oauth_client'
import { belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import { OauthAuthorizationRequestSchema } from '#database/schema'

/**
 * A parked `GET /api/oauth/authorize` waiting for the person's decision on
 * the consent screen and, once approved, its one-time code. Found by the
 * SHA-256 of its request id (`requestHash`) or of its code (`codeHash`).
 */
export default class OauthAuthorizationRequest extends OauthAuthorizationRequestSchema {
  @belongsTo(() => OauthClient)
  declare oauthClient: BelongsTo<typeof OauthClient>
}
