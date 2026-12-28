/**
 * @vitest-environment jsdom
 *
 * Tickets on My tasks (specs/20261221-service-desk AC-6.1, AC-6.3): a ticket assigned to the caller is a row like any
 * project task, marked "Ticket", its owner in the drawer; a task is not marked; the page has no Tickets only filter and
 * never sends `ticket=` (AC-6.2 is the project's board).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { RouterProvider } from '@tanstack/react-router'
import ProjectsShell from '../components/ProjectsShell'
import { createAppRouter } from '../router'
import { fakeApi, projectTask, scope } from '../test-support/fakeApi'
import type { FakeHandler } from '../test-support/fakeApi'
import { openCard } from '../test-support/taskBoard'

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('shell/session', () => ({
  usePermissions: () => ({ epoch: 0, apps: [], roles: [], departments: [], permissions: [] }),
  apiFetch,
  getProjectsApiBaseUrl: () => 'http://projects-api.test',
  getAuthBaseUrl: () => 'http://auth.test',
  getActivitiesApiBaseUrl: () => 'http://activities-api.test',
  useSession: () => ({ data: { user: { id: 'u-ada', name: 'Ada Lovelace' } } }),
}))

const owner = (over: Record<string, unknown> = {}) => ({
  owner: { guestId: 'g1', state: 'listed', name: 'Gina Guest', email: 'gina@client.example', ...over },
})

const tasks =
  (open: unknown[]): FakeHandler =>
  (url) => ({
    status: 200,
    body: { items: url.searchParams.get('status') === 'done' ? [] : open, total: open.length, page: 1, pageSize: 100 },
  })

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

const renderPage = async (open: unknown[]) => {
  apiFetch.mockImplementation(
    fakeApi({ 'GET /scope': () => ({ status: 200, body: scope() }), 'GET /tasks': tasks(open) }),
  )
  window.history.pushState(null, '', '/tasks')
  render(<RouterProvider router={createAppRouter(undefined, ProjectsShell)} />)
  await screen.findByRole('heading', { level: 2, name: 'My tasks' })
}

describe('a ticket among My tasks', () => {
  it('marks the ticket row and not the task row', async () => {
    await renderPage([
      projectTask('t1', { subject: 'Printer down', ticket: owner() }),
      projectTask('t2', { subject: 'Plan sprint', ticket: null }),
    ])
    await screen.findByTestId('my-task-t1')
    expect(within(screen.getByTestId('my-task-t1')).getByText('Ticket')).toBeTruthy()
    expect(within(screen.getByTestId('my-task-t2')).queryByText('Ticket')).toBeNull()
  })

  it('shows the owner in the drawer, the email when the entry has no name', async () => {
    await renderPage([projectTask('t1', { ticket: owner({ name: null }) })])
    const drawer = await openCard('my-task', 't1')
    expect(drawer.getByText('Ticket owner')).toBeTruthy()
    expect(drawer.getByText('gina@client.example')).toBeTruthy()
  })

  it('has no Tickets only filter and sends no ticket= on its reads', async () => {
    await renderPage([projectTask('t1', { ticket: owner() })])
    await screen.findByTestId('my-task-t1')
    expect(screen.queryByRole('checkbox', { name: 'Tickets only' })).toBeNull()
    const reads = apiFetch.mock.calls
      .map(([input]) => new URL(String(input)))
      .filter((url) => url.pathname === '/tasks')
    expect(reads.length).toBeGreaterThan(0)
    expect(reads.every((url) => !url.searchParams.has('ticket'))).toBe(true)
  })

  it('does not put the owner’s email in the card, the drawer’s test ids or the address bar', async () => {
    await renderPage([projectTask('t1', { ticket: owner() })])
    await openCard('my-task', 't1')
    expect(window.location.href).not.toContain('client.example')
    const ids = [...document.querySelectorAll('[data-testid]')].map((element) => element.getAttribute('data-testid'))
    expect(ids.join(' ')).not.toContain('client')
    fireEvent.keyDown(document, { key: 'Escape' })
  })
})
