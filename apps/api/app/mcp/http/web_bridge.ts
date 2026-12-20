import { Readable } from 'node:stream'
import type { HttpContext } from '@adonisjs/core/http'

/** Hop-by-hop headers and what the door never forwards (the cookie opens nothing here). */
const DROPPED_REQUEST_HEADERS = new Set([
  'cookie',
  'host',
  'connection',
  'content-length',
  'transfer-encoding',
  'keep-alive',
  'upgrade',
])

/**
 * The Adonis request as a web-standard `Request` for the MCP SDK's
 * `fetch` handler. Headers come from `rawHeaders`, as the client sent them
 * (force_json_response_middleware rewrites `Accept` on the parsed copy, and
 * the streamable HTTP transport needs the original). The body is the raw
 * text the body parser kept (`request.raw()`), never its parsed copy, which
 * turns empty strings into null. `origin` is APP_URL's origin: the URL the
 * client called, whatever the proxies in between rewrote.
 */
export function toWebRequest(ctx: HttpContext, origin: string, signal?: AbortSignal): Request {
  const raw = ctx.request.request.rawHeaders
  const headers = new Headers()
  for (let index = 0; index + 1 < raw.length; index += 2) {
    if (!DROPPED_REQUEST_HEADERS.has(raw[index].toLowerCase())) {
      headers.append(raw[index], raw[index + 1])
    }
  }

  const method = ctx.request.method()
  const init: RequestInit = { method, headers, ...(signal ? { signal } : {}) }
  if (method !== 'GET' && method !== 'HEAD') init.body = ctx.request.raw() ?? ''
  return new Request(new URL(ctx.request.url(true), origin), init)
}

/**
 * Whether the body is a JSON array. Judged on the raw text `toWebRequest`
 * forwards, not on the parsed body: the SDK reads JSON under content types
 * the body parser does not. `\s` covers the byte order marks it skips.
 */
export function isBatch(ctx: HttpContext): boolean {
  return /^\s*\[/.test(ctx.request.raw() ?? '')
}

/**
 * Writes a web-standard `Response` back through the Adonis response:
 * status, headers (plus `Cache-Control: no-store`) and body; an SSE body is
 * streamed, anything else sent whole.
 */
export async function sendWebResponse(ctx: HttpContext, response: Response) {
  ctx.response.status(response.status)
  response.headers.forEach((value, name) => {
    if (name !== 'content-length') ctx.response.header(name, value)
  })
  ctx.response.header('Cache-Control', 'no-store')

  const contentType = response.headers.get('content-type') ?? ''
  if (response.body && contentType.startsWith('text/event-stream')) {
    ctx.response.stream(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream))
    return
  }
  const body = await response.text()
  ctx.response.send(body)
}
