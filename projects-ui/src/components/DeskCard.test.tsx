/**
 * @vitest-environment jsdom
 *
 * DeskCard (specs/20261221-service-desk AC-1.1, AC-1.2, AC-1.4, AC-1.5, AC-1.6, AC-1.10, AC-1.11; design S1 to S4, F1 to F4,
 * F9, D-2, D-6, D-9): the Service desk card on a project's page — its status and its default assignee. The card is
 * rendered by the page's own wiring (`useDesk`, the project held in state) against a fake projects-api, so each write is
 * the real request: its path, its body, its `If-Match` and the version it carries.
 */
import { useCallback, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { DeskProvider } from '../hooks/useDesk'
import { getProject } from '../lib/projectsApi'
import { ADA, fakeApi, problem, projectDetail } from '../test-support/fakeApi'
import type { FakeAnswer, FakeHandler } from '../test-support/fakeApi'
import type { DeskView } from '../lib/deskApi'
import type { Person, Project } from '../lib/types'

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('shell/session', () => ({
  usePermissions: () => ({ epoch: 0, apps: [], roles: [], departments: [], permissions: [] }),
  apiFetch,
  getProjectsApiBaseUrl: () => 'http://projects-api.test',
  getAuthBaseUrl: () => 'http://auth.test',
  useSession: () => ({ data: { user: { id: 'u-ada', name: 'Ada Lovelace' } } }),
}))

import DeskCard from './DeskCard'

const BOB: Person = { id: 'u-bob', name: 'Bob Builder', deleted: false }
const CARA: Person = { id: 'u-cara', name: 'Cara Coder', deleted: false }
const GONE: Person = { id: 'u-gone', name: null, deleted: true }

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

const clientProject = (over: Partial<Project> = {}): Project =>
  projectDetail({ team: [BOB, CARA], onProject: [ADA, BOB, CARA], onProjectComplete: true, ...over })

/** The writes the fake projects-api received: method, path, body and the If-Match header. */
type Call = { method: string; path: string; body: unknown; ifMatch: string | null }
const calls: Call[] = []
const record = (url: URL, init: RequestInit | undefined): void => {
  const headers = new Headers(init?.headers)
  calls.push({
    method: init?.method ?? 'GET',
    path: url.pathname,
    body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    ifMatch: headers.get('If-Match'),
  })
}
const writes = () => calls.filter((call) => call.method !== 'GET')
const reads = (path: string) => calls.filter((call) => call.method === 'GET' && call.path === path).length

/** What the fake server holds: the desk (null = none) and the project, changed by the test or by a write handler. */
const server: { desk: DeskView | null; project: Project } = { desk: null, project: clientProject() }
const noDesk = (): FakeAnswer => problem(404, 'desk_not_found')

const route =
  (handler: FakeHandler): FakeHandler =>
  (url, init) => {
    record(url, init)
    return handler(url, init)
  }

const install = (extra: Record<string, FakeHandler> = {}) =>
  apiFetch.mockImplementation(
    fakeApi({
      'GET /projects/p1/desk': route(() => (server.desk ? { status: 200, body: server.desk } : noDesk())),
      'GET /projects/p1': route(() => ({ status: 200, body: server.project })),
      ...Object.fromEntries(Object.entries(extra).map(([key, handler]) => [key, route(handler)])),
    }),
  )

/** The page's part: the project held in state, `useDesk` once, and the project read again in place when asked. */
function Harness({ canManage = true, onOutdated }: { canManage?: boolean; onOutdated?: () => void }) {
  const [project, setProject] = useState(server.project)
  const outdated = useCallback(() => {
    onOutdated?.()
    getProject(project.id).then(setProject)
  }, [onOutdated, project.id])
  return (
    <DeskProvider projectId={project.id} enabled>
      <DeskCard project={project} canManage={canManage} onProjectChanged={outdated} />
    </DeskProvider>
  )
}

const renderCard = async (props: { canManage?: boolean } = {}) => {
  render(<Harness {...props} />)
  await screen.findByTestId('project-desk')
  await waitFor(() => expect(screen.queryByTestId('projects-loading')).toBeNull())
}

const card = () => screen.getByTestId('project-desk')
const click = (testId: string) => fireEvent.click(screen.getByTestId(testId))
const nested = () => document.querySelectorAll('form form').length

beforeEach(() => {
  calls.length = 0
  server.desk = null
  server.project = clientProject()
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

describe('S1: the card before there is a desk (AC-1.1)', () => {
  it('shows the loading state while the desk is read', async () => {
    install({ 'GET /projects/p1/desk': () => new Promise<FakeAnswer>(() => undefined) })
    render(<Harness />)
    expect(await screen.findByText('Loading the service desk…')).not.toBeNull()
  })

  it('offers a manager Activate service desk, and a reader only the explanation', async () => {
    install()
    await renderCard()
    expect(within(card()).getByRole('heading', { level: 3, name: 'Service desk' })).not.toBeNull()
    expect(within(card()).getByText('No service desk yet')).not.toBeNull()
    expect(within(card()).getByTestId('project-desk-activate').getAttribute('aria-haspopup')).toBe('dialog')
    cleanup()

    install()
    await renderCard({ canManage: false })
    expect(within(card()).getByText('Ask someone who manages this project to activate one.')).not.toBeNull()
    expect(screen.queryByTestId('project-desk-activate')).toBeNull()
  })

  it.each(['closed', 'cancelled'] as const)(
    'offers nobody Activate on a %s project and says why (AC-1.10)',
    async (state) => {
      server.project = clientProject({ state })
      install()
      await renderCard()
      expect(
        within(card()).getByText('This project is closed or cancelled, so a service desk cannot be activated.'),
      ).not.toBeNull()
      expect(screen.queryByTestId('project-desk-activate')).toBeNull()
    },
  )

  it('shows a warning banner with Retry when the desk cannot be read, and a denial for a 403', async () => {
    let answers = 0
    install({
      'GET /projects/p1/desk': () =>
        answers++ === 0 ? problem(503, 'authz_unavailable') : { status: 200, body: deskView() },
    })
    render(<Harness />)
    expect(await screen.findByText('Authorization service unavailable')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('Active')).not.toBeNull()
    cleanup()

    install({ 'GET /projects/p1/desk': () => problem(403, 'forbidden') })
    render(<Harness />)
    expect(await screen.findByText('You do not have access to this')).not.toBeNull()
  })
})

describe('F1, S2: activate a desk (AC-1.1, AC-1.2)', () => {
  it('opens the dialog with the project manager preselected and activates with that person, no If-Match', async () => {
    const view = deskView({ version: 1 })
    install({
      'POST /projects/p1/desk': () => {
        server.desk = view
        return { status: 201, body: view }
      },
    })
    await renderCard()
    click('project-desk-activate')
    const select = screen.getByLabelText(/Default assignee/) as HTMLSelectElement
    expect(select.value).toBe('u-ada')
    expect([...select.options].map((option) => option.textContent)).toEqual([
      'Ada Lovelace (You)',
      'Bob Builder',
      'Cara Coder',
    ])
    expect(nested()).toBe(0)

    fireEvent.click(screen.getByTestId('project-desk-activate-dialog-submit'))
    await screen.findByText('Service desk activated.')
    expect(writes()).toEqual([
      { method: 'POST', path: '/projects/p1/desk', body: { defaultAssigneeId: 'u-ada' }, ifMatch: null },
    ])
    expect(within(card()).getByText('Active')).not.toBeNull()
    expect(screen.queryByTestId('project-desk-activate')).toBeNull()
  })

  it('activates with another person when one is chosen', async () => {
    install({
      'POST /projects/p1/desk': () => ({
        status: 201,
        body: deskView({ defaultAssignee: { id: 'u-bob', name: 'Bob Builder', onProject: true } }),
      }),
    })
    await renderCard()
    click('project-desk-activate')
    fireEvent.change(screen.getByLabelText(/Default assignee/), { target: { value: 'u-bob' } })
    fireEvent.click(screen.getByTestId('project-desk-activate-dialog-submit'))
    await screen.findByText('Service desk activated.')
    expect(writes()[0]?.body).toEqual({ defaultAssigneeId: 'u-bob' })
    expect(within(card()).getByText('Bob Builder')).not.toBeNull()
  })

  it('starts at Choose… for a project awaiting its manager, and blocks submit until someone is chosen', async () => {
    server.project = clientProject({
      projectManager: null,
      awaitingProjectManager: true,
      onProject: [BOB],
      team: [BOB],
    })
    install()
    await renderCard()
    click('project-desk-activate')
    const select = screen.getByLabelText(/Default assignee/) as HTMLSelectElement
    expect(select.value).toBe('')
    expect((screen.getByTestId('project-desk-activate-dialog-submit') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(select, { target: { value: 'u-bob' } })
    expect((screen.getByTestId('project-desk-activate-dialog-submit') as HTMLButtonElement).disabled).toBe(false)
  })

  it('says nobody is on the project, and offers deactivated people to nobody', async () => {
    server.project = clientProject({
      projectManager: null,
      awaitingProjectManager: true,
      onProject: [GONE],
      team: [GONE],
    })
    install()
    await renderCard()
    click('project-desk-activate')
    expect(
      screen.getByText('Nobody is on this project yet. Add the project manager or team members first.'),
    ).not.toBeNull()
    expect((screen.getByLabelText(/Default assignee/) as HTMLSelectElement).options).toHaveLength(1)
    expect((screen.getByTestId('project-desk-activate-dialog-submit') as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows the person who left the project under the select (422 assignee_not_on_project) and keeps the dialog open', async () => {
    install({ 'POST /projects/p1/desk': () => problem(422, 'assignee_not_on_project') })
    await renderCard()
    click('project-desk-activate')
    screen.getByTestId('project-desk-activate-dialog-submit').focus() // a real press focuses the button
    fireEvent.click(screen.getByTestId('project-desk-activate-dialog-submit'))
    expect(await screen.findByText('This person is not on the project.')).not.toBeNull()
    expect(screen.getByTestId('project-desk-activate-dialog-submit')).not.toBeNull()
    // The refusal came from the server: focus goes to the select it concerns (design S4, S5).
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(/Default assignee/)))
  })

  it('says nothing was activated when the people on the project cannot be checked (503 teams_unavailable)', async () => {
    install({ 'POST /projects/p1/desk': () => problem(503, 'teams_unavailable') })
    await renderCard()
    click('project-desk-activate')
    fireEvent.click(screen.getByTestId('project-desk-activate-dialog-submit'))
    expect((await screen.findByTestId('project-desk-activate-dialog-error')).textContent).toContain(
      'could not be checked',
    )
  })

  it('shows the desk that already exists when another person activated it first (409 desk_exists)', async () => {
    install({
      'POST /projects/p1/desk': () => {
        server.desk = deskView()
        return problem(409, 'desk_exists')
      },
    })
    await renderCard()
    click('project-desk-activate')
    fireEvent.click(screen.getByTestId('project-desk-activate-dialog-submit'))
    expect(await screen.findByText('The service desk was already activated. It is shown now.')).not.toBeNull()
    await waitFor(() => expect(within(card()).getByText('Active')).not.toBeNull())
    expect(screen.queryByTestId('project-desk-activate-dialog-submit')).toBeNull()
  })

  it('tells a person who lost the right that they can no longer manage the project (403)', async () => {
    install({ 'POST /projects/p1/desk': () => problem(403, 'out_of_scope') })
    await renderCard()
    click('project-desk-activate')
    fireEvent.click(screen.getByTestId('project-desk-activate-dialog-submit'))
    expect((await screen.findByTestId('project-desk-activate-dialog-error')).textContent).toContain(
      'You can no longer manage this project.',
    )
  })

  it('on 409 project_not_open keeps the dialog with an alert and no retry, then reads the project and the desk again when it closes', async () => {
    const outdated = vi.fn()
    install({
      'POST /projects/p1/desk': () => {
        server.project = clientProject({ state: 'closed' })
        return problem(409, 'project_not_open', { state: 'closed' })
      },
    })
    render(<Harness onOutdated={outdated} />)
    await screen.findByTestId('project-desk-activate')
    await waitFor(() => expect(reads('/projects/p1/desk')).toBe(1))
    click('project-desk-activate')
    fireEvent.click(screen.getByTestId('project-desk-activate-dialog-submit'))
    const alert = await screen.findByTestId('project-desk-activate-dialog-error')
    expect(alert.textContent).toBe('This project is closed or cancelled, so a service desk cannot be activated.')
    expect((screen.getByTestId('project-desk-activate-dialog-submit') as HTMLButtonElement).disabled).toBe(true)
    expect(writes()).toHaveLength(1)

    fireEvent.click(screen.getByTestId('project-desk-activate-dialog-cancel'))
    await waitFor(() => expect(outdated).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(reads('/projects/p1/desk')).toBe(2))
    await waitFor(() => expect(reads('/projects/p1')).toBe(1))
    expect(
      await screen.findByText('This project is closed or cancelled, so a service desk cannot be activated.'),
    ).not.toBeNull()
    expect(screen.queryByTestId('project-desk-activate')).toBeNull()
  })
})

describe('S1: an active and a deactivated desk (AC-1.5, AC-1.6)', () => {
  it('shows the status, the default assignee and the manager controls', async () => {
    server.desk = deskView()
    install()
    await renderCard()
    expect(within(card()).getByText('Active')).not.toBeNull()
    expect(within(card()).getByText('Active since 01.12.2026.')).not.toBeNull()
    expect(within(card()).getByText('Ada Lovelace')).not.toBeNull()
    expect(within(card()).getByTestId('project-desk-toggle').textContent).toBe('Deactivate')
    expect(within(card()).getByTestId('project-desk-change').textContent).toBe('Change')
    expect(within(card()).getByTestId('project-desk-toggle').getAttribute('aria-haspopup')).toBe('dialog')
    expect(screen.queryByTestId('project-desk-closed-note')).toBeNull()
  })

  it('says a deactivated desk keeps its tickets and its list, and offers Reactivate', async () => {
    server.desk = deskView({ active: false, deactivatedAt: '2026-12-10T09:00:00.000Z' })
    install()
    await renderCard()
    expect(within(card()).getByText('Deactivated')).not.toBeNull()
    expect(within(card()).getByText(/Deactivated on 10\.12\.2026\. Its tickets stay on the project/)).not.toBeNull()
    expect(within(card()).getByTestId('project-desk-toggle').textContent).toBe('Reactivate')
    expect(within(card()).getByTestId('project-desk-change').getAttribute('aria-disabled')).toBeNull()
  })

  it('gives a reader no button at all (AC-1.3), a desk of which they may not manage included', async () => {
    server.desk = deskView({ may: { manage: false } })
    install()
    await renderCard()
    expect(within(card()).queryAllByRole('button')).toHaveLength(0)
    cleanup()

    server.desk = deskView()
    install()
    await renderCard({ canManage: false })
    // The page's `canManage` only decides Activate (G5): an existing desk follows its own `may.manage`.
    expect(within(card()).getByTestId('project-desk-toggle')).not.toBeNull()
  })
})

describe('F2, S3: deactivate and reactivate (AC-1.8, AC-1.9, D-6)', () => {
  it('asks first, then deactivates with the desk version as If-Match and shows the answer', async () => {
    server.desk = deskView({ version: 4 })
    install({
      'PATCH /projects/p1/desk': () => ({
        status: 200,
        body: deskView({ active: false, deactivatedAt: '2026-12-22T09:00:00.000Z', version: 5 }),
      }),
    })
    await renderCard()
    click('project-desk-toggle')
    const dialog = screen.getByRole('alertdialog')
    expect(within(dialog).getByText('Deactivate the service desk?')).not.toBeNull()
    expect(within(dialog).getByText(/You can reactivate it at any time/)).not.toBeNull()
    expect(within(dialog).getByTestId('project-desk-toggle-dialog-confirm').className).toContain('btn-danger')
    expect(nested()).toBe(0)
    expect(writes()).toHaveLength(0)

    fireEvent.click(within(dialog).getByTestId('project-desk-toggle-dialog-confirm'))
    await screen.findByText('Service desk deactivated.')
    expect(writes()).toEqual([{ method: 'PATCH', path: '/projects/p1/desk', body: { active: false }, ifMatch: '"4"' }])
    expect(within(card()).getByText('Deactivated')).not.toBeNull()
    expect(within(card()).getByTestId('project-desk-toggle').textContent).toBe('Reactivate')
  })

  it('reactivates through a primary confirmation, and every write sends the version the last answer gave', async () => {
    server.desk = deskView({ active: false, deactivatedAt: '2026-12-10T09:00:00.000Z', version: 7 })
    install({
      'PATCH /projects/p1/desk': (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { active?: boolean; defaultAssigneeId?: string }
        const current = server.desk!
        server.desk = {
          ...current,
          ...(body.active !== undefined
            ? { active: body.active, deactivatedAt: body.active ? null : '2026-12-22T09:00:00.000Z' }
            : {}),
          ...(body.defaultAssigneeId
            ? { defaultAssignee: { id: body.defaultAssigneeId, name: 'Bob Builder', onProject: true } }
            : {}),
          version: current.version + 1,
        }
        return { status: 200, body: server.desk }
      },
    })
    await renderCard()
    click('project-desk-toggle')
    expect(screen.getByRole('alertdialog').textContent).toContain('The same list of guests applies again.')
    expect(
      within(screen.getByRole('alertdialog')).getByTestId('project-desk-toggle-dialog-confirm').className,
    ).toContain('btn-primary')
    fireEvent.click(screen.getByTestId('project-desk-toggle-dialog-confirm'))
    await screen.findByText('Service desk reactivated.')

    click('project-desk-change')
    fireEvent.change(screen.getByLabelText(/Default assignee/), { target: { value: 'u-bob' } })
    fireEvent.click(screen.getByTestId('project-desk-change-dialog-submit'))
    await screen.findByText('Default assignee changed.')

    click('project-desk-toggle')
    fireEvent.click(screen.getByTestId('project-desk-toggle-dialog-confirm'))
    await screen.findByText('Service desk deactivated.')

    expect(writes().map((call) => call.ifMatch)).toEqual(['"7"', '"8"', '"9"'])
  })

  it('closes the confirmation and shows the stale-write banner on a 409 version_conflict; Reload reads the desk in place', async () => {
    server.desk = deskView({ version: 4 })
    install({ 'PATCH /projects/p1/desk': () => problem(409, 'version_conflict', { currentVersion: 5 }) })
    await renderCard()
    click('project-desk-toggle')
    fireEvent.click(screen.getByTestId('project-desk-toggle-dialog-confirm'))
    expect(await screen.findByTestId('project-desk-stale-write')).not.toBeNull()
    expect(screen.queryByRole('alertdialog')).toBeNull()

    server.desk = deskView({ version: 5, defaultAssignee: { id: 'u-bob', name: 'Bob Builder', onProject: true } })
    fireEvent.click(screen.getByTestId('project-desk-stale-write-reload'))
    expect(await within(card()).findByText('Bob Builder')).not.toBeNull()
    expect(screen.queryByTestId('project-desk-stale-write')).toBeNull()
    // The cards stay on screen while it reads (no skeleton).
    expect(screen.queryByTestId('projects-loading')).toBeNull()
  })

  it('treats a 428 like a stale write', async () => {
    server.desk = deskView()
    install({ 'PATCH /projects/p1/desk': () => problem(428, 'precondition_required') })
    await renderCard()
    click('project-desk-toggle')
    fireEvent.click(screen.getByTestId('project-desk-toggle-dialog-confirm'))
    expect(await screen.findByTestId('project-desk-stale-write')).not.toBeNull()
  })

  it('shows a refusal inside the dialog, which stays open (403)', async () => {
    server.desk = deskView()
    install({ 'PATCH /projects/p1/desk': () => problem(403, 'forbidden') })
    await renderCard()
    click('project-desk-toggle')
    fireEvent.click(screen.getByTestId('project-desk-toggle-dialog-confirm'))
    expect((await screen.findByTestId('project-desk-toggle-dialog-error')).textContent).toContain(
      'You can no longer manage this project.',
    )
  })
})

describe('F3, S4: change the default assignee (AC-1.5)', () => {
  it('preselects the current assignee, keeps Save disabled until the choice differs, then sends it with If-Match', async () => {
    server.desk = deskView({ version: 6 })
    install({
      'PATCH /projects/p1/desk': () => ({
        status: 200,
        body: deskView({ version: 7, defaultAssignee: { id: 'u-cara', name: 'Cara Coder', onProject: true } }),
      }),
    })
    await renderCard()
    click('project-desk-change')
    const select = screen.getByLabelText(/Default assignee/) as HTMLSelectElement
    expect(select.value).toBe('u-ada')
    expect(screen.getByText('Tickets already open keep their assignee.')).not.toBeNull()
    expect((screen.getByTestId('project-desk-change-dialog-submit') as HTMLButtonElement).disabled).toBe(true)
    expect(nested()).toBe(0)

    fireEvent.change(select, { target: { value: 'u-cara' } })
    fireEvent.click(screen.getByTestId('project-desk-change-dialog-submit'))
    await screen.findByText('Default assignee changed.')
    expect(writes()).toEqual([
      { method: 'PATCH', path: '/projects/p1/desk', body: { defaultAssigneeId: 'u-cara' }, ifMatch: '"6"' },
    ])
    expect(within(card()).getByText('Cara Coder')).not.toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('preselects nobody when the current assignee is off the project, and names who is being replaced', async () => {
    server.desk = deskView({ defaultAssignee: { id: 'u-gone2', name: 'Dan Departed', onProject: false } })
    install()
    await renderCard()
    click('project-desk-change')
    expect((screen.getByLabelText(/Default assignee/) as HTMLSelectElement).value).toBe('')
    expect(screen.getByText(/Currently Dan Departed, who is no longer on the project\./)).not.toBeNull()
    expect((screen.getByTestId('project-desk-change-dialog-submit') as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows 422 assignee_not_on_project under the select and 503 teams_unavailable as an alert', async () => {
    server.desk = deskView()
    let answer = 0
    install({
      'PATCH /projects/p1/desk': () =>
        answer++ === 0 ? problem(422, 'assignee_not_on_project') : problem(503, 'teams_unavailable'),
    })
    await renderCard()
    click('project-desk-change')
    fireEvent.change(screen.getByLabelText(/Default assignee/), { target: { value: 'u-bob' } })
    screen.getByTestId('project-desk-change-dialog-submit').focus()
    fireEvent.click(screen.getByTestId('project-desk-change-dialog-submit'))
    expect(await screen.findByText('This person is not on the project.')).not.toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(/Default assignee/)))
    fireEvent.click(screen.getByTestId('project-desk-change-dialog-submit'))
    expect((await screen.findByTestId('project-desk-change-dialog-error')).textContent).toContain(
      'could not be checked',
    )
  })
})

describe('F4: the default assignee is no longer on the project (AC-1.6)', () => {
  const off = deskView({ defaultAssignee: { id: 'u-dan', name: 'Dan Departed', onProject: false } })

  it('warns, keeps the name shown and offers a manager Choose another person, which opens the same dialog as Change', async () => {
    server.desk = off
    install()
    await renderCard()
    expect(within(card()).getByText('Dan Departed is no longer on the project')).not.toBeNull()
    expect(
      within(card()).getByText('The desk keeps them as its default assignee until you choose another person.'),
    ).not.toBeNull()
    expect(within(card()).getAllByText('Dan Departed').length).toBeGreaterThan(0)
    click('project-desk-off-choose')
    expect(screen.getByRole('dialog', { name: 'Change default assignee' })).not.toBeNull()
  })

  it('shows a reader the warning without a button', async () => {
    server.desk = { ...off, may: { manage: false } }
    install()
    await renderCard()
    expect(
      within(card()).getByText('until someone who manages the project chooses another person.', { exact: false }),
    ).not.toBeNull()
    expect(screen.queryByTestId('project-desk-off-choose')).toBeNull()
  })

  it('shows a different, neutral warning with Retry when it could not be read, never "no longer on the project"', async () => {
    server.desk = deskView({ defaultAssignee: { id: 'u-ada', name: 'Ada Lovelace', onProject: null } })
    install()
    await renderCard()
    expect(within(card()).getByText('Could not check whether Ada Lovelace is on the project')).not.toBeNull()
    expect(within(card()).queryByText(/no longer on the project/)).toBeNull()
    const before = reads('/projects/p1/desk')
    fireEvent.click(within(card()).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(reads('/projects/p1/desk')).toBe(before + 1))
  })

  it('shows nothing when they are on the project', async () => {
    server.desk = deskView()
    install()
    await renderCard()
    expect(within(card()).queryByText(/no longer on the project/)).toBeNull()
    expect(within(card()).queryByText(/Could not check/)).toBeNull()
  })
})

describe('AC-1.6 through a deactivation: the answer reads no team, so its `onProject: null` is not a failed read', () => {
  const deactivateWith = async (before: DeskView['defaultAssignee']) => {
    server.desk = deskView({ defaultAssignee: before })
    install({
      'PATCH /projects/p1/desk': () => ({
        status: 200,
        body: deskView({
          active: false,
          deactivatedAt: '2026-12-22T09:00:00.000Z',
          version: 5,
          defaultAssignee: { ...before, onProject: null },
        }),
      }),
    })
    await renderCard()
    click('project-desk-toggle')
    click('project-desk-toggle-dialog-confirm')
    await screen.findByText('Service desk deactivated.')
  }

  it('keeps saying the default assignee is no longer on the project', async () => {
    await deactivateWith({ id: 'u-dan', name: 'Dan Departed', onProject: false })
    expect(screen.getByTestId('project-desk-off-project').textContent).toContain(
      'Dan Departed is no longer on the project',
    )
    expect(screen.queryByTestId('project-desk-assignee-unknown')).toBeNull()
  })

  it('raises no warning about someone who is on it, through a team for example', async () => {
    await deactivateWith({ id: 'u-ada', name: 'Ada Lovelace', onProject: true })
    expect(screen.queryByTestId('project-desk-assignee-unknown')).toBeNull()
    expect(screen.queryByTestId('project-desk-off-project')).toBeNull()
  })

  it('still says it could not check when that was so before, without claiming nothing changed', async () => {
    await deactivateWith({ id: 'u-ada', name: 'Ada Lovelace', onProject: null })
    const banner = screen.getByTestId('project-desk-assignee-unknown')
    expect(banner.textContent).toContain('Could not check whether Ada Lovelace is on the project')
    expect(banner.textContent).not.toContain('Nothing was changed')
  })
})

describe('F9, D-9: a desk on a closed or cancelled project (AC-1.10, AC-1.11)', () => {
  const closedNote = () => screen.getByTestId('project-desk-closed-note')

  it.each(['closed', 'cancelled'] as const)(
    'on an active desk of a %s project only Deactivate is enabled; Change is aria-disabled and described by the note',
    async (state) => {
      server.project = clientProject({ state })
      server.desk = deskView()
      install()
      await renderCard()
      expect(closedNote().textContent).toContain(
        'This project is closed or cancelled. Guests can be removed but not added, the default assignee and the title cannot be changed, and the desk can be deactivated.',
      )
      const toggle = screen.getByTestId('project-desk-toggle')
      expect(toggle.textContent).toBe('Deactivate')
      expect(toggle.getAttribute('aria-disabled')).toBeNull()
      expect((toggle as HTMLButtonElement).disabled).toBe(false)
      const change = screen.getByTestId('project-desk-change')
      expect(change.getAttribute('aria-disabled')).toBe('true')
      expect(change.getAttribute('aria-describedby')).toBe(closedNote().id)

      fireEvent.click(change)
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(writes()).toHaveLength(0)
    },
  )

  it('lets a manager deactivate it, and its confirmation says it cannot be reactivated while the project is closed or cancelled', async () => {
    server.project = clientProject({ state: 'cancelled' })
    server.desk = deskView({ version: 9 })
    install({
      'PATCH /projects/p1/desk': () => ({
        status: 200,
        body: deskView({ active: false, deactivatedAt: '2026-12-22T09:00:00.000Z', version: 10 }),
      }),
    })
    await renderCard()
    click('project-desk-toggle')
    const dialog = screen.getByRole('alertdialog')
    expect(dialog.textContent).toContain('While the project is closed or cancelled you cannot reactivate it.')
    expect(dialog.textContent).not.toContain('You can reactivate it at any time.')
    fireEvent.click(within(dialog).getByTestId('project-desk-toggle-dialog-confirm'))
    await screen.findByText('Service desk deactivated.')
    expect(writes()).toEqual([{ method: 'PATCH', path: '/projects/p1/desk', body: { active: false }, ifMatch: '"9"' }])

    // Now nothing is offered: Reactivate and Change are aria-disabled under the inactive wording.
    expect(closedNote().textContent).toContain(
      'The desk cannot be reactivated, and the default assignee and the title cannot be changed. Guests can still be removed.',
    )
    expect(screen.getByTestId('project-desk-toggle').textContent).toBe('Reactivate')
    expect(screen.getByTestId('project-desk-toggle').getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByTestId('project-desk-change').getAttribute('aria-disabled')).toBe('true')
  })

  it('on a deactivated desk of a closed project Reactivate and Change do nothing when pressed', async () => {
    server.project = clientProject({ state: 'closed' })
    server.desk = deskView({ active: false, deactivatedAt: '2026-12-10T09:00:00.000Z' })
    install()
    await renderCard()
    for (const id of ['project-desk-toggle', 'project-desk-change']) {
      const button = screen.getByTestId(id)
      expect(button.getAttribute('aria-disabled')).toBe('true')
      expect(button.getAttribute('aria-describedby')).toBe(closedNote().id)
      fireEvent.click(button)
    }
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(writes()).toHaveLength(0)
  })

  it('shows the off-project banner on a closed project without any action, saying it cannot be changed there', async () => {
    server.project = clientProject({ state: 'closed' })
    server.desk = deskView({ defaultAssignee: { id: 'u-dan', name: 'Dan Departed', onProject: false } })
    install()
    await renderCard()
    expect(
      within(card()).getByText(
        'The desk keeps them as its default assignee. It cannot be changed while the project is closed or cancelled.',
      ),
    ).not.toBeNull()
    expect(screen.queryByTestId('project-desk-off-choose')).toBeNull()
  })

  it('shows a reader the closed note and no control, disabled or otherwise', async () => {
    server.project = clientProject({ state: 'closed' })
    server.desk = deskView({ may: { manage: false } })
    install()
    await renderCard()
    expect(closedNote()).not.toBeNull()
    expect(within(card()).queryAllByRole('button')).toHaveLength(0)
  })

  it('refuses a stale Reactivate (409 project_not_open): an alert, no retry, then the project and the desk are read again and the card says it is read-only', async () => {
    const outdated = vi.fn()
    server.desk = deskView({ active: false, deactivatedAt: '2026-12-10T09:00:00.000Z', version: 3 })
    install({
      'PATCH /projects/p1/desk': () => {
        server.project = clientProject({ state: 'closed' })
        return problem(409, 'project_not_open', { state: 'closed' })
      },
    })
    render(<Harness onOutdated={outdated} />)
    await screen.findByTestId('project-desk-toggle')
    click('project-desk-toggle')
    fireEvent.click(screen.getByTestId('project-desk-toggle-dialog-confirm'))

    const alert = await screen.findByTestId('project-desk-toggle-dialog-error')
    expect(alert.textContent).toBe(
      'This project was closed or cancelled, so this change was not made. You can still remove guests and deactivate the desk.',
    )
    expect(screen.getByTestId('project-desk-toggle-dialog-confirm').getAttribute('aria-disabled')).toBe('true')
    expect(writes()).toHaveLength(1)

    const desksBefore = reads('/projects/p1/desk')
    fireEvent.click(screen.getByTestId('project-desk-toggle-dialog-cancel'))
    await waitFor(() => expect(outdated).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(reads('/projects/p1/desk')).toBe(desksBefore + 1))
    expect(await screen.findByTestId('project-desk-closed-note')).not.toBeNull()
    expect(screen.getByTestId('project-desk-toggle').getAttribute('aria-disabled')).toBe('true')
    expect(
      screen.getByText('This project is closed or cancelled. You can still remove guests and deactivate the desk.'),
    ).not.toBeNull()
    expect(writes()).toHaveLength(1)
  })

  it('refuses a stale Change the same way, with the dialog kept and Save disabled', async () => {
    server.desk = deskView()
    install({
      'PATCH /projects/p1/desk': () => {
        server.project = clientProject({ state: 'cancelled' })
        return problem(409, 'project_not_open', { state: 'cancelled' })
      },
    })
    await renderCard()
    click('project-desk-change')
    fireEvent.change(screen.getByLabelText(/Default assignee/), { target: { value: 'u-bob' } })
    fireEvent.click(screen.getByTestId('project-desk-change-dialog-submit'))
    expect((await screen.findByTestId('project-desk-change-dialog-error')).textContent).toContain(
      'This project was closed or cancelled',
    )
    expect((screen.getByTestId('project-desk-change-dialog-submit') as HTMLButtonElement).disabled).toBe(true)
    // The value the person chose is kept.
    expect((screen.getByLabelText(/Default assignee/) as HTMLSelectElement).value).toBe('u-bob')
  })
})

describe('the card has no form inside a form (ADR 20261118)', () => {
  it('mounts its dialogs beside the card, never nested', async () => {
    server.desk = deskView()
    install()
    await renderCard()
    for (const id of ['project-desk-toggle', 'project-desk-change']) {
      click(id)
      expect(document.querySelectorAll('form')).toHaveLength(1)
      expect(nested()).toBe(0)
      expect(card().querySelector('form')).toBeNull()
      fireEvent.click(document.querySelector('[data-testid$="-dialog-cancel"]')!)
      expect(document.querySelectorAll('form')).toHaveLength(0)
    }
  })
})
