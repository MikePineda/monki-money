import type { HttpContext } from '@adonisjs/core/http'

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
}

/**
 * Whether a browser is asking. Read from `rawHeaders`: the API forces its
 * JSON `Accept` on the parsed copy (force_json_response_middleware).
 */
export function wantsHtml(ctx: HttpContext): boolean {
  const raw = ctx.request.request.rawHeaders
  return raw.some(
    (name, index) =>
      index % 2 === 0 && name.toLowerCase() === 'accept' && raw[index + 1].includes('text/html')
  )
}

/**
 * The page a person sees when authorize refuses without a redirect: one
 * translated sentence, no script, no link, nothing the client chose.
 */
export function sendAuthorizeErrorPage(ctx: HttpContext, status: number, message: string) {
  const text = message.replace(/[&<>"]/g, (character) => ESCAPES[character])
  return ctx.response
    .status(status)
    .header('Content-Type', 'text/html; charset=utf-8')
    .header(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"
    )
    .send(
      `<!doctype html>
<html lang="${ctx.i18n.locale}">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>monkimoney</title>
<style>
:root { color-scheme: light dark }
body { font: 1rem/1.5 system-ui, sans-serif; max-width: 26rem; margin: 20vh auto 0; padding: 0 1.5rem }
h1 { font-size: 1.25rem }
</style>
<h1>monkimoney</h1>
<p>${text}</p>
</html>
`
    )
}
