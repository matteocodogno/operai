import { useRef, useState } from 'react'
import { Card, DateTimeInput, Field, VisuallyHidden, formatDuration, formatTime } from '@operai/ui'
import { strings } from '../../strings'

/** A meeting can last at most this long (AC-1.3); the page checks it again on submit and the server a third time. */
export const MAX_DURATION_MS = 3 * 60 * 60 * 1000

/** The ids the summary of errors points at (one form per page, so fixed ids are safe). */
export const START_ID = 'meetings-schedule-start'
export const END_ID = 'meetings-schedule-end'

const two = (n: number) => String(n).padStart(2, '0')

/** A `datetime-local` value (the person's own wall-clock time, minutes) for an instant. */
const toLocalInput = (date: Date) =>
  `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}`

/** The instant a `datetime-local` value names, as milliseconds; NaN while it is empty or incomplete. */
const instantOf = (value: string) => (value === '' ? Number.NaN : new Date(value).getTime())

/**
 * The When card of the schedule form (design.md S1 §2; AC-1.3): Starts and Ends in the viewer's time zone, the live
 * duration, and the 3 h rule. It is controlled: the page owns both values and every error; this card owns only the rule
 * "Ends follows Starts until Ends has been edited by hand" and its polite announcement ("Ends moved to 11:30").
 *
 * `endFollowsStart` is false when the end already belongs to the person (edit mode, or a form restored with one).
 * A `datetime-local` is empty while it is half typed, so the shift is applied against the last complete start.
 */
export function WhenCard({
  start,
  end,
  onChange,
  startError,
  endError,
  timeZone,
  endFollowsStart = true,
  disabled = false,
}: {
  start: string
  end: string
  onChange: (next: { start: string; end: string }) => void
  startError?: string | undefined
  endError?: string | undefined
  /** IANA name of the viewer's zone, for the hint. */
  timeZone: string
  endFollowsStart?: boolean
  disabled?: boolean
}) {
  const t = strings.schedule.when
  const endEdited = useRef(!endFollowsStart)
  const lastStart = useRef(instantOf(start))
  const [announcement, setAnnouncement] = useState('')

  const changeStart = (value: string) => {
    const nextStart = instantOf(value)
    const currentEnd = instantOf(end)
    let nextEnd = end
    if (!Number.isNaN(nextStart)) {
      if (!endEdited.current && !Number.isNaN(lastStart.current) && !Number.isNaN(currentEnd)) {
        const moved = new Date(currentEnd + (nextStart - lastStart.current))
        if (!Number.isNaN(moved.getTime())) {
          nextEnd = toLocalInput(moved)
          if (nextEnd !== end) setAnnouncement(t.endMoved(formatTime(moved)))
        }
      }
      lastStart.current = nextStart
    }
    onChange({ start: value, end: nextEnd })
  }

  const changeEnd = (value: string) => {
    endEdited.current = true
    setAnnouncement('')
    onChange({ start, end: value })
  }

  const length = instantOf(end) - instantOf(start)
  const lengthKnown = Number.isFinite(length) && length > 0
  const tooLong = lengthKnown && length > MAX_DURATION_MS
  // Over 3 h the duration line becomes the field's own error; a stored error (submit, server) wins over the live one.
  const shownEndError = endError ?? (tooLong ? strings.schedule.errors.tooLong : undefined)
  const durationHint =
    lengthKnown && !tooLong ? (
      <span className="font-mono" data-testid="meetings-schedule-duration">
        {t.duration(formatDuration(length, { style: 'short' }))}
      </span>
    ) : undefined

  return (
    <Card title={t.title} data-testid="meetings-schedule-when">
      <div className="flex flex-col gap-4">
        <Field id={START_ID} label={t.starts} hint={t.timeZone(timeZone)} error={startError} required>
          {(control) => (
            <DateTimeInput
              {...control}
              value={start}
              disabled={disabled}
              onChange={(event) => changeStart(event.target.value)}
              data-testid="meetings-schedule-starts"
            />
          )}
        </Field>
        <Field id={END_ID} label={t.ends} hint={durationHint} error={shownEndError} required>
          {(control) => (
            <DateTimeInput
              {...control}
              value={end}
              disabled={disabled}
              onChange={(event) => changeEnd(event.target.value)}
              data-testid="meetings-schedule-ends"
            />
          )}
        </Field>
        <VisuallyHidden live data-testid="meetings-schedule-ends-moved">
          {announcement}
        </VisuallyHidden>
      </div>
    </Card>
  )
}
