import { cx } from '../lib/cx'
import { formatDuration } from '../lib/format'
import { VisuallyHidden } from './VisuallyHidden'

export type DurationProps = {
  /** The amount of time, in whole minutes (a negative value shows as 0). */
  minutes: number
  className?: string
}

/**
 * Duration — hours worked as a figure: the short form for the eye ("2 h 30", in DM Mono, never wrapped) and the spoken
 * form for assistive technology ("2 hours, 30 minutes"), both from `formatDuration`. For a duration inside a sentence or
 * an `aria-label`, use `formatDuration(ms, { style: 'spoken' })` directly.
 */
export function Duration({ minutes, className }: DurationProps) {
  const ms = minutes * 60_000
  return (
    <span className={cx('duration', className)}>
      <span aria-hidden="true">{formatDuration(ms, { style: 'short' })}</span>
      <VisuallyHidden>{formatDuration(ms, { style: 'spoken' })}</VisuallyHidden>
    </span>
  )
}
