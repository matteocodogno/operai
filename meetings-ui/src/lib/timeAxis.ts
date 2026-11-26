/**
 * The time axis shared by the availability strip and the calendar grid (design.md #26, #27): one day's window,
 * 07:00 to 20:00 in the viewer's time zone, widened to whole hours so that a chosen slot is always inside it, on
 * either side of midnight. Pure and presentational: it places instants on a 0 to 100 scale and never formats text
 * (text goes through the `@operai/ui` formatters).
 */

/** The default window of a day. */
export const AXIS_START_HOUR = 7
export const AXIS_END_HOUR = 20

export type Instant = string | Date

export interface Interval {
  readonly start: Instant
  readonly end: Instant
}

export interface TimeAxis {
  readonly from: Date
  readonly to: Date
}

export interface Segment {
  /** Percent of the axis, 0 to 100. */
  readonly left: number
  readonly width: number
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/

/** A date-only string is a local day (never UTC midnight, which is another day in some zones); anything invalid throws. */
function toDate(name: string, value: Instant): Date {
  const dateOnly = typeof value === 'string' ? DATE_ONLY.exec(value) : null
  const date = dateOnly
    ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
    : new Date(value)
  if (Number.isNaN(date.getTime())) throw new TypeError(`${name}: expected an ISO date or a Date, got ${String(value)}`)
  return date
}

const atHour = (day: Date, hour: number) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour)

const floorHour = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours())

const ceilHour = (date: Date) => {
  const floor = floorHour(date)
  return floor.getTime() === date.getTime() ? floor : new Date(floor.getFullYear(), floor.getMonth(), floor.getDate(), floor.getHours() + 1)
}

/**
 * The window for `day` (any instant of that local day, or `YYYY-MM-DD`): 07:00 to 20:00, widened to whole hours to
 * contain `slot`, so a slot at 21:30 to 23:00 gives 07:00 to 23:00 and one crossing midnight (23:00 to 01:00) ends
 * at 01:00 of the next day. Pass the day the slot starts on. Invalid values throw a TypeError.
 */
export function timeAxis(day: Instant, slot?: Interval): TimeAxis {
  const base = toDate('timeAxis', day)
  let from = atHour(base, AXIS_START_HOUR)
  let to = atHour(base, AXIS_END_HOUR)
  if (slot) {
    const a = toDate('timeAxis', slot.start)
    const b = toDate('timeAxis', slot.end)
    const [first, last] = a.getTime() <= b.getTime() ? [a, b] : [b, a]
    const lo = floorHour(first)
    const hi = ceilHour(last)
    if (lo.getTime() < from.getTime()) from = lo
    if (hi.getTime() > to.getTime()) to = hi
  }
  return { from, to }
}

const clamp = (n: number) => Math.min(100, Math.max(0, n))

/**
 * Where an interval sits on the axis, as percentages, clipped to the window. An interval wholly outside it (or
 * empty after clipping) has no segment: `null`. Invalid values throw a TypeError.
 */
export function axisSegment(axis: TimeAxis, interval: Interval): Segment | null {
  const span = axis.to.getTime() - axis.from.getTime()
  const start = toDate('axisSegment', interval.start).getTime()
  const end = toDate('axisSegment', interval.end).getTime()
  if (span <= 0 || end <= axis.from.getTime() || start >= axis.to.getTime() || end <= start) return null
  const left = clamp(((start - axis.from.getTime()) / span) * 100)
  const right = clamp(((end - axis.from.getTime()) / span) * 100)
  return { left, width: right - left }
}

/** The whole hours the axis spans, first to last inclusive (tick marks for the grid). */
export function axisHours(axis: TimeAxis): Date[] {
  const hours: Date[] = []
  for (
    let h = new Date(axis.from);
    h.getTime() <= axis.to.getTime();
    h = new Date(h.getFullYear(), h.getMonth(), h.getDate(), h.getHours() + 1)
  ) {
    hours.push(h)
  }
  return hours
}
