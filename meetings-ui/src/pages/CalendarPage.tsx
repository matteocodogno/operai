import { useCallback, useMemo, useState } from 'react'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { Banner, Button, PageHeader, VisuallyHidden, formatDateLong, formatWeekday } from '@operai/ui'
import CalendarGrid from '../components/calendar/CalendarGrid'
import { addDays, startOfDay } from '../components/calendar/layout'
import { LoadFailure, Loading } from '../components/LoadState'
import PermissionDenied from '../components/PermissionDenied'
import { useResource } from '../hooks/useResource'
import { statusOf } from '../lib/errors'
import { useHosts } from '../lib/hostLinks'
import { listCalendarEvents } from '../lib/meetingsApi'
import type { CalendarEvent, CalendarEvents, MeetingRow } from '../lib/types'
import { strings } from '../strings'

export type CalendarView = 'week' | 'day'

/** The page's search as the router hands it over: untyped, so anything unreadable is dropped here and the page shows this week. */
type CalendarSearch = { view?: unknown; date?: unknown }

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/

const pad = (n: number) => String(n).padStart(2, '0')

/** `YYYY-MM-DD` of a local day: the form the URL carries. */
const toDateParam = (day: Date) => `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`

/** A real calendar day (2026-02-31 is not one), as a local date; otherwise `null`. */
function parseDateParam(value: unknown): Date | null {
  if (typeof value !== 'string') return null
  const match = DATE_ONLY.exec(value)
  if (!match) return null
  const day = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return toDateParam(day) === value ? day : null
}

/** The Monday of the week containing `day` (the week starts on Monday). */
const weekStart = (day: Date) => addDays(day, -((day.getDay() + 6) % 7))

/** An RFC 3339 instant with the local offset, which is what `/calendar/v1/events` asks for. */
function toRfc3339(date: Date): string {
  const offset = -date.getTimezoneOffset()
  const sign = offset < 0 ? '-' : '+'
  const abs = Math.abs(offset)
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  )
}

/** "23–29 November 2026", "30 November – 6 December 2026" or "Thursday 26 November 2026". */
function periodLabel(days: Date[]): string {
  const first = days[0]!
  const last = days[days.length - 1]!
  if (days.length === 1) return `${formatWeekday(first)} ${formatDateLong(first)}`
  if (first.getMonth() === last.getMonth() && first.getFullYear() === last.getFullYear()) {
    return `${first.getDate()}–${formatDateLong(last)}`
  }
  return `${formatDateLong(first)} – ${formatDateLong(last)}`
}

/**
 * The Operai meetings of the period as grid events (the fallback of AC-8.6): the same event markup, the "Operai meeting"
 * mark and the links intact. A row without a planned range has nothing to place and is left out.
 */
function operaiEvents(rows: MeetingRow[]): CalendarEvent[] {
  return rows.flatMap((row): CalendarEvent[] =>
    row.plannedStart !== null && row.plannedEnd !== null
      ? [
          {
            id: row.id,
            title: row.title,
            start: row.plannedStart,
            end: row.plannedEnd,
            allDay: false,
            declined: false,
            operai: { meetingId: row.id, host: row.host },
          },
        ]
      : [],
  )
}

type Shown = { days: Date[]; view: CalendarView; data: CalendarEvents }

/**
 * The Calendar page (specs/20261126-meeting-scheduling design S6 / F11, US-8): the viewer's own Google calendar for a
 * week (default, Monday first) or a day, with Operai meetings marked. View and date live in the URL
 * (`?view=day&date=2026-11-26`). Read only: there is no create control and no clickable empty slot (AC-8.7). When Google
 * cannot be read, or the account has no calendar, the same grid lists the viewer's scheduled Operai meetings (AC-8.6,
 * AC-1.9). While another period loads the previous one stays on screen, `aria-busy`. The tool is gated by
 * `meetings:access` (the shell mounts it only for holders, and the server answers 403 otherwise: `PermissionDenied`).
 */
