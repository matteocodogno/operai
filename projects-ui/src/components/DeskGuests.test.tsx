/**
 * @vitest-environment jsdom
 *
 * DeskGuests (specs/20261221-service-desk AC-1.10, AC-2.1, AC-2.2, AC-2.3, AC-2.7, AC-2.9; design S5, S6, F5, F6, D-1, D-6,
 * D-9, R-D33): the list of guests inside the Desk card — add, remove, the closed project. The card is rendered by the
 * page's own wiring (`DeskProvider`) against a fake projects-api, so each write is the real request: its path, body and
 * `If-Match`, and the version it answers is the one the next write sends.
 */
import { useCallback, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { DeskProvider } from '../hooks/useDesk'
import { getProject } from '../lib/projectsApi'
import { ADA, fakeApi, problem, projectDetail } from '../test-support/fakeApi'
import type { FakeAnswer, FakeHandler } from '../test-support/fakeApi'
import type { DeskEntry, DeskView } from '../lib/deskApi'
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

const guest = (id: string, email: string, name: string | null = null): DeskEntry => ({
  guestId: id,
  email,
  name,
  addedAt: '2026-12-02T10:00:00.000Z',
})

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
  projectDetail({ team: [BOB], onProject: [ADA, BOB], onProjectComplete: true, ...over })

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

const server: { desk: DeskView | null; project: Project } = { desk: deskView(), project: clientProject() }

const route =
  (handler: FakeHandler): FakeHandler =>
  (url, init) => {
    record(url, init)
    return handler(url, init)
  }

const install = (extra: Record<string, FakeHandler> = {}) =>
  apiFetch.mockImplementation(
    fakeApi({
      'GET /projects/p1/desk': route(() =>
        server.desk ? { status: 200, body: server.desk } : problem(404, 'desk_not_found'),
      ),
      'GET /projects/p1': route(() => ({ status: 200, body: server.project })),
      ...Object.fromEntries(Object.entries(extra).map(([key, handler]) => [key, route(handler)])),
    }),
  )

function Harness({ canManage = true }: { canManage?: boolean }) {
  const [project, setProject] = useState(server.project)
  const outdated = useCallback(() => {
    getProject(project.id).then(setProject)
  }, [project.id])
  return (
    <DeskProvider projectId={project.id} enabled>
      <DeskCard project={project} canManage={canManage} onProjectChanged={outdated} />
    </DeskProvider>
  )
}

const renderCard = async (props: { canManage?: boolean } = {}) => {
  render(<Harness {...props} />)
  await screen.findByTestId('project-desk')
  await screen.findByTestId('project-desk-guests')
}

const card = () => screen.getByTestId('project-desk')
const click = (testId: string) => fireEvent.click(screen.getByTestId(testId))
const nested = () => document.querySelectorAll('form form').length
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
const openAdd = () => click('project-desk-guest-add')
const addEmail = /Email address/
// A real press puts the focus on the button; the form then disables its fields while it waits.
const submitAdd = () => {
  const button = screen.getByTestId('project-desk-add-guest-dialog-submit')
  button.focus()
  fireEvent.click(button)
}
const rowLabels = () =>
  within(screen.getByTestId('project-desk-guest-list'))
    .getAllByRole('listitem')
    .map((item) => item.querySelector('[data-guest-label]')?.textContent)

beforeEach(() => {
  calls.length = 0
  server.desk = deskView()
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

describe('the list: label and email (AC-2.9, D-1)', () => {
  it('shows the name with the email under it, and the email alone when there is no name', async () => {
    server.desk = deskView({
      guests: [guest('g1', 'anna@client.test', 'Anna Client'), guest('g2', 'bare@client.test')],
    })
    install()
    await renderCard()
    expect(rowLabels()).toEqual(['Anna Client', 'bare@client.test'])
    const rows = within(screen.getByTestId('project-desk-guest-list')).getAllByRole('listitem')
    expect(within(rows[0]!).getByText('anna@client.test').className).toContain('text-soft')
    // The unnamed entry shows its address once, as the label.
    expect(within(rows[1]!).getAllByText('bare@client.test')).toHaveLength(1)
  })

  it('counts the entries in the heading and in the list label', async () => {
    server.desk = deskView({ guests: [guest('g1', 'a@client.test'), guest('g2', 'b@client.test')] })
    install()
    await renderCard()
    expect(within(card()).getByRole('heading', { level: 4, name: /Guests/ }).textContent).toContain('2 guests')
    expect(screen.getByRole('list', { name: 'Guests on the list, 2' })).not.toBeNull()
  })

  it('says "1 guest" for one entry', async () => {
    server.desk = deskView({ guests: [guest('g1', 'a@client.test')] })
    install()
    await renderCard()
    expect(within(card()).getByRole('heading', { level: 4, name: /Guests/ }).textContent).toContain('1 guest')
  })

  it('invites a manager to add guests when the list is empty', async () => {
    install()
    await renderCard()
    const empty = within(card()).getByTestId('project-desk-guests-empty')
    expect(within(empty).getByRole('heading', { level: 4, name: 'No guests yet' })).not.toBeNull()
    expect(within(empty).getByText("Add the email addresses of the client's people.")).not.toBeNull()
  })

  it('never puts an email address in a test id', async () => {
    server.desk = deskView({ guests: [guest('g1', 'anna@client.test', 'Anna Client')] })
    install()
    await renderCard()
    const ids = [...document.querySelectorAll('[data-testid]')].map((element) => element.getAttribute('data-testid'))
    expect(ids.filter((id) => id?.includes('client.test'))).toEqual([])
  })

  it('shows the first 10 entries and Show all (n) / Show fewer for the rest', async () => {
    server.desk = deskView({
      guests: Array.from({ length: 12 }, (_, index) =>
        guest(`g${index}`, `p${String(index).padStart(2, '0')}@client.test`),
      ),
    })
    install()
    await renderCard()
    expect(rowLabels()).toHaveLength(10)
    const more = screen.getByRole('button', { name: 'Show all (12)' })
    expect(more.getAttribute('aria-expanded')).toBe('false')
    expect(more.getAttribute('aria-controls')).toBe(screen.getByTestId('project-desk-guest-list').id)
    fireEvent.click(more)
    expect(rowLabels()).toHaveLength(12)
    expect(screen.getByRole('button', { name: 'Show fewer' }).getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }))
    expect(rowLabels()).toHaveLength(10)
  })
})

describe('F5, S5: add a guest (AC-2.1)', () => {
  it('adds with an email and a name, shows the entry, keeps the answered version and reads nothing again', async () => {
    install({
      'POST /projects/p1/desk/guests': () => ({
        status: 201,
        body: { entry: guest('g9', 'anna@client.test', 'Anna Client'), version: 5 },
      }),
    })
    await renderCard()
    expect(reads('/projects/p1/desk')).toBe(1)
    openAdd()
    expect(nested()).toBe(0)
    type(addEmail, '  anna@client.test ')
    type(/^Name/, ' Anna Client ')
    submitAdd()
    await screen.findByText('Guest added.')
    expect(writes()).toEqual([
      {
        method: 'POST',
        path: '/projects/p1/desk/guests',
        body: { email: 'anna@client.test', name: 'Anna Client' },
        ifMatch: null,
      },
    ])
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(rowLabels()).toEqual(['Anna Client'])
    expect(reads('/projects/p1/desk')).toBe(1)
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Anna Client'))
  })

  it('sends no name member when the name is left empty', async () => {
    install({
      'POST /projects/p1/desk/guests': () => ({
        status: 201,
        body: { entry: guest('g9', 'bare@client.test'), version: 5 },
      }),
    })
    await renderCard()
    openAdd()
    type(addEmail, 'bare@client.test')
    submitAdd()
    await screen.findByText('Guest added.')
    expect(writes()[0]?.body).toEqual({ email: 'bare@client.test' })
    expect(rowLabels()).toEqual(['bare@client.test'])
  })

  it('puts the new entry in label order among the others', async () => {
    server.desk = deskView({ guests: [guest('g1', 'zed@client.test'), guest('g2', 'amy@client.test', 'Amy')] })
    install({
      'POST /projects/p1/desk/guests': () => ({
        status: 201,
        body: { entry: guest('g3', 'mid@client.test'), version: 5 },
      }),
    })
    await renderCard()
    openAdd()
    type(addEmail, 'mid@client.test')
    submitAdd()
    await screen.findByText('Guest added.')
    expect(rowLabels()).toEqual(['Amy', 'mid@client.test', 'zed@client.test'])
  })

  it('refuses a malformed address on the email field without a request, and a name over 120 on the name field', async () => {
    install()
    await renderCard()
    openAdd()
    type(addEmail, 'not-an-address')
    submitAdd()
    expect(await screen.findByText('Enter a valid email address.')).not.toBeNull()
    expect(screen.getByLabelText(addEmail).getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(screen.getByLabelText(addEmail))
    type(addEmail, 'ok@client.test')
    type(/^Name/, 'x'.repeat(121))
    submitAdd()
    expect(await screen.findByText('The name can have at most 120 characters.')).not.toBeNull()
    expect(document.activeElement).toBe(screen.getByLabelText(/^Name/))
    expect(writes()).toEqual([])
  })

  it('shows a refused domain on the email field (AC-2.2), keeps the values and the dialog open', async () => {
    install({ 'POST /projects/p1/desk/guests': () => problem(422, 'domain_not_allowed') })
    await renderCard()
    openAdd()
    type(addEmail, 'someone@welld.ch')
    type(/^Name/, 'Some One')
    submitAdd()
    const message = await screen.findByText(/belongs to a domain whose people sign in to Operai/)
    expect(message.closest('.field')?.contains(screen.getByLabelText(addEmail))).toBe(true)
    expect((screen.getByLabelText(addEmail) as HTMLInputElement).value).toBe('someone@welld.ch')
    expect((screen.getByLabelText(/^Name/) as HTMLInputElement).value).toBe('Some One')
    expect(screen.getByRole('dialog')).not.toBeNull()
    // A refusal that came from the server takes focus to the field it concerns (design S5, F5).
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(addEmail)))
  })

  it('shows an address already on the list on the email field (AC-2.3)', async () => {
    install({ 'POST /projects/p1/desk/guests': () => problem(409, 'already_listed') })
    await renderCard()
    openAdd()
    type(addEmail, 'Anna@Client.test')
    submitAdd()
    const message = await screen.findByText('This address is already on the list.')
    expect(message.closest('.field')?.contains(screen.getByLabelText(addEmail))).toBe(true)
    expect(screen.getByRole('dialog')).not.toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(addEmail)))
  })

  it('answers a deactivated desk with an alert and reads the desk again so the card catches up', async () => {
    install({
      'POST /projects/p1/desk/guests': () => {
        server.desk = deskView({ active: false, deactivatedAt: '2026-12-05T09:00:00.000Z', version: 6 })
        return problem(409, 'desk_inactive')
      },
    })
    await renderCard()
    openAdd()
    type(addEmail, 'a@client.test')
    submitAdd()
    expect(await screen.findByText('The service desk is deactivated. Reactivate it to add guests.')).not.toBeNull()
    await waitFor(() => expect(reads('/projects/p1/desk')).toBe(2))
    expect((screen.getByTestId('project-desk-add-guest-dialog-submit') as HTMLButtonElement).disabled).toBe(true)
    await waitFor(() => expect(screen.getByTestId('project-desk-status-badge').textContent).toBe('Deactivated'))
  })

  it('answers a project closed meanwhile with an alert, and reads the project and the desk again when the dialog closes (F9)', async () => {
    install({ 'POST /projects/p1/desk/guests': () => problem(409, 'project_not_open', { state: 'closed' }) })
    await renderCard()
    openAdd()
    type(addEmail, 'a@client.test')
    submitAdd()
    expect(
      await screen.findByText(
        'This project was closed or cancelled, so this change was not made. You can still remove guests and deactivate the desk.',
      ),
    ).not.toBeNull()
    expect((screen.getByTestId('project-desk-add-guest-dialog-submit') as HTMLButtonElement).disabled).toBe(true)
    server.project = clientProject({ state: 'closed' })
    fireEvent.click(screen.getByTestId('project-desk-add-guest-dialog-cancel'))
    await waitFor(() => expect(reads('/projects/p1')).toBe(1))
    await waitFor(() => expect(reads('/projects/p1/desk')).toBe(2))
    expect(await screen.findByTestId('project-desk-closed-note')).not.toBeNull()
  })

  it('says it when the manager lost the right meanwhile, never leaking the address in the message', async () => {
    install({ 'POST /projects/p1/desk/guests': () => problem(403, 'out_of_scope') })
    await renderCard()
    openAdd()
    type(addEmail, 'a@client.test')
    submitAdd()
    expect(
      await screen.findByText('You can no longer manage this project. Reload to see what you may do.'),
    ).not.toBeNull()
  })
})

