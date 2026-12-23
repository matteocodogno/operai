/**
 * @vitest-environment jsdom
 *
 * A moved card stays in sight (specs/20261221-service-desk AC-6.12, AC-6.13, plan P14, design F10 steps 7 to 13): after a
 * move the server accepted, once BOTH lists have been read again and draw the card in its new lane, `TaskBoard` scrolls
 * that lane's list to it (`revealInList`, a spy here: jsdom lays nothing out) and, after a keyboard drop, focuses it
 * unless the focus is elsewhere. A refusal, a card the lists do not draw, a failed re-read, another list and a later move
 * reveal nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { stubLayoutForBoard } from '@operai/ui/board'
import { fakeApi, problem, projectDetail, projectTask } from '../test-support/fakeApi'
import type { FakeAnswer, FakeHandler } from '../test-support/fakeApi'
import { dragCard, openCard } from '../test-support/taskBoard'

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('shell/session', () => ({
  usePermissions: () => ({ epoch: 0, apps: [], roles: [], departments: [], permissions: [] }),
  apiFetch,
  getProjectsApiBaseUrl: () => 'http://projects-api.test',
  getAuthBaseUrl: () => 'http://auth.test',
  getActivitiesApiBaseUrl: () => 'http://activities-api.test',
  useSession: () => ({ data: { user: { id: 'u-ada', name: 'Ada Lovelace' } } }),
}))
vi.mock('shell/extensions', () => ({ HostExtension: () => null }))
vi.mock('../lib/revealCard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/revealCard')>()),
  revealInList: vi.fn(),
}))

import { revealInList } from '../lib/revealCard'
import TasksCard from './TasksCard'

type Deferred = { promise: Promise<void>; release: () => void }
const deferred = (): Deferred => {
  let release: () => void = () => undefined
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, release }
}

const taskIn = (id: string, status: 'open' | 'in_progress' = 'open') =>
  projectTask(id, {}, { dueDate: '2099-01-01', status })
const pageOf = (items: unknown[], total = items.length, pageNumber = 1) => ({
  items,
  total,
  page: pageNumber,
  pageSize: 100,
})

/** What the fake activities-api holds NOW, and what it parks until a test releases it. */
type Server = {
  open: unknown[]
  done: unknown[]
  /** The open list claims this total (more than it loads): "Load more" is offered, and answers `more` as page 2. */
  openTotal?: number
  more?: unknown[]
  failOpenRead?: (read: number) => boolean
  hold: { open: Deferred | null; done: Deferred | null; post: Record<string, Deferred> }
  reads: { open: number; done: number }
  post: (id: string) => FakeAnswer
}

const serverOf = (open: unknown[], done: unknown[] = []): Server => ({
  open,
  done,
  hold: { open: null, done: null, post: {} },
  reads: { open: 0, done: 0 },
  post: () => ({ status: 200, body: {} }),
})

const routesOf = (server: Server, ids: string[]): Record<string, FakeHandler> => {
  const routes: Record<string, FakeHandler> = {
    'GET /tasks': async (url) => {
      const status = url.searchParams.get('status') === 'done' ? 'done' : 'open'
      const read = (server.reads[status] += 1)
      const held = server.hold[status]
      // The first read of each list is the page's own; only a re-read is parked.
      if (held !== null && read > 1) await held.promise
      if (status === 'open' && server.failOpenRead?.(read)) return problem(500, undefined, {}, 'Database is down')
      if (status === 'open' && url.searchParams.get('page') === '2') {
        return { status: 200, body: pageOf(server.more ?? [], server.openTotal, 2) }
      }
      return { status: 200, body: pageOf(server[status], status === 'open' ? server.openTotal : undefined) }
    },
  }
  for (const id of ids) {
    for (const verb of ['start', 'stop', 'complete', 'reopen']) {
      routes[`POST /activities/${id}/${verb}`] = async () => {
        await server.hold.post[id]?.promise
        return server.post(id)
      }
    }
  }
  return routes
}

const renderCard = (server: Server, ids: string[]) => {
  apiFetch.mockImplementation(fakeApi(routesOf(server, ids)))
  return render(<TasksCard project={projectDetail()} canManage currentUserId="u-ada" />)
}

const card = (id: string) => screen.getByTestId(`project-task-${id}`)
const lane = (name: 'open' | 'in_progress' | 'done') => screen.getByTestId(`project-tasks-lane-${name}`)
const calls = () => vi.mocked(revealInList).mock.calls
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

let restoreLayout: () => void
beforeEach(() => {
  restoreLayout = stubLayoutForBoard()
  window.scrollTo = () => undefined
  window.requestAnimationFrame = (callback: FrameRequestCallback) => {
    callback(0)
    return 0
  }
})
afterEach(() => {
  restoreLayout()
  cleanup()
  vi.clearAllMocks()
})

