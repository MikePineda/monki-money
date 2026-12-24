import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import { isoTimestamp } from '#domain/time/iso_timestamp'
import { oauthApproveValidator } from '#validators/oauth'
import AuthorizationService from '#services/oauth/authorization_service'

/**
 * The consent screen's API (`/connect?request=`), behind the cookie session
 * and CSRF like the rest of /api/v1. `:requestId` is the opaque id the
 * authorize endpoint put in the URL; every miss (unknown, expired, already
 * decided) answers the same 404 E_OAUTH_REQUEST_NOT_FOUND.
 */
@inject()
export default class OauthRequestsController {
  constructor(protected authorization: AuthorizationService) {}

  /** GET /oauth/requests/:requestId: who is asking, for what, until when. */
  async show(ctx: HttpContext) {
    const { requestId } = ctx.params
    const pending = await this.authorization.pending(String(requestId))
    return {
      data: {
        clientName: pending.clientName,
        displayName: pending.displayName,
        trust: pending.trust,
        redirectHost: pending.redirectHost,
        scopes: pending.scopes,
        expiresAt: isoTimestamp(pending.expiresAt)!,
      },
    }
  }

  /**
   * POST /oauth/requests/:requestId/approve: needs a verified email and an
   * active household (the household middleware chain); binds the request
   * to the logged-in person. Body `{ write?: boolean, import?: boolean }`
   * (strict, off by default): the consent screen's switches.
   * `{ data: { redirectUrl } }` carries the code.
   */
  async approve(ctx: HttpContext) {
    const { requestId } = ctx.params
    const switches = await ctx.request.validateUsing(oauthApproveValidator)
    const redirectUrl = await this.authorization.approve(
      String(requestId),
      ctx.auth.getUserOrFail(),
      ctx.household,
      { write: switches.write === true, import: switches.import === true }
    )
    return { data: { redirectUrl } }
  }

  /** POST /oauth/requests/:requestId/deny: `{ data: { redirectUrl } }` with access_denied. */
  async deny(ctx: HttpContext) {
    const { requestId } = ctx.params
    const redirectUrl = await this.authorization.deny(String(requestId))
    return { data: { redirectUrl } }
  }
}
