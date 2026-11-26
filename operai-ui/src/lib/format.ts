import { resolveLocale } from './i18n'
import type { Locale } from './i18n'

/**
 * The suite's formatters (INC-26, INC-27): one way to show a date, a time, an
 * amount and a number, on `Intl`. Display only — APIs exchange ISO 8601 dates
 * and integer minor units (ADR 20260720-mileage-rate-money-precision-integer-micros); never parse what these return.
 *
 *   formatDate('2026-10-31')            31.10.2026   (both languages)
 *   formatDateTime('2026-10-31T14:05Z') 31.10.2026 15:05
 *   formatTime('2026-10-31T14:05Z')     15:05        (24-hour, both languages)
 *   formatDateTimeRange(start, end)     27.11.2026 10:00–11:00   (one day: the date once)
 *                                       27.11.2026 23:00–28.11.2026 01:00   (across midnight: both in full)
 *   formatWeekday('2026-11-26')         Thursday / giovedì
 *   formatDateLong('2026-10-31')        31 October 2026 / 31 ottobre 2026
 *   formatMonth('2026-03')              March 2026 / marzo 2026
 *   formatRelative(date)                3 hours ago / 3 ore fa (a week or older: formatDate)
 *   formatMoney(1234550, 'EUR')         EUR 12,345.50 / 12.345,50 EUR
 *   formatAmount(1234550)               12,345.50 / 12.345,50
 *   formatNumber(0.3, { style: 'percent' })
 *
 * Numeric dates are day.month.year in both languages, as Rimborsi and
 * Inventory already showed them (wellD works in Italy and Switzerland; a
 * slash date is ambiguous for anyone used to the US order). Numbers follow the
 * language: Italian uses a decimal comma and groups thousands with a dot
 * from five digits up (CLDR: 1234,50 but 12.345,50). A negative
 * value gets a real minus sign (U+2212), not a hyphen.
 */

const NUMBER_LOCALE: Record<Locale, string> = { en: 'en-GB', it: 'it-IT' }

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/

/** A Date for an ISO string; a date-only string is the calendar day, never shifted by the time zone. */
const toDate = (value: string | Date): Date => {
  if (value instanceof Date) return value
  const dateOnly = DATE_ONLY.exec(value)
  return dateOnly ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3])) : new Date(value)
}

const pad = (n: number) => String(n).padStart(2, '0')

const minus = (text: string) => text.replace(/^-|(?<=\s)-/, '−')

