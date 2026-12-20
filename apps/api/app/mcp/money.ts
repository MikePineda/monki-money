import * as z from 'zod'
import type { Locale } from '@monkimoney/shared'
import { formatCents } from '#domain/money/cents'

/**
 * Every amount a tool answers: integer cents, the currency and the text a
 * person reads (`-$123.45`), so the model never divides or formats.
 */
export const moneySchema = z.object({
  cents: z.number().int().describe('Signed integer cents (negative = money out)'),
  currency: z.string().describe('ISO 4217 code'),
  text: z.string().describe('Ready to read; quote this'),
})

export type Money = z.infer<typeof moneySchema>

/** The number format of each app language (the web formats the same way). */
const NUMBER_LOCALES: Record<Locale, string> = { en: 'en-AU', es: 'es-MX' }

/** Formats cents in the reader's language; `currency` defaults to the household's. */
export function moneyFormatter(locale: Locale, householdCurrency: string) {
  const numberLocale = NUMBER_LOCALES[locale]
  return (cents: number, currency: string = householdCurrency): Money => ({
    cents,
    currency,
    text: formatCents(cents, { locale: numberLocale, currency }),
  })
}

export type MoneyFormatter = ReturnType<typeof moneyFormatter>
