/**
 * @vitest-environment jsdom
 *
 * Scheduled meetings on the My tasks board (specs/20261126-meeting-scheduling AC-1.2, AC-6.6, AC-6.7, A1), through the
 * real router: the board asks ONE lookup (ids once each, the whole rendered board), the card carries the date-time hint
 * only, the drawer the lines (title link only for the ids the lookup returned) and "Schedule meeting" for a project task.
 * The project page renders the same `TaskBoard`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { RouterProvider } from '@tanstack/react-router'
import { formatDateTime } from '@operai/ui'
import ProjectsShell from '../components/ProjectsShell'
import { createAppRouter } from '../router'
import { fakeApi, projectTask, scheduledMeeting, scope } from '../test-support/fakeApi'
import { openCard } from '../test-support/taskBoard'
import { strings } from '../strings'

const shell = vi.hoisted(() => ({ apiFetch: vi.fn(), perms: [] as { resource: string; action: string }[] }))
vi.mock('shell/session', () => ({
  usePermissions: () => ({ epoch: 0, apps: [], roles: [], departments: [], permissions: shell.perms }),
  apiFetch: shell.apiFetch,
  getProjectsApiBaseUrl: () => 'http://projects-api.test',
  getAuthBaseUrl: () => 'http://auth.test',
  getActivitiesApiBaseUrl: () => 'http://activities-api.test',
  getMeetingsApiBaseUrl: () => 'http://meetings-api.test',
  useSession: () => ({ data: { user: { id: 'u-zed', name: 'Zed' } } }),
}))

const ACCESS = [{ resource: 'meetings', action: 'access' }]
const D1 = '2026-12-01T09:00:00.000Z'
const D2 = '2026-12-03T14:30:00.000Z'

const page = (items: unknown[]) => ({ items, total: items.length, page: 1, pageSize: 100 })

const preSalesTask = (id: string, over: Record<string, unknown> = {}) =>
  projectTask(id, {
    kind: 'pre_sales',
    subject: `Pre-sales ${id}`,
    project: null,
    company: { id: 'c9', name: 'Globex AG' },
    deal: { id: 'd1', title: 'Website' },
    ...over,
  })

const lookup = (openable: Record<string, string>) => (_url: URL, init: RequestInit | undefined) => {
  const ids = (JSON.parse(String(init?.body)) as { ids: string[] }).ids
  return { status: 200, body: { items: ids.filter((id) => id in openable).map((id) => ({ id, title: openable[id] })) } }
}

const lookupCalls = () => shell.apiFetch.mock.calls.filter(([url]) => String(url).endsWith('/meetings/lookup'))

const renderPage = async (
  items: unknown[],
  first: string,
  meetings: ReturnType<typeof lookup> | (() => { status: number }) = lookup({}),
) => {
  shell.apiFetch.mockImplementation(
    fakeApi({
      'GET /scope': () => ({ status: 200, body: scope() }),
      'GET /tasks': (url) => ({ status: 200, body: page(url.searchParams.get('status') === 'done' ? [] : items) }),
      'POST /meetings/lookup': meetings as never,
    }),
  )
  window.history.pushState(null, '', '/tasks')
  render(<RouterProvider router={createAppRouter(undefined, ProjectsShell)} />)
  await screen.findByTestId(`my-task-${first}`)
}

beforeEach(() => {
  shell.perms = ACCESS
  shell.apiFetch.mockReset()
  window.scrollTo = () => undefined
  window.requestAnimationFrame = (callback: FrameRequestCallback) => {
    callback(0)
    return 0
  }
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Schedule meeting on the My tasks board (AC-1.2, AC-1.8)', () => {
  it('a project task’s drawer links the schedule page next to "Start a meeting"', async () => {
    await renderPage([projectTask('t1', { subject: 'Write the offer' })], 't1')
    const drawer = await openCard('my-task', 't1')
    const link = drawer.getByRole('link', { name: strings.tasks.row.scheduleMeetingFor('Write the offer') })
    expect(drawer.getByTestId('my-task-t1-meeting').nextElementSibling).toBe(link)
    const url = new URL(link.getAttribute('href')!, 'http://suite.test')
    expect(url.pathname).toBe('/meetings/schedule')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      hostApp: 'projects',
      hostType: 'project',
      hostId: 'p1',
      title: 'Write the offer',
      originApp: 'activities',
      originTask: 't1',
    })
  })

  it('is absent without meetings:access, and on a pre-sales task', async () => {
    shell.perms = []
    await renderPage([projectTask('t1'), preSalesTask('s1')], 't1')
    expect((await openCard('my-task', 't1')).queryByTestId('my-task-t1-schedule')).toBeNull()
    cleanup()
    shell.perms = ACCESS
    await renderPage([preSalesTask('s1')], 's1')
    expect((await openCard('my-task', 's1')).queryByTestId('my-task-s1-schedule')).toBeNull()
  })
})

describe('The board’s scheduled meetings (AC-6.6, AC-6.7, A1)', () => {
  it('the card hints the date-time only; the drawer shows both lines in planned order, a link only where the lookup answered', async () => {
    await renderPage(
      [projectTask('t1', { scheduledMeetings: [scheduledMeeting('m2', D2), scheduledMeeting('m1', D1, true)] })],
      't1',
      lookup({ m1: 'Kick-off' }),
    )
    const card = screen.getByTestId('my-task-t1')
    expect(within(card).getByTestId('task-card-meeting-t1').textContent).toBe(
      strings.tasks.row.scheduledMeeting(formatDateTime(D2)),
    )
    expect(card.querySelector('a')).toBeNull()
    const drawer = await openCard('my-task', 't1')
    const link = await drawer.findByRole('link', { name: 'Kick-off' })
    expect(link.getAttribute('href')).toBe('/my-meetings/m/m1')
    const lines = drawer.getAllByTestId(/^scheduled-meeting-m\d$/)
    expect(lines.map((line) => line.getAttribute('data-testid'))).toEqual(['scheduled-meeting-m1', 'scheduled-meeting-m2'])
    expect(drawer.getByTestId('scheduled-meeting-m1-cancelled').textContent).toBe('Cancelled')
    expect(lines[1]!.textContent).toBe(strings.tasks.row.scheduledMeeting(formatDateTime(D2)))
    expect(lines[1]!.querySelector('a, button, [tabindex]')).toBeNull()
  })

  it('a pre-sales task shows its lines too', async () => {
    await renderPage([preSalesTask('s1', { scheduledMeetings: [scheduledMeeting('m1', D1)] })], 's1', lookup({ m1: 'Demo' }))
    const drawer = await openCard('my-task', 's1')
    expect(await drawer.findByRole('link', { name: 'Demo' })).toBeTruthy()
  })

  it('when the lookup fails every line is plain', async () => {
    await renderPage([projectTask('t1', { scheduledMeetings: [scheduledMeeting('m1', D1)] })], 't1', () => ({ status: 503 }))
    await waitFor(() => expect(lookupCalls()).toHaveLength(1))
    const drawer = await openCard('my-task', 't1')
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(drawer.getByTestId('scheduled-meeting-m1').textContent).toBe(strings.tasks.row.scheduledMeeting(formatDateTime(D1)))
    expect(drawer.queryByTestId('scheduled-meeting-m1-link')).toBeNull()
  })

  it('asks ONE lookup for the whole board, each id once, and none without meetings', async () => {
    await renderPage(
      [
        projectTask('t1', { scheduledMeetings: [scheduledMeeting('m1', D1)] }),
        projectTask('t2', { scheduledMeetings: [scheduledMeeting('m2', D1), scheduledMeeting('m1', D2)] }),
        preSalesTask('s1', { scheduledMeetings: [scheduledMeeting('m3', D2)] }),
        projectTask('t3'),
      ],
      't1',
      lookup({ m1: 'One', m2: 'Two', m3: 'Three' }),
    )
    await waitFor(() => expect(lookupCalls()).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(lookupCalls()).toHaveLength(1)
    const ids = (JSON.parse(String(lookupCalls()[0]![1].body)) as { ids: string[] }).ids
    expect([...ids].sort()).toEqual(['m1', 'm2', 'm3'])
  })

  it('asks nothing when no task has a meeting', async () => {
    await renderPage([projectTask('t1')], 't1')
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(lookupCalls()).toHaveLength(0)
  })
})
