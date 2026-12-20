import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import TokenService from '#services/oauth/token_service'
import OauthPruner from '#services/oauth/oauth_pruner'
import ClientRegistry from '#services/oauth/client_registry'
import AuthorizationService from '#services/oauth/authorization_service'

/** Token responses and errors are never stored by anyone (RFC 6749 §5.1). */
function noStore(ctx: HttpContext) {
  ctx.response.header('Cache-Control', 'no-store')
  ctx.response.header('Pragma', 'no-cache')
}

/**
 * The OAuth endpoints machines (and, for authorize, browsers) call, under
 * `/api/oauth/` so the PWA's service worker never answers them. They run
 * without a session (app/services/http/sessionless_routes.ts).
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
   * client or an unregistered redirect URI answers 400 and never redirects.
   */
  async authorize(ctx: HttpContext) {
    const target = await this.authorization.park(ctx.request.qs())
    noStore(ctx)
    // Set by hand: Adonis' redirect helper would re-encode the target and
    // may forward this request's query string (config/app.ts `redirect`).
    ctx.response.status(302).header('Location', target)
    return ''
  }

  /** POST /api/oauth/token: authorization_code (PKCE) or refresh_token. */
  async token(ctx: HttpContext) {
    noStore(ctx)
    return this.tokens.exchange(ctx.request.body())
  }

  /** POST /api/oauth/register: dynamic client registration (RFC 7591), 201. */
  async register(ctx: HttpContext) {
    const registration = await this.registry.register(ctx.request.body())
    await this.pruner.prune()
    noStore(ctx)
    ctx.response.status(201)
    return registration
  }

  /** POST /api/oauth/revoke (RFC 7009): always 200, whatever the token. */
  async revoke(ctx: HttpContext) {
    await this.tokens.revoke(ctx.request.body())
    noStore(ctx)
    return ctx.response.status(200).send('')
  }
}
