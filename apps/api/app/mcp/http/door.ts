import logger from '@adonisjs/core/services/logger'
import limiter from '@adonisjs/limiter/services/main'
import type { HttpContext } from '@adonisjs/core/http'
import type { McpPrincipal } from '#mcp/principal'
import { createMcpServer } from '#mcp/server_factory'
import { ForbiddenOrigin } from '#exceptions/errors'
import { oauthUrls } from '#services/oauth/oauth_config'
import { isBatch, sendWebResponse, toWebRequest } from '#mcp/http/web_bridge'
import TokenService, { AccessTokenRejected } from '#services/oauth/token_service'
import {
  type AuthInfo,
  bearerAuthChallengeResponse,
  createMcpHandler,
  OAuthError,
  OAuthErrorCode,
  type OAuthTokenVerifier,
  verifyBearerToken,
} from '@modelcontextprotocol/server'

/** Calls per minute one grant may make to /mcp. */
export const MCP_CALLS_PER_MINUTE_PER_GRANT = 120

/** Scope every /mcp call needs (tools may ask for more per operation). */
const REQUIRED_SCOPES = ['read']

/**
 * The principal of each verified request, keyed by the `AuthInfo` object
 * handed to the SDK (which passes that same object to the factory).
 */
const principals = new WeakMap<AuthInfo, McpPrincipal>()

/**
 * One stateless handler for the process: a fresh server per request from
 * `createMcpServer(principal)`. Modern (2026-07-28) exchanges answer JSON
 * (`responseMode: 'json'`); 2025-era clients (`initialize`) are served by
 * the SDK's stateless legacy fallback, which answers GET/DELETE with 405.
 */
const handler = createMcpHandler(
  ({ authInfo }) => {
    const principal = authInfo ? principals.get(authInfo) : undefined
    if (!principal) throw new Error('MCP request without a verified principal')
    return createMcpServer(principal)
  },
  {
    legacy: 'stateless',
    responseMode: 'json',
    onerror: (error) => logger.debug({ err: error }, 'mcp: request rejected by the SDK'),
  }
)

/**
 * The /mcp door. The SDK handler verifies nothing, so every check is here,
 * in front of it:
 *
 * 1. An `Origin` header, when present, must be APP_URL's origin (403).
 * 2. Only `Authorization: Bearer <access token>` opens it: the session
 *    cookie is never read (the route runs without the session middleware
 *    and the header is not forwarded). A missing, unknown, expired or
 *    revoked token, or a refresh token, answers 401 with the RFC 9728
 *    challenge pointing at the protected resource metadata.
 * 3. The person behind the grant is resolved again on every call
 *    (resolveGrantPrincipal: session version, household, verified email,
 *    household active).
 * 4. One JSON-RPC message per request: the SDK would run a batch of 100
 *    calls as one request of the rate limit (400; the 2025-06-18 protocol
 *    removed batches).
 * 5. Per-grant rate limit, then the request is bridged to the handler. How
 *    many tools one grant, and the whole process, run at once is bounded
 *    in app/mcp/tool_slots.ts.
 *
 * A failure that is not the caller's answers 500 and is logged here (the
 * SDK swallows it): the error only, never the token or the arguments.
 */
export async function serveMcp(ctx: HttpContext) {
  const urls = oauthUrls()

  const origin = ctx.request.header('origin')
  if (origin !== undefined && origin !== urls.origin) throw new ForbiddenOrigin()

  const tokens = new TokenService()
  let principal: McpPrincipal | undefined
  const verifier: OAuthTokenVerifier = {
    async verifyAccessToken(token) {
      try {
        const access = await tokens.authenticate(token)
        principal = access.principal
        return {
          token,
          clientId: access.clientId,
          // The grant's scopes as they are now (resolved from its row on
          // this very call), the same list the tools check.
          scopes: [...access.principal.scopes],
          expiresAt: access.expiresAt,
          resource: new URL(urls.resource),
          extra: { grantId: access.principal.grantId },
        }
      } catch (error) {
        if (error instanceof AccessTokenRejected) {
          throw new OAuthError(OAuthErrorCode.InvalidToken, error.message)
        }
        throw error
      }
    },
  }

  let authInfo: AuthInfo
  try {
    authInfo = await verifyBearerToken(ctx.request.header('authorization'), {
      verifier,
      requiredScopes: REQUIRED_SCOPES,
      resourceMetadataUrl: urls.resourceMetadata,
      expectedResource: new URL(urls.resource),
    })
  } catch (error) {
    if (!(error instanceof OAuthError)) {
      ctx.logger.error({ err: error }, 'mcp: could not check the access token')
    }
    return sendWebResponse(
      ctx,
      bearerAuthChallengeResponse(error, {
        requiredScopes: REQUIRED_SCOPES,
        resourceMetadataUrl: urls.resourceMetadata,
      })
    )
  }
  if (!principal) throw new Error('Bearer verification passed without a principal')

  if (isBatch(ctx)) {
    ctx.response.status(400).header('Cache-Control', 'no-store')
    return ctx.response.send({
      jsonrpc: '2.0',
      error: { code: -32600, message: 'Batches are not supported: send one message per request' },
      id: null,
    })
  }

  await limiter
    .use({ requests: MCP_CALLS_PER_MINUTE_PER_GRANT, duration: '1 minute' })
    .consume(`mcp_grant_${principal.grantId}`)

  principals.set(authInfo, principal)
  // The client went away before the answer: cancel the exchange.
  const aborted = new AbortController()
  const nodeResponse = ctx.response.response
  nodeResponse.once('close', () => {
    if (!nodeResponse.writableFinished) aborted.abort()
  })
  const response = await handler.fetch(toWebRequest(ctx, urls.origin, aborted.signal), {
    authInfo,
  })
  return sendWebResponse(ctx, response)
}
