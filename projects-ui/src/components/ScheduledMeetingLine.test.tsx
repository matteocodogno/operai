/**
 * @vitest-environment jsdom
 *
 * ScheduledMeetingLine (specs/20261126-meeting-scheduling AC-6.6, A1): the date-time to every reader, the title as a
 * link only when it is given (a reader who can open the meeting), the Cancelled badge.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { formatDateTime } from '@operai/ui'
import { it as italian, strings } from '../strings'

vi.mock('shell/session', () => ({
  usePermissions: () => ({ epoch: 0, apps: [], roles: [], departments: [], permissions: [] }),
  apiFetch: vi.fn(),
  getMeetingsApiBaseUrl: () => 'http://meetings-api.test',
}))

import ScheduledMeetingLine from './ScheduledMeetingLine'

afterEach(cleanup)

const START = '2026-11-27T09:00:00.000Z'
const open = { meetingId: 'm1', plannedStart: START, cancelled: false }

describe('ScheduledMeetingLine', () => {
  it('a reader who can open the meeting sees the date-time and the title as a link to it', () => {
    render(<ScheduledMeetingLine meeting={open} title="Kick-off" />)
    const line = screen.getByTestId('scheduled-meeting-m1')
    expect(line.textContent).toBe(`${strings.tasks.row.scheduledMeeting(formatDateTime(START))} · Kick-off`)
    const link = screen.getByRole('link', { name: 'Kick-off' })
    expect(link.getAttribute('href')).toBe('/my-meetings/m/m1')
  })

  it('a reader who cannot sees the date-time alone: no title, no link, nothing focusable', () => {
    render(<ScheduledMeetingLine meeting={open} />)
    const line = screen.getByTestId('scheduled-meeting-m1')
    expect(line.textContent).toBe(strings.tasks.row.scheduledMeeting(formatDateTime(START)))
    expect(line.textContent).not.toContain('·')
    expect(screen.queryByRole('link')).toBeNull()
    expect(line.querySelector('a, button, [tabindex]')).toBeNull()
  })

  it('a cancelled meeting carries the Cancelled badge, with or without the title', () => {
    const { rerender } = render(<ScheduledMeetingLine meeting={{ ...open, cancelled: true }} />)
    expect(screen.getByTestId('scheduled-meeting-m1-cancelled').textContent).toBe('Cancelled')
    expect(screen.queryByRole('link')).toBeNull()
    rerender(<ScheduledMeetingLine meeting={{ ...open, cancelled: true }} title="Kick-off" />)
    expect(screen.getByTestId('scheduled-meeting-m1-cancelled').textContent).toBe('Cancelled')
    expect(screen.getByRole('link', { name: 'Kick-off' })).toBeTruthy()
  })

  it('an open meeting has no badge', () => {
    render(<ScheduledMeetingLine meeting={open} title="Kick-off" />)
    expect(screen.queryByTestId('scheduled-meeting-m1-cancelled')).toBeNull()
  })

  it('shows a title as text, never as markup', () => {
    render(<ScheduledMeetingLine meeting={open} title={'<img src=x onerror=alert(1)> & co'} />)
    expect(screen.getByRole('link').textContent).toBe('<img src=x onerror=alert(1)> & co')
    expect(screen.getByTestId('scheduled-meeting-m1').querySelector('img')).toBeNull()
  })

  it('builds the href from the id alone, path-encoded', () => {
    render(<ScheduledMeetingLine meeting={{ ...open, meetingId: 'a/b?c' }} title="T" />)
    expect(screen.getByRole('link').getAttribute('href')).toBe('/my-meetings/m/a%2Fb%3Fc')
  })
})

describe('copy', () => {
  it('has the Italian line and badge, and the English ones', () => {
    expect(italian.tasks.row.scheduledMeeting('27.11.2026 10:00')).toBe('Meeting pianificato: 27.11.2026 10:00')
    expect(italian.tasks.row.meetingCancelled).toBe('Annullata')
    expect(strings.tasks.row.scheduledMeeting('27.11.2026 10:00')).toBe('Scheduled meeting: 27.11.2026 10:00')
  })
})
