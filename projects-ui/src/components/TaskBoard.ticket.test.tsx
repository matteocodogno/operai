/**
 * @vitest-environment jsdom
 *
 * The ticket mark on the board and its "Tickets only" filter (specs/20261221-service-desk AC-6.1, AC-6.2, design S7, S9):
 * a ticket's card is marked and an internal task's is not; the filter is a checkbox above the board that reads the lists
 * again with `ticket=only`, announces the result, words the empty lanes for tickets, keeps itself in memory only (D-4),
 * stays through a failed read, and is offered exactly when the desk is, or may be, there (`ticketFilterShown`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { fakeApi, problem, projectDetail, projectTask } from '../test-support/fakeApi'
import type { FakeHandler } from '../test-support/fakeApi'
import { laneCards } from '../test-support/taskBoard'
import type { ResourceState } from '../hooks/useResource'
import type { DeskView } from '../lib/deskApi'

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('shell/session', () => ({
  usePermissions: () => ({ epoch: 0, apps: [], roles: [], departments: [], permissions: [] }),
  apiFetch,
  getProjectsApiBaseUrl: () => 'http://projects-api.test',
  getAuthBaseUrl: () => 'http://auth.test',
  getActivitiesApiBaseUrl: () => 'http://activities-api.test',
  useSession: () => ({ data: { user: { id: 'u-ada', name: 'Ada Lovelace' } } }),
}))

import TasksCard from './TasksCard'
import { ticketFilterShown } from './TaskModel'

const owner = { owner: { guestId: 'g1', state: 'listed', name: 'Gina Guest', email: 'gina@client.example' } }
const ticket = (id: string) => projectTask(id, { subject: `Ticket ${id}`, ticket: owner })
const plain = (id: string) => projectTask(id, { subject: `Task ${id}`, ticket: null })

const page = (items: unknown[]) => ({ items, total: items.length, page: 1, pageSize: 100 })

/** A fake activities-api that answers by `status` and by `ticket=only`. */
const tasksApi =
  (all: unknown[], onlyTickets?: unknown[]): FakeHandler =>
  (url) => {
    const done = url.searchParams.get('status') === 'done'
    if (done) return { status: 200, body: page([]) }
    const only = url.searchParams.get('ticket') === 'only'
    return {
      status: 200,
      body: page(only ? (onlyTickets ?? all.filter((task) => (task as { ticket: unknown }).ticket)) : all),
    }
  }

const renderCard = (routes: Record<string, FakeHandler>, showTicketFilter = true) => {
  apiFetch.mockImplementation(fakeApi(routes))
  return render(
    <TasksCard project={projectDetail()} canManage currentUserId="u-ada" showTicketFilter={showTicketFilter} />,
  )
}

const taskReads = () =>
  apiFetch.mock.calls.map(([input]) => new URL(String(input))).filter((url) => url.pathname === '/tasks')

const filter = () => screen.getByRole('checkbox', { name: 'Tickets only' }) as HTMLInputElement
const lane = (id: 'open' | 'in_progress' | 'done') => laneCards('project-tasks', id, 'project-task')