export function formatDate(value: string | Date): string {
  const date = toDate(value)
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()}`
}

export function formatDateTime(value: string | Date): string {
  const date = toDate(value)
  return `${formatDate(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const validDate = (name: string, value: string | Date): Date => {
  const date = toDate(value)
  if (Number.isNaN(date.getTime())) throw new TypeError(`${name}: expected an ISO date or a Date, got ${String(value)}`)
  return date
}

const clock = (date: Date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`

/**
 * The time of day on its own, 24-hour, in the viewer's time zone: "15:05", the same in both
 * languages. An invalid value throws a TypeError, so a bad value never shows as "NaN:NaN".
 */
export function formatTime(value: string | Date): string {
  return clock(validDate('formatTime', value))
}

/**
 * A planned time span: "27.11.2026 10:00–11:00" when it starts and ends on the same calendar day
 * (in the viewer's time zone), otherwise both ends in full, "27.11.2026 23:00–28.11.2026 01:00".
 * The separator is an en dash with no spaces. An invalid value throws a TypeError.
 */
export function formatDateTimeRange(start: string | Date, end: string | Date): string {
  const from = validDate('formatDateTimeRange', start)
  const to = validDate('formatDateTimeRange', end)
  const sameDay = formatDate(from) === formatDate(to)
  return `${formatDateTime(from)}–${sameDay ? clock(to) : formatDateTime(to)}`
}

/** The day of the week in the language: "Thursday" / "giovedì". An invalid value throws a TypeError. */
export function formatWeekday(value: string | Date, locale: Locale = resolveLocale()): string {
  return new Intl.DateTimeFormat(NUMBER_LOCALE[locale], { weekday: 'long' }).format(validDate('formatWeekday', value))
}

export function formatDateLong(value: string | Date, locale: Locale = resolveLocale()): string {
  return new Intl.DateTimeFormat(NUMBER_LOCALE[locale], { day: 'numeric', month: 'long', year: 'numeric' }).format(
    toDate(value),
  )
}

const YEAR_MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/

/**
 * A month on its own: "March 2026" / "marzo 2026". Takes an API month (`YYYY-MM`), a
 * date-only or full ISO string, or a Date (its local month). Anything else throws a
 * TypeError, like the money formatters, so a bad value never shows as "Invalid Date".
 */
export function formatMonth(value: string | Date, locale: Locale = resolveLocale()): string {
  const yearMonth = typeof value === 'string' ? YEAR_MONTH.exec(value) : null
  const date = yearMonth ? new Date(Number(yearMonth[1]), Number(yearMonth[2]) - 1, 1) : toDate(value)
  if (Number.isNaN(date.getTime()))
    throw new TypeError(`formatMonth: expected YYYY-MM, an ISO date or a Date, got ${String(value)}`)
  return new Intl.DateTimeFormat(NUMBER_LOCALE[locale], { month: 'long', year: 'numeric' }).format(date)
}

const RELATIVE_STEPS: ReadonlyArray<[Intl.RelativeTimeFormatUnit, number]> = [
  ['second', 60],
  ['minute', 60],
  ['hour', 24],
  ['day', 7],
]

/** "3 hours ago" / "3 ore fa"; anything a week or older is a plain date. */
export function formatRelative(value: string | Date, now: Date = new Date(), locale: Locale = resolveLocale()): string {
  let delta = (toDate(value).getTime() - now.getTime()) / 1000
  const format = new Intl.RelativeTimeFormat(NUMBER_LOCALE[locale], { numeric: 'auto' })
  for (const [unit, size] of RELATIVE_STEPS) {
    if (Math.abs(delta) < size) return format.format(Math.round(delta), unit)
    delta /= size
  }
  return formatDate(value)
}

const assertMinorUnits = (name: string, minor: number) => {
  if (!Number.isSafeInteger(minor)) throw new TypeError(`${name}: expected integer minor units, got ${minor}`)
}

/** An amount with its ISO currency code. `minor` is integer cents (ADR 20260720-mileage-rate-money-precision-integer-micros). */
export function formatMoney(minor: number, currency: string, locale: Locale = resolveLocale()): string {
  assertMinorUnits('formatMoney', minor)
  return minus(
    new Intl.NumberFormat(NUMBER_LOCALE[locale], { style: 'currency', currency, currencyDisplay: 'code' }).format(
      minor / 100,
    ),
  ).replace(/[\u00a0\u202f]/g, ' ')
}

/** An amount without a currency, for a cell or field whose currency is shown beside it. */
export function formatAmount(minor: number, locale: Locale = resolveLocale()): string {
  assertMinorUnits('formatAmount', minor)
  return minus(
    new Intl.NumberFormat(NUMBER_LOCALE[locale], { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(
      minor / 100,
    ),
  )
}

/** Any other number: a count, a percentage (`{ style: 'percent' }`), a duration in days. */
export function formatNumber(
  value: number,
  options: Intl.NumberFormatOptions = {},
  locale: Locale = resolveLocale(),
): string {
  return minus(new Intl.NumberFormat(NUMBER_LOCALE[locale], options).format(value))
}

export type DurationStyle = 'clock' | 'spoken' | 'short'

type DurationFormatCtor = new (
  locale: string,
  options: { style: 'long'; secondsDisplay?: 'always' },
) => { format(duration: { hours: number; minutes: number; seconds: number }): string }

/**
 * A length of time given in milliseconds. Whole seconds only (the remainder is
 * dropped, as a clock does); a negative duration is shown as zero and a
 * non-finite one throws, like the money formatters.
 *
 *   formatDuration(3_723_000, { style: 'clock' })    01:02:03   (hours are never capped: 100:00:00)
 *   formatDuration(3_723_000, { style: 'spoken' })   1 hour, 2 minutes, 3 seconds / 1 ora, 2 minuti e 3 secondi
 *   formatDuration(9_000_000, { style: 'short' })    2 h 30   (7_200_000: 2 h; 1_800_000: 30 min; 7_500_000: 2 h 05)
 *
 * `clock` is for a timer, a segment time or a citation; `spoken` is for an
 * `aria-label` or a sentence. Spoken uses `Intl.DurationFormat` where the
 * browser has it and the same words from `Intl.NumberFormat` units otherwise.
 * `short` is for a list or a total of hours worked (specs/20261112-time-tracking): whole minutes, the
 * remainder dropped; the minutes after the hours are padded ("2 h 05") so they never
 * read as a decimal; hours are never capped and are grouped like any number in the
 * language. The same text in both languages, since "h" and "min" are one symbol in each.
 * A screen reader may say "h" as a letter, so give it the `spoken` form as an `aria-label`.
 */
export function formatDuration(
  ms: number,
  options: { style: DurationStyle },
  locale: Locale = resolveLocale(),
): string {
  if (!Number.isFinite(ms)) throw new TypeError(`formatDuration: expected a finite number of milliseconds, got ${ms}`)
  const total = Math.floor(Math.max(0, ms) / 1000)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  if (options.style === 'clock') return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`
  if (options.style === 'short') {
    if (hours === 0) return `${minutes} min`
    const shownHours = `${formatNumber(hours, {}, locale)} h`
    return minutes === 0 ? shownHours : `${shownHours} ${pad(minutes)}`
  }

  const intlLocale = NUMBER_LOCALE[locale]
  const DurationFormat = (Intl as unknown as { DurationFormat?: DurationFormatCtor }).DurationFormat
  if (DurationFormat) {
    // An all-zero duration formats as an empty string unless seconds are forced.
    const zero = total === 0
    return new DurationFormat(
      intlLocale,
      zero ? { style: 'long', secondsDisplay: 'always' } : { style: 'long' },
    ).format({
      hours,
      minutes,
      seconds,
    })
  }
  const parts: Array<[number, 'hour' | 'minute' | 'second']> = [
    [hours, 'hour'],
    [minutes, 'minute'],
    [seconds, 'second'],
  ]
  const words = parts
    .filter(([value, unit]) => value > 0 || (total === 0 && unit === 'second'))
    .map(([value, unit]) =>
      new Intl.NumberFormat(intlLocale, { style: 'unit', unit, unitDisplay: 'long' }).format(value),
    )
  return new Intl.ListFormat(intlLocale, { type: 'unit', style: 'long' }).format(words)
}
