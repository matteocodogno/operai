/**
 * @vitest-environment jsdom
 *
 * TaskFormDialog, "Ticket for" (specs/20261221-service-desk AC-6.5, AC-6.6, design S10, F8): on a project with an active desk
 * a native select offers the desk's current entries and `POST /activities` carries the chosen guest; without an active desk
 * there is nothing to choose; editing never sends the member; a refusal because the guest left the list keeps the dialog and
 * blocks Save until the person chooses, so a ticket is never silently saved as an internal task.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { fakeApi, problem, projectDetail, projectTask } from '../test-support/fakeApi'
import type { FakeHandler } from '../test-support/fakeApi'
import type { DeskView } from '../lib/deskApi'
import type { ResourceState } from '../hooks/useResource'
import type { ReactElement } from 'react'

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('shell/session', () => ({
  usePermissions: () => ({ epoch: 0, apps: [], roles: [], departments: [], permissions: [] }),
  apiFetch,
  getProjectsApiBaseUrl: () => 'http://projects-api.test',
  getAuthBaseUrl: () => 'http://auth.test',
  getActivitiesApiBaseUrl: () => 'http://activities-api.test',
  useSession: () => ({ data: { user: { id: 'u-ada', name: 'Ada Lovelace' } } }),
}))

import TaskFormDialog from './TaskFormDialog'
import { strings } from '../strings'
import TasksCard from './TasksCard'
import type { ProjectTask } from '../lib/activitiesApi'

const GRACE = {
  guestId: 'g-grace',
  email: 'grace@client.example',
  name: 'Grace Hopper',
  addedAt: '2026-12-01T09:00:00.000Z',
}
const BARE = { guestId: 'g-bare', email: 'bare@client.example', name: null, addedAt: '2026-12-02T09:00:00.000Z' }
const GRACE_LABEL = 'Grace Hopper · grace@client.example'

const deskView = (over: Partial<DeskView> = {}): DeskView => ({
  id: 'd1',
  projectId: 'p1',
  active: true,
  activatedAt: '2026-12-01T09:00:00.000Z',
  deactivatedAt: null,
  defaultAssignee: { id: 'u-ada', name: 'Ada Lovelace', onProject: true },
  guests: [GRACE, BARE],
  version: 3,
  may: { manage: true },
  ...over,
})

const retry = vi.fn()
const state = (over: Partial<ResourceState<DeskView | null>> = {}): ResourceState<DeskView | null> => ({
  status: 'ready',
  data: deskView(),
  refreshing: false,
  error: null,
  retry,
  replace: () => undefined,
  ...over,
})

const onSaved = vi.fn()
const onCancel = vi.fn()

const ticketTask = (state: 'listed' | 'removed' | 'erased' | 'unknown' = 'listed'): ProjectTask =>
  projectTask(
    't1',
    { ticket: { owner: { guestId: 'g-grace', state, name: 'Grace Hopper', email: 'grace@client.example' } } },
    {},
  ) as unknown as ProjectTask

const renderDialog = (
  desk: ResourceState<DeskView | null> | undefined,
  { task, routes = {} }: { task?: ProjectTask; routes?: Record<string, FakeHandler> } = {},
) => {
  apiFetch.mockImplementation(
    fakeApi({
      'GET /tasks': () => ({ status: 200, body: { items: [], total: 0, page: 1, pageSize: 100 } }),
      'POST /activities': () => ({ status: 201, body: projectTask('new') }),
      'PATCH /activities/t1': () => ({ status: 200, body: projectTask('t1') }),
      ...routes,
    }),
  )
  dialog = (next) => (
    <TaskFormDialog
      project={projectDetail({ team: [] })}
      task={task}
      currentUserId="u-ada"
      desk={next}
      onSaved={onSaved}
      onCancel={onCancel}
      onHostReadOnly={() => undefined}
    />
  )
  return render(dialog(desk))
}

let dialog: (desk: ResourceState<DeskView | null> | undefined) => ReactElement = () => <div />

const writes = () =>
  apiFetch.mock.calls
    .filter(([, init]) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes((init as RequestInit | undefined)?.method ?? ''))
    .map(([input, init]) => ({
      method: (init as RequestInit).method!,
      path: new URL(String(input)).pathname,
      body: JSON.parse(String((init as RequestInit).body ?? 'null')) as Record<string, unknown>,
    }))

const title = (value: string) =>
  fireEvent.change(screen.getByLabelText('Title', { exact: false }), { target: { value } })
const submit = (name = 'Add task') => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name }))
const picker = () => screen.getByLabelText('Ticket for', { exact: false }) as HTMLSelectElement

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

describe('Ticket for on a project with an active desk (AC-6.5)', () => {
  it('offers a native select with None first, then the current entries by name and address or the address alone', () => {
    renderDialog(state())
    expect(picker().tagName).toBe('SELECT')
    expect(picker().disabled).toBe(false)
    expect(Array.from(picker().options).map((option) => option.text)).toEqual([
      'None (internal task)',
      GRACE_LABEL,
      'bare@client.example',
    ])
    expect(picker().value).toBe('')
    expect(screen.getByText(/cannot be changed once the task is saved/)).toBeTruthy()
  })

  it('sends the chosen guest on POST /activities and confirms with the ticket wording', async () => {
    renderDialog(state())
    title('Reset my password')
    fireEvent.change(picker(), { target: { value: 'g-grace' } })
    submit()
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('Ticket added.'))
    expect(writes()).toHaveLength(1)
    expect(writes()[0]!.body).toMatchObject({ type: 'task', projectId: 'p1', ticketOwnerGuestId: 'g-grace' })
  })

  it('leaving None keeps an internal task: no member in the body, the plain confirmation', async () => {
    renderDialog(state())
    title('Review the offer')
    submit()
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('Task added.'))
    expect(writes()[0]!.body).not.toHaveProperty('ticketOwnerGuestId')
  })

  it('mounts no form inside another form', () => {
    renderDialog(state())
    expect(document.querySelectorAll('form form')).toHaveLength(0)
  })
})

describe('no picker without a desk to open a ticket on', () => {
  it.each([
    ['the page gave no desk (My tasks, an internal project)', undefined],
    ['the project has no desk', state({ data: null })],
  ])('is absent when %s', (_name, desk) => {
    renderDialog(desk)
    expect(screen.queryByLabelText('Ticket for', { exact: false })).toBeNull()
    expect(screen.queryByText('Ticket for')).toBeNull()
  })

  it('a deactivated desk: a disabled select with the reason', () => {
    renderDialog(state({ data: deskView({ active: false, deactivatedAt: '2026-12-05T09:00:00.000Z' }) }))
    expect(picker().disabled).toBe(true)
    expect(screen.getByText('The service desk is deactivated. Reactivate it to open tickets.')).toBeTruthy()
  })

  it('an active desk with an empty list: a disabled select with the reason', () => {
    renderDialog(state({ data: deskView({ guests: [] }) }))
    expect(picker().disabled).toBe(true)
    expect(screen.getByText(/list is empty/)).toBeTruthy()
  })

  it('while the desk loads: disabled, never offering entries', () => {
    renderDialog(state({ status: 'loading', data: null }))
    expect(picker().disabled).toBe(true)
    expect(screen.getByText('Loading the desk’s list…')).toBeTruthy()
  })

  it('when the desk could not be read: a sentence and Retry, no select, and a task can still be saved as internal', async () => {
    renderDialog(state({ status: 'error', data: null, error: new Error('x') }))
    expect(screen.queryByLabelText('Ticket for', { exact: false })).toBeNull()
    expect(screen.getByText('The service desk could not be read, so a ticket cannot be opened now.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry', hidden: false }))
    expect(retry).toHaveBeenCalledTimes(1)
  })
})

describe('editing (AC-6.6: the mark never changes)', () => {
  it('a ticket shows its owner read-only with no control, and the PATCH never carries the member', async () => {
    renderDialog(state(), { task: ticketTask() })
    expect(screen.queryByLabelText('Ticket for', { exact: false })).toBeNull()
    expect(screen.getByText('Ticket owner')).toBeTruthy()
    expect(screen.getByText('Grace Hopper')).toBeTruthy()
    expect(screen.getByText('Fixed when the ticket was opened.')).toBeTruthy()
    submit('Save')
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('Task saved.'))
    expect(writes()).toHaveLength(1)
    expect(writes()[0]!.method).toBe('PATCH')
    expect(JSON.stringify(writes()[0]!.body)).not.toMatch(/ticket|guest/i)
  })

  it('an erased owner reads as a former guest, never an empty value', () => {
    renderDialog(state(), { task: ticketTask('erased') })
    expect(screen.getByText('Former guest')).toBeTruthy()
  })

  it('an internal task shows nothing about tickets, with or without an active desk', () => {
    renderDialog(state(), { task: projectTask('t1') as unknown as ProjectTask })
    expect(screen.queryByText(/ticket/i)).toBeNull()
  })
})

describe('a guest who left the list (F8 step 4)', () => {
  const refused = { 'POST /activities': () => problem(422, 'guest_not_on_desk') }

  it('keeps the dialog and every typed value, marks the guest, and blocks Save until the person chooses', async () => {
    renderDialog(state(), { routes: refused })
    title('Reset my password')
    fireEvent.change(picker(), { target: { value: 'g-grace' } })
    submit()

    expect(
      await screen.findByText(
        'This guest is no longer on the desk’s list. Choose another guest or leave the field empty.',
      ),
    ).toBeTruthy()
    expect(onSaved).not.toHaveBeenCalled()
    // A refusal from the server takes focus to the field it concerns (design S10).
    await waitFor(() => expect(document.activeElement).toBe(picker()))
    expect(retry).toHaveBeenCalled() // the page's one desk read catches up with the removal
    expect((screen.getByLabelText('Title', { exact: false }) as HTMLInputElement).value).toBe('Reset my password')
    expect(picker().value).toBe('g-grace')
    expect(Array.from(picker().options).map((option) => option.text)).toContain(
      `${GRACE_LABEL} (no longer on the list)`,
    )

    // Save again with the same guest: nothing is sent, the field error stays.
    submit()
    await waitFor(() => expect(screen.getAllByText(/no longer on the desk’s list/)).toHaveLength(1))
    expect(writes()).toHaveLength(1)

    // Choosing None is a decision: now it saves, as an internal task.
    fireEvent.change(picker(), { target: { value: '' } })
    expect(screen.queryByText(/no longer on the desk’s list/)).toBeNull()
  })

  it('choosing another guest sends that one', async () => {
    let calls = 0
    renderDialog(state(), {
      routes: {
        'POST /activities': () =>
          ++calls === 1 ? problem(422, 'guest_not_on_desk') : { status: 201, body: projectTask('n') },
      },
    })
    title('Reset my password')
    fireEvent.change(picker(), { target: { value: 'g-grace' } })
    submit()
    await screen.findByText(/no longer on the desk’s list/)
    fireEvent.change(picker(), { target: { value: 'g-bare' } })
    submit()
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('Ticket added.'))
    expect(writes()[1]!.body).toMatchObject({ ticketOwnerGuestId: 'g-bare' })
  })

  it('a guest gone from the list when the desk is read again is blocked the same way, without a request', async () => {
    const view = renderDialog(state())
    title('Reset my password')
    fireEvent.change(picker(), { target: { value: 'g-grace' } })
    view.rerender(dialog(state({ data: deskView({ guests: [BARE] }) })))
    expect(picker().value).toBe('g-grace')
    expect(Array.from(picker().options).map((option) => option.text)).toContain(
      `${GRACE_LABEL} (no longer on the list)`,
    )
    submit()
    expect(await screen.findByText(/no longer on the desk’s list/)).toBeTruthy()
    expect(writes()).toHaveLength(0)
  })

  it('a 503 is the dialog alert, the dialog stays, and saving again retries', async () => {
    let calls = 0
    renderDialog(state(), {
      routes: {
        'POST /activities': () =>
          ++calls === 1 ? problem(503, 'host_unavailable') : { status: 201, body: projectTask('n') },
      },
    })
    title('Reset my password')
    fireEvent.change(picker(), { target: { value: 'g-grace' } })
    submit()
    expect(await screen.findByText('Your access could not be confirmed. Nothing was saved. Try again.')).toBeTruthy()
    expect(onSaved).not.toHaveBeenCalled()
    expect(picker().value).toBe('g-grace')
    submit()
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('Ticket added.'))
    expect(writes()).toHaveLength(2)
  })
})

describe('through the Tasks card', () => {
  const renderCard = (desk: ResourceState<DeskView | null> | undefined) => {
    apiFetch.mockImplementation(
      fakeApi({
        'GET /tasks': () => ({ status: 200, body: { items: [], total: 0, page: 1, pageSize: 100 } }),
        'POST /activities': () => ({ status: 201, body: projectTask('new') }),
      }),
    )
    render(
      <TasksCard project={projectDetail({ team: [] })} canManage currentUserId="u-ada" desk={desk} showTicketFilter />,
    )
  }

  it('Add task offers Ticket for from the desk the page read, and a ticket added while Tickets only is on says "Ticket added."', async () => {
    renderCard(state())
    fireEvent.click(screen.getByTestId('project-tasks-tickets-only'))
    fireEvent.click(await screen.findByTestId('project-tasks-add'))
    title('Reset my password')
    fireEvent.change(picker(), { target: { value: 'g-bare' } })
    submit()
    expect(await screen.findByText('Ticket added.')).toBeTruthy()
    expect(writes()[0]!.body).toMatchObject({ ticketOwnerGuestId: 'g-bare' })
  })

  it('without a desk from the page, Add task has no Ticket for', async () => {
    renderCard(undefined)
    fireEvent.click(await screen.findByTestId('project-tasks-add'))
    expect(screen.queryByLabelText('Ticket for', { exact: false })).toBeNull()
  })
})

// specs/20261221-service-desk-portal design W4: the sentence joins the description's hint wherever a colleague could write
// something internal into a ticket.
describe('the description says that guests will read it (design W4)', () => {
  const hintOf = () => {
    const ids = screen.getByRole('textbox', { name: 'Description' }).getAttribute('aria-describedby')!.split(' ')
    return ids.map((id) => document.getElementById(id)?.textContent ?? '').join(' ')
  }
  const sees = () => strings.tasks.ticket.guestsSee

  it('on a new task, only once Ticket for holds a guest', () => {
    renderDialog(state())
    expect(hintOf()).toBe(strings.tasks.files.hint)
    fireEvent.change(picker(), { target: { value: 'g-grace' } })
    expect(hintOf()).toBe(`${strings.tasks.files.hint} ${sees()}`)
    fireEvent.change(picker(), { target: { value: '' } })
    expect(hintOf()).toBe(strings.tasks.files.hint)
  })

  it('in the edit form of a ticket', () => {
    renderDialog(undefined, { task: ticketTask() })
    expect(hintOf()).toBe(`${strings.tasks.files.hint} ${sees()}`)
  })

  it('in the edit form of a ticket without an author, whose guest was erased', () => {
    renderDialog(undefined, { task: { ...ticketTask('erased'), author: null } })
    expect(hintOf()).toBe(`${strings.tasks.files.hint} ${sees()}`)
  })

  it('not in the edit form of an internal task', () => {
    renderDialog(undefined, { task: projectTask('t1', { ticket: null }) as unknown as ProjectTask })
    expect(hintOf()).toBe(strings.tasks.files.hint)
  })
})