describe('F6, S6: remove a guest (AC-2.7)', () => {
  const seeded = () => {
    server.desk = deskView({
      guests: [guest('g1', 'anna@client.test', 'Anna Client'), guest('g2', 'bare@client.test')],
    })
  }

  it('asks first, naming the label and what stays, and sends nothing until confirmed', async () => {
    seeded()
    install()
    await renderCard()
    fireEvent.click(screen.getByRole('button', { name: 'Remove Anna Client' }))
    expect(screen.getByRole('alertdialog', { name: 'Remove Anna Client?' })).not.toBeNull()
    expect(
      screen.getByText(
        'They lose access to this desk at their next request. Their tickets stay on the project, unchanged. You can add the address again.',
      ),
    ).not.toBeNull()
    expect(nested()).toBe(0)
    expect(writes()).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Keep on the list' }))
    expect(writes()).toEqual([])
    expect(rowLabels()).toEqual(['Anna Client', 'bare@client.test'])
  })

  it('removes the row by its id, takes the answered version, and moves focus to the Guests heading', async () => {
    seeded()
    install({ 'DELETE /projects/p1/desk/guests/g1': () => ({ status: 200, body: { version: 5 } }) })
    await renderCard()
    fireEvent.click(screen.getByRole('button', { name: 'Remove Anna Client' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove guest' }))
    await screen.findByText('Guest removed.')
    expect(writes()).toEqual([
      { method: 'DELETE', path: '/projects/p1/desk/guests/g1', body: undefined, ifMatch: null },
    ])
    expect(rowLabels()).toEqual(['bare@client.test'])
    expect(reads('/projects/p1/desk')).toBe(1)
    await waitFor(() =>
      expect(document.activeElement).toBe(within(card()).getByRole('heading', { level: 4, name: /Guests/ })),
    )
  })

  it('labels an unnamed entry by its address in the dialog', async () => {
    seeded()
    install()
    await renderCard()
    fireEvent.click(screen.getByRole('button', { name: 'Remove bare@client.test' }))
    expect(screen.getByRole('alertdialog', { name: 'Remove bare@client.test?' })).not.toBeNull()
  })

  it('treats a guest a colleague removed first as done: closes, reads the desk again, says it is removed', async () => {
    seeded()
    install({
      'DELETE /projects/p1/desk/guests/g1': () => {
        server.desk = deskView({ guests: [guest('g2', 'bare@client.test')], version: 6 })
        return problem(404, 'guest_not_listed')
      },
    })
    await renderCard()
    fireEvent.click(screen.getByRole('button', { name: 'Remove Anna Client' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove guest' }))
    await screen.findByText('Guest removed.')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await waitFor(() => expect(reads('/projects/p1/desk')).toBe(2))
    await waitFor(() => expect(rowLabels()).toEqual(['bare@client.test']))
  })

  it('answers a project closed meanwhile with an alert and a disabled confirm', async () => {
    seeded()
    install({ 'DELETE /projects/p1/desk/guests/g1': () => problem(409, 'project_not_open', { state: 'cancelled' }) })
    await renderCard()
    fireEvent.click(screen.getByRole('button', { name: 'Remove Anna Client' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove guest' }))
    expect((await screen.findByRole('alert')).textContent).toBe(
      'This project was closed or cancelled, so this change was not made. You can still remove guests and deactivate the desk.',
    )
    expect(screen.getByRole('button', { name: 'Remove guest' }).getAttribute('aria-disabled')).toBe('true')
    expect(rowLabels()).toHaveLength(2)
  })

  it('is allowed on a deactivated desk of an open project', async () => {
    server.desk = deskView({
      active: false,
      deactivatedAt: '2026-12-05T09:00:00.000Z',
      guests: [guest('g1', 'a@client.test')],
    })
    install()
    await renderCard()
    expect(screen.getByRole('button', { name: 'Remove a@client.test' })).not.toBeNull()
  })
})

describe('R-D33: the answered version is the one the card holds next', () => {
  it('an Add followed by a Deactivate sends the add’s version in If-Match with no GET between', async () => {
    install({
      'POST /projects/p1/desk/guests': () => ({
        status: 201,
        body: { entry: guest('g9', 'a@client.test'), version: 5 },
      }),
      'PATCH /projects/p1/desk': () => ({ status: 200, body: deskView({ active: false, version: 6 }) }),
    })
    await renderCard()
    openAdd()
    type(addEmail, 'a@client.test')
    submitAdd()
    await screen.findByText('Guest added.')
    click('project-desk-toggle')
    fireEvent.click(screen.getByTestId('project-desk-toggle-dialog-confirm'))
    await screen.findByText('Service desk deactivated.')
    expect(writes().map((call) => [call.method, call.ifMatch])).toEqual([
      ['POST', null],
      ['PATCH', '"5"'],
    ])
    expect(reads('/projects/p1/desk')).toBe(1)
  })

  it('a Remove followed by a Deactivate sends the removal’s version', async () => {
    server.desk = deskView({ guests: [guest('g1', 'a@client.test')] })
    install({
      'DELETE /projects/p1/desk/guests/g1': () => ({ status: 200, body: { version: 5 } }),
      'PATCH /projects/p1/desk': () => ({ status: 200, body: deskView({ active: false, version: 6 }) }),
    })
    await renderCard()
    fireEvent.click(screen.getByRole('button', { name: 'Remove a@client.test' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove guest' }))
    await screen.findByText('Guest removed.')
    click('project-desk-toggle')
    fireEvent.click(screen.getByTestId('project-desk-toggle-dialog-confirm'))
    await screen.findByText('Service desk deactivated.')
    expect(writes().map((call) => call.ifMatch)).toEqual([null, '"5"'])
  })

  it.each(['add', 'remove'] as const)(
    'when a colleague wrote in between (the version jumped), a guest %s reads the desk again and shows their change',
    async (write) => {
      const g1 = guest('g1', 'a@client.test')
      const g9 = guest('g9', 'b@client.test')
      server.desk = deskView({ guests: [g1] })
      // The colleague's change of default assignee made version 5 while this card held 4; this write makes 6.
      const after = (guests: DeskEntry[]) => {
        server.desk = deskView({
          guests,
          version: 6,
          defaultAssignee: { id: 'u-bob', name: 'Bob Builder', onProject: true },
        })
      }
      install({
        'POST /projects/p1/desk/guests': () => {
          after([g1, g9])
          return { status: 201, body: { entry: g9, version: 6 } }
        },
        'DELETE /projects/p1/desk/guests/g1': () => {
          after([])
          return { status: 200, body: { version: 6 } }
        },
      })
      await renderCard()
      expect(within(screen.getByTestId('project-desk-assignee')).queryByText('Bob Builder')).toBeNull()
      if (write === 'add') {
        openAdd()
        type(addEmail, 'b@client.test')
        submitAdd()
        await screen.findByText('Guest added.')
      } else {
        fireEvent.click(screen.getByRole('button', { name: 'Remove a@client.test' }))
        fireEvent.click(screen.getByRole('button', { name: 'Remove guest' }))
        await screen.findByText('Guest removed.')
      }
      expect(await within(screen.getByTestId('project-desk-assignee')).findByText('Bob Builder')).not.toBeNull()
      expect(reads('/projects/p1/desk')).toBe(2)
    },
  )

  it('until that second read lands, the next change still carries the version the card really saw', async () => {
    let reads = 0
    install({
      'GET /projects/p1/desk': () =>
        reads++ === 0 ? { status: 200, body: server.desk } : new Promise<FakeAnswer>(() => undefined),
      'POST /projects/p1/desk/guests': () => ({
        status: 201,
        body: { entry: guest('g9', 'b@client.test'), version: 6 },
      }),
      'PATCH /projects/p1/desk': () => problem(409, 'version_conflict', { currentVersion: 6 }),
    })
    await renderCard()
    openAdd()
    type(addEmail, 'b@client.test')
    submitAdd()
    await screen.findByText('Guest added.')
    expect(rowLabels()).toEqual(['b@client.test'])
    click('project-desk-toggle')
    fireEvent.click(screen.getByTestId('project-desk-toggle-dialog-confirm'))
    expect(await screen.findByTestId('project-desk-stale-write')).not.toBeNull()
    expect(writes().map((call) => call.ifMatch)).toEqual([null, '"4"'])
  })
})

describe('what the card offers follows what the server will accept (AC-1.10, D-9)', () => {
  it.each(['closed', 'cancelled'] as const)(
    'on a %s project Add guest is aria-disabled and described by the closed note, and Remove is offered (D39)',
    async (state) => {
      server.project = clientProject({ state })
      server.desk = deskView({ guests: [guest('g1', 'a@client.test')] })
      install()
      await renderCard()
      const add = screen.getByTestId('project-desk-guest-add')
      expect(add.getAttribute('aria-disabled')).toBe('true')
      expect(add.getAttribute('aria-describedby')).toBe(screen.getByTestId('project-desk-closed-note').id)
      fireEvent.click(add)
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(screen.getByRole('button', { name: 'Remove a@client.test' })).not.toBeNull()
      expect(rowLabels()).toEqual(['a@client.test'])
    },
  )

  it.each(['closed', 'cancelled'] as const)(
    'removing on a %s project says the guest cannot be added back, removes, and puts focus on the Guests heading',
    async (state) => {
      server.project = clientProject({ state })
      server.desk = deskView({ guests: [guest('g1', 'a@client.test')] })
      install({ 'DELETE /projects/p1/desk/guests/g1': () => ({ status: 200, body: { version: 5 } }) })
      await renderCard()
      fireEvent.click(screen.getByRole('button', { name: 'Remove a@client.test' }))
      expect(screen.getByRole('alertdialog').textContent).toContain(
        'They lose access to this desk at their next request. Their tickets stay on the project. While it is closed or cancelled you cannot add them again.',
      )
      expect(screen.getByRole('alertdialog').textContent).not.toContain('You can add the address again.')
      fireEvent.click(screen.getByRole('button', { name: 'Remove guest' }))
      await screen.findByText('Guest removed.')
      expect(writes().map((call) => [call.method, call.path])).toEqual([['DELETE', '/projects/p1/desk/guests/g1']])
      await waitFor(() =>
        expect(document.activeElement).toBe(within(card()).getByRole('heading', { level: 4, name: /Guests/ })),
      )
    },
  )

  it('offers a reader of a closed project no Remove', async () => {
    server.project = clientProject({ state: 'closed' })
    server.desk = deskView({ guests: [guest('g1', 'a@client.test')], may: { manage: false } })
    install()
    await renderCard({ canManage: false })
    expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull()
  })

  it('on a closed project with an empty list says that there are no guests, and invites nobody to add any', async () => {
    server.project = clientProject({ state: 'closed' })
    install()
    await renderCard()
    const empty = screen.getByTestId('project-desk-guests-empty')
    expect(within(empty).getByRole('heading', { name: 'No guests on the list' })).not.toBeNull()
    expect(empty.textContent).toContain('Guests cannot be added while the project is closed or cancelled.')
  })

  it('on a deactivated desk of an open project Add guest is aria-disabled and says to reactivate', async () => {
    server.desk = deskView({ active: false, deactivatedAt: '2026-12-05T09:00:00.000Z' })
    install()
    await renderCard()
    const add = screen.getByTestId('project-desk-guest-add')
    expect(add.getAttribute('aria-disabled')).toBe('true')
    const reason = document.getElementById(add.getAttribute('aria-describedby') ?? '')
    expect(reason?.textContent).toBe('Reactivate the service desk to add guests.')
    fireEvent.click(add)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('offers a reader the list with no Add and no Remove', async () => {
    server.desk = deskView({ guests: [guest('g1', 'a@client.test')], may: { manage: false } })
    install()
    await renderCard({ canManage: false })
    expect(rowLabels()).toEqual(['a@client.test'])
    expect(screen.queryByTestId('project-desk-guest-add')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull()
    expect(within(card()).queryByText(/Add the email addresses/)).toBeNull()
  })
})

describe('after Activate focus goes to the Guests heading (design § focus)', () => {
  it('moves focus to the Guests heading of the new desk', async () => {
    server.desk = null
    install({
      'POST /projects/p1/desk': () => {
        server.desk = deskView({ version: 1 })
        return { status: 201, body: server.desk }
      },
    })
    render(<Harness />)
    await screen.findByTestId('project-desk-activate')
    click('project-desk-activate')
    fireEvent.click(await screen.findByTestId('project-desk-activate-dialog-submit'))
    await screen.findByText('Service desk activated.')
    await waitFor(() =>
      expect(document.activeElement).toBe(within(card()).getByRole('heading', { level: 4, name: /Guests/ })),
    )
  })
})

describe('W2: what the card says about the access email (AC-2.4)', () => {
  const answers = (...queue: Array<{ entry: DeskEntry; version: number; accessEmail?: string }>): FakeHandler => {
    let index = 0
    return () => ({ status: 201, body: queue[index++] })
  }
  const add = async (email: string) => {
    openAdd()
    type(addEmail, email)
    submitAdd()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  }
  const warning = () => screen.queryByTestId('project-desk-access-email')
  const anna = guest('g1', 'anna@client.test', 'Anna Client')
  const bare = guest('g2', 'bare@client.test')

  it('sent: the saved message says the email left', async () => {
    install({ 'POST /projects/p1/desk/guests': answers({ entry: anna, version: 5, accessEmail: 'sent' }) })
    await renderCard()
    await add('anna@client.test')
    expect(await screen.findByText('Guest added. Access email sent.')).not.toBeNull()
    expect(warning()).toBeNull()
  })

  it.each([
    ['failed', 'Anna Client was added, but the access email could not be sent. Remove and add them again to retry.'],
    ['skipped', 'Anna Client was added. No access email was sent: email is not set up.'],
  ])('%s: a polite warning names the guest and no success message is shown', async (accessEmail, message) => {
    install({ 'POST /projects/p1/desk/guests': answers({ entry: anna, version: 5, accessEmail }) })
    await renderCard()
    await add('anna@client.test')
    const banner = warning()!
    expect(banner.textContent).toContain(message)
    expect(banner.getAttribute('role')).toBe('status')
    expect(screen.queryByTestId('project-desk-saved')).toBeNull()
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Anna Client'))
  })

  it('names an unnamed guest by their address', async () => {
    install({ 'POST /projects/p1/desk/guests': answers({ entry: bare, version: 5, accessEmail: 'failed' }) })
    await renderCard()
    await add('bare@client.test')
    expect(warning()!.textContent).toContain('bare@client.test was added, but')
  })

  it('an older projects-api that answers no accessEmail keeps the plain message', async () => {
    install({ 'POST /projects/p1/desk/guests': answers({ entry: anna, version: 5 }) })
    await renderCard()
    await add('anna@client.test')
    expect(await screen.findByText('Guest added.')).not.toBeNull()
    expect(warning()).toBeNull()
  })

  it('stays until dismissed, and reading the desk again does not drop it', async () => {
    // The version jumped, so the card reads the desk again after the add.
    install({ 'POST /projects/p1/desk/guests': answers({ entry: anna, version: 9, accessEmail: 'failed' }) })
    await renderCard()
    server.desk = deskView({ guests: [anna], version: 9 })
    await add('anna@client.test')
    await waitFor(() => expect(reads('/projects/p1/desk')).toBe(2))
    await waitFor(() => expect(rowLabels()).toEqual(['Anna Client']))
    expect(warning()).not.toBeNull()
    fireEvent.click(within(warning()!).getByRole('button', { name: 'Dismiss' }))
    expect(warning()).toBeNull()
  })

  it('is replaced by a later add', async () => {
    install({
      'POST /projects/p1/desk/guests': answers(
        { entry: anna, version: 5, accessEmail: 'failed' },
        { entry: bare, version: 6, accessEmail: 'sent' },
      ),
    })
    await renderCard()
    await add('anna@client.test')
    expect(warning()).not.toBeNull()
    await add('bare@client.test')
    expect(await screen.findByText('Guest added. Access email sent.')).not.toBeNull()
    expect(warning()).toBeNull()
  })

  it('goes when that guest is removed, and stays when another is', async () => {
    server.desk = deskView({ guests: [bare] })
    install({
      'POST /projects/p1/desk/guests': answers({ entry: anna, version: 5, accessEmail: 'failed' }),
      'DELETE /projects/p1/desk/guests/g2': () => ({ status: 200, body: { version: 6 } }),
      'DELETE /projects/p1/desk/guests/g1': () => ({ status: 200, body: { version: 7 } }),
    })
    await renderCard()
    await add('anna@client.test')
    fireEvent.click(screen.getByRole('button', { name: 'Remove bare@client.test' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove guest' }))
    await screen.findByText('Guest removed.')
    expect(warning()).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Remove Anna Client' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove guest' }))
    await waitFor(() => expect(warning()).toBeNull())
  })
})

describe('the add refused as too many (429)', () => {
  const rateLimited = (retryAfter: string | null) => {
    const base = apiFetch.getMockImplementation()!
    apiFetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== 'POST') return base(input, init)
      return new Response(JSON.stringify({ status: 429, title: 'Too Many Requests', code: 'too_many_requests' }), {
        status: 429,
        headers: retryAfter === null ? {} : { 'Retry-After': retryAfter },
      })
    })
  }

  it.each([
    ['600', 'Too many guests added in a short time. Try again in 10 minutes.'],
    ['61', 'Too many guests added in a short time. Try again in 2 minutes.'],
    ['20', 'Too many guests added in a short time. Try again in 1 minute.'],
    [null, 'Too many guests added in a short time. Try again in a few minutes.'],
  ])('with Retry-After %s says how long to wait and keeps the values', async (retryAfter, message) => {
    install()
    rateLimited(retryAfter)
    await renderCard()
    openAdd()
    type(addEmail, 'a@client.test')
    type(/^Name/, 'A Person')
    submitAdd()
    expect((await screen.findByTestId('project-desk-add-guest-dialog-error')).textContent).toBe(message)
    expect((screen.getByLabelText(addEmail) as HTMLInputElement).value).toBe('a@client.test')
    expect((screen.getByLabelText(/^Name/) as HTMLInputElement).value).toBe('A Person')
  })
})

describe('W1: choosing the guest among the client’s CRM contacts', () => {
  const contacts = [
    { id: 'k1', name: 'Jane Roe', jobTitle: 'CTO' },
    { id: 'k2', name: 'Mario Rossi', jobTitle: null },
    { id: 'k3', name: 'Zoe Zed', jobTitle: 'Buyer' },
  ]
  const LIST = 'GET /projects/p1/desk/contacts'
  const one = (id: string) => `GET /projects/p1/desk/contacts/${id}`
  const listOf =
    (items = contacts, truncated = false): FakeHandler =>
    () => ({ status: 200, body: { items, truncated } })
  const detail =
    (name: string, email: string | null): FakeHandler =>
    () => ({ status: 200, body: { name, email } })
  /** An answer the test releases itself. */
  const held = () => {
    let release: (answer: FakeAnswer) => void = () => undefined
    const answer = new Promise<FakeAnswer>((resolve) => {
      release = resolve
    })
    return { handler: (() => answer) as FakeHandler, release: (value: FakeAnswer) => release(value) }
  }

  const contactField = () => screen.getByLabelText('CRM contact') as HTMLInputElement
  const queryContactField = () => screen.queryByLabelText('CRM contact')
  const emailField = () => screen.getByLabelText(addEmail) as HTMLInputElement
  const nameField = () => screen.getByLabelText(/^Name/) as HTMLInputElement
  const submitButton = () => screen.getByTestId('project-desk-add-guest-dialog-submit') as HTMLButtonElement
  const hintOf = (element: HTMLElement) =>
    (element.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ')
  const options = () => screen.queryAllByRole('option').map((option) => option.textContent)

  const open = async () => {
    await renderCard()
    openAdd()
    await waitFor(() => expect(contactField().getAttribute('aria-disabled')).toBeNull())
  }
  const pick = (text: string, name: string) => {
    fireEvent.change(contactField(), { target: { value: text } })
    fireEvent.click(screen.getByRole('option', { name: new RegExp(name) }))
  }

  it('reads the contacts when the dialog opens, not before, and puts focus on the field', async () => {
    install({ [LIST]: listOf() })
    await renderCard()
    expect(reads('/projects/p1/desk/contacts')).toBe(0)
    openAdd()
    expect(document.activeElement).toBe(contactField())
    expect(contactField().getAttribute('aria-disabled')).toBe('true')
    expect(hintOf(contactField())).toContain("Loading the client's contacts…")
    await waitFor(() => expect(contactField().getAttribute('aria-disabled')).toBeNull())
    expect(hintOf(contactField())).toContain('Optional. Fills the address and name below; you can change them.')
    expect(reads('/projects/p1/desk/contacts')).toBe(1)
    expect(nested()).toBe(0)
    // Nothing is offered until the person types or uses the arrows.
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('leaves the typed fields usable while the contacts load', async () => {
    const list = held()
    install({
      [LIST]: list.handler,
      'POST /projects/p1/desk/guests': () => ({
        status: 201,
        body: { entry: guest('g9', 'a@client.test'), version: 5 },
      }),
    })
    await renderCard()
    openAdd()
    type(addEmail, 'a@client.test')
    submitAdd()
    await screen.findByText('Guest added.')
  })

  it('offers name and job title, never an address, filtered in the browser', async () => {
    install({ [LIST]: listOf() })
    await open()
    fireEvent.keyDown(contactField(), { key: 'ArrowDown' })
    expect(options()).toEqual(['Jane RoeCTO', 'Mario Rossi', 'Zoe ZedBuyer'])
    fireEvent.change(contactField(), { target: { value: 'ROSS' } })
    expect(options()).toEqual(['Mario Rossi'])
    fireEvent.change(contactField(), { target: { value: 'buy' } })
    expect(options()).toEqual(['Zoe ZedBuyer'])
    expect(screen.getByTestId('project-desk-add-guest-contact-input-live').textContent).toBe('1 contact')
    fireEvent.change(contactField(), { target: { value: 'nobody' } })
    expect(options()).toEqual([])
    expect(screen.getByRole('listbox').textContent).toContain('No contact matches.')
    // Typing asked the server nothing.
    expect(reads('/projects/p1/desk/contacts')).toBe(1)
  })

  it('choosing one fills the address and name, says so, and clears their errors (AC-2.10)', async () => {
    install({ [LIST]: listOf(), [one('k1')]: detail('Jane Roe', 'jane@client.test') })
    await open()
    type(addEmail, 'nonsense')
    fireEvent.blur(emailField())
    expect(emailField().getAttribute('aria-invalid')).toBe('true')
    pick('jane', 'Jane Roe')
    await waitFor(() => expect(emailField().value).toBe('jane@client.test'))
    expect(nameField().value).toBe('Jane Roe')
    expect(emailField().getAttribute('aria-invalid')).toBeNull()
    expect(contactField().value).toBe('Jane Roe')
    expect(screen.getByText('Address and name filled from Jane Roe.')).not.toBeNull()
  })

  it('a contact without an address fills the name, empties the address and says why (AC-2.10)', async () => {
    install({ [LIST]: listOf(), [one('k2')]: detail('Mario Rossi', null) })
    await open()
    type(addEmail, 'old@client.test')
    pick('mario', 'Mario Rossi')
    await waitFor(() => expect(nameField().value).toBe('Mario Rossi'))
    expect(emailField().value).toBe('')
    expect(hintOf(emailField())).toContain('The CRM holds no address for this contact.')
    expect(submitButton().disabled).toBe(true)
    type(addEmail, 'mario@client.test')
    expect(hintOf(emailField())).not.toContain('The CRM holds no address')
  })

  it('choosing another contact replaces both fields', async () => {
    install({
      [LIST]: listOf(),
      [one('k1')]: detail('Jane Roe', 'jane@client.test'),
      [one('k3')]: detail('Zoe Zed', 'zoe@client.test'),
    })
    await open()
    pick('jane', 'Jane Roe')
    await waitFor(() => expect(emailField().value).toBe('jane@client.test'))
    // The field holds the chosen name: opening the list again offers everyone, not only that name.
    fireEvent.keyDown(contactField(), { key: 'ArrowDown' })
    expect(options()).toHaveLength(3)
    fireEvent.click(screen.getByRole('option', { name: /Zoe Zed/ }))
    await waitFor(() => expect(emailField().value).toBe('zoe@client.test'))
    expect(nameField().value).toBe('Zoe Zed')
    // Clearing the field leaves the two fields as they are.
    fireEvent.change(contactField(), { target: { value: '' } })
    expect(emailField().value).toBe('zoe@client.test')
  })

  it('the person’s edits are what is sent, with no contact id (AC-2.11)', async () => {
    install({
      [LIST]: listOf(),
      [one('k1')]: detail('Jane Roe', 'jane@client.test'),
      'POST /projects/p1/desk/guests': () => ({
        status: 201,
        body: { entry: guest('g9', 'jr@client.test', 'J. Roe'), version: 5 },
      }),
    })
    await open()
    pick('jane', 'Jane Roe')
    await waitFor(() => expect(emailField().value).toBe('jane@client.test'))
    type(addEmail, 'jr@client.test')
    type(/^Name/, 'J. Roe')
    submitAdd()
    await screen.findByText('Guest added.')
    expect(writes().map((call) => call.body)).toEqual([{ email: 'jr@client.test', name: 'J. Roe' }])
  })

  it('a client with no contacts: a sentence replaces the field, focus moves to the address, typing works (AC-2.12)', async () => {
    install({
      [LIST]: listOf([]),
      'POST /projects/p1/desk/guests': () => ({
        status: 201,
        body: { entry: guest('g9', 'a@client.test'), version: 5 },
      }),
    })
    await renderCard()
    openAdd()
    expect(await screen.findByText('The CRM has no contacts for this client.')).not.toBeNull()
    expect(queryContactField()).toBeNull()
    expect(document.activeElement).toBe(emailField())
    type(addEmail, 'a@client.test')
    submitAdd()
    await screen.findByText('Guest added.')
  })

  it.each([
    ['the CRM is down', (): FakeAnswer => problem(503, 'crm_unavailable')],
    [
      'the network fails',
      (): never => {
        throw new TypeError('Failed to fetch')
      },
    ],
    ['projects-api has no such route', (): FakeAnswer => problem(404)],
  ])('the list cannot be read (%s): a sentence and Try again, and typing works (AC-2.12)', async (_case, answer) => {
    let attempts = 0
    install({
      [LIST]: () => (attempts++ === 0 ? answer() : { status: 200, body: { items: contacts, truncated: false } }),
    })
    await renderCard()
    openAdd()
    expect(await screen.findByText('The CRM contacts could not be read. Type the address instead.')).not.toBeNull()
    expect(queryContactField()).toBeNull()
    expect(document.activeElement).toBe(emailField())
    expect(screen.queryByRole('alert')).toBeNull()
    const retry = screen.getByRole('button', { name: 'Try again' })
    expect(retry.getAttribute('type')).toBe('button')
    retry.focus()
    fireEvent.click(retry)
    await waitFor(() => expect(contactField().getAttribute('aria-disabled')).toBeNull())
    expect(document.activeElement).toBe(contactField())
    expect(screen.queryByText(/could not be read/)).toBeNull()
    expect(writes()).toEqual([])
  })

  it('leaves the focus where the person put it when the field is replaced', async () => {
    const list = held()
    install({ [LIST]: list.handler })
    await renderCard()
    openAdd()
    nameField().focus()
    list.release({ status: 200, body: { items: [], truncated: false } })
    await screen.findByText('The CRM has no contacts for this client.')
    expect(document.activeElement).toBe(nameField())
  })

  it('says it when only the first 500 contacts are listed', async () => {
    install({ [LIST]: listOf(contacts, true) })
    await open()
    expect(hintOf(contactField())).toContain('Only the first 500 contacts are listed. For others, type the address.')
  })

  it('while the chosen contact is read, the hint says so and Add is off', async () => {
    const read = held()
    install({ [LIST]: listOf(), [one('k1')]: read.handler })
    await open()
    type(addEmail, 'typed@client.test')
    expect(submitButton().disabled).toBe(false)
    pick('jane', 'Jane Roe')
    expect(hintOf(contactField())).toContain('Reading the contact…')
    expect(submitButton().disabled).toBe(true)
    read.release({ status: 200, body: { name: 'Jane Roe', email: 'jane@client.test' } })
    await waitFor(() => expect(submitButton().disabled).toBe(false))
    expect(emailField().value).toBe('jane@client.test')
  })

  it('only the latest choice applies, whatever order the answers arrive in', async () => {
    const first = held()
    install({ [LIST]: listOf(), [one('k1')]: first.handler, [one('k3')]: detail('Zoe Zed', 'zoe@client.test') })
    await open()
    pick('jane', 'Jane Roe')
    pick('zoe', 'Zoe Zed')
    await waitFor(() => expect(emailField().value).toBe('zoe@client.test'))
    first.release({ status: 200, body: { name: 'Jane Roe', email: 'jane@client.test' } })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(emailField().value).toBe('zoe@client.test')
    expect(nameField().value).toBe('Zoe Zed')
  })

  it.each([
    ['address', addEmail],
    ['name', /^Name/],
  ])('an answer arriving after the person typed in the %s is dropped, and Add is usable again', async (_w, label) => {
    const read = held()
    install({ [LIST]: listOf(), [one('k1')]: read.handler })
    await open()
    type(addEmail, 'typed@client.test')
    pick('jane', 'Jane Roe')
    type(label, 'mine@client.test')
    expect(submitButton().disabled).toBe(false)
    expect(hintOf(contactField())).not.toContain('Reading the contact…')
    read.release({ status: 200, body: { name: 'Jane Roe', email: 'jane@client.test' } })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((screen.getByLabelText(label) as HTMLInputElement).value).toBe('mine@client.test')
    expect(emailField().value).not.toBe('jane@client.test')
    expect(nameField().value).not.toBe('Jane Roe')
  })

  it('a contact that cannot be read says so under the field and keeps what the fields hold', async () => {
    install({ [LIST]: listOf(), [one('k1')]: () => problem(503, 'crm_unavailable') })
    await open()
    type(addEmail, 'typed@client.test')
    type(/^Name/, 'Typed')
    pick('jane', 'Jane Roe')
    expect(await screen.findByText('The CRM contacts could not be read. Type the address instead.')).not.toBeNull()
    expect(contactField().getAttribute('aria-invalid')).toBeNull()
    expect(emailField().value).toBe('typed@client.test')
    expect(nameField().value).toBe('Typed')
    expect(submitButton().disabled).toBe(false)
  })

  it('a contact gone from the CRM is said and the list is read again', async () => {
    let gone = false
    install({
      [LIST]: () => ({ status: 200, body: { items: gone ? contacts.slice(1) : contacts, truncated: false } }),
      [one('k1')]: () => {
        gone = true
        return problem(404, 'contact_not_found')
      },
    })
    await open()
    pick('jane', 'Jane Roe')
    expect(await screen.findByText('This contact is no longer in the CRM.')).not.toBeNull()
    await waitFor(() => expect(reads('/projects/p1/desk/contacts')).toBe(2))
    expect(contactField().value).toBe('')
    fireEvent.keyDown(contactField(), { key: 'ArrowDown' })
    await waitFor(() => expect(options()).toEqual(['Mario Rossi', 'Zoe ZedBuyer']))
  })

  it.each([
    ['list', LIST],
    ['contact', one('k1')],
  ])('a deactivated desk on the %s read is the dialog’s refusal, and the desk is read again', async (_w, route_) => {
    install({
      [LIST]: listOf(),
      [route_]: () => {
        server.desk = deskView({ active: false, deactivatedAt: '2026-12-05T09:00:00.000Z', version: 6 })
        return problem(409, 'desk_inactive')
      },
    })
    await renderCard()
    openAdd()
    if (route_ !== LIST) {
      await waitFor(() => expect(contactField().getAttribute('aria-disabled')).toBeNull())
      pick('jane', 'Jane Roe')
    }
    expect((await screen.findByTestId('project-desk-add-guest-dialog-error')).textContent).toBe(
      'The service desk is deactivated. Reactivate it to add guests.',
    )
    type(addEmail, 'a@client.test')
    expect(submitButton().disabled).toBe(true)
    expect(queryContactField()).toBeNull()
    await waitFor(() => expect(reads('/projects/p1/desk')).toBe(2))
  })

  it('a project closed meanwhile is learned from the read: blocked, and read again when the dialog closes', async () => {
    install({ [LIST]: () => problem(409, 'project_not_open', { state: 'closed' }) })
    await renderCard()
    openAdd()
    expect((await screen.findByTestId('project-desk-add-guest-dialog-error')).textContent).toBe(
      'This project was closed or cancelled, so this change was not made. You can still remove guests and deactivate the desk.',
    )
    expect(document.activeElement).toBe(emailField())
    server.project = clientProject({ state: 'closed' })
    fireEvent.click(screen.getByTestId('project-desk-add-guest-dialog-cancel'))
    await waitFor(() => expect(reads('/projects/p1')).toBe(1))
    expect(await screen.findByTestId('project-desk-closed-note')).not.toBeNull()
  })

  it.each(['forbidden', 'out_of_scope'])('a %s read is worded as the dialog’s refusal', async (code) => {
    install({ [LIST]: () => problem(403, code) })
    await renderCard()
    openAdd()
    expect((await screen.findByTestId('project-desk-add-guest-dialog-error')).textContent).toBe(
      'You can no longer manage this project. Reload to see what you may do.',
    )
    expect(queryContactField()).toBeNull()
  })

  it('keeps contacts in memory only: nothing is written to web storage, and each opening reads again', async () => {
    const written = vi.spyOn(Storage.prototype, 'setItem')
    // The spy can see a write at all: without this, "nothing written" would pass whatever happens.
    window.localStorage.setItem('probe', '1')
    expect(written).toHaveBeenCalledTimes(1)
    written.mockClear()
    window.localStorage.removeItem('probe')
    install({ [LIST]: listOf(), [one('k1')]: detail('Jane Roe', 'jane@client.test') })
    await open()
    pick('jane', 'Jane Roe')
    await waitFor(() => expect(emailField().value).toBe('jane@client.test'))
    fireEvent.click(screen.getByTestId('project-desk-add-guest-dialog-cancel'))
    openAdd()
    await waitFor(() => expect(reads('/projects/p1/desk/contacts')).toBe(2))
    expect(written).not.toHaveBeenCalled()
    expect(emailField().value).toBe('')
    written.mockRestore()
  })
})

describe('W1: what an earlier choice said does not outlive it', () => {
  const LIST = 'GET /projects/p1/desk/contacts'
  const contacts = [
    { id: 'k1', name: 'Jane Roe', jobTitle: 'CTO' },
    { id: 'k2', name: 'Mario Rossi', jobTitle: null },
  ]
  const openReady = async () => {
    await renderCard()
    openAdd()
    await waitFor(() => expect(screen.getByLabelText('CRM contact').getAttribute('aria-disabled')).toBeNull())
  }
  const pick = (name: string) => {
    fireEvent.change(screen.getByLabelText('CRM contact'), { target: { value: name } })
    fireEvent.click(screen.getByRole('option', { name: new RegExp(name) }))
  }

  it('the "no address" hint goes when another contact is chosen, also if that one cannot be read', async () => {
    install({
      [LIST]: () => ({ status: 200, body: { items: contacts, truncated: false } }),
      [`${LIST}/k2`]: () => ({ status: 200, body: { name: 'Mario Rossi', email: null } }),
      [`${LIST}/k1`]: () => problem(503, 'crm_unavailable'),
    })
    await openReady()
    pick('Mario Rossi')
    expect(
      await screen.findByText('The CRM holds no address for this contact.', { selector: '.field-hint' }),
    ).not.toBeNull()
    fireEvent.keyDown(screen.getByLabelText('CRM contact'), { key: 'ArrowDown' })
    fireEvent.click(screen.getByRole('option', { name: /Jane Roe/ }))
    await screen.findByText('The CRM contacts could not be read. Type the address instead.')
    expect(screen.queryByText('The CRM holds no address for this contact.', { selector: '.field-hint' })).toBeNull()
  })

  it('"no longer in the CRM" is still said when reading the list again fails', async () => {
    let reads = 0
    install({
      [LIST]: () =>
        reads++ === 0 ? { status: 200, body: { items: contacts, truncated: false } } : problem(503, 'crm_unavailable'),
      [`${LIST}/k1`]: () => problem(404, 'contact_not_found'),
    })
    await openReady()
    pick('Jane Roe')
    await screen.findByText('The CRM contacts could not be read. Type the address instead.')
    expect(screen.getByText('This contact is no longer in the CRM.')).not.toBeNull()
  })
})
