/**
 * @vitest-environment jsdom
 *
 * My tasks brings nothing into view after a move and gives no card the focus (specs/20261221-service-desk AC-6.12,
 * AC-6.13, plan P14: the project page's board only; the non-goal keeps My tasks as it is, so a keyboard drop still ends
 * with the focus on the body once the re-read has redrawn the card).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { RouterProvider } from '@tanstack/react-router'
import { stubLayoutForBoard } from '@operai/ui/board'
import ProjectsShell from '../components/ProjectsShell'
import { createAppRouter } from '../router'
import { fakeApi, projectTask, scope } from '../test-support/fakeApi'
import { dragCard } from '../test-support/taskBoard'

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('shell/session', () => ({
  usePermissions: () => ({ epoch: 0, apps: [], roles: [], departments: [], permissions: [] }),
  apiFetch,
  getProjectsApiBaseUrl: () => 'http://projects-api.test',
  getAuthBaseUrl: () => 'http://auth.test',
  getActivitiesApiBaseUrl: () => 'http://activities-api.test',
  useSession: () => ({ data: { user: { id: 'u-ada', name: 'Ada Lovelace' } } }),
}))
vi.mock('../lib/revealCard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/revealCard')>()),
  revealInList: vi.fn(),
  focusMovedCard: vi.fn(),
}))

import { focusMovedCard, revealInList } from '../lib/revealCard'

const page = (items: unknown[]) => ({ items, total: items.length, page: 1, pageSize: 100 })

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

describe('My tasks after a keyboard drop (AC-6.12, AC-6.13: not here)', () => {
  it('reveals and focuses nothing: the card is redrawn in its lane and the focus is on the body', async () => {
    let started = false
    let openReads = 0
    apiFetch.mockImplementation(
      fakeApi({
        'GET /scope': () => ({ status: 200, body: scope() }),
        'GET /tasks': (url) => {
          if (url.searchParams.get('status') === 'done') return { status: 200, body: page([]) }
          openReads += 1
          return {
            status: 200,
            body: page([projectTask('t1', {}, { dueDate: '2099-01-01', status: started ? 'in_progress' : 'open' })]),
          }
        },
        'POST /activities/t1/start': () => {
          started = true
          return { status: 200, body: {} }
        },
      }),
    )
    window.history.pushState(null, '', '/tasks')
    render(<RouterProvider router={createAppRouter(undefined, ProjectsShell)} />)
    const old = await screen.findByTestId('my-task-t1')

    await dragCard(old, 1)

    await waitFor(() =>
      expect(within(screen.getByTestId('my-tasks-lane-in_progress')).queryByTestId('my-task-t1')).not.toBeNull(),
    )
    expect(openReads).toBe(2)
    expect(revealInList).not.toHaveBeenCalled()
    expect(focusMovedCard).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(document.body)
  })
})
