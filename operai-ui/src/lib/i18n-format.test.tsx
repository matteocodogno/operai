import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { Icon, ICON_NAMES } from '../components/Icon'
import { STATUS, StatusBadge } from '../components/StatusBadge'
import { Tabs, tabPanelProps } from '../components/Tabs'
import {
  formatAmount,
  formatDate,
  formatDateLong,
  formatDateTime,
  formatDateTimeRange,
  formatDuration,
  formatMoney,
  formatMonth,
  formatNumber,
  formatRelative,
  formatTime,
  formatWeekday,
} from './format'
import { catalogGaps, resolveLocale, selectStrings } from './i18n'

afterEach(() => {
  cleanup()
  document.documentElement.removeAttribute('lang')
  vi.unstubAllGlobals()
})

describe('formatters', () => {
  it('shows numeric dates as day.month.year in both languages, never shifting a date-only value', () => {
    expect(formatDate('2026-10-31')).toBe('31.10.2026')
    expect(formatDate('2026-01-01')).toBe('01.01.2026')
    expect(formatDateTime(new Date(2026, 9, 31, 9, 5))).toBe('31.10.2026 09:05')
  })

  it('writes long dates and relative times in the language', () => {
    expect(formatDateLong('2026-10-31', 'en')).toBe('31 October 2026')
    expect(formatDateLong('2026-10-31', 'it')).toBe('31 ottobre 2026')
    const now = new Date(2026, 9, 31, 12, 0)
    expect(formatRelative(new Date(2026, 9, 31, 9, 0), now, 'en')).toBe('3 hours ago')
    expect(formatRelative(new Date(2026, 9, 31, 9, 0), now, 'it')).toBe('3 ore fa')
    expect(formatRelative(new Date(2026, 9, 20), now, 'en')).toBe('20.10.2026')
  })

  it('writes a month in the language, from YYYY-MM, an ISO date or a Date', () => {
    expect(formatMonth('2026-03', 'en')).toBe('March 2026')
    expect(formatMonth('2026-03', 'it')).toBe('marzo 2026')
    expect(formatMonth('2026-12', 'en')).toBe('December 2026')
    expect(formatMonth('2026-01', 'it')).toBe('gennaio 2026')
    expect(formatMonth(new Date(2026, 2, 31, 23, 59), 'en')).toBe('March 2026')
    expect(formatMonth(new Date(2026, 2, 1), 'it')).toBe('marzo 2026')
    // a date-only string is the calendar day, never shifted into the neighbouring month by the time zone
    expect(formatMonth('2026-03-01', 'en')).toBe('March 2026')
    expect(formatMonth('2026-03-31', 'it')).toBe('marzo 2026')
  })

  it('follows <html lang> when no language is given, and refuses a value that is not a month', () => {
    document.documentElement.setAttribute('lang', 'it')
    expect(formatMonth('2026-03')).toBe('marzo 2026')
    expect(() => formatMonth('2026-13')).toThrow(TypeError)
    expect(() => formatMonth('March')).toThrow(TypeError)
    expect(() => formatMonth('')).toThrow(TypeError)
    expect(() => formatMonth(new Date(Number.NaN))).toThrow(TypeError)
  })

  it('formats integer cents with the currency code, grouping and the language decimal mark', () => {
    expect(formatMoney(123450, 'EUR', 'en')).toBe('EUR 1,234.50')
    // Italian (CLDR) groups thousands from five digits up: 1234,50 but 12.345,50.
    expect(formatMoney(123450, 'EUR', 'it')).toBe('1234,50 EUR')
    expect(formatMoney(1234550, 'EUR', 'it')).toBe('12.345,50 EUR')
    expect(formatMoney(5, 'CHF', 'en')).toBe('CHF 0.05')
    expect(formatAmount(123456789, 'it')).toBe('1.234.567,89')
  })

  it('uses a real minus sign, and refuses a non-integer amount', () => {
    expect(formatMoney(-2550, 'EUR', 'en')).toBe('−EUR 25.50')
    expect(formatAmount(-2550, 'it')).toBe('−25,50')
    expect(() => formatMoney(12.5, 'EUR')).toThrow(TypeError)
  })

  it('formats other numbers in the language', () => {
    expect(formatNumber(0.3, { style: 'percent' }, 'en')).toBe('30%')
    expect(formatNumber(1234.5, {}, 'it')).toBe('1234,5')
    expect(formatNumber(12345.5, {}, 'it')).toBe('12.345,5')
  })

  it('writes a duration as a clock: hh:mm:ss, zero-padded, hours past 99 kept whole', () => {
    expect(formatDuration(0, { style: 'clock' })).toBe('00:00:00')
    expect(formatDuration(3_723_000, { style: 'clock' })).toBe('01:02:03')
    expect(formatDuration(59_999, { style: 'clock' })).toBe('00:00:59')
    expect(formatDuration(360_000_000, { style: 'clock' })).toBe('100:00:00')
  })

  it('clamps a negative duration to zero and refuses a non-finite one', () => {
    expect(formatDuration(-5_000, { style: 'clock' })).toBe('00:00:00')
    expect(() => formatDuration(Number.NaN, { style: 'clock' })).toThrow(TypeError)
    expect(() => formatDuration(Number.POSITIVE_INFINITY, { style: 'spoken' })).toThrow(TypeError)
  })

  it('speaks a duration in the language, omitting zero units but never saying nothing', () => {
    expect(formatDuration(3_723_000, { style: 'spoken' }, 'en')).toBe('1 hour, 2 minutes, 3 seconds')
    expect(formatDuration(3_723_000, { style: 'spoken' }, 'it')).toBe('1 ora, 2 minuti e 3 secondi')
    expect(formatDuration(60_000, { style: 'spoken' }, 'en')).toBe('1 minute')
    expect(formatDuration(0, { style: 'spoken' }, 'en')).toBe('0 seconds')
    expect(formatDuration(400, { style: 'spoken' }, 'it')).toBe('0 secondi')
  })

  it('speaks the same words without Intl.DurationFormat (older browsers)', () => {
    // Intl's constructors are not enumerable, so a spread would lose them: hide just this one.
    vi.stubGlobal(
      'Intl',
      new Proxy(Intl, { get: (target, key) => (key === 'DurationFormat' ? undefined : Reflect.get(target, key)) }),
    )
    expect((Intl as { DurationFormat?: unknown }).DurationFormat).toBeUndefined()
    expect(formatDuration(3_723_000, { style: 'spoken' }, 'en')).toBe('1 hour, 2 minutes, 3 seconds')
    expect(formatDuration(3_723_000, { style: 'spoken' }, 'it')).toBe('1 ora, 2 minuti e 3 secondi')
    expect(formatDuration(0, { style: 'spoken' }, 'en')).toBe('0 seconds')
    expect(formatDuration(7_200_000, { style: 'spoken' }, 'it')).toBe('2 ore')
  })
})

