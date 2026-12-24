/**
 * True when `text` contains `query`, whatever the letter case: the
 * in-memory twin of the ledger search's `ILIKE '%query%'` (wildcards
 * taken literally). Nothing matches a missing text.
 */
export function containsText(text: string | null | undefined, query: string): boolean {
  if (!text) return false
  return text.toLowerCase().includes(query.toLowerCase())
}
