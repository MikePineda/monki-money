/**
 * Postgres refusing a text it cannot hold: a NUL byte in a text column
 * (character_not_in_repertoire) or `\u0000` in a jsonb one
 * (untranslatable_character). Always the caller's input, never a bug.
 */
const CODES = new Set<unknown>(['22021', '22P05'])

export function isUnstorableText(error: unknown): boolean {
  return CODES.has((error as { code?: unknown } | null)?.code)
}
