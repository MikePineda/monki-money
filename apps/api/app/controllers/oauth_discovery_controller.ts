import app from '@adonisjs/core/services/app'
import type { HttpContext } from '@adonisjs/core/http'
import { oauthUrls, SUPPORTED_SCOPES } from '#services/oauth/oauth_config'
import { buildOAuthProtectedResourceMetadata } from '@modelcontextprotocol/server'

/** Never cached by a CDN: the kill switch must take effect at once. */
function discoveryHeaders(ctx: HttpContext) {
  ctx.response.header('Cache-Control', 'no-store')
  ctx.response.header('CDN-Cache-Control', 'no-store')
}

/**
 * OAuth discovery at the root of the origin, always JSON (never the SPA):
 * RFC 8414 authorization server metadata and RFC 9728 protected resource
 * metadata for /mcp. Everything is derived from APP_URL.
 */
export default class OauthDiscoveryController {
  /** GET /.well-known/oauth-authorization-server */
  async authorizationServer(ctx: HttpContext) {
    discoveryHeaders(ctx)
    return authorizationServerMetadata()
  }

  /** GET /.well-known/oauth-protected-resource[/mcp] */
  async protectedResource(ctx: HttpContext) {
    discoveryHeaders(ctx)
    const urls = oauthUrls()
    return {
      ...buildOAuthProtectedResourceMetadata({
        oauthMetadata: authorizationServerMetadata(),
        resourceServerUrl: new URL(urls.resource),
        scopesSupported: SUPPORTED_SCOPES,
        resourceName: 'monkimoney',
        // HTTPS is enforced in production; local runs and tests use http.
        dangerouslyAllowInsecureIssuerUrl: !app.inProduction,
      }),
      bearer_methods_supported: ['header'],
    }
  }
}

function authorizationServerMetadata() {
  const urls = oauthUrls()
  return {
    issuer: urls.issuer,
    authorization_endpoint: urls.authorize,
    token_endpoint: urls.token,
    registration_endpoint: urls.register,
    revocation_endpoint: urls.revoke,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: SUPPORTED_SCOPES,
    authorization_response_iss_parameter_supported: true,
  }
}
