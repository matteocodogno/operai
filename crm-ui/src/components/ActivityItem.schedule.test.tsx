/**
 * @vitest-environment jsdom
 *
 * Scheduling from a CRM task (specs/20261126-meeting-scheduling AC-1.2, AC-1.8, AC-6.6, AC-6.7, AC-10.2, A1):
 * "Schedule meeting" as the row's first action, for holders of `meetings:access`, with the task's deal (else company)
 * as host and the task as origin; and one "Scheduled meeting: <date-time>" line per meeting scheduled from the task,
 * the title as a link only for ids meetings-api's lookup answers for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { formatDateTime } from '@operai/ui'
import ActivityItem from './ActivityItem'
import type { Activity } from '../lib/types'
import { RouterWrapper } from '../test-support/RouterWrapper'
import { fakeApi, scheduledMeeting } from '../test-support/fakeApi'
import { strings } from '../strings'

const shell = vi.hoisted(() => ({
  perms: [] as { resource: string; action: string }[],
  apiFetch: vi.fn(),
}))

vi.mock('shell/session', () => ({
  useSession: () => ({ data: { user: { id: 'u-me' } } }),
  usePermissions: () => ({ epoch: 1, apps: [], roles: [], departments: [], permissions: shell.perms }),
  apiFetch: shell.apiFetch,
  getCrmApiBaseUrl: () => 'http://crm-api.test',
  getActivitiesApiBaseUrl: () => 'http://activities-api.test',
  getAuthBaseUrl: () => 'http://auth.test',
  getMeetingsApiBaseUrl: () => 'http://meetings-api.test',
}))

const ACCESS = [{ resource: 'meetings', action: 'access' }]
const D1 = '2026-12-01T09:00:00.000Z'
const D2 = '2026-12-03T14:30:00.000Z'

const taskActivity = (id: string, overrides: Partial<Activity> = {}): Activity => ({
  id,
  type: 'task',
  subject: 'Send the offer & scope',
  body: null,
  occurredAt: '2026-11-03T09:30:00.000Z',
  company: { id: 'c1', name: 'Acme SA' },
  contact: null,
  deal: { id: 'd1', title: 'Platform rebuild' },
  author: { id: 'u-author', name: 'Ada Author', status: 'active' },
  participants: [],
  task: { dueDate: '2026-11-20', assignee: null, completedAt: null, completedBy: null },
  createdAt: '2026-11-03T08:00:00.000Z',
  updatedAt: '2026-11-03T08:00:00.000Z',
  ...overrides,
})

const noop = () => undefined
const rows = (...activities: Activity[]) => (
  <>
    {activities.map((activity) => (
      <ActivityItem key={activity.id} activity={activity} onChanged={noop} onEdit={noop} onDeleted={noop} />
    ))}
  </>
)
const show = (...activities: Activity[]) => render(rows(...activities), { wrapper: RouterWrapper })

/** meetings-api's lookup: answers a title only for the ids in `openable`, in the shape of the contract. */
const lookup = (openable: Record<string, string>) =>
  vi.fn((_url: URL, init: RequestInit | undefined) => {
    const ids = (JSON.parse(String(init?.body)) as { ids: string[] }).ids
    return { status: 200, body: { items: ids.filter((id) => id in openable).map((id) => ({ id, title: openable[id] })) } }
  })
const serve = (handler: ReturnType<typeof lookup> | (() => { status: number; body?: unknown })) =>
  shell.apiFetch.mockImplementation(fakeApi({ 'POST /meetings/lookup': handler as never }))
const lookupCalls = () => shell.apiFetch.mock.calls.filter(([url]) => String(url).endsWith('/meetings/lookup'))
const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

beforeEach(() => {
  shell.perms = ACCESS
  shell.apiFetch.mockReset()
})
afterEach(cleanup)