export default function CalendarPage() {
  const t = strings.calendar
  const navigate = useNavigate()
  const search = useSearch({ strict: false }) as CalendarSearch
  const hosts = useHosts()

  const view: CalendarView = search.view === 'day' ? 'day' : 'week'
  const urlDay = parseDateParam(search.date)
  const anchor = urlDay ?? startOfDay(new Date())

  const first = view === 'week' ? weekStart(anchor) : anchor
  const firstKey = toDateParam(first)
  // Local midnight to local midnight: 7 days (or 6 and 8 hours either side of a clock change), never over the 8-day limit.
  const days = useMemo(() => {
    const [y, m, d] = firstKey.split('-').map(Number) as [number, number, number]
    const start = new Date(y, m - 1, d)
    return Array.from({ length: view === 'week' ? 7 : 1 }, (_, i) => addDays(start, i))
  }, [firstKey, view])
  const from = toRfc3339(days[0]!)
  const to = toRfc3339(addDays(days[days.length - 1]!, 1))

  const fetcher = useCallback((signal: AbortSignal) => listCalendarEvents(from, to, { signal }), [from, to])
  const resource = useResource(fetcher)

  // The last period that arrived, kept while the next one loads (design S6 "L").
  const [previous, setPrevious] = useState<Shown | null>(null)
  if (resource.status === 'ready' && resource.data !== null && previous?.data !== resource.data) {
    setPrevious({ days, view, data: resource.data })
  }

  const current: Shown | null =
    resource.status === 'ready' && resource.data !== null ? { days, view, data: resource.data } : previous
  const busy = resource.status === 'loading' && previous !== null

  const go = (nextView: CalendarView, day: Date | null) => {
    void navigate({
      to: '/calendar',
      search: { view: nextView, ...(day !== null ? { date: toDateParam(day) } : {}) },
    } as never)
  }
  const step = view === 'week' ? 7 : 1
  const previousLabel = view === 'week' ? t.nav.previousWeek : t.nav.previousDay
  const nextLabel = view === 'week' ? t.nav.nextWeek : t.nav.nextDay
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone

  const forbidden = resource.status === 'error' && statusOf(resource.error) === 403
  if (forbidden) return <PermissionDenied />

  const shown = resource.status === 'error' ? null : current
  const shownEvents =
    shown === null ? [] : shown.data.google === 'ok' ? shown.data.events : operaiEvents(shown.data.operaiMeetings)
  // Only for an answer that is for this period: while the next one loads, the previous period says nothing.
  const empty = resource.status === 'ready' && shownEvents.length === 0
  const emptyText = view === 'week' ? t.empty.week : t.empty.day

  return (
    <section aria-labelledby="meetings-calendar-heading" data-testid="meetings-calendar-page" className="space-y-4">
      <PageHeader title={t.heading} titleId="meetings-calendar-heading" description={t.description(zone)} />
      <p className="text-xs text-soft" data-testid="calendar-schedule-hint">
        {t.scheduleHint}
      </p>

      <div role="group" aria-label={t.controlsLabel} className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => go(view, addDays(first, -step))}>
          {previousLabel}
        </Button>
        <Button size="sm" onClick={() => go(view, null)}>
          {t.nav.today}
        </Button>
        <Button size="sm" onClick={() => go(view, addDays(first, step))}>
          {nextLabel}
        </Button>
        <h3
          aria-live="polite"
          aria-atomic="true"
          data-testid="calendar-period"
          className="mx-2 text-base font-semibold text-text"
        >
          {periodLabel(days)}
        </h3>
        <div role="group" aria-label={t.view.label} className="ml-auto flex gap-2">
          <Button
            size="sm"
            variant={view === 'week' ? 'primary' : 'secondary'}
            aria-pressed={view === 'week'}
            onClick={() => go('week', urlDay)}
          >
            {t.view.week}
          </Button>
          <Button
            size="sm"
            variant={view === 'day' ? 'primary' : 'secondary'}
            aria-pressed={view === 'day'}
            onClick={() => go('day', urlDay)}
          >
            {t.view.day}
          </Button>
        </div>
      </div>

      {/* Always mounted, so a change of text is announced: the empty period says so aloud as well as on screen. */}
      <VisuallyHidden live role="status" data-testid="calendar-live">
        {empty ? emptyText : ''}
      </VisuallyHidden>

      {shown?.data.google === 'unavailable' && (
        <Banner
          tone="warning"
          title={t.unavailable.title}
          onRetry={resource.retry}
          retryLabel={strings.common.retry}
          data-testid="calendar-unavailable"
        >
          {t.unavailable.body}
        </Banner>
      )}
      {shown?.data.google === 'not_available' && (
        <Banner tone="info" title={strings.schedule.notAvailable.title} data-testid="calendar-not-available">
          {strings.schedule.notAvailable.body}
        </Banner>
      )}

      {resource.status === 'error' ? (
        <LoadFailure error={resource.error} onRetry={resource.retry} />
      ) : shown === null ? (
        <Loading label={t.loading} rows={5} />
      ) : (
        <>
          <CalendarGrid days={shown.days} events={shownEvents} hosts={hosts} busy={busy} />
          {empty && (
            <p className="text-sm text-soft" data-testid="calendar-empty">
              {emptyText}
            </p>
          )}
        </>
      )}
    </section>
  )
}
