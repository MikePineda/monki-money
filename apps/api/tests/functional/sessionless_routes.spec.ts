import { test } from '@japa/runner'
import router from '@adonisjs/core/services/router'
import { isSessionlessRoute } from '#services/http/sessionless_routes'

/**
 * Every registered route that runs without a session, CSRF or silent auth,
 * as `METHOD pattern`. The rule is a prefix match (`/mcp`, `/api/oauth/`,
 * `/.well-known/`), so a new route under one of those prefixes would skip
 * CSRF silently: it fails here until someone reviews it and adds it.
 */
const REVIEWED_SESSIONLESS_ROUTES = [
  'DELETE /mcp',
  'GET /.well-known/oauth-authorization-server',
  'GET /.well-known/oauth-protected-resource',
  'GET /.well-known/oauth-protected-resource/mcp',
  'GET /api/oauth/authorize',
  'GET /mcp',
  'POST /api/oauth/register',
  'POST /api/oauth/revoke',
  'POST /api/oauth/token',
  'POST /mcp',
]

test.group('Session-less routes', () => {
  test('test_only_the_reviewed_routes_run_without_session_or_csrf', ({ assert }) => {
    const sessionless = Object.values(router.toJSON())
      .flat()
      .filter((route) => isSessionlessRoute(route.pattern))
      .flatMap((route) =>
        route.methods.filter((method) => method !== 'HEAD').map((m) => `${m} ${route.pattern}`)
      )
      .sort()

    assert.deepEqual(sessionless, REVIEWED_SESSIONLESS_ROUTES)
  })

  test('test_the_cookie_api_and_the_spa_keep_their_session', ({ assert }) => {
    for (const pattern of [
      '/api/v1/oauth/requests/:requestId/approve',
      '/api/v1/oauth/connections',
      '/api/v1/oauth/connections/:id',
      '/api/v1/auth/login',
      '/api/health',
      '/mcpx',
      '/api/oauth',
      '*',
    ]) {
      assert.isFalse(isSessionlessRoute(pattern), pattern)
    }
  })
})
