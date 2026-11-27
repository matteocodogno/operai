/**
 * @vitest-environment jsdom
 *
 * Scheduling from a project task, in its drawer (specs/20261126-meeting-scheduling AC-1.2, AC-1.8, AC-6.6, AC-6.7, A1):
 * "Schedule meeting" next to "Start a meeting" for a holder of `meetings:access` on a task with a project; and one
 * "Scheduled meeting: <date-time>" line per meeting, in planned order, the title a link only for the ids the board's
 * lookup returned (`meetingTitles`), a cancelled one with its badge.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { formatDateTime } from '@operai/ui'
import { projectTask, scheduledMeeting } from '../test-support/fakeApi'
import type { ProjectTask } from '../lib/activitiesApi'
import { strings } from '../strings'

const perms = vi.hoisted(() => ({ list: [] as { resource: string; action: string }[] }))

vi.mock('shell/session', () => ({
  usePermissions: () => ({ epoch: 1, apps: [], roles: [], departments: [], permissions: perms.list }),
  apiFetch: vi.fn(),
  getProjectsApiBaseUrl: () => 'http://projects-api.test',
  getAuthBaseUrl: () => 'http://auth.test',
  getActivitiesApiBaseUrl: () => 'http://activities-api.test',
  getMeetingsApiBaseUrl: () => 'http://meetings-api.test',
  useSession: () => ({ data: { user: { id: 'u-zed' } } }),
}))

import TaskDrawer from './TaskDrawer'

const ACCESS = [{ resource: 'meetings', action: 'access' }]
const D1 = '2026-12-01T09:00:00.000Z'
const D2 = '2026-12-03T14:30:00.000Z'
const noop = () => undefined

afterEach(() => {
  cleanup()
  perms.list = []
})

const renderDrawer = (over: Record<string, unknown> = {}, titles?: ReadonlyMap<string, string>) =>
  render(
    <TaskDrawer
      task={projectTask('t1', { subject: 'Kick-off & scope', ...over }) as unknown as ProjectTask}
      mode="project"
      currentUserId="u-zed"
      meetingTitles={titles}
      testIdPrefix="project-task"
      notice={null}
      onDismissNotice={noop}
      onClose={noop}
      onWritten={noop}
      onDeleted={noop}
      onStale={noop}
      onEdit={noop}
    />,
  )

describe('Schedule meeting in the drawer (AC-1.2, AC-1.8)', () => {
  it('links the schedule page with exactly the six parameters and the accessible name', () => {
    perms.list = ACCESS
    renderDrawer()
    const link = screen.getByRole('link', { name: 'Schedule a meeting from Kick-off & scope' })
    expect(link.textContent).toBe(strings.tasks.row.scheduleMeeting)
    const url = new URL(link.getAttribute('href')!, 'http://suite.test')
    expect(url.pathname).toBe('/meetings/schedule')
    expect([...url.searchParams.keys()].sort()).toEqual(['hostApp', 'hostId', 'hostType', 'originApp', 'originTask', 'title'])
    expect(Object.fromEntries(url.searchParams)).toEqual({
      hostApp: 'projects',
      hostType: 'project',
      hostId: 'p1',
      title: 'Kick-off & scope',
      originApp: 'activities',
      originTask: 't1',
    })
  })

  it('sits right after "Start a meeting"', () => {
    perms.list = ACCESS
    renderDrawer()
    expect(screen.getByTestId('project-task-t1-meeting').nextElementSibling).toBe(screen.getByTestId('project-task-t1-schedule'))
  })

  it('is absent without meetings:access', () => {
    renderDrawer()
    expect(screen.queryByTestId('project-task-t1-schedule')).toBeNull()
    expect(screen.queryByRole('link', { name: /Schedule a meeting from/ })).toBeNull()
  })

  it('is absent on a task with no project', () => {
    perms.list = ACCESS
    renderDrawer({ project: null })
    expect(screen.queryByTestId('project-task-t1-schedule')).toBeNull()
  })
})

describe('The drawer’s scheduled meetings (AC-6.6, AC-6.7, A1)', () => {
  it('shows nothing for a task without scheduled meetings', () => {
    renderDrawer()
    expect(screen.queryByTestId('project-task-t1-meetings')).toBeNull()
  })

  it('shows two lines in planned order, the title a link only for the id the lookup returned, the other unfocusable', () => {
    renderDrawer(
      { scheduledMeetings: [scheduledMeeting('m2', D2), scheduledMeeting('m1', D1)] },
      new Map([['m1', 'Kick-off']]),
    )
    const lines = screen.getAllByTestId(/^scheduled-meeting-m\d$/)
    expect(lines.map((line) => line.getAttribute('data-testid'))).toEqual(['scheduled-meeting-m1', 'scheduled-meeting-m2'])
    const link = screen.getByRole('link', { name: 'Kick-off' })
    expect(link.getAttribute('href')).toBe('/my-meetings/m/m1')
    expect(lines[1]!.textContent).toBe(strings.tasks.row.scheduledMeeting(formatDateTime(D2)))
    expect(lines[1]!.querySelector('a, button, [tabindex]')).toBeNull()
  })

  it('a reader without meetings:access and without titles still sees the date-time lines', () => {
    renderDrawer({ scheduledMeetings: [scheduledMeeting('m1', D1)] })
    expect(screen.getByTestId('scheduled-meeting-m1').textContent).toBe(strings.tasks.row.scheduledMeeting(formatDateTime(D1)))
    expect(screen.queryByTestId('scheduled-meeting-m1-link')).toBeNull()
  })

  it('shows a cancelled meeting with the Cancelled badge', () => {
    renderDrawer({ scheduledMeetings: [scheduledMeeting('m1', D1, true)] })
    expect(screen.getByTestId('scheduled-meeting-m1-cancelled').textContent).toBe('Cancelled')
  })
})
