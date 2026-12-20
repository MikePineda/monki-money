/**
 * RFC 8707: a `resource` sent to the authorization or token endpoint must
 * name the MCP endpoint. Compared as strings, tolerating one trailing slash
 * (some clients normalise `https://host/mcp` to `https://host/mcp/`); a
 * query or a fragment never matches.
 */
export function sameResource(given: string, resource: string): boolean {
  if (given.includes('?') || given.includes('#')) return false
  const strip = (value: string) => (value.endsWith('/') ? value.slice(0, -1) : value)
  return strip(given) === strip(resource)
}
