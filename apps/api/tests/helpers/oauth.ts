import env from '#start/env'
import type User from '#models/user'
import OauthGrant from '#models/oauth_grant'
import { createHash, randomBytes } from 'node:crypto'
import type { ApiClient, ApiResponse } from '@japa/api-client'

/** APP_URL's origin (.env.test: the Japa server, http://127.0.0.1:3333). */
export const ORIGIN = new URL(env.get('APP_URL')).origin
export const RESOURCE = `${ORIGIN}/mcp`
export const RESOURCE_METADATA = `${ORIGIN}/.well-known/oauth-protected-resource/mcp`
/** Where the Japa HTTP server really listens (APP_URL is the public URL, not always the same). */
export const SERVER_MCP_URL = `http://${env.get('HOST')}:${env.get('PORT')}/mcp`
export const CLAUDE_CALLBACK = 'https://claude.ai/api/mcp/auth_callback'

/** A fresh PKCE verifier and its S256 challenge. */
export function pkcePair() {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

/** Registers a public client (Claude's callback by default); answers the parsed body. */
export async function registerClient(
  client: ApiClient,
  body: Record<string, unknown> = {}
): Promise<{ client_id: string; redirect_uris: string[] }> {
  const response = await client.post('/api/oauth/register').json({
    client_name: 'Claude',
    redirect_uris: [CLAUDE_CALLBACK],
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    ...body,
  })
  response.assertStatus(201)
  return response.body()
}

export interface AuthorizeParams {
  clientId: string
  redirectUri?: string
  challenge?: string | null
  method?: string | null
  state?: string | null
  resource?: string | null
  responseType?: string
  scope?: string
}

/** The query string of an authorize request (null leaves a parameter out). */
export function authorizeQuery(params: AuthorizeParams) {
  const query = new URLSearchParams()
  const set = (key: string, value: string | null | undefined) => {
    if (value !== null && value !== undefined) query.set(key, value)
  }
  set('response_type', params.responseType ?? 'code')
  set('client_id', params.clientId)
  set('redirect_uri', params.redirectUri ?? CLAUDE_CALLBACK)
  set('code_challenge', params.challenge === undefined ? pkcePair().challenge : params.challenge)
  set('code_challenge_method', params.method === undefined ? 'S256' : params.method)
  set('state', params.state === undefined ? 'state-123' : params.state)
  set('resource', params.resource === undefined ? RESOURCE : params.resource)
  set('scope', params.scope)
  return query.toString()
}

/** GET /api/oauth/authorize without following the redirect. */
export function authorize(client: ApiClient, params: AuthorizeParams) {
  return client.get(`/api/oauth/authorize?${authorizeQuery(params)}`).redirects(0)
}

/** Parks an authorize request and answers the request id of `/connect?request=`. */
export async function parkRequest(client: ApiClient, params: AuthorizeParams): Promise<string> {
  const response = await authorize(client, params)
  response.assertStatus(302)
  const location = new URL(response.header('location')!)
  if (location.pathname !== '/connect') throw new Error(`Not parked: ${location}`)
  return location.searchParams.get('request')!
}

/**
 * Approves a parked request as `user` and answers the redirect URL with the
 * code. `body` is the consent screen's (`{ write, import }`); none by default.
 */
export async function approve(
  client: ApiClient,
  user: User,
  requestId: string,
  body?: Record<string, unknown>
): Promise<URL> {
  const request = client
    .post(`/api/v1/oauth/requests/${encodeURIComponent(requestId)}/approve`)
    .actingAs(user)
  if (body) request.json(body)
  const response = await request
  response.assertStatus(200)
  return new URL(response.body().data.redirectUrl)
}

export interface TokenPair {
  access_token: string
  refresh_token: string
  expires_in: number
  scope: string
  token_type: string
}

/** POST /api/oauth/token, form-encoded. */
export function tokenRequest(client: ApiClient, form: Record<string, string>) {
  return client.post('/api/oauth/token').form(form)
}

export interface Connection {
  clientId: string
  tokens: TokenPair
  grant: OauthGrant
  verifier: string
}

/** The whole dance for `user`: register, authorize, approve, exchange the code. */
export async function connect(
  client: ApiClient,
  user: User,
  options: {
    redirectUri?: string
    clientName?: string
    write?: boolean
    import?: boolean
    scope?: string
  } = {}
): Promise<Connection> {
  const redirectUri = options.redirectUri ?? CLAUDE_CALLBACK
  const registered = await registerClient(client, {
    redirect_uris: [redirectUri],
    client_name: options.clientName ?? 'Claude',
  })
  const { verifier, challenge } = pkcePair()
  const requestId = await parkRequest(client, {
    clientId: registered.client_id,
    redirectUri,
    challenge,
    scope: options.scope,
  })
  const switches = {
    ...(options.write === undefined ? {} : { write: options.write }),
    ...(options.import === undefined ? {} : { import: options.import }),
  }
  const redirect = await approve(
    client,
    user,
    requestId,
    Object.keys(switches).length === 0 ? undefined : switches
  )
  const response = await tokenRequest(client, {
    grant_type: 'authorization_code',
    code: redirect.searchParams.get('code')!,
    client_id: registered.client_id,
    redirect_uri: redirectUri,
    code_verifier: verifier,
    resource: RESOURCE,
  })
  response.assertStatus(200)
  const grant = await OauthGrant.query()
    .where('user_id', user.id)
    .orderBy('id', 'desc')
    .firstOrFail()
  return { clientId: registered.client_id, tokens: response.body(), grant, verifier }
}

/** JSON-RPC bodies of a 2025-era (legacy) exchange. */
export const rpc = {
  initialize: (id = 1) => ({
    jsonrpc: '2.0',
    id,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'japa', version: '1.0.0' },
    },
  }),
  toolsList: (id = 2) => ({ jsonrpc: '2.0', id, method: 'tools/list', params: {} }),
  callTool: (name: string, args: Record<string, unknown> = {}, id = 3) => ({
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name, arguments: args },
  }),
}

/** POST /mcp as a 2025-era client would (both Accept types, JSON body). */
export function mcpPost(client: ApiClient, body: unknown, token?: string) {
  const request = client
    .post('/mcp')
    .header('accept', 'application/json, text/event-stream')
    .header('mcp-protocol-version', '2025-06-18')
    .json(body)
  if (token) request.header('authorization', `Bearer ${token}`)
  return request
}

/**
 * The JSON-RPC message of a /mcp answer, whether the SDK answered with a
 * JSON body or a one-event SSE stream.
 */
export function rpcResult(text: string): any {
  const trimmed = text.trim()
  if (trimmed.startsWith('{')) return JSON.parse(trimmed)
  const data = trimmed
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .join('')
  return JSON.parse(data)
}

/** Awaits a request and asserts its status (answers the response). */
export async function expectStatus(request: PromiseLike<ApiResponse>, status: number) {
  const response = await request
  response.assertStatus(status)
  return response
}