describe('short durations (specs/20261112-time-tracking: AC-4.9)', () => {
  const minutes = (n: number) => n * 60_000

  it.each(['en', 'it'] as const)('writes a duration short as "2 h 30", "2 h" or "30 min" in %s', (locale) => {
    expect(formatDuration(minutes(150), { style: 'short' }, locale)).toBe('2 h 30')
    expect(formatDuration(minutes(120), { style: 'short' }, locale)).toBe('2 h')
    expect(formatDuration(minutes(30), { style: 'short' }, locale)).toBe('30 min')
  })

  it('reads the language from <html lang> when none is given', () => {
    document.documentElement.setAttribute('lang', 'it')
    expect(formatDuration(minutes(150), { style: 'short' })).toBe('2 h 30')
  })

  it('pads the minutes next to hours so "2 h 05" is never read as 2.5, and drops what is under a minute', () => {
    expect(formatDuration(minutes(125), { style: 'short' }, 'en')).toBe('2 h 05')
    expect(formatDuration(minutes(60), { style: 'short' }, 'en')).toBe('1 h')
    expect(formatDuration(minutes(5), { style: 'short' }, 'en')).toBe('5 min')
    expect(formatDuration(minutes(59) + 59_999, { style: 'short' }, 'en')).toBe('59 min')
    expect(formatDuration(minutes(60) - 1, { style: 'short' }, 'en')).toBe('59 min')
  })

  it('shows zero as "0 min", a negative duration as zero, and refuses a non-finite one', () => {
    expect(formatDuration(0, { style: 'short' }, 'en')).toBe('0 min')
    expect(formatDuration(30_000, { style: 'short' }, 'it')).toBe('0 min')
    expect(formatDuration(-minutes(30), { style: 'short' }, 'en')).toBe('0 min')
    expect(() => formatDuration(Number.NaN, { style: 'short' })).toThrow(TypeError)
    expect(() => formatDuration(Number.NEGATIVE_INFINITY, { style: 'short' })).toThrow(TypeError)
  })

  it('never caps the hours and groups them like any other number in the language', () => {
    expect(formatDuration(minutes(24 * 60), { style: 'short' }, 'en')).toBe('24 h')
    expect(formatDuration(minutes(1234 * 60 + 30), { style: 'short' }, 'en')).toBe('1,234 h 30')
    expect(formatDuration(minutes(1234 * 60 + 30), { style: 'short' }, 'it')).toBe('1234 h 30')
    expect(formatDuration(minutes(12345 * 60), { style: 'short' }, 'it')).toBe('12.345 h')
  })
})