describe('the moved card is brought into view in its new lane (AC-6.12)', () => {
  it('once, after both lists have been read again: not at the write’s answer, not after only one re-read', async () => {
    const server = serverOf([taskIn('t1'), taskIn('t2')])
    renderCard(server, ['t1', 't2'])
    const old = await screen.findByTestId('project-task-t1')
    server.hold.post.t1 = deferred()
    server.hold.open = deferred()
    server.hold.done = deferred()

    await dragCard(old, 1)
    await flush()
    expect(calls()).toHaveLength(0)

    server.open = [taskIn('t1', 'in_progress'), taskIn('t2')]
    server.hold.post.t1.release()
    await waitFor(() => expect(server.reads.open).toBe(2))
    expect(calls()).toHaveLength(0)

    server.hold.open.release()
    await waitFor(() => expect(within(lane('in_progress')).queryByTestId('project-task-t1')).not.toBeNull())
    await flush()
    expect(calls()).toHaveLength(0)

    server.hold.done.release()
    await waitFor(() => expect(calls()).toHaveLength(1))
    const [revealed, within_] = calls()[0]
    expect(revealed).toBe(card('t1'))
    expect(within_).toBe(lane('in_progress'))
    expect(lane('in_progress').contains(revealed)).toBe(true)
    await flush()
    expect(calls()).toHaveLength(1)
  })

  it('also after the drawer’s Start, which moves the card the same way', async () => {
    const server = serverOf([taskIn('t1')])
    renderCard(server, ['t1'])
    const drawer = await openCard('project-task', 't1')
    server.open = [taskIn('t1', 'in_progress')]

    fireEvent.click(drawer.getByRole('button', { name: 'Start' }))

    await waitFor(() => expect(calls()).toHaveLength(1))
    expect(calls()[0][0]).toBe(card('t1'))
    expect(calls()[0][1]).toBe(lane('in_progress'))
  })

  it('does nothing when the server refuses the move, nor for the stale re-read that follows', async () => {
    const server = serverOf([taskIn('t1')])
    server.post = () => problem(409, 'task_blocked', {}, 'Blocked') as FakeAnswer
    renderCard(server, ['t1'])
    await dragCard(await screen.findByTestId('project-task-t1'), 1)

    expect(await screen.findByTestId('project-tasks-move-error')).toBeTruthy()
    await waitFor(() => expect(server.reads.open).toBe(2))
    await flush()
    expect(calls()).toHaveLength(0)
  })

  it('does nothing when the re-read does not draw the card in its lane (beyond the loaded pages), even when Load more later does', async () => {
    const server = serverOf([taskIn('t2')])
    server.openTotal = 1
    renderCard(server, ['t1', 't2'])
    const moving = await screen.findByTestId('project-task-t2')
    // From now on the server's order puts the moved card beyond what is loaded.
    server.open = [taskIn('t3')]
    server.openTotal = 250
    server.more = [taskIn('t2', 'in_progress')]
    await dragCard(moving, 1)

    await waitFor(() => expect(server.reads.open).toBe(2))
    await screen.findByTestId('project-tasks-open-more')
    await flush()
    expect(calls()).toHaveLength(0)
    expect(screen.queryByRole('alert')).toBeNull()

    fireEvent.click(within(screen.getByTestId('project-tasks-open-more')).getByRole('button'))
    await waitFor(() => expect(within(lane('in_progress')).queryByTestId('project-task-t2')).not.toBeNull())
    await flush()
    expect(calls()).toHaveLength(0)
  })

  it('does nothing when the re-read fails, nor when Retry answers the card in its lane', async () => {
    const server = serverOf([taskIn('t1')])
    server.failOpenRead = (read) => read === 2
    renderCard(server, ['t1'])
    await dragCard(await screen.findByTestId('project-task-t1'), 1)
    server.open = [taskIn('t1', 'in_progress')]

    expect(await screen.findByTestId('project-tasks-error')).toBeTruthy()
    expect(calls()).toHaveLength(0)

    fireEvent.click(within(screen.getByTestId('project-tasks-error')).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(within(lane('in_progress')).queryByTestId('project-task-t1')).not.toBeNull())
    await flush()
    expect(calls()).toHaveLength(0)
  })

  it('does nothing when Show older is pressed before the re-read lands', async () => {
    const server = serverOf([taskIn('t1')])
    renderCard(server, ['t1'])
    const old = await screen.findByTestId('project-task-t1')
    server.hold.open = deferred()
    await dragCard(old, 1)
    await waitFor(() => expect(server.reads.open).toBe(2))
    server.open = [taskIn('t1', 'in_progress')]

    fireEvent.click(screen.getByTestId('project-tasks-show-older'))
    server.hold.open.release()

    await waitFor(() => expect(within(lane('in_progress')).queryByTestId('project-task-t1')).not.toBeNull())
    await flush()
    expect(calls()).toHaveLength(0)
  })

  it('reveals only the later move when two writes are answered out of order', async () => {
    const server = serverOf([taskIn('t1'), taskIn('t2')])
    renderCard(server, ['t1', 't2'])
    const first = await screen.findByTestId('project-task-t1')
    server.hold.post.t1 = deferred()
    server.hold.post.t2 = deferred()

    await dragCard(first, 1)
    await dragCard(card('t2'), 1)
    server.open = [taskIn('t1', 'in_progress'), taskIn('t2', 'in_progress')]
    // The later drop's write is answered first, then the earlier one's.
    server.hold.post.t2.release()
    await flush()
    server.hold.post.t1.release()

    await waitFor(() => expect(within(lane('in_progress')).queryByTestId('project-task-t1')).not.toBeNull())
    await waitFor(() => expect(calls()).toHaveLength(1))
    await flush()
    expect(calls()).toHaveLength(1)
    expect(calls()[0][0]).toBe(card('t2'))
  })
})

