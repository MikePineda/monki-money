/**
 * Routes that never create, read or write a session: the MCP endpoint
 * (Bearer tokens only), the OAuth discovery documents and the OAuth
 * endpoints machines call (`/api/oauth/*`: authorize, token, register,
 * revoke). On these routes the session, CSRF (shield) and silent-auth
 * router middleware stand aside (app/middleware/session_middleware.ts,
 * shield_middleware.ts, silent_auth_middleware.ts), so no `Set-Cookie`
 * ever leaves them and a session cookie opens nothing.
 *
 * Decided on the matched route's pattern, never on the raw URL.
 */
export function isSessionlessRoute(pattern: string | undefined): boolean {
  if (!pattern) return false
  return (
    pattern === '/mcp' || pattern.startsWith('/api/oauth/') || pattern.startsWith('/.well-known/')
  )
}