describe('languages and catalogs', () => {
  it('resolves the language from <html lang>, then the browser, else English', () => {
    document.documentElement.setAttribute('lang', 'it-CH')
    expect(resolveLocale()).toBe('it')
    document.documentElement.removeAttribute('lang')
    vi.stubGlobal('navigator', { language: 'de-CH', languages: ['de-CH', 'it-IT', 'en'] })
    expect(resolveLocale()).toBe('it')
    vi.stubGlobal('navigator', { language: 'fr-FR', languages: ['fr-FR'] })
    expect(resolveLocale()).toBe('en')
  })

  it('selects the catalog, falling back to English', () => {
    expect(selectStrings({ en: { hi: 'Hello' }, it: { hi: 'Ciao' } }, 'it').hi).toBe('Ciao')
    expect(selectStrings({ en: { hi: 'Hello' } }, 'it').hi).toBe('Hello')
  })

  it('lists every gap between a catalog and its translation', () => {
    const en = { a: 'A', nested: { b: 'B', count: (n: number) => `${n} items` }, c: 'C' }
    expect(catalogGaps(en, { a: 'A', nested: { b: 'B', count: (n: number) => `${n} voci` }, c: 'C' })).toEqual([])
    expect(catalogGaps(en, { a: '', nested: { b: 'B', count: '3 voci' }, d: 'D' })).toEqual([
      'a: empty',
      'nested.count: expected a function',
      'c: missing',
      'd: not in the reference',
    ])
  })
})

describe('Icon and StatusBadge', () => {
  it('is decorative unless labelled', () => {
    const { container } = render(<Icon name="close" />)
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    render(<Icon name="alert" label="Warning" />)
    expect(screen.getByRole('img', { name: 'Warning' })).toBeInTheDocument()
  })

  it('draws the recording controls', () => {
    for (const name of ['mic', 'pause', 'play', 'stop'] as const) {
      expect(ICON_NAMES).toContain(name)
      const { container, unmount } = render(<Icon name={name} />)
      expect(container.querySelector('svg path, svg rect, svg circle')).not.toBeNull()
      unmount()
    }
  })

  it('gives every status meaning its own icon', () => {
    const icons = Object.values(STATUS).map((meaning) => meaning.icon)
    expect(new Set(icons).size).toBe(icons.length)
    for (const icon of icons) expect(ICON_NAMES).toContain(icon)
  })

  it('renders the tone and icon of the meaning with the domain label', () => {
    render(<StatusBadge status="settled">Paid</StatusBadge>)
    const badge = screen.getByText('Paid').parentElement
    expect(badge).toHaveClass('badge', 'badge-success')
    expect(badge?.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
  })
})

describe('Tabs', () => {
  function Harness() {
    const [value, setValue] = useState<'a' | 'b' | 'c'>('a')
    return (
      <>
        <Tabs
          label="Views"
          idPrefix="views"
          value={value}
          onChange={setValue}
          tabs={[
            { id: 'a', label: 'Activities' },
            { id: 'b', label: 'Summary' },
            { id: 'c', label: 'Parameters' },
          ]}
        />
        <div {...tabPanelProps('views', value)}>Panel {value}</div>
      </>
    )
  }

  it('is a tablist with one tab stop, moved by arrow keys, Home and End', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const tabs = screen.getAllByRole('tab')
    expect(screen.getByRole('tablist', { name: 'Views' })).toBeInTheDocument()
    expect(tabs.map((tab) => tab.tabIndex)).toEqual([0, -1, -1])
    expect(screen.getByRole('tabpanel', { name: 'Activities' })).toHaveTextContent('Panel a')

    await user.tab()
    expect(tabs[0]).toHaveFocus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'Summary' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'Summary' })).toHaveFocus()
    await user.keyboard('{End}')
    expect(screen.getByRole('tabpanel', { name: 'Parameters' })).toBeInTheDocument()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'Activities' })).toHaveAttribute('aria-selected', 'true')
  })
})