describe('the focus after a keyboard drop (AC-6.13)', () => {
  it('is on the moved card in its new lane: a new element, where today’s code ends on the body', async () => {
    const server = serverOf([taskIn('t1'), taskIn('t2')])
    renderCard(server, ['t1', 't2'])
    const old = await screen.findByTestId('project-task-t1')
    server.open = [taskIn('t1', 'in_progress'), taskIn('t2')]

    await dragCard(old, 1)

    await waitFor(() => expect(within(lane('in_progress')).queryByTestId('project-task-t1')).not.toBeNull())
    const moved = card('t1')
    expect(moved).not.toBe(old)
    await waitFor(() => expect(document.activeElement).toBe(moved))
  })

  it('stays in the drawer when the move is the drawer’s own', async () => {
    const server = serverOf([taskIn('t1')])
    renderCard(server, ['t1'])
    const drawer = await openCard('project-task', 't1')
    server.open = [taskIn('t1', 'in_progress')]
    fireEvent.click(drawer.getByRole('button', { name: 'Start' }))

    await waitFor(() => expect(calls()).toHaveLength(1))
    expect(screen.getByTestId('task-drawer').contains(document.activeElement)).toBe(true)
  })

  it('does not take the focus from the drawer a person opened before the re-read landed, and still reveals the card', async () => {
    const server = serverOf([taskIn('t1')])
    renderCard(server, ['t1'])
    const old = await screen.findByTestId('project-task-t1')
    server.hold.open = deferred()
    await dragCard(old, 1)
    await waitFor(() => expect(server.reads.open).toBe(2))

    fireEvent.keyDown(old, { key: 'Enter', code: 'Enter' })
    const panel = await screen.findByTestId('task-drawer')
    await waitFor(() => expect(panel.contains(document.activeElement)).toBe(true))
    server.open = [taskIn('t1', 'in_progress')]
    server.hold.open.release()

    await waitFor(() => expect(calls()).toHaveLength(1))
    expect(panel.contains(document.activeElement)).toBe(true)
  })

  it('does not take the focus from a control the person moved to before the re-read landed, and still reveals the card', async () => {
    const server = serverOf([taskIn('t1')])
    renderCard(server, ['t1'])
    const old = await screen.findByTestId('project-task-t1')
    server.hold.open = deferred()
    await dragCard(old, 1)
    await waitFor(() => expect(server.reads.open).toBe(2))

    const add = screen.getByTestId('project-tasks-add')
    add.focus()
    server.open = [taskIn('t1', 'in_progress')]
    server.hold.open.release()

    await waitFor(() => expect(calls()).toHaveLength(1))
    expect(document.activeElement).toBe(add)
  })

  it('leaves the focus on the same card element in its lane when the keyboard drop is refused', async () => {
    const server = serverOf([taskIn('t1')])
    server.post = () => problem(409, 'task_blocked', {}, 'Blocked') as FakeAnswer
    renderCard(server, ['t1'])
    const old = await screen.findByTestId('project-task-t1')

    await dragCard(old, 1)

    expect(await screen.findByTestId('project-tasks-move-error')).toBeTruthy()
    await waitFor(() => expect(server.reads.open).toBe(2))
    await flush()
    expect(card('t1')).toBe(old)
    expect(document.activeElement).toBe(old)
    expect(within(lane('open')).queryByTestId('project-task-t1')).toBe(old)
  })
})
