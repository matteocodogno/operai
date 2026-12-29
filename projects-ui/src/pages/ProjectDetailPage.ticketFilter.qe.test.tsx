/**
 * @vitest-environment jsdom
 *
 * QE (specs/20261221-service-desk, design S9 / D-4, AC-6.2): the project page offers "Tickets only" exactly when the desk
 * is, or may be, there. The pure rule (`ticketFilterShown`) is covered in TaskBoard.ticket.test.tsx; this proves the PAGE
 * wires it: hidden when the desk is known to be absent (a 404 desk read) and on an internal project; offered when the
 * desk exists (active or deactivated) and while its read has failed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { RouterProvider } from '@tanstack/react-router'
import { createAppRouter } from '../router'
import { ADA, fakeApi, problem, projectDetail, scope } from '../test-support/fakeApi'
import { scopeRoot } from '../test-support/scopeRoot'
import type { DeskView } from '../lib/deskApi'
import type { Project } from '../lib/types'

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('shell/session', () => ({
  usePermissions: () => ({ epoch: 0, apps: [], roles: [], departments: [], permissions: [] }),
  apiFetch,
  getProjectsApiBaseUrl: () => 'http://projects-api.test',
  getAuthBaseUrl: () => 'http://auth.test',
  getActivitiesApiBaseUrl: () => 'http://activities-api.test',
  getHoursApiBaseUrl: () => 'http://hours-api.test',
  useSession: () => ({ data: { user: { id: 'u-ada', name: 'Ada Lovelace' } } }),
}))
vi.mock('shell/extensions', () => ({ HostExtension: () => null }))

const deskView = (over: Partial<DeskView> = {}): DeskView => ({
  id: 'd1',
  projectId: 'p1',
  active: true,
  activatedAt: '2026-12-01T09:00:00.000Z',
  deactivatedAt: null,
  defaultAssignee: { id: 'u-ada', name: 'Ada Lovelace', onProject: true },
  guests: [],
  version: 4,
  may: { manage: true },
  ...over,
})

const renderProject = async (project: Project, desk: () => { status: number; body: unknown }) => {
  apiFetch.mockImplementation(
    fakeApi({
      'GET /projects/p1': () => ({ status: 200, body: project }),
      'GET /projects/p1/desk': desk,
      'GET /tasks': () => ({ status: 200, body: { items: [], total: 0, page: 1, pageSize: 25 } }),
      'GET /authz/users/directory': () => ({ status: 200, body: { users: [] } }),
    }),
  )
  window.history.pushState(null, '', '/p1')
  render(<RouterProvider router={createAppRouter(undefined, scopeRoot(scope({ manage: ['welld_ch'] })))} />)
  await screen.findByTestId('project-detail-page')
  await screen.findByTestId('project-tasks')
}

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

describe('the Tasks card on the project page: "Tickets only" follows the desk (design S9, D-4)', () => {
  it('is hidden once the desk read answers that there is none (404 desk_not_found)', async () => {
    await renderProject(projectDetail({ onProject: [ADA], team: [] }), () => problem(404, 'desk_not_found'))
    await screen.findByTestId('project-desk-none')
    await waitFor(() => expect(screen.queryByTestId('project-tasks-tickets-only')).toBeNull())
  })

  it('is hidden on an internal project, which has no desk to read', async () => {
    await renderProject(projectDetail({ type: 'internal', company: null }), () => problem(404, 'desk_not_found'))
    expect(screen.queryByTestId('project-tasks-tickets-only')).toBeNull()
  })

  it('is offered when the desk exists, active or deactivated (a deactivated desk keeps its tickets, AC-1.8)', async () => {
    await renderProject(projectDetail({ onProject: [ADA], team: [] }), () => ({ status: 200, body: deskView() }))
    await waitFor(() => expect(screen.getByTestId('project-desk-status-badge').textContent).toContain('Active'))
    expect(screen.getByTestId('project-tasks-tickets-only')).not.toBeNull()
    cleanup()
    await renderProject(projectDetail({ onProject: [ADA], team: [] }), () => ({
      status: 200,
      body: deskView({ active: false, deactivatedAt: '2026-12-10T09:00:00.000Z' }),
    }))
    await waitFor(() => expect(screen.getByTestId('project-desk-status-badge').textContent).toContain('Deactivated'))
    expect(screen.getByTestId('project-tasks-tickets-only')).not.toBeNull()
  })

  it('stays offered while the desk cannot be read: tickets come from activities-api, not from the desk (S9)', async () => {
    await renderProject(projectDetail({ onProject: [ADA], team: [] }), () => problem(503, 'authz_unavailable'))
    await screen.findByTestId('project-desk-load-error')
    expect(screen.getByTestId('project-tasks-tickets-only')).not.toBeNull()
  })
})
