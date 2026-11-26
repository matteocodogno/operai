import { axisSegment, timeAxis, type Interval } from '../../lib/timeAxis'

/** A busy interval as the availability call returns it: start and end, nothing else (AC-8.4). */
export interface BusyInterval {
  readonly start: string
  readonly end: string
}

export interface AvailabilityStripProps {
  /** Any instant of the day shown (the day the planned time starts on). */
  day: string | Date
  /** The busy intervals of one person over the window. Only `start` and `end` are accepted: no title, place or invitee. */
  busy: readonly BusyInterval[]
  /** The planned time, outlined on the strip; it also widens the window to contain it. */
  slot?: Interval
  className?: string
}

/**
 * A decorative bar of one person's busy time (design.md #26). It is `aria-hidden`: the verdict text beside it is the
 * content, so nothing here is read out and colour carries no meaning on its own. One segment per busy interval
 * (clipped to the window; an interval wholly outside it has none), the chosen slot as an outline, token colours only.
 */
export default function AvailabilityStrip({ day, busy, slot, className }: AvailabilityStripProps) {
  const axis = timeAxis(day, slot)
  const slotSegment = slot ? axisSegment(axis, slot) : null
  return (
    <div
      aria-hidden="true"
      data-testid="availability-strip"
      className={['relative h-3 w-full overflow-hidden rounded-sm border border-rule bg-ink-soft', className]
        .filter(Boolean)
        .join(' ')}
    >
      {busy.map((interval, index) => {
        const segment = axisSegment(axis, interval)
        if (!segment) return null
        return (
          <span
            key={`${interval.start}-${interval.end}-${index}`}
            data-segment="busy"
            className="absolute inset-y-0 bg-acc/40"
            style={{ left: `${segment.left}%`, width: `${segment.width}%` }}
          />
        )
      })}
      {slotSegment && (
        <span
          data-segment="slot"
          className="pointer-events-none absolute inset-y-0 border-2 border-text"
          style={{ left: `${slotSegment.left}%`, width: `${slotSegment.width}%` }}
        />
      )}
    </div>
  )
}
