import type OauthGrant from '#models/oauth_grant'
import { clientTrust } from '#domain/oauth/redirect_uri'
import { BaseTransformer } from '@adonisjs/core/transformers'
import { isoTimestamp } from '#domain/time/iso_timestamp'

/**
 * One of the person's connections (an OAuth grant) as Settings lists it:
 * who (judged by the redirect host, like the consent screen), when it was
 * approved and last used. Never a token or a hash. Needs `client` preloaded.
 */
export default class OauthConnectionTransformer extends BaseTransformer<OauthGrant> {
  toObject() {
    const { trust, host, displayName } = clientTrust(
      this.resource.redirectUri,
      this.resource.oauthClient.clientName
    )
    return {
      id: this.resource.id,
      displayName,
      trust,
      host,
      scopes: [...this.resource.scopes],
      createdAt: isoTimestamp(this.resource.createdAt)!,
      lastUsedAt: isoTimestamp(this.resource.lastUsedAt),
    }
  }
}
