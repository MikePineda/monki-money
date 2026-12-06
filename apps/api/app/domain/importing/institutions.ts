import type { ImportSource } from '@monkimoney/shared'

/**
 * How people type NAB in an account's institution (Settings takes free
 * text), trimmed and case-folded: the NAB importer's known names.
 */
export const NAB_INSTITUTION_NAMES = ['nab', 'national australia bank'] as const

/** The bank each importer reads, as an account's institution names it. */
const IMPORTER_BANKS: Record<ImportSource, string> = { nab_csv: 'NAB' }

/**
 * The bank a file comes from (its importer): staging that file decides
 * every same-bank question for the importing account by it, never by the
 * account's free-text institution.
 */
export function importerBank(source: ImportSource): string {
  return IMPORTER_BANKS[source]
}

/** The importers' known names of each bank: any of a group names the same bank. */
const KNOWN_BANKS: ReadonlyArray<readonly string[]> = [NAB_INSTITUTION_NAMES]

/**
 * One name per bank for an account's institution (free text): trimmed and
 * case-folded, and one of an importer's known names becomes the bank's
 * first one. Empty when the account names no institution.
 */
export function canonicalInstitution(institution: string | null | undefined): string {
  const name = (institution ?? '').trim().toLowerCase()
  const bank = KNOWN_BANKS.find((names) => names.includes(name))
  return bank ? bank[0] : name
}

/**
 * SQL for `canonicalInstitution(<column>)` (same rules, in Postgres), with
 * its bindings: compares accounts' institutions inside a query.
 */
export function canonicalInstitutionSql(column: string): { sql: string; bindings: string[] } {
  const folded = `lower(trim(coalesce(${column}, '')))`
  const bindings: string[] = []
  const cases = KNOWN_BANKS.map((names) => {
    bindings.push(...names, names[0])
    return `WHEN ${folded} IN (${names.map(() => '?').join(', ')}) THEN ?`
  })
  return { sql: `(CASE ${cases.join(' ')} ELSE ${folded} END)`, bindings }
}
