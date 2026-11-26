/**
 * Where the events of a period sit in the calendar grid (specs/20261126-meeting-scheduling design.md S6, T49).
 * Pure: no React and no formatting. The grid is a CSS grid whose time rows are 5-minute slots measured in
 * wall-clock time (what the time labels say), so a day with a daylight-saving change still lines up with its
 * hour labels; the window of hours comes from the shared `timeAxis` (07:00 to 20:00, widened to contain every
 * event) so nothing is ever clipped.
 */
import { AXIS_END_HOUR, AXIS_START_HOUR, timeAxis } from '../../lib/timeAxis'
import type { CalendarEvent } from '../../lib/types'

/** Length of one time row, in minutes. */
export const SLOT_MINUTES = 5
export const SLOTS_PER_HOUR = 60 / SLOT_MINUTES
/** An event shorter than this is drawn at this height (design S6: 40 minutes). */
export const MIN_EVENT_MINUTES = 40

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/

export const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate())
export const addDays = (date: Date, n: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + n)
export const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

/** A date-only string is a local day (never UTC midnight); anything unreadable is `null`. */
function parse(value: string): Date | null {
  const dateOnly = DATE_ONLY.exec(value)
  const date = dateOnly ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3])) : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/** An event with readable dates. All-day events cover whole local days, `to` exclusive (as Google sends them). */
export interface Normalised {
  readonly event: CalendarEvent
  readonly allDay: boolean
  readonly from: Date
  readonly to: Date
}

/**
 * The events the grid can place, in the order given. An event whose dates cannot be read is left out rather than
 * failing the whole page; an end before the start is read as an empty duration.
 */
export function normalise(events: readonly CalendarEvent[]): Normalised[] {
  const out: Normalised[] = []
  for (const event of events) {
    const start = parse(event.start)
    const end = parse(event.end)
    if (!start || !end) continue
    if (event.allDay) {
      const from = startOfDay(start)
      // A date or a midnight end is exclusive; an end with a time of day names the last day itself.
      const endsAtMidnight = end.getTime() === startOfDay(end).getTime()
      let to = endsAtMidnight ? end : addDays(startOfDay(end), 1)
      if (to.getTime() <= from.getTime()) to = addDays(from, 1)
      out.push({ event, allDay: true, from, to })
    } else {
      out.push({ event, allDay: false, from: start, to: end.getTime() < start.getTime() ? start : end })
    }
  }
  return out
}

export interface Piece {
  readonly key: string
  readonly event: CalendarEvent
  readonly allDay: boolean
  /** The whole event (not clipped to the day), for its time text. */
  readonly from: Date
  readonly to: Date
  /** Minutes of the wall clock from the start of the day, clipped to the day (timed events). */
  readonly startMin: number
  readonly endMin: number
  /** The end as drawn: at least `MIN_EVENT_MINUTES` after the start, never past midnight. */
  readonly drawnEndMin: number
}

export interface DayPieces {
  readonly day: Date
  readonly allDay: Piece[]
  /** Chronological: by start, then longer first, then as given. */
  readonly timed: Piece[]
}

const minutesOfDay = (day: Date, date: Date) =>
  date.getTime() >= addDays(day, 1).getTime() ? 1440 : date.getHours() * 60 + date.getMinutes()

