import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { APIRequestContext } from '@playwright/test'
import { LoginPage } from '../pages/login.page.ts'
import { expect, newDevice, signUpOwner, test } from '../support/fixtures.ts'

/**
 * A stand-in OAuth client on 127.0.0.1 (a random port): it registers, sends
 * the browser to authorize with PKCE and a loopback redirect URI, and this
 * tiny listener catches where the consent screen sends the browser back.
 */
async function loopbackListener(): Promise<{
  server: Server
  redirectUri: string
  callback: Promise<URL>
}> {
  let resolve: (url: URL) => void = () => undefined
  const callback = new Promise<URL>((done) => (resolve = done))
  const server = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain' }).end('You can close this tab.')
    resolve(new URL(request.url ?? '/', 'http://127.0.0.1'))
  })
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening))
  const { port } = server.address() as AddressInfo
  return { server, redirectUri: `http://127.0.0.1:${port}/callback`, callback }
}

function pkcePair() {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

/** One JSON-RPC call to /mcp as a 2025-era client (plain fetch, Bearer token, no cookie). */
async function mcp(request: APIRequestContext, token: string, body: Record<string, unknown>) {
  return request.post('/mcp', {
    headers: {
      'authorization': `Bearer ${token}`,
      'accept': 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
    },
    data: { jsonrpc: '2.0', ...body },
  })
}

/** The JSON-RPC message of an /mcp answer (a JSON body or a one-event SSE stream). */
function rpcMessage(text: string): { result?: { isError?: boolean; structuredContent?: unknown } } {
  const trimmed = text.trim()
  if (trimmed.startsWith('{')) {
    return JSON.parse(trimmed)
  }
  return JSON.parse(
    trimmed
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .join('')
  )
}

test.describe('journey: connecting an assistant (MCP connector)', () => {
  test('a client gets read access through the consent screen and loses it on disconnect', async ({
    page,
    browser,
    request,
    baseURL,
  }) => {
    // The person, with a household, signed up on another device.
    const signup = await newDevice(browser, test.info())
    const person = await signUpOwner(signup, { fullName: 'Alex Example' })
    await signup.close()

    const listener = await loopbackListener()
    try {
      // 1. The client registers itself (dynamic client registration).
      const registered = await request.post('/api/oauth/register', {
        data: {
          client_name: 'E2E tool',
          redirect_uris: [listener.redirectUri],
          token_endpoint_auth_method: 'none',
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
        },
      })
      expect(registered.status(), await registered.text()).toBe(201)
      const clientId = ((await registered.json()) as { client_id: string }).client_id

      // 2. It sends the browser to authorize; a guest lands on the login first.
      const { verifier, challenge } = pkcePair()
      const authorize = new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: listener.redirectUri,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state: 'e2e-state-42',
        resource: `${baseURL}/mcp`,
      })
      await page.goto(`/api/oauth/authorize?${authorize}`)
      await expect(page).toHaveURL(/\/login\?returnUrl=%2Fconnect%3Frequest%3Dmm_rq_/)
      await new LoginPage(page).logIn(person.email, person.password)

      // 3. Back on the consent screen with the request intact: a local program.
      await expect(page).toHaveURL(/\/connect\?request=mm_rq_/)
      await expect(page.getByTestId('connect.who')).toContainText('A program on this device')
      await expect(page.getByTestId('connect.host')).toHaveText('127.0.0.1')
      await page.getByTestId('connect.approve').click()

      // 4. The browser lands on the client's listener with code, state and iss.
      const landed = await listener.callback
      expect(landed.pathname).toBe('/callback')
      expect(landed.searchParams.get('state')).toBe('e2e-state-42')
      expect(landed.searchParams.get('iss')).toBe(new URL(baseURL as string).origin)
      const code = landed.searchParams.get('code')
      expect(code).toMatch(/^mm_ac_/)

      // 5. The client trades the code for tokens (PKCE).
      const exchanged = await request.post('/api/oauth/token', {
        form: {
          grant_type: 'authorization_code',
          code: code as string,
          client_id: clientId,
          redirect_uri: listener.redirectUri,
          code_verifier: verifier,
          resource: `${baseURL}/mcp`,
        },
      })
      expect(exchanged.status(), await exchanged.text()).toBe(200)
      const { access_token: token } = (await exchanged.json()) as { access_token: string }

      // 6. The token opens /mcp: initialize, then get_overview.
      const init = await mcp(request, token, {
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'e2e', version: '1.0.0' },
        },
      })
      expect(init.status(), await init.text()).toBe(200)
      const overview = await mcp(request, token, {
        id: 2,
        method: 'tools/call',
        params: { name: 'get_overview', arguments: {} },
      })
      expect(overview.status(), await overview.text()).toBe(200)
      const result = rpcMessage(await overview.text()).result
      expect(result?.isError).toBeFalsy()
      expect(result?.structuredContent).toBeTruthy()

      // 7. Settings > Connections lists it; Disconnect (confirmed) kills the token.
      await page.goto('/settings')
      const section = page.getByTestId('settings.connections')
      await expect(section.getByTestId('connections.list')).toContainText('E2E tool')
      await expect(section.getByTestId('connections.host')).toHaveText('127.0.0.1')
      await section.getByTestId('connections.disconnect').click()
      await page.getByTestId('confirm.yes').click()
      await expect(section.getByTestId('connections.empty')).toBeVisible()

      const after = await mcp(request, token, {
        id: 3,
        method: 'tools/call',
        params: { name: 'get_overview', arguments: {} },
      })
      expect(after.status()).toBe(401)
    } finally {
      listener.server.close()
    }
  })
})
