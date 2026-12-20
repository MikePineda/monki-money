/**
 * Calendar days for display. Pure: no Angular. Day-first in both locales
 * (DESIGN.md, Voice): "14 Nov 2026" / "14 nov 2026".
 */
export function formatDay(isoTimestamp: string, locale: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone,
  }).formatToParts(new Date(isoTimestamp))
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? ''
  // Some locales add a dot or "de" to short months; keep the plain form.
  const month = part('month').replace(/\.$/, '')
  return `${part('day')} ${month} ${part('year')}`
}

/**
 * A calendar date ('YYYY-MM-DD', no time) with its weekday, for day-group
 * headers: "Wed 14 Oct" / "mié 14 oct", plus the year when asked. Read in
 * UTC so the device time zone can never move the day.
 */
export function formatWeekdayDate(
  isoDate: string,
  locale: string,
  options: { withYear?: boolean } = {}
): string {
  const [year, month, day] = isoDate.split('-').map(Number) as [number, number, number]
  const parts = new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: options.withYear ? 'numeric' : undefined,
    timeZone: 'UTC',
  }).formatToParts(Date.UTC(year, month - 1, day))
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    (parts.find((item) => item.type === type)?.value ?? '').replace(/\.$/, '')
  const text = `${part('weekday')} ${part('day')} ${part('month')}`
  return options.withYear ? `${text} ${part('year')}` : text
}

/**
 * A 'YYYY-MM-DD' calendar date as short as it reads unambiguously: "3 Nov"
 * in the year of `today` ('YYYY-MM-DD'), "3 Nov 2025" in any other year.
 */
export function formatShortDay(isoDate: string, locale: string, today: string): string {
  const dayMonth = formatDayMonth(isoDate, locale)
  const year = isoDate.slice(0, 4)
  return year === today.slice(0, 4) ? dayMonth : `${dayMonth} ${year}`
}

/** A 'YYYY-MM-DD' calendar date as "5 Oct" / "5 oct" (no weekday, no year). */
export function formatDayMonth(isoDate: string, locale: string): string {
  const [year, month, day] = isoDate.split('-').map(Number) as [number, number, number]
  const parts = new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).formatToParts(Date.UTC(year, month - 1, day))
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    (parts.find((item) => item.type === type)?.value ?? '').replace(/\.$/, '')
  return `${part('day')} ${part('month')}`
}

/**
 * A span of calendar dates, compact: "1–27 Oct", "22 Aug–5 Oct", and with
 * both years when it crosses one ("22 Dec 2025–5 Oct 2026"). Given `today`
 * ('YYYY-MM-DD'), a span inside another year than today's ends with its
 * year ("1–27 Oct 2025"), so it never reads as this year.
 */
export function formatDateRange(
  from: string,
  to: string,
  locale: string,
  options: { today?: string } = {}
): string {
  const year = (date: string) => date.slice(0, 4)
  if (year(from) !== year(to)) {
    return `${formatDayMonth(from, locale)} ${year(from)}–${formatDayMonth(to, locale)} ${year(to)}`
  }
  const suffix =
    options.today !== undefined && year(options.today) !== year(to) ? ` ${year(to)}` : ''
  if (from === to) {
    return `${formatDayMonth(from, locale)}${suffix}`
  }
  if (from.slice(0, 7) === to.slice(0, 7)) {
    return `${Number(from.slice(8, 10))}–${formatDayMonth(to, locale)}${suffix}`
  }
  return `${formatDayMonth(from, locale)}–${formatDayMonth(to, locale)}${suffix}`
}
