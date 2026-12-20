import { defineConfig } from '@adonisjs/shield'

const shieldConfig = defineConfig({
  /**
   * Configure CSP policies for your app. Refer documentation
   * to learn more.
   */
  csp: {
    /**
     * Enable the Content-Security-Policy header.
     */
    enabled: false,

    /**
     * Per-resource CSP directives.
     */
    directives: {},

    /**
     * Report violations without blocking resources.
     */
    reportOnly: false,
  },

  /**
   * Configure CSRF protection options. Refer documentation
   * to learn more.
   */
  csrf: {
    /**
     * Enable CSRF token verification for state-changing requests. The SPA
     * reads the XSRF-TOKEN cookie (set on any GET, e.g. /api/v1/auth/me)
     * and Tuyau sends it back as the X-XSRF-TOKEN header.
     */
    enabled: true,

    /**
     * Route patterns to exclude from CSRF checks. The E2E reset route only
     * exists in test/E2E mode (start/routes/e2e.ts). The MCP endpoint and
     * the OAuth endpoints machines POST to are session-less: CSRF does not
     * even run there (app/middleware/shield_middleware.ts); they are listed
     * too so that stays true if that wrapper ever goes. Nothing else.
     */
    exceptRoutes: [
      '/api/test/reset',
      '/mcp',
      '/api/oauth/token',
      '/api/oauth/register',
      '/api/oauth/revoke',
    ],

    /**
     * Expose an encrypted XSRF-TOKEN cookie for frontend HTTP clients.
     */
    enableXsrfCookie: true,

    /**
     * HTTP methods protected by CSRF validation.
     */
    methods: ['POST', 'PUT', 'PATCH', 'DELETE'],
  },

  /**
   * Control how your website should be embedded inside
   * iframes.
   */
  xFrame: {
    /**
     * Enable the X-Frame-Options header.
     */
    enabled: true,

    /**
     * Block all framing attempts. Default value is DENY.
     */
    action: 'DENY',
  },

  /**
   * Force browser to always use HTTPS.
   */
  hsts: {
    /**
     * Enable the Strict-Transport-Security header.
     */
    enabled: true,

    /**
     * HSTS policy duration remembered by browsers.
     */
    maxAge: '180 days',
  },

  /**
   * Disable browsers from sniffing content types and rely only
   * on the response content-type header.
   */
  contentTypeSniffing: {
    /**
     * Enable X-Content-Type-Options: nosniff.
     */
    enabled: true,
  },
})

export default shieldConfig
