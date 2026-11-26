import { useId } from 'react'
import { formatDateLong, formatDateTimeRange, formatTime, formatWeekday } from '@operai/ui'
import type { CalendarEvent as CalendarEventData, HostInfo } from '../../lib/types'
import { strings } from '../../strings'
import CalendarEvent from './CalendarEvent'
import {
  SLOTS_PER_HOUR,
  SLOT_MINUTES,
  hourWindow,
  normalise,
  piecesForDay,
  placeDay,
  sameDay,
  startOfDay,
  type Piece,
} from './layout'

export interface CalendarGridProps {
  /** The days shown, in order: 7 in the week view (Monday first), 1 in the day view. Any instant of each day. */
  days: readonly (Date | string)[]
  /** The viewer's own events of the period (the page decides what is Google's answer and what the Operai fallback). */
  events: readonly CalendarEventData[]
  /** The host registry's labels for the "Deal · <title>" line; `null` until (or unless) it is known. */
  hosts?: HostInfo[] | null
  /** The current instant, for the "Today" text and the current-time rule. Defaults to the clock at render. */
  now?: Date
  /** The period is being replaced; the previous one stays on screen. */
  busy?: boolean
}

/** The text of an event's time: "All day", "10:00–11:00", or both ends in full when it crosses midnight. */
function timeText(piece: Piece): string {
  if (piece.allDay) return strings.calendar.allDay
  const { from, to } = piece
  if (to.getTime() === from.getTime()) return formatTime(from)
  return sameDay(from, to) ? `${formatTime(from)}–${formatTime(to)}` : formatDateTimeRange(from, to)
}

const asDay = (value: Date | string) => startOfDay(typeof value === 'string' ? new Date(value) : value)

const dateAttribute = (day: Date) =>
  `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`

/**
 * The calendar grid (design S6, AC-8.2, AC-8.3, AC-8.7). Semantics first: a focusable, named scroll region holding
 * one `<section>` per day, each with an `h3` and a `<ul>` of that day's events in chronological order (all-day
 * first), so reading order, Tab order and visual order are the same. The time grid is presentational CSS over those
 * lists (a CSS grid with 5-minute rows, subgridded into each day), the hour lines and the current-time rule are
 * `aria-hidden`, and an empty slot is nothing at all: no button, no link, no drag (AC-8.7). Rows grow with their
 * text, so no event is ever clipped; overlapping events sit side by side. Below `md` the same lists stack, with no
 * time axis.
 */
export default function CalendarGrid({ days, events, hosts = null, now, busy = false }: CalendarGridProps) {
  const idBase = useId()
  const clock = now ?? new Date()
  const today = startOfDay(clock)
  const nowMinutes = clock.getHours() * 60 + clock.getMinutes()

  const normalised = normalise(events)
  const perDay = days.map((day) => piecesForDay(asDay(day), normalised))
  const { startHour, endHour } = hourWindow(perDay)
  const slots = (endHour - startHour) * SLOTS_PER_HOUR
  const placedDays = perDay.map((day) => ({ day, ...placeDay(day.timed, startHour) }))
  /** Each day's first column: column 1 is the hour axis. */
  const laid = placedDays.map((d, i) => ({
    ...d,
    column: 2 + placedDays.slice(0, i).reduce((sum, earlier) => sum + earlier.lanes, 0),
  }))
  const allDayRows = Math.max(0, ...perDay.map((d) => d.allDay.length))
  /** Row 1 is the day heading, then the all-day rows, then the time rows. */
  const firstTimeRow = 2 + allDayRows

  const columns = ['3.5rem', ...laid.map((d) => `repeat(${d.lanes}, minmax(9rem, 1fr))`)].join(' ')
  const rows = [
    'auto',
    ...(allDayRows > 0 ? [`repeat(${allDayRows}, auto)`] : []),
    `repeat(${slots}, minmax(0.25rem, auto))`,
  ].join(' ')
  const hours = Array.from({ length: endHour - startHour }, (_, i) => startHour + i)

  return (
    <div
      role="region"
      aria-label={strings.calendar.regionLabel}
      tabIndex={0}
      {...(busy ? { 'aria-busy': true } : {})}
      data-testid="calendar-grid"
      className="overflow-x-auto rounded-sm border border-rule bg-ink"
    >
      <div
        className="flex flex-col gap-4 p-2 md:grid md:gap-0 md:p-0"
        style={{ gridTemplateColumns: columns, gridTemplateRows: rows }}
      >
        {hours.map((hour, i) => (
          <div
            key={hour}
            aria-hidden="true"
            data-hour={hour}
            className="pointer-events-none hidden border-t border-rule md:block"
            style={{ gridColumn: '1 / -1', gridRow: `${firstTimeRow + i * SLOTS_PER_HOUR} / span ${SLOTS_PER_HOUR}` }}
          >
            <span className="block w-14 px-1 text-right font-mono text-xs text-soft">
              {formatTime(new Date(2000, 0, 1, hour))}
            </span>
          </div>
        ))}
        {laid.map(({ day: { day, allDay }, placed, lanes, column }, index) => {
          const headingId = `${idBase}-${index}`
          const isToday = sameDay(day, today)
          const nowOffset = nowMinutes - startHour * 60
          const nowRow =
            isToday && nowOffset >= 0 && nowOffset < slots * SLOT_MINUTES
              ? firstTimeRow + Math.floor(nowOffset / SLOT_MINUTES)
              : null
          return (
            <section
              key={day.getTime()}
              data-testid="calendar-day"
              data-date={dateAttribute(day)}
              className="min-w-0 md:grid md:grid-cols-subgrid md:grid-rows-subgrid md:border-l md:border-rule"
              style={{ gridColumn: `${column} / span ${lanes}`, gridRow: '1 / -1' }}
            >
              <h3
                id={headingId}
                {...(isToday ? { 'aria-current': 'date' as const } : {})}
                className="px-2 py-1 text-sm font-semibold text-text"
                style={{ gridRow: 1, gridColumn: '1 / -1' }}
              >
                {formatWeekday(day)} {formatDateLong(day)}
                {isToday && <span className="ml-2 font-normal text-soft">{strings.calendar.dayToday}</span>}
              </h3>
              {allDay.length + placed.length > 0 && (
                <ul
                  aria-labelledby={headingId}
                  className="flex flex-col gap-2 px-2 pb-2 md:grid md:grid-cols-subgrid md:grid-rows-subgrid md:gap-0 md:p-0"
                  style={{ gridRow: '2 / -1', gridColumn: '1 / -1' }}
                >
                  {allDay.map((piece, i) => (
                    <CalendarEvent
                      key={piece.key}
                      event={piece.event}
                      time={timeText(piece)}
                      hosts={hosts}
                      style={{ gridRow: i + 1, gridColumn: '1 / -1' }}
                    />
                  ))}
                  {placed.map(({ piece, row, rowEnd, lane, span }) => (
                    <CalendarEvent
                      key={piece.key}
                      event={piece.event}
                      time={timeText(piece)}
                      hosts={hosts}
                      style={{
                        gridRow: `${allDayRows + 1 + row} / ${allDayRows + 1 + rowEnd}`,
                        gridColumn: `${lane + 1} / span ${span}`,
                      }}
                    />
                  ))}
                </ul>
              )}
              {nowRow !== null && (
                <div
                  aria-hidden="true"
                  data-testid="calendar-now"
                  className="pointer-events-none z-20 hidden self-start border-t-2 border-red md:block"
                  style={{ gridRow: nowRow, gridColumn: '1 / -1' }}
                />
              )}
            </section>
          )
        })}
      </div>
    </div>
  )
}
