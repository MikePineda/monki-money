import { Exception } from '@adonisjs/core/exceptions'
import type { HttpContext } from '@adonisjs/core/http'

/** Error codes of RFC 6749 §5.2, RFC 7591 §3.2.2 and RFC 8707 §2. */
export type OAuthErrorCode =
  | 'invalid_request'
  | 'invalid_client'
  | 'invalid_grant'
  | 'unauthorized_client'
  | 'unsupported_grant_type'
  | 'invalid_scope'
  | 'invalid_target'
  | 'invalid_redirect_uri'
  | 'invalid_client_metadata'
  | 'temporarily_unavailable'

const STATUS: Partial<Record<OAuthErrorCode, number>> = {
  invalid_client: 401,
  temporarily_unavailable: 503,
}

/**
 * A protocol error of the token or registration endpoint, rendered the way
 * OAuth clients read it: `{ error, error_description }` with `no-store`.
 * The description is for the client's developers (English, never user
 * copy, never a secret). `invalid_client` answers 401,
 * `temporarily_unavailable` 503 with `Retry-After` (seconds), the rest 400.
 */
export class OAuthProtocolError extends Exception {
  constructor(
    readonly error: OAuthErrorCode,
    readonly description: string,
    readonly retryAfterSeconds?: number
  ) {
    super(description, { status: STATUS[error] ?? 400, code: 'E_OAUTH' })
  }

  async handle(error: this, ctx: HttpContext) {
    if (error.retryAfterSeconds !== undefined) {
      ctx.response.header('Retry-After', String(error.retryAfterSeconds))
    }
    ctx.response
      .status(error.status)
      .header('Cache-Control', 'no-store')
      .header('Pragma', 'no-cache')
      .send({ error: error.error, error_description: error.description })
  }
}
