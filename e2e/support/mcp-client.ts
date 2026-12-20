import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, type APIRequestContext } from '@playwright/test'

/**
 * A stand-in OAuth client on 127.0.0.1 (a random port): it registers, sends
 * the browser to authorize with PKCE and a loopback redirect URI, and this
 * tiny listener catches where the consent screen sends the browser back.
 */
export async function loopbackListener(): Promise<{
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

export function pkcePair() {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

/** One JSON-RPC call to /mcp as a 2025-era client (plain fetch, Bearer token, no cookie). */
export async function mcp(
  request: APIRequestContext,
  token: string,
  body: Record<string, unknown>
) {
  return request.post('/mcp', {
    headers: {
      'authorization': `Bearer ${token}`,
      'accept': 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
    },
    data: { jsonrpc: '2.0', ...body },
  })
}

export interface ToolResult {
  isError?: boolean
  structuredContent?: unknown
  content?: { type: string; text?: string }[]
}

/** The JSON-RPC message of an /mcp answer (a JSON body or a one-event SSE stream). */
export function rpcMessage(text: string): { result?: ToolResult } {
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

/** The text blocks of a tool result, joined: where a refusal says why. */
export function resultText(result: ToolResult | undefined): string {
  return (result?.content ?? []).map((block) => block.text ?? '').join('\n')
}

/** Registers a client for `redirectUri`, parks an authorize request, answers `/connect?request=`. */
export async function parkedRequest(request: APIRequestContext, redirectUri: string, name: string) {
  const registered = await request.post('/api/oauth/register', {
    data: { client_name: name, redirect_uris: [redirectUri] },
  })
  expect(registered.status(), await registered.text()).toBe(201)
  const { client_id: clientId } = (await registered.json()) as { client_id: string }
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    code_challenge_method: 'S256',
    state: 'qa',
  })
  const parked = await request.get(`/api/oauth/authorize?${query}`, { maxRedirects: 0 })
  expect(parked.status()).toBe(302)
  const location = new URL(parked.headers()['location'] as string)
  return `${location.pathname}${location.search}`
}