describe('time, range and weekday (specs/20261126-meeting-scheduling: AC-1.3, AC-6.6, AC-8.1, AC-8.2)', () => {
  // The formatters show the viewer's local time, so the zone is pinned: Europe/Rome has a DST change in
  // March (clocks 02:00 -> 03:00 on 2026-03-29) and October.
  const previousTz = process.env.TZ
  beforeAll(() => {
    process.env.TZ = 'Europe/Rome'
    // fail loudly (not with a wrong expectation) if this runtime ignores a TZ set at run time
    expect(new Date(2026, 6, 1, 12).getTimezoneOffset()).toBe(-120)
    expect(new Date(2026, 0, 1, 12).getTimezoneOffset()).toBe(-60)
  })
  afterAll(() => {
    if (previousTz === undefined) delete process.env.TZ
    else process.env.TZ = previousTz
  })

  it.each(['en', 'it'] as const)('writes a time of day as 24-hour hh:mm in %s, in the viewer time zone', (lang) => {
    document.documentElement.setAttribute('lang', lang)
    expect(formatTime(new Date(2026, 10, 27, 9, 5))).toBe('09:05')
    expect(formatTime(new Date(2026, 10, 27, 0, 0))).toBe('00:00')
    expect(formatTime(new Date(2026, 10, 27, 23, 59))).toBe('23:59')
    // an ISO instant is shown in the local zone: 14:05Z is 15:05 in Rome in November (UTC+1)
    expect(formatTime('2026-11-27T14:05:00Z')).toBe('15:05')
    expect(formatTime('2026-07-27T14:05:00Z')).toBe('16:05')
  })

  it.each(['en', 'it'] as const)('writes a same-day range with the date once in %s', (lang) => {
    document.documentElement.setAttribute('lang', lang)
    expect(formatDateTimeRange('2026-11-27T10:00:00+01:00', '2026-11-27T11:00:00+01:00')).toBe('27.11.2026 10:00–11:00')
    expect(formatDateTimeRange(new Date(2026, 10, 27, 0, 0), new Date(2026, 10, 27, 23, 59))).toBe(
      '27.11.2026 00:00–23:59',
    )
  })

  it.each(['en', 'it'] as const)('writes both ends in full for a range across midnight in %s', (lang) => {
    document.documentElement.setAttribute('lang', lang)
    expect(formatDateTimeRange(new Date(2026, 10, 27, 23, 0), new Date(2026, 10, 28, 1, 0))).toBe(
      '27.11.2026 23:00–28.11.2026 01:00',
    )
    // ending exactly at midnight is the next day
    expect(formatDateTimeRange(new Date(2026, 10, 30, 22, 0), new Date(2026, 11, 1, 0, 0))).toBe(
      '30.11.2026 22:00–01.12.2026 00:00',
    )
    // the day is the viewer's, not UTC's: 23:30 and 00:30 Rome are 22:30Z and 23:30Z, the same UTC day
    expect(formatDateTimeRange('2026-11-27T22:30:00Z', '2026-11-27T23:30:00Z')).toBe('27.11.2026 23:30–28.11.2026 00:30')
  })

  it('reads the local clock across a DST change day (2026-03-29 in Rome, 02:00 -> 03:00)', () => {
    const before = new Date('2026-03-29T00:30:00Z') // 01:30 CET
    const after = new Date('2026-03-29T01:30:00Z') // 03:30 CEST, one hour later
    expect(formatTime(before)).toBe('01:30')
    expect(formatTime(after)).toBe('03:30')
    expect(formatDateTimeRange(before, after)).toBe('29.03.2026 01:30–03:30')
    // a 12:00 meeting on the 25-hour autumn day (2026-10-25) still reads 12:00 to 13:00
    expect(formatDateTimeRange(new Date(2026, 9, 25, 12, 0), new Date(2026, 9, 25, 13, 0))).toBe(
      '25.10.2026 12:00–13:00',
    )
    // across midnight into the DST day: the end is on a different date
    expect(formatDateTimeRange('2026-03-28T22:00:00Z', '2026-03-29T01:00:00Z')).toBe(
      '28.03.2026 23:00–29.03.2026 03:00',
    )
  })

  it('writes the weekday in the language', () => {
    expect(formatWeekday('2026-11-26', 'en')).toBe('Thursday')
    expect(formatWeekday('2026-11-26', 'it')).toBe('giovedì')
    expect(formatWeekday(new Date(2026, 10, 29, 23, 59), 'en')).toBe('Sunday')
    expect(formatWeekday(new Date(2026, 10, 30, 0, 0), 'it')).toBe('lunedì')
    // a date-only value is the calendar day, never shifted by the time zone
    expect(formatWeekday('2026-11-27', 'it')).toBe('venerdì')
    // an instant is placed in the viewer's zone: 23:30Z on Thursday is already Friday 00:30 in Rome
    expect(formatWeekday('2026-11-26T23:30:00Z', 'en')).toBe('Friday')
  })

  it('follows <html lang> for the weekday when no language is given', () => {
    document.documentElement.setAttribute('lang', 'it')
    expect(formatWeekday('2026-11-26')).toBe('giovedì')
    document.documentElement.setAttribute('lang', 'en')
    expect(formatWeekday('2026-11-26')).toBe('Thursday')
  })

  it('refuses a value that is not a date instead of showing NaN', () => {
    expect(() => formatTime('not a time')).toThrow(TypeError)
    expect(() => formatTime(new Date(Number.NaN))).toThrow(TypeError)
    expect(() => formatDateTimeRange('2026-11-27T10:00', '')).toThrow(TypeError)
    expect(() => formatDateTimeRange('x', '2026-11-27T10:00')).toThrow(TypeError)
    expect(() => formatWeekday('', 'en')).toThrow(TypeError)
  })
})
