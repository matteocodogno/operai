/**
 * @vitest-environment jsdom
 *
 * The When card (specs/20261126-meeting-scheduling T42; AC-1.3, design.md S1 §2 and Accessibility): Ends follows Starts until it
 * has been edited by hand, the live duration, the 3 h error, the time zone hint, the polite "Ends moved to" announcement.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { en } from '../../strings'
import { WhenCard } from './WhenCard'

afterEach(cleanup)

function Harness({
  initial = { start: '2026-12-01T10:00', end: '2026-12-01T11:00' },
  startError,
  endError,
  endFollowsStart,
}: {
  initial?: { start: string; end: string }
  startError?: string
  endError?: string
  endFollowsStart?: boolean
}) {
  const [when, setWhen] = useState(initial)
  return (
    <WhenCard
      {...when}
      onChange={setWhen}
      timeZone="Europe/Rome"
      startError={startError}
      endError={endError}
      {...(endFollowsStart !== undefined ? { endFollowsStart } : {})}
    />
  )
}

const starts = () => screen.getByLabelText(new RegExp(`^${en.schedule.when.starts}`)) as HTMLInputElement
const ends = () => screen.getByLabelText(new RegExp(`^${en.schedule.when.ends}`)) as HTMLInputElement
const moved = () => screen.getByTestId('meetings-schedule-ends-moved')

describe('the fields', () => {
  it('Starts and Ends are required datetime-local inputs, and the hint names the time zone', () => {
    render(<Harness />)
    expect(starts().type).toBe('datetime-local')
    expect(ends().type).toBe('datetime-local')
    expect(starts().getAttribute('aria-required')).toBe('true')
    expect(ends().getAttribute('aria-required')).toBe('true')
    expect(screen.getByText(en.schedule.when.timeZone('Europe/Rome'))).not.toBeNull()
  })

  it('shows the live duration, and Ends is described by it', () => {
    render(<Harness />)
    const line = screen.getByTestId('meetings-schedule-duration')
    expect(line.textContent).toBe(en.schedule.when.duration('1 h'))
    expect(ends().getAttribute('aria-describedby')).toContain(line.parentElement!.id)
  })

  it('updates the duration as Ends changes, in minutes and in hours with minutes', () => {
    render(<Harness />)
    fireEvent.change(ends(), { target: { value: '2026-12-01T10:45' } })
    expect(screen.getByTestId('meetings-schedule-duration').textContent).toBe(en.schedule.when.duration('45 min'))
    fireEvent.change(ends(), { target: { value: '2026-12-01T12:30' } })
    expect(screen.getByTestId('meetings-schedule-duration').textContent).toBe(en.schedule.when.duration('2 h 30'))
  })

  it('exactly 3 h is allowed; 3 h 15 turns the duration line into the field error (AC-1.3)', () => {
    render(<Harness />)
    fireEvent.change(ends(), { target: { value: '2026-12-01T13:00' } })
    expect(screen.getByTestId('meetings-schedule-duration').textContent).toBe(en.schedule.when.duration('3 h'))
    expect(ends().getAttribute('aria-invalid')).toBeNull()

    fireEvent.change(ends(), { target: { value: '2026-12-01T13:15' } })
    expect(screen.queryByTestId('meetings-schedule-duration')).toBeNull()
    expect(screen.getByText(en.schedule.errors.tooLong)).not.toBeNull()
    expect(ends().getAttribute('aria-invalid')).toBe('true')
  })

  it('shows no duration while an end is before the start or either is empty', () => {
    render(<Harness />)
    fireEvent.change(ends(), { target: { value: '2026-12-01T09:00' } })
    expect(screen.queryByTestId('meetings-schedule-duration')).toBeNull()
    expect(screen.queryByText(en.schedule.errors.tooLong)).toBeNull()
    fireEvent.change(ends(), { target: { value: '' } })
    expect(screen.queryByTestId('meetings-schedule-duration')).toBeNull()
  })

  it('a stored error is shown on its field and wins over the live one', () => {
    render(<Harness initial={{ start: '2026-12-01T10:00', end: '2026-12-01T14:00' }} startError="Start bad" endError="End bad" />)
    expect(screen.getByText('Start bad')).not.toBeNull()
    expect(screen.getByText('End bad')).not.toBeNull()
    expect(screen.queryByText(en.schedule.errors.tooLong)).toBeNull()
    expect(starts().getAttribute('aria-invalid')).toBe('true')
  })
})

describe('Ends follows Starts until it is edited by hand', () => {
  it('moving Starts moves Ends by the same amount, keeping the length, and says so politely', () => {
    render(<Harness initial={{ start: '2026-12-01T10:00', end: '2026-12-01T11:30' }} />)
    fireEvent.change(starts(), { target: { value: '2026-12-01T14:00' } })
    expect(ends().value).toBe('2026-12-01T15:30')
    expect(moved().textContent).toBe(en.schedule.when.endMoved('15:30'))
    expect(moved().getAttribute('aria-live')).toBe('polite')
    expect(screen.getByTestId('meetings-schedule-duration').textContent).toBe(en.schedule.when.duration('1 h 30'))
  })

  it('carries Ends over midnight', () => {
    render(<Harness initial={{ start: '2026-12-01T22:00', end: '2026-12-01T23:00' }} />)
    fireEvent.change(starts(), { target: { value: '2026-12-01T23:30' } })
    expect(ends().value).toBe('2026-12-02T00:30')
  })

  it('once Ends is edited it is left alone, and nothing is announced', () => {
    render(<Harness />)
    fireEvent.change(ends(), { target: { value: '2026-12-01T12:00' } })
    fireEvent.change(starts(), { target: { value: '2026-12-01T10:30' } })
    expect(ends().value).toBe('2026-12-01T12:00')
    expect(moved().textContent).toBe('')
  })

  it('a start typed half way (empty) does not move Ends, and the next complete one moves it from the last complete start', () => {
    render(<Harness />)
    fireEvent.change(starts(), { target: { value: '' } })
    expect(ends().value).toBe('2026-12-01T11:00')
    fireEvent.change(starts(), { target: { value: '2026-12-01T12:00' } })
    expect(ends().value).toBe('2026-12-01T13:00')
  })

  it('does not follow when the end already belongs to the person', () => {
    render(<Harness endFollowsStart={false} />)
    fireEvent.change(starts(), { target: { value: '2026-12-01T12:00' } })
    expect(ends().value).toBe('2026-12-01T11:00')
  })
})
