import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import TokenService from '#services/oauth/token_service'
import OauthPruner from '#services/oauth/oauth_pruner'
import ClientRegistry from '#services/oauth/client_registry'
import AuthorizationService from '#services/oauth/authorization_service'
import { sendAuthorizeErrorPage, wantsHtml } from '#services/oauth/authorize_error_page'
import {
  OAuthInvalidClient,
  OAuthInvalidRedirectUri,
  OAuthInvalidRequest,
} from '#exceptions/errors'

/**
 * The OAuth endpoints machines (and, for authorize, browsers) call, under
 * `/api/oauth/` so the PWA's service worker never answers them. They run
 * without a session (app/services/http/sessionless_routes.ts). Every
 * response, errors included, is `no-store` (app/middleware/no_store_middleware.ts).
 */
@inject()
export default class OauthServerController {
  constructor(
    protected authorization: AuthorizationService,
    protected tokens: TokenService,
    protected registry: ClientRegistry,
    protected pruner: OauthPruner
  ) {}

  /**
   * GET /api/oauth/authorize: 302 to the consent screen
   * (`/connect?request=`), or back to the client with an error. An unknown
   * client, an unregistered redirect URI or a malformed request of a client
   * we cannot vouch for answers 400 and never redirects: a page for a
   * browser, the API's `{ message, code }` for anything else.
   */
  async authorize(ctx: HttpContext) {
    let target: string
    try {
      target = await this.authorization.park(ctx.request.qs())
    } catch (error) {
      const refused =
        error instanceof OAuthInvalidClient ||
        error instanceof OAuthInvalidRedirectUri ||
        error instanceof OAuthInvalidRequest
      if (!refused || !wantsHtml(ctx)) throw error
      const message = ctx.i18n.t(`errors.${error.code}`, {}, error.message)
      return sendAuthorizeErrorPage(ctx, error.status, message)
    }
    // Set by hand: Adonis' redirect helper would re-encode the target and
    // may forward this request's query string (config/app.ts `redirect`).
    ctx.response.status(302).header('Location', target)
    return ''
  }

  /** POST /api/oauth/token: authorization_code (PKCE) or refresh_token. */
  async token(ctx: HttpContext) {
    return this.tokens.exchange(ctx.request.body())
  }

  /** POST /api/oauth/register: dynamic client registration (RFC 7591), 201. */
  async register(ctx: HttpContext) {
    await this.pruner.prune()
    const registration = await this.registry.register(ctx.request.body())
    ctx.response.status(201)
    return registration
  }

  /** POST /api/oauth/revoke (RFC 7009): always 200, whatever the token. */
  async revoke(ctx: HttpContext) {
    await this.tokens.revoke(ctx.request.body())
    return ctx.response.status(200).send('')
  }
}
