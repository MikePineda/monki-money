import type { I18n } from '@adonisjs/i18n'
import { isLocale, type Locale } from '@monkimoney/shared'
import i18nManager from '@adonisjs/i18n/services/main'
import type { McpPrincipal } from '#mcp/principal'
import { resolveLocale } from '#domain/i18n/resolve_locale'
import { moneyFormatter, type MoneyFormatter } from '#mcp/money'

/** What every tool reads besides its arguments: who asks, in which language and currency. */
export interface ToolContext {
  principal: McpPrincipal
  /** The reader's language (stored per-language content is keyed by it). */
  locale: Locale
  /** Translations in that language (system category names). */
  i18n: I18n
  money: MoneyFormatter
}

/**
 * The language of a tool call: the API's order (user -> browser ->
 * household -> default) without a browser, since a model sends no
 * Accept-Language.
 */
export function principalLocale(principal: McpPrincipal): Locale {
  const locale = resolveLocale({
    userLocale: principal.user.locale,
    householdLocale: principal.household.locale,
    defaultLocale: i18nManager.defaultLocale,
    supported: i18nManager.supportedLocales(),
  })
  return isLocale(locale) ? locale : 'en'
}

export function toolContext(principal: McpPrincipal): ToolContext {
  const locale = principalLocale(principal)
  return {
    principal,
    locale,
    i18n: i18nManager.locale(locale),
    money: moneyFormatter(locale, principal.household.currencyCode),
  }
}