describe('Schedule meeting on a CRM task (AC-1.2, AC-1.8)', () => {
  it('links the schedule page: the deal as host, the task title, the task as origin; accessible name names the task', () => {
    show(taskActivity('t1'))
    const link = screen.getByRole('link', { name: strings.tasks.scheduleMeetingFor('Send the offer & scope') })
    expect(link.textContent).toBe('Schedule meeting')
    const url = new URL(link.getAttribute('href')!, 'http://suite.test')
    expect(url.pathname).toBe('/meetings/schedule')
    expect([...url.searchParams.keys()]).toEqual(['hostApp', 'hostType', 'hostId', 'title', 'originApp', 'originTask'])
    expect(Object.fromEntries(url.searchParams)).toEqual({
      hostApp: 'crm',
      hostType: 'deal',
      hostId: 'd1',
      title: 'Send the offer & scope',
      originApp: 'activities',
      originTask: 't1',
    })
  })

  it('hosts a task about a company with no deal on the company', () => {
    show(taskActivity('t1', { deal: null }))
    const url = new URL(screen.getByTestId('crm-activity-t1-schedule').getAttribute('href')!, 'http://suite.test')
    expect(url.searchParams.get('hostType')).toBe('company')
    expect(url.searchParams.get('hostId')).toBe('c1')
  })

  it('is the first of the row’s own actions: right after Start and Done, before the author’s Edit and Delete', () => {
    show(taskActivity('t1', { author: { id: 'u-me', name: 'Me', status: 'active' } }))
    const group = screen.getByRole('group', { name: strings.activities.actionsFor('Send the offer & scope') })
    const schedule = within(group).getByTestId('crm-activity-t1-schedule')
    const edit = within(group).getByRole('button', { name: 'Edit' })
    // The library lays Start and Done out first; the app's actions follow, Schedule meeting leading them.
    expect(schedule.previousElementSibling).toBe(screen.getByTestId('crm-activity-t1-toggle'))
    expect(schedule.nextElementSibling).toBe(edit)
  })

  it('is absent without meetings:access', () => {
    shell.perms = [{ resource: 'crm', action: 'read' }]
    show(taskActivity('t1'))
    expect(screen.queryByTestId('crm-activity-t1-schedule')).toBeNull()
    expect(screen.queryByRole('link', { name: /Schedule a meeting from/ })).toBeNull()
  })

  it('is absent on a parentless task (no deal and no company)', () => {
    show(taskActivity('t1', { deal: null, company: undefined as unknown as Activity['company'] }))
    expect(screen.queryByTestId('crm-activity-t1-schedule')).toBeNull()
  })

  it('is absent on anything that is not a task', () => {
    show(taskActivity('n1', { type: 'note', task: null }))
    expect(screen.queryByTestId('crm-activity-n1-schedule')).toBeNull()
  })

  it('is absent when the shell cannot say what the person may do', async () => {
    vi.resetModules()
    vi.doMock('shell/session', () => ({
      useSession: () => ({ data: { user: { id: 'u-me' } } }),
      apiFetch: vi.fn(),
      getActivitiesApiBaseUrl: () => 'http://activities-api.test',
    }))
    const { default: Item } = await import('./ActivityItem')
    const { RouterWrapper: Wrapper } = await import('../test-support/RouterWrapper')
    render(<Item activity={taskActivity('t1')} onChanged={noop} onEdit={noop} onDeleted={noop} />, { wrapper: Wrapper })
    expect(screen.getByTestId('crm-activity-t1')).toBeTruthy()
    expect(screen.queryByTestId('crm-activity-t1-schedule')).toBeNull()
    vi.doUnmock('shell/session')
  })
})

