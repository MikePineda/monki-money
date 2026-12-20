import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { APP_LANGS } from '../../domain/locale'

/**
 * The voice rules of docs/design/DESIGN.md (Brand & Style, Voice) that a
 * machine can check, on the catalogues the voice pass covered: no
 * exclamation marks, no emoji, and the app never speaks in the first person.
 * A key filter narrows a scope to the part that was reviewed.
 */
const webRoot = process.cwd()

const SCOPES: { dir: string; keys?: RegExp }[] = [
  { dir: 'src/app/features/month/i18n', keys: /^(empty|install|committed)\./ },
  { dir: 'src/app/features/goals/i18n', keys: /^(empty|detail\.atTarget)\./ },
  { dir: 'src/app/features/settings/notifications/i18n' },
  { dir: 'src/app/features/onboarding/i18n' },
  { dir: 'src/app/features/auth/i18n', keys: /\.title$/ },
  { dir: 'src/app/features/import/i18n', keys: /^result\./ },
]

const FIRST_PERSON: Record<string, RegExp> = {
  en: /\b(I|I'm|I've|[Ww]e|[Ww]e're|[Ww]e'll|[Ww]e've|[Oo]urs?|[Uu]s)\b/,
  es: /\b(encontramos|enviamos|enviaremos|avisamos|recordamos|cerramos|nosotros|nuestr[oa]s?)\b/i,
}

type Catalog = Record<string, unknown>

function flatten(catalog: Catalog, prefix = ''): [string, string][] {
  return Object.entries(catalog).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key
    return value !== null && typeof value === 'object'
      ? flatten(value as Catalog, path)
      : [[path, String(value)] as [string, string]]
  })
}

function strings(dir: string, lang: string, keys?: RegExp): [string, string][] {
  const catalog = JSON.parse(readFileSync(join(webRoot, dir, `${lang}.json`), 'utf8')) as Catalog
  return flatten(catalog).filter(([key]) => !keys || keys.test(key))
}

describe('i18n voice', () => {
  for (const { dir, keys } of SCOPES) {
    for (const lang of APP_LANGS) {
      describe(`${dir} (${lang})`, () => {
        const texts = strings(dir, lang, keys)

        it('test_the_reviewed_part_is_not_empty', () => {
          expect(texts.length).toBeGreaterThan(0)
        })

        it('test_has_no_exclamation_marks_and_no_emoji', () => {
          const loud = texts.filter(([, text]) => /[!¡]|\p{Extended_Pictographic}/u.test(text))
          expect(loud).toEqual([])
        })

        it('test_never_speaks_in_the_first_person', () => {
          const firstPerson = texts.filter(([, text]) => FIRST_PERSON[lang].test(text))
          expect(firstPerson).toEqual([])
        })
      })
    }
  }
})