/** The events that touch `day`, split into the all-day row and the timed ones. */
export function piecesForDay(day: Date, events: readonly Normalised[]): DayPieces {
  const dayStart = startOfDay(day)
  const dayEnd = addDays(dayStart, 1)
  const allDay: Piece[] = []
  const timed: Piece[] = []
  events.forEach((n, index) => {
    const key = `${n.event.id}:${index}`
    if (n.allDay) {
      if (n.from.getTime() < dayEnd.getTime() && n.to.getTime() > dayStart.getTime()) {
        allDay.push({ key, event: n.event, allDay: true, from: n.from, to: n.to, startMin: 0, endMin: 1440, drawnEndMin: 1440 })
      }
      return
    }
    const touches =
      n.from.getTime() < dayEnd.getTime() &&
      (n.to.getTime() > dayStart.getTime() || (n.to.getTime() === n.from.getTime() && n.from.getTime() >= dayStart.getTime()))
    if (!touches) return
    const startMin = n.from.getTime() <= dayStart.getTime() ? 0 : minutesOfDay(dayStart, n.from)
    const endMin = minutesOfDay(dayStart, n.to)
    const drawnEndMin = Math.min(1440, Math.max(endMin, startMin + MIN_EVENT_MINUTES))
    timed.push({ key, event: n.event, allDay: false, from: n.from, to: n.to, startMin, endMin, drawnEndMin })
  })
  timed.sort((a, b) => a.startMin - b.startMin || b.drawnEndMin - a.drawnEndMin)
  return { day: dayStart, allDay, timed }
}

/** The hours the grid shows: the shared axis window, widened to contain every drawn event of every day. */
export function hourWindow(days: readonly DayPieces[]): { startHour: number; endHour: number } {
  let startHour = AXIS_START_HOUR
  let endHour = AXIS_END_HOUR
  for (const { day, timed } of days) {
    for (const piece of timed) {
      const axis = timeAxis(day, {
        start: new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, piece.startMin),
        end: new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, piece.drawnEndMin),
      })
      startHour = Math.min(startHour, axis.from.getHours())
      endHour = Math.max(endHour, (sameDay(axis.to, day) ? 0 : 24) + axis.to.getHours())
    }
  }
  return { startHour, endHour }
}

export interface Placed {
  readonly piece: Piece
  /** 0-based time row where the event starts, and the row after its last (relative to the window). */
  readonly row: number
  readonly rowEnd: number
  /** 0-based lane and how many lanes it spans. */
  readonly lane: number
  readonly span: number
}

/**
 * Puts a day's timed pieces on rows and lanes. Pieces that overlap (as drawn, at their minimum height) share the
 * width side by side; a piece with free lanes beside it takes them. The result keeps chronological order, which
 * is also the order of the DOM.
 */
export function placeDay(pieces: readonly Piece[], startHour: number): { placed: Placed[]; lanes: number } {
  const base = startHour * 60
  const rows = pieces.map((piece) => {
    const row = Math.max(0, Math.floor((piece.startMin - base) / SLOT_MINUTES))
    const rowEnd = Math.max(row + 1, Math.ceil((piece.drawnEndMin - base) / SLOT_MINUTES))
    return { piece, row, rowEnd }
  })
  const overlaps = (a: { row: number; rowEnd: number }, b: { row: number; rowEnd: number }) =>
    a.row < b.rowEnd && b.row < a.rowEnd

  const laneOf: number[] = []
  const clusterOf: number[] = []
  let cluster = -1
  let clusterEnd = -1
  let laneEnds: number[] = []
  rows.forEach((r, i) => {
    if (r.row >= clusterEnd) {
      cluster += 1
      laneEnds = []
      clusterEnd = r.rowEnd
    }
    clusterEnd = Math.max(clusterEnd, r.rowEnd)
    let lane = laneEnds.findIndex((end) => end <= r.row)
    if (lane === -1) lane = laneEnds.length
    laneEnds[lane] = r.rowEnd
    laneOf[i] = lane
    clusterOf[i] = cluster
  })
  const lanes = Math.max(1, ...laneOf.map((l) => l + 1))

  const placed = rows.map((r, i): Placed => {
    let span = 1
    while (laneOf[i]! + span < lanes) {
      const next = laneOf[i]! + span
      const blocked = rows.some((o, j) => j !== i && clusterOf[j] === clusterOf[i] && laneOf[j] === next && overlaps(r, o))
      if (blocked) break
      span += 1
    }
    return { ...r, lane: laneOf[i]!, span }
  })
  return { placed, lanes }
}
