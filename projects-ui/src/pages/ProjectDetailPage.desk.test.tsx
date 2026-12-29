/**
 * @vitest-environment jsdom
 *
 * ProjectDetailPage × the Service desk card (specs/20261221-service-desk AC-1.4, AC-1.10, AC-1.11; design D-2, D-3, F9): the
 * page reads the desk ONCE and only for a project that can have one, shows the card between Team and Tasks, and — when a
 * write is refused because the project closed meanwhile — reads the project and the desk again in place. Rendered through
 * the app's real router against a fake projects-api.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { RouterProvider } from '@tanstack/react-router'
import { createAppRouter } from '../router'
import { ADA, fakeApi, problem, projectDetail, scope } from '../test-support/fakeApi'
import type { FakeHandler } from '../test-support/fakeApi'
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

const MANAGER = scope({ manage: ['welld_ch'] })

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
  title: null,
  defaultTitle: 'Service desk WellD',
  ...over,
})

const state: { project: Project; desk: DeskView | null } = { project: projectDetail(), desk: null }
const urls: string[] = []

const renderProject = async (project: Project, desk: DeskView | null, routes: Record<string, FakeHandler> = {}) => {
  state.project = project
  state.desk = desk
  const track =
    (handler: FakeHandler): FakeHandler =>
    (url, init) => {
      urls.push(`${init?.method ?? 'GET'} ${url.pathname}`)
      return handler(url, init)
    }
  apiFetch.mockImplementation(
    fakeApi({
      'GET /projects/p1': track(() => ({ status: 200, body: state.project })),
      'GET /projects/p1/desk': track(() =>
        state.desk ? { status: 200, body: state.desk } : problem(404, 'desk_not_found'),
      ),
      'GET /tasks': () => ({ status: 200, body: { items: [], total: 0, page: 1, pageSize: 25 } }),
      'GET /authz/users/directory': () => ({ status: 200, body: { users: [] } }),
      ...Object.fromEntries(Object.entries(routes).map(([key, handler]) => [key, track(handler)])),
    }),
  )
  window.history.pushState(null, '', '/p1')
  render(<RouterProvider router={createAppRouter(undefined, scopeRoot(MANAGER))} />)
  await screen.findByTestId('project-detail-page')
}

const count = (entry: string) => urls.filter((url) => url === entry).length
const cardTitles = () => screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)

beforeEach(() => {
  urls.length = 0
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

describe('the Service desk card on the project page', () => {
  it('sits between Team and Tasks on a client project, and the page reads the desk once (D-3)', async () => {
    await renderProject(projectDetail({ onProject: [ADA], team: [] }), deskView())
    expect(await screen.findByTestId('project-desk')).not.toBeNull()
    await waitFor(() => expect(within(screen.getByTestId('project-desk')).getByText('Active')).not.toBeNull())
    const titles = cardTitles()
    expect(titles.indexOf('Service desk')).toBe(titles.indexOf('Team') + 1)
    expect(titles.indexOf('Tasks')).toBe(titles.indexOf('Service desk') + 1)
    expect(count('GET /projects/p1/desk')).toBe(1)
  })

  it('shows no card and makes no desk request on an internal project (D-2, AC-1.4)', async () => {
    await renderProject(projectDetail({ type: 'internal', company: null }), null)
    await screen.findByTestId('project-facts')
    expect(screen.queryByTestId('project-desk')).toBeNull()
    expect(cardTitles()).not.toContain('Service desk')
    expect(count('GET /projects/p1/desk')).toBe(0)
  })

  it('does not break the page when the desk cannot be read: the other cards load, the desk card says so', async () => {
    await renderProject(projectDetail(), null, { 'GET /projects/p1/desk': () => problem(503, 'authz_unavailable') })
    expect(await screen.findByTestId('project-desk-load-error')).not.toBeNull()
    expect(screen.getByTestId('project-facts')).not.toBeNull()
  })

  it('activates a desk without reading the project or the desk twice more than the write needs', async () => {
    await renderProject(projectDetail({ onProject: [ADA], team: [] }), null, {
      'POST /projects/p1/desk': () => {
        state.desk = deskView({ version: 1 })
        return { status: 201, body: state.desk }
      },
    })
    fireEvent.click(await screen.findByTestId('project-desk-activate'))
    fireEvent.click(screen.getByTestId('project-desk-activate-dialog-submit'))
    await screen.findByText('Service desk activated.')
    expect(count('POST /projects/p1/desk')).toBe(1)
    expect(count('GET /projects/p1/desk')).toBe(1)
    expect(count('GET /projects/p1')).toBe(1)
  })

  it('saves the desk’s title from a dialog that is in no form of the page, reading nothing again (W5)', async () => {
    const bodies: unknown[] = []
    await renderProject(projectDetail({ onProject: [ADA], team: [] }), deskView(), {
      'PATCH /projects/p1/desk': (_url, init) => {
        bodies.push(JSON.parse(String(init?.body)))
        state.desk = deskView({ title: 'Acme help', version: 5 })
        return { status: 200, body: state.desk }
      },
    })
    fireEvent.click(await screen.findByTestId('project-desk-title-change'))
    expect(document.querySelectorAll('form form')).toHaveLength(0)
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Acme help' } })
    fireEvent.click(screen.getByTestId('project-desk-title-dialog-submit'))
    await screen.findByText('Title saved.')
    expect(bodies).toEqual([{ title: 'Acme help' }])
    expect(screen.getByTestId('project-desk-title-value').textContent).toBe('Acme help')
    expect(count('GET /projects/p1/desk')).toBe(1)
    expect(count('GET /projects/p1')).toBe(1)
  })

  it('on a closed project offers only Deactivate; a 409 project_not_open reads the project and the desk again in place (F9)', async () => {
    await renderProject(
      projectDetail({ onProject: [ADA], team: [] }),
      deskView({ active: false, deactivatedAt: '2026-12-10T09:00:00.000Z' }),
      {
        'PATCH /projects/p1/desk': () => {
          state.project = projectDetail({ state: 'closed', onProject: [ADA], team: [] })
          return problem(409, 'project_not_open', { state: 'closed' })
        },
      },
    )
    fireEvent.click(await screen.findByTestId('project-desk-toggle'))
    fireEvent.click(screen.getByTestId('project-desk-toggle-dialog-confirm'))
    await screen.findByTestId('project-desk-toggle-dialog-error')
    fireEvent.click(screen.getByTestId('project-desk-toggle-dialog-cancel'))

    await waitFor(() => expect(count('GET /projects/p1/desk')).toBe(2))
    await waitFor(() => expect(count('GET /projects/p1')).toBe(2))
    expect(await screen.findByTestId('project-desk-closed-note')).not.toBeNull()
    expect(screen.getByTestId('project-desk-toggle').getAttribute('aria-disabled')).toBe('true')
    // The page stayed on screen throughout: no skeleton replaced it.
    expect(screen.queryByTestId('projects-loading')).toBeNull()
    expect(screen.getByTestId('project-desk')).not.toBeNull()
  })
})