beforeEach(() => {
  window.scrollTo = () => undefined
  window.requestAnimationFrame = (callback: FrameRequestCallback) => {
    callback(0)
    return 0
  }
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('the ticket mark on the board (AC-6.1)', () => {
  it('marks a ticket and only a ticket', async () => {
    renderCard({ 'GET /tasks': tasksApi([ticket('t1'), plain('t2')]) })
    await screen.findByTestId('project-task-t1')
    expect(within(screen.getByTestId('project-task-t1')).getByText('Ticket')).toBeTruthy()
    expect(within(screen.getByTestId('project-task-t2')).queryByText('Ticket')).toBeNull()
  })
})

describe('Tickets only (AC-6.2)', () => {
  it('is off by default: no request carries ticket=, both kinds are listed', async () => {
    renderCard({ 'GET /tasks': tasksApi([ticket('t1'), plain('t2')]) })
    await screen.findByTestId('project-task-t1')
    expect(filter().checked).toBe(false)
    expect(taskReads().every((url) => !url.searchParams.has('ticket'))).toBe(true)
    expect(lane('open')).toEqual(['project-task-t1', 'project-task-t2'])
  })

  it('reads both lists again with ticket=only, shows only the tickets and announces it', async () => {
    renderCard({ 'GET /tasks': tasksApi([ticket('t1'), plain('t2')]) })
    await screen.findByTestId('project-task-t2')
    filter().focus()
    fireEvent.click(filter())

    await waitFor(() => expect(lane('open')).toEqual(['project-task-t1']))
    const reads = taskReads().filter((url) => url.searchParams.get('ticket') === 'only')
    expect(reads.map((url) => url.searchParams.get('status')).sort()).toEqual(['done', 'open'])
    expect(reads.every((url) => url.searchParams.get('projectId') === 'p1')).toBe(true)
    await waitFor(() =>
      expect(screen.getByTestId('project-tasks-filter-status').textContent).toBe('Showing tickets only.'),
    )
    expect(document.activeElement).toBe(filter())
  })

  it('shows the loading state while the filtered read runs, and counts the filtered cards', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    renderCard({
      'GET /tasks': async (url, init) => {
        if (url.searchParams.get('ticket') === 'only') await gate
        return tasksApi([ticket('t1'), plain('t2')])(url, init)
      },
    })
    await screen.findByTestId('project-task-t2')
    fireEvent.click(filter())
    expect(await screen.findByText('Loading tasks…')).toBeTruthy()
    release()
    await waitFor(() => expect(lane('open')).toEqual(['project-task-t1']))
    expect(within(screen.getByTestId('project-tasks-lane-open')).getByText('1')).toBeTruthy()
  })

  it('words the empty lanes for tickets, and unchecking announces and lists everything again', async () => {
    renderCard({ 'GET /tasks': tasksApi([plain('t2')], []) })
    await screen.findByTestId('project-task-t2')
    fireEvent.click(filter())
    expect(await screen.findByText('No open tickets.')).toBeTruthy()
    expect(screen.getByText('No tickets in progress.')).toBeTruthy()
    expect(screen.getByText('No tickets done in the last 30 days.')).toBeTruthy()
    fireEvent.click(screen.getByTestId('project-tasks-show-older'))
    expect(await screen.findByText('No tickets done yet.')).toBeTruthy()

    fireEvent.click(filter())
    await screen.findByTestId('project-task-t2')
    await waitFor(() =>
      expect(screen.getByTestId('project-tasks-filter-status').textContent).toBe('Showing all tasks.'),
    )
  })

  it('stays through a failed read: the board’s own warning with Retry, the checkbox still there and checked', async () => {
    let fail = true
    renderCard({
      'GET /tasks': (url, init) =>
        fail && url.searchParams.get('ticket') === 'only'
          ? problem(500, undefined, {}, 'boom')
          : tasksApi([ticket('t1'), plain('t2')])(url, init),
    })
    await screen.findByTestId('project-task-t2')
    fireEvent.click(filter())
    await screen.findByTestId('project-tasks-error')
    expect(filter().checked).toBe(true)
    fail = false
    fireEvent.click(within(screen.getByTestId('project-tasks-error')).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(lane('open')).toEqual(['project-task-t1']))
  })

  it('is kept in memory only: a new mount starts off, and nothing is written to web storage', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    renderCard({ 'GET /tasks': tasksApi([ticket('t1'), plain('t2')]) })
    await screen.findByTestId('project-task-t2')
    fireEvent.click(filter())
    await waitFor(() => expect(lane('open')).toEqual(['project-task-t1']))
    expect(setItem).not.toHaveBeenCalled()
    cleanup()
    renderCard({ 'GET /tasks': tasksApi([ticket('t1'), plain('t2')]) })
    await screen.findByTestId('project-task-t2')
    expect(filter().checked).toBe(false)
    setItem.mockRestore()
  })

  it('is absent where the page says the desk is known to be absent', async () => {
    renderCard({ 'GET /tasks': tasksApi([plain('t2')]) }, false)
    await screen.findByTestId('project-task-t2')
    expect(screen.queryByRole('checkbox', { name: 'Tickets only' })).toBeNull()
  })

  it('confirms a task added while the filter is on, saying it is not shown; off, the plain confirmation', async () => {
    renderCard({
      'GET /tasks': tasksApi([ticket('t1')]),
      'GET /authz/users/directory': () => ({ status: 200, body: { users: [] } }),
      'POST /activities': () => ({ status: 201, body: plain('new') }),
    })
    await screen.findByTestId('project-task-t1')
    fireEvent.click(screen.getByTestId('project-tasks-add'))
    fireEvent.change(await screen.findByLabelText('Title', { exact: false }), { target: { value: 'Plan' } })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add task' }))
    expect((await screen.findByText('Task added.')).textContent).toBe('Task added.')

    cleanup()
    renderCard({
      'GET /tasks': tasksApi([ticket('t1')]),
      'GET /authz/users/directory': () => ({ status: 200, body: { users: [] } }),
      'POST /activities': () => ({ status: 201, body: plain('new') }),
    })
    await screen.findByTestId('project-task-t1')
    fireEvent.click(filter())
    await waitFor(() => expect(taskReads().some((url) => url.searchParams.get('ticket') === 'only')).toBe(true))
    fireEvent.click(screen.getByTestId('project-tasks-add'))
    fireEvent.change(await screen.findByLabelText('Title', { exact: false }), { target: { value: 'Plan' } })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add task' }))
    expect(await screen.findByText('Task added. It is not shown while Tickets only is on.')).toBeTruthy()
  })
})

describe('ticketFilterShown: when the page offers the filter (design S9)', () => {
  const state = (
    status: ResourceState<DeskView | null>['status'],
    data: DeskView | null,
  ): ResourceState<DeskView | null> => ({
    status,
    data,
    refreshing: false,
    error: null,
    retry: () => undefined,
    replace: () => undefined,
  })
  const desk = {} as DeskView

  it('is hidden for an internal project, whatever the desk read says', () => {
    expect(ticketFilterShown('internal', state('ready', desk))).toBe(false)
  })

  it('is shown for a desk, active or deactivated', () => {
    expect(ticketFilterShown('t_and_m', state('ready', desk))).toBe(true)
  })

  it('is shown while the desk read loads and when it failed: a desk may be there', () => {
    expect(ticketFilterShown('t_and_m', state('loading', null))).toBe(true)
    expect(ticketFilterShown('t_and_m', state('error', null))).toBe(true)
  })

  it('is hidden only when the desk is known to be absent', () => {
    expect(ticketFilterShown('t_and_m', state('ready', null))).toBe(false)
  })

  it('keeps a desk on screen while it is read again', () => {
    expect(ticketFilterShown('t_and_m', { ...state('ready', desk), refreshing: true })).toBe(true)
  })
})