describe('The task’s scheduled meetings (AC-6.6, AC-6.7, AC-10.2, A1)', () => {
  it('shows nothing, and asks nothing, for a task without scheduled meetings', async () => {
    serve(lookup({}))
    show(taskActivity('t1'), taskActivity('t2', { scheduledMeetings: [] }))
    await settle()
    expect(screen.queryByTestId(/^scheduled-meeting-/)).toBeNull()
    expect(lookupCalls()).toHaveLength(0)
  })

  it('shows two meetings as two lines in planned order, none truncated', async () => {
    serve(lookup({ m1: 'Kick-off', m2: 'Review' }))
    show(taskActivity('t1', { scheduledMeetings: [scheduledMeeting('m2', D2), scheduledMeeting('m1', D1)] }))
    const lines = await screen.findAllByTestId(/^scheduled-meeting-m\d$/)
    expect(lines.map((line) => line.getAttribute('data-testid'))).toEqual(['scheduled-meeting-m1', 'scheduled-meeting-m2'])
    expect(lines[0]!.closest('p')!.textContent).toContain(strings.tasks.scheduledMeeting(formatDateTime(D1)))
    expect(lines[1]!.closest('p')!.textContent).toContain(strings.tasks.scheduledMeeting(formatDateTime(D2)))
    // Two lines, two paragraphs: the line is never merged into another or clipped.
    expect(lines[0]!.closest('p')).not.toBe(lines[1]!.closest('p'))
    await waitFor(() => expect(screen.getAllByRole('link', { name: /^(Kick-off|Review)$/ })).toHaveLength(2))
  })

  it('links the title only for the id the lookup returned; the other line stays plain text and unfocusable', async () => {
    serve(lookup({ m1: 'Kick-off' }))
    show(taskActivity('t1', { scheduledMeetings: [scheduledMeeting('m1', D1), scheduledMeeting('m2', D2)] }))
    const link = await screen.findByRole('link', { name: 'Kick-off' })
    expect(link.getAttribute('href')).toBe('/my-meetings/m/m1')
    const plain = screen.getByTestId('scheduled-meeting-m2')
    expect(plain.textContent).toBe(strings.tasks.scheduledMeeting(formatDateTime(D2)))
    expect(plain.querySelector('a, button, [tabindex]')).toBeNull()
    expect(screen.queryByTestId('scheduled-meeting-m2-link')).toBeNull()
  })

  it.each([
    ['a refusal', () => ({ status: 403 })],
    ['a server error', () => ({ status: 503, body: { status: 503 } })],
    ['an unusable answer', () => ({ status: 200, body: { items: 'nope' } })],
  ])('when meetings-api answers with %s both lines are plain', async (_name, answer) => {
    serve(answer)
    show(taskActivity('t1', { scheduledMeetings: [scheduledMeeting('m1', D1), scheduledMeeting('m2', D2)] }))
    await waitFor(() => expect(lookupCalls()).toHaveLength(1))
    await settle()
    expect(screen.getByTestId('scheduled-meeting-m1').textContent).toContain(formatDateTime(D1))
    expect(screen.getByTestId('scheduled-meeting-m2').textContent).toContain(formatDateTime(D2))
    expect(screen.queryByTestId('scheduled-meeting-m1-link')).toBeNull()
    expect(screen.queryByTestId('scheduled-meeting-m2-link')).toBeNull()
  })

  it('when meetings-api is unreachable the lines are plain and nothing is thrown', async () => {
    shell.apiFetch.mockRejectedValue(new TypeError('Failed to fetch'))
    show(taskActivity('t1', { scheduledMeetings: [scheduledMeeting('m1', D1)] }))
    await waitFor(() => expect(lookupCalls()).toHaveLength(1))
    await settle()
    expect(screen.getByTestId('scheduled-meeting-m1').textContent).toBe(strings.tasks.scheduledMeeting(formatDateTime(D1)))
  })

  it('shows a cancelled meeting with the Cancelled badge, title still a link for who can open it', async () => {
    serve(lookup({ m1: 'Kick-off' }))
    show(taskActivity('t1', { scheduledMeetings: [scheduledMeeting('m1', D1, true), scheduledMeeting('m2', D2, true)] }))
    expect(screen.getByTestId('scheduled-meeting-m1-cancelled').textContent).toBe('Cancelled')
    expect(screen.getByTestId('scheduled-meeting-m2-cancelled').textContent).toBe('Cancelled')
    await screen.findByRole('link', { name: 'Kick-off' })
    expect(screen.queryByTestId('scheduled-meeting-m2-link')).toBeNull()
  })

  it('a reader without meetings:access still sees the date-time lines, and a task whose details are hidden too', () => {
    shell.perms = []
    serve(lookup({}))
    show(taskActivity('t1', { detailsHidden: true, scheduledMeetings: [scheduledMeeting('m1', D1)] }))
    expect(screen.getByTestId('scheduled-meeting-m1').textContent).toContain(formatDateTime(D1))
  })

  it('does not ask for the meetings of a note, call or email, whatever the payload says', async () => {
    serve(lookup({ m1: 'X' }))
    show(taskActivity('n1', { type: 'note', task: null, scheduledMeetings: [scheduledMeeting('m1', D1)] }))
    await settle()
    expect(screen.queryByTestId('scheduled-meeting-m1')).toBeNull()
    expect(lookupCalls()).toHaveLength(0)
  })

  it('asks ONE lookup for a whole list of rows, ids once each', async () => {
    serve(lookup({ m1: 'One', m2: 'Two', m3: 'Three' }))
    show(
      taskActivity('t1', { scheduledMeetings: [scheduledMeeting('m1', D1)] }),
      taskActivity('t2', { scheduledMeetings: [scheduledMeeting('m2', D1), scheduledMeeting('m1', D2)] }),
      taskActivity('t3', { scheduledMeetings: [scheduledMeeting('m3', D2)] }),
      taskActivity('t4'),
    )
    await screen.findByRole('link', { name: 'Three' })
    expect(lookupCalls()).toHaveLength(1)
    const [url, init] = lookupCalls()[0]!
    expect(url).toBe('http://meetings-api.test/meetings/lookup')
    expect(init.method).toBe('POST')
    expect((JSON.parse(String(init.body)) as { ids: string[] }).ids.sort()).toEqual(['m1', 'm2', 'm3'])
    expect(screen.getAllByRole('link', { name: 'One' })).toHaveLength(2)
  })

  it('splits a list of more than 50 distinct meetings into requests of at most 50 ids', async () => {
    const all = Array.from({ length: 60 }, (_, i) => `m${i}`)
    serve(lookup(Object.fromEntries(all.map((id) => [id, `T ${id}`]))))
    show(taskActivity('t1', { scheduledMeetings: all.map((id) => scheduledMeeting(id, D1)) }))
    await screen.findByRole('link', { name: 'T m59' })
    expect(lookupCalls().map(([, init]) => (JSON.parse(String(init.body)) as { ids: string[] }).ids.length)).toEqual([50, 10])
  })
})
