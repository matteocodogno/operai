/**
 * @vitest-environment jsdom
 *
 * The Participants and Availability cards inside the Schedule page (specs/20261126-meeting-scheduling T43; AC-2.1 to AC-2.4,
 * AC-7.3, AC-8.4, AC-8.5; design.md F3, S1 §3 and §4): rendered in the real `./App` router on a memory history against `fakeApi`.
 * The participants reach the request, the server's `participants[i].…` errors land on their rows, and busy, unknown or unreadable
 * colleagues never stop the form. "Now" is fixed (Thu 26.11.2026 10:20, local); only `Date` is faked.
 */
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const session = vi.hoisted(() => ({ apps: ['meetings'] as string[], userId: 'u-ada' as string | null }))

vi.mock('shell/session', () => ({
  apiFetch: vi.fn(),
  getMeetingsApiBaseUrl: vi.fn(() => 'http://meetings-api.test'),
  getAuthBaseUrl: vi.fn(() => 'http://auth.test'),
  navigateSuite: vi.fn(),
  registerNavigationBlocker: vi.fn(() => () => undefined),
  usePermissions: vi.fn(() => ({ epoch: 0, apps: session.apps, roles: [], departments: [], permissions: [] })),
  useSession: vi.fn(() => ({ data: session.userId === null ? null : { user: { id: session.userId, name: 'Ada Lovelace' } } })),
}))

import { apiFetch } from 'shell/session'
import { createAppRouter } from '../router'
import { en } from '../strings'
import { crmDealHost, fakeApi, hostView, inviteeCandidates, problem, scheduleRoutes } from '../test-support/fakeApi'
import type { FakeHandler } from '../test-support/fakeApi'
import type { HostInfo } from '../lib/types'

const NOW = new Date(2026, 10, 26, 10, 20)
const t = en.schedule.participants
const a = en.schedule.availability

const projectHost: HostInfo = {
  ...crmDealHost,
  app: 'projects',
  entityType: 'project',
  labels: {
    en: { ...crmDealHost.labels.en, app: 'Projects', entity: 'Project' },
    it: { ...crmDealHost.labels.it, app: 'Progetti', entity: 'Progetto' },
  },
}

const DIRECTORY = {
  users: [
    { id: 'u-ada', name: 'Ada Lovelace', email: 'ada@welld.example', entity: null },
    { id: 'u-grace', name: 'Grace Hopper', email: 'grace@welld.example', entity: null },
    { id: 'u-linus', name: 'Linus Torvalds', email: 'linus@welld.example', entity: null },
  ],
}

// A fixed zone (Rome, UTC+1 in November) so the offset the server must receive on a day edge can be written out.
const previousTz = process.env.TZ
beforeAll(() => {
  process.env.TZ = 'Europe/Rome'
  expect(new Date(2026, 10, 26, 12).getTimezoneOffset()).toBe(-60)
})
afterAll(() => {
  if (previousTz === undefined) delete process.env.TZ
  else process.env.TZ = previousTz
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  window.scrollTo = () => undefined
  session.apps = ['meetings']
  session.userId = 'u-ada'
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.mocked(apiFetch).mockReset()
})

const serve = (routes: Record<string, FakeHandler> = {}) => {
  const api = fakeApi({
    'GET /hosts': () => ({ status: 200, body: { items: [crmDealHost, projectHost] } }),
    'GET /hosts/:app/:type/:id': () => ({ status: 200, body: { host: hostView() } }),
    'GET /authz/users/directory': () => ({ status: 200, body: DIRECTORY }),
    ...scheduleRoutes(),
    ...routes,
  })
  vi.mocked(apiFetch).mockImplementation(api as unknown as typeof apiFetch)
  return api
}

const DEAL = '/meetings/schedule?hostApp=crm&hostType=deal&hostId=d1'
const PROJECT = '/meetings/schedule?hostApp=projects&hostType=project&hostId=p1'

const renderForm = async (url = DEAL) => {
  const router = createAppRouter('/meetings', undefined, createMemoryHistory({ initialEntries: [url] }))
  render(<RouterProvider router={router} />)
  await screen.findByTestId('meetings-schedule-form')
  return router
}

const calls = (method: string, path: RegExp) =>
  vi
    .mocked(apiFetch)
    .mock.calls.filter(([input, init]) => (init?.method ?? 'GET') === method && path.test(new URL(String(input)).pathname))
    .map(([input, init]) => ({
      path: new URL(String(input)).pathname,
      body: init?.body === undefined ? undefined : (JSON.parse(String(init.body)) as Record<string, unknown>),
    }))

const posts = () => calls('POST', /^\/meetings\/schedule$/)
const reads = () => calls('POST', /^\/calendar\/v1\/availability$/)

const titleInput = () => screen.getByLabelText(new RegExp(`^${en.newMeeting.fields.title}`)) as HTMLInputElement
const startsInput = () => screen.getByLabelText(new RegExp(`^${en.schedule.when.starts}`)) as HTMLInputElement
const endsInput = () => screen.getByLabelText(new RegExp(`^${en.schedule.when.ends}`)) as HTMLInputElement
const submit = () => screen.getByRole('button', { name: en.schedule.submit.label })
const colleaguePicker = () => screen.getByRole('combobox', { name: new RegExp(t.addColleague) })
const participantList = () => screen.getByRole('list', { name: t.listLabel })

const addColleague = async (user: ReturnType<typeof userEvent.setup>, typed: string, name: RegExp) => {
  await user.click(colleaguePicker())
  await user.type(colleaguePicker(), typed)
  await user.click(await screen.findByRole('option', { name }))
}

const addTyped = async (user: ReturnType<typeof userEvent.setup>, name: string, email: string) => {
  await user.type(screen.getByLabelText(t.name), name)
  await user.type(screen.getByLabelText(t.email), email)
  await user.click(screen.getByRole('button', { name: t.add }))
}

describe('the Participants card (AC-2.1)', () => {
  it('lists the caller first as You and Organiser with no Remove, between When and Availability, and counts nobody yet', async () => {
    serve()
    await renderForm()
    const card = screen.getByTestId('meetings-schedule-participants')
    expect(within(card).getByRole('heading', { level: 3, name: t.title })).not.toBeNull()
    const you = within(participantList()).getAllByRole('listitem')[0]!
    expect(within(you).getByText(t.you)).not.toBeNull()
    expect(within(you).getByText(t.organiser)).not.toBeNull()
    expect(within(you).queryByRole('button')).toBeNull()
    expect(within(card).getByTestId('meetings-schedule-participants-count').textContent).toBe('0 of 30')
    const headings = screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)
    expect(headings.slice(0, 5)).toEqual([
      en.schedule.details.title,
      en.schedule.when.title,
      t.title,
      a.title('26.11.2026'),
      en.schedule.invitation.title,
    ])
  })

  it('sends the colleague as an id (never an address) and the typed person as a plain external, in row order', async () => {
    const user = userEvent.setup()
    serve()
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await addColleague(user, 'Gra', /Grace Hopper/)
    await addTyped(user, 'Marie Curie', 'marie@acme.example')
    expect(within(participantList()).getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByTestId('meetings-schedule-participants-count').textContent).toBe('2 of 30')

    await user.click(submit())
    await waitFor(() => expect(posts()).toHaveLength(1))
    expect(posts()[0]!.body!['participants']).toEqual([
      { kind: 'user', userId: 'u-grace' },
      { kind: 'external', name: 'Marie Curie', email: 'marie@acme.example' },
    ])
    expect(JSON.stringify(posts()[0]!.body)).not.toContain('grace@welld.example')
  })

  it('the invitation card counts the people who receive an invitation, the creator not among them', async () => {
    const user = userEvent.setup()
    serve()
    await renderForm()
    expect(screen.getByTestId('meetings-schedule-invitation-facts').textContent).toContain(en.schedule.invitation.invitees(0))
    await addTyped(user, 'Marie Curie', 'marie@acme.example')
    expect(screen.getByTestId('meetings-schedule-invitation-facts').textContent).toContain(en.schedule.invitation.invitees(1))
  })

  it('names an invalid typed email, adds nothing and sends nothing', async () => {
    const user = userEvent.setup()
    serve()
    await renderForm()
    await addTyped(user, 'Marie', 'not-an-email')
    expect(await screen.findByText(en.schedule.errors.email)).not.toBeNull()
    expect(within(participantList()).getAllByRole('listitem')).toHaveLength(1)
    expect(posts()).toHaveLength(0)
  })

  it('Enter in the typed email adds the person and does not send the schedule form', async () => {
    const user = userEvent.setup()
    serve()
    await renderForm()
    await user.type(screen.getByLabelText(t.name), 'Marie')
    await user.type(screen.getByLabelText(t.email), 'marie@acme.example{Enter}')
    expect(within(participantList()).getAllByRole('listitem')).toHaveLength(2)
    expect(posts()).toHaveLength(0)
  })

  it('never offers the caller as a colleague', async () => {
    const user = userEvent.setup()
    serve()
    await renderForm()
    await user.click(colleaguePicker())
    await user.type(colleaguePicker(), 'a')
    expect(await screen.findByRole('option', { name: /Grace Hopper/ })).not.toBeNull()
    expect(screen.queryByRole('option', { name: /Ada Lovelace/ })).toBeNull()
  })

  it('removing a person moves focus to the next Remove, else the colleague picker, and drops them from the request', async () => {
    const user = userEvent.setup()
    serve()
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await addTyped(user, 'One', 'one@client.example')
    await addTyped(user, 'Two', 'two@client.example')
    await user.click(screen.getByRole('button', { name: t.remove('One') }))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: t.remove('Two') }))
    await user.click(screen.getByRole('button', { name: t.remove('Two') }))
    expect(document.activeElement).toBe(colleaguePicker())
    await addTyped(user, 'Three', 'three@client.example')
    await user.click(submit())
    await waitFor(() => expect(posts()).toHaveLength(1))
    expect(posts()[0]!.body!['participants']).toEqual([{ kind: 'external', name: 'Three', email: 'three@client.example' }])
  })
})

describe('contacts of the host company (AC-2.2, AC-2.3, A6, D11)', () => {
  it('a deal offers its company contacts by name and email, and a pick is a plain external row in the request', async () => {
    const user = userEvent.setup()
    const api = serve({
      'GET /hosts/:app/:type/:id/invitee-candidates': () => ({
        status: 200,
        body: inviteeCandidates({ organisation: 'Acme', contacts: [{ key: 'c1', name: 'Marie Curie', email: 'marie@acme.example' }] }),
      }),
    })
    await renderForm()
    expect(api).toHaveBeenCalledWith('http://meetings-api.test/hosts/crm/deal/d1/invitee-candidates', expect.anything())
    const picker = await screen.findByRole('combobox', { name: new RegExp(t.addContact('Acme')) })
    await user.click(picker)
    const option = await screen.findByRole('option', { name: /Marie Curie/ })
    expect(option.textContent).toContain('marie@acme.example')
    await user.click(option)

    const row = within(participantList()).getAllByRole('listitem')[1]!
    expect(within(row).getByText('Marie Curie')).not.toBeNull()
    expect(within(row).getByText('marie@acme.example')).not.toBeNull()
    expect(row.textContent).not.toMatch(/contact|c1/i)

    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await user.click(submit())
    await waitFor(() => expect(posts()).toHaveLength(1))
    expect(posts()[0]!.body!['participants']).toEqual([
      { kind: 'external', name: 'Marie Curie', organisation: 'Acme', email: 'marie@acme.example' },
    ])
    expect(JSON.stringify(posts()[0]!.body)).not.toContain('"c1"')
  })

  it('a project with a client company offers the same contacts (the server answers them through its company)', async () => {
    const api = serve({
      'GET /hosts/:app/:type/:id': () => ({
        status: 200,
        body: { host: hostView({ app: 'projects', entityType: 'project', entityId: 'p1', title: 'Roll-out', href: '/projects/p1' }) },
      }),
      'GET /hosts/:app/:type/:id/invitee-candidates': () => ({ status: 200, body: inviteeCandidates({ organisation: 'Globex' }) }),
    })
    await renderForm(PROJECT)
    expect(await screen.findByRole('combobox', { name: new RegExp(t.addContact('Globex')) })).not.toBeNull()
    expect(api).toHaveBeenCalledWith('http://meetings-api.test/hosts/projects/project/p1/invitee-candidates', expect.anything())
  })

  it('a project without a client company (none) shows no contact picker and no message', async () => {
    const api = serve({
      'GET /hosts/:app/:type/:id': () => ({
        status: 200,
        body: { host: hostView({ app: 'projects', entityType: 'project', entityId: 'p1', title: 'Roll-out', href: '/projects/p1' }) },
      }),
      'GET /hosts/:app/:type/:id/invitee-candidates': () => ({ status: 200, body: { state: 'none' } }),
    })
    await renderForm(PROJECT)
    await waitFor(() => expect(api).toHaveBeenCalledWith(expect.stringContaining('/invitee-candidates'), expect.anything()))
    await screen.findByRole('combobox', { name: new RegExp(t.addColleague) })
    expect(screen.queryByRole('combobox', { name: /contact/i })).toBeNull()
    for (const text of [t.contactsFailed, t.contactsLoading, t.noContactsWithEmail]) expect(screen.queryByText(text)).toBeNull()
  })

  it('an unreachable host says contacts cannot be loaded, and a typed email still works', async () => {
    const user = userEvent.setup()
    serve({ 'GET /hosts/:app/:type/:id/invitee-candidates': () => ({ status: 503, body: problem(503, 'host_unavailable') }) })
    await renderForm()
    expect(await screen.findByText(t.contactsFailed)).not.toBeNull()
    await addTyped(user, 'Marie', 'marie@acme.example')
    expect(within(participantList()).getAllByRole('listitem')).toHaveLength(2)
  })
})

describe('Availability (AC-8.4, AC-8.5)', () => {
  const at = (h: number, m = 0, day = 26) => new Date(2026, 10, day, h, m).toISOString()

  it('reads the caller and the colleagues after 500 ms and shows free, busy with formatTime and unknown as text', async () => {
    const user = userEvent.setup()
    serve({
      'POST /calendar/v1/availability': (_url, init) => {
        const { userIds } = JSON.parse(String(init?.body)) as { userIds: string[] }
        const known = userIds.includes('u-grace')
        return {
          status: 200,
          body: {
            items: known
              ? [
                  { userId: 'u-ada', state: 'known', busy: [] },
                  { userId: 'u-grace', state: 'known', busy: [{ start: at(11, 30), end: at(12, 30), title: 'Board', location: 'HQ' }] },
                  { userId: 'u-linus', state: 'unknown' },
                ]
              : [{ userId: 'u-ada', state: 'known', busy: [] }],
          },
        }
      },
    })
    await renderForm()
    await waitFor(() => expect(reads()).toHaveLength(1), { timeout: 3000 })
    expect(reads()[0]!.body).toEqual({ from: '2026-11-26T00:00:00+01:00', to: '2026-11-27T00:00:00+01:00', userIds: ['u-ada'] })

    await addColleague(user, 'Gra', /Grace Hopper/)
    await addColleague(user, 'Lin', /Linus Torvalds/)
    await waitFor(() => expect(reads()).toHaveLength(2), { timeout: 3000 })
    expect(reads()[1]!.body!['userIds']).toEqual(['u-ada', 'u-grace', 'u-linus'])

    const card = screen.getByTestId('meetings-schedule-availability')
    const verdict = (name: string) => within(within(card).getByText(name).closest('li')!).getByTestId('meetings-schedule-availability-verdict').textContent
    await waitFor(() => expect(verdict('Grace Hopper')).toBe(a.busy('11:30–12:30')), { timeout: 3000 })
    expect(verdict(t.you)).toBe(a.free)
    expect(verdict('Linus Torvalds')).toBe(a.unknown)
    expect(screen.getByTestId('meetings-schedule-availability-summary').textContent).toBe(a.summary(1, 3))
    expect(card.textContent).not.toContain('Board')
    expect(card.textContent).not.toContain('HQ')
  })

  it('does not ask while a change is still being typed, and asks once about the final time (a change of start reads the new day)', async () => {
    serve({ 'POST /calendar/v1/availability': () => ({ status: 200, body: { items: [{ userId: 'u-ada', state: 'known', busy: [] }] } }) })
    await renderForm()
    await waitFor(() => expect(reads()).toHaveLength(1), { timeout: 3000 })
    fireEvent.change(startsInput(), { target: { value: '2026-11-27T14:00' } })
    fireEvent.change(startsInput(), { target: { value: '2026-11-27T15:00' } })
    expect(reads()).toHaveLength(1)
    await waitFor(() => expect(reads()).toHaveLength(2), { timeout: 3000 })
    expect(reads()[1]!.body).toMatchObject({ from: '2026-11-27T00:00:00+01:00', to: '2026-11-28T00:00:00+01:00' })
    expect(await screen.findByRole('heading', { level: 3, name: a.title('27.11.2026') })).not.toBeNull()
  })

  it('a meeting across midnight asks for both days', async () => {
    serve({ 'POST /calendar/v1/availability': () => ({ status: 200, body: { items: [{ userId: 'u-ada', state: 'known', busy: [] }] } }) })
    await renderForm()
    await waitFor(() => expect(reads()).toHaveLength(1), { timeout: 3000 })
    fireEvent.change(startsInput(), { target: { value: '2026-11-27T23:00' } })
    fireEvent.change(endsInput(), { target: { value: '2026-11-28T01:00' } })
    await waitFor(() => expect(reads()).toHaveLength(2), { timeout: 3000 })
    expect(reads()[1]!.body).toMatchObject({ from: '2026-11-27T00:00:00+01:00', to: '2026-11-29T00:00:00+01:00' })
  })

  it('busy and unknown colleagues, and an availability that cannot be read, never stop the form: it is sent', async () => {
    const user = userEvent.setup()
    serve({ 'POST /calendar/v1/availability': () => ({ status: 503, body: problem(503, 'identity_unavailable') }) })
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await addColleague(user, 'Gra', /Grace Hopper/)
    expect(await screen.findByText(a.failed, undefined, { timeout: 3000 })).not.toBeNull()
    expect(submit().hasAttribute('disabled')).toBe(false)
    expect(submit().getAttribute('aria-disabled')).toBeNull()
    await user.click(submit())
    await waitFor(() => expect(posts()).toHaveLength(1))
    expect(posts()[0]!.body!['participants']).toEqual([{ kind: 'user', userId: 'u-grace' }])
  })

  it('a busy colleague does not block submit either', async () => {
    const user = userEvent.setup()
    serve({
      'POST /calendar/v1/availability': () => ({
        status: 200,
        body: { items: [{ userId: 'u-ada', state: 'known', busy: [{ start: at(11), end: at(12) }] }, { userId: 'u-grace', state: 'unknown' }] },
      }),
    })
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await addColleague(user, 'Gra', /Grace Hopper/)
    await screen.findByText(a.unknown, undefined, { timeout: 3000 })
    expect(screen.getByText(a.busy('11:00–12:00'))).not.toBeNull()
    await user.click(submit())
    await waitFor(() => expect(posts()).toHaveLength(1))
  })

  it('without a known caller (no session) the colleagues are still read and the form still works', async () => {
    session.userId = null
    const user = userEvent.setup()
    serve({ 'POST /calendar/v1/availability': () => ({ status: 200, body: { items: [{ userId: 'u-grace', state: 'known', busy: [] }] } }) })
    await renderForm()
    await new Promise((resolve) => setTimeout(resolve, 700))
    expect(reads()).toHaveLength(0)
    expect(screen.queryByTestId('meetings-schedule-availability')).toBeNull()
    await addColleague(user, 'Gra', /Grace Hopper/)
    await waitFor(() => expect(reads()).toHaveLength(1), { timeout: 3000 })
    expect(reads()[0]!.body!['userIds']).toEqual(['u-grace'])
  })
})

describe('errors on participants (AC-2.4, AC-7.3)', () => {
  it('shows the server\'s problem with a row on that row, in the summary, and moves focus to it', async () => {
    const user = userEvent.setup()
    serve({
      'POST /meetings/schedule': () => ({
        status: 422,
        body: problem(422, 'validation', { errors: [{ field: 'participants[1].email', code: 'invalid' }] }),
      }),
    })
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await addTyped(user, 'One', 'one@client.example')
    await addTyped(user, 'Two', 'two@client.example')
    await user.click(submit())

    const summary = await screen.findByTestId('meetings-schedule-error-summary')
    expect(within(summary).getByText(en.schedule.errors.email)).not.toBeNull()
    const rows = within(participantList()).getAllByRole('listitem')
    expect(within(rows[2]!).getByRole('alert').textContent).toBe(en.schedule.errors.email)
    expect(within(rows[1]!).queryByRole('alert')).toBeNull()
    // Nothing was created, and the rows are as typed.
    expect(rows).toHaveLength(3)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: t.remove('Two') })))

    // The summary link goes to the same row.
    ;(document.activeElement as HTMLElement).blur()
    await user.click(within(summary).getByRole('button', { name: en.schedule.errors.email }))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: t.remove('Two') }))
  })

  it('a row without an address names the person and points at its Email field', async () => {
    const user = userEvent.setup()
    serve({
      'POST /meetings/schedule': () => ({
        status: 422,
        body: problem(422, 'validation', { errors: [{ field: 'participants[0].email', code: 'required' }] }),
      }),
    })
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await addTyped(user, 'Marie Curie', 'marie@acme.example')
    await user.click(submit())
    const summary = await screen.findByTestId('meetings-schedule-error-summary')
    expect(within(summary).getByText(en.schedule.errors.emailNeeded('Marie Curie'))).not.toBeNull()
  })

  it('changing the list drops the row errors, which named rows by their place', async () => {
    const user = userEvent.setup()
    serve({
      'POST /meetings/schedule': () => ({
        status: 422,
        body: problem(422, 'validation', { errors: [{ field: 'participants[0].email', code: 'invalid' }] }),
      }),
    })
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await addTyped(user, 'One', 'one@client.example')
    await user.click(submit())
    await screen.findByTestId('meetings-schedule-error-summary')
    await user.click(screen.getByRole('button', { name: t.remove('One') }))
    expect(screen.queryByTestId('meetings-schedule-error-summary')).toBeNull()
  })

  it('too many people is named on the list', async () => {
    const user = userEvent.setup()
    serve({
      'POST /meetings/schedule': () => ({
        status: 422,
        body: problem(422, 'validation', { errors: [{ field: 'participants', code: 'too_many' }] }),
      }),
    })
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await user.click(submit())
    expect((await screen.findByTestId('meetings-schedule-participants-error')).textContent).toBe(t.limit)
  })
})

describe('accessibility', () => {
  it('the form with colleagues, externals and availability has no axe violation', async () => {
    const user = userEvent.setup()
    serve({
      'POST /calendar/v1/availability': () => ({
        status: 200,
        body: {
          items: [
            { userId: 'u-ada', state: 'known', busy: [] },
            { userId: 'u-grace', state: 'known', busy: [{ start: new Date(2026, 10, 26, 11).toISOString(), end: new Date(2026, 10, 26, 12).toISOString() }] },
          ],
        },
      }),
    })
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await addColleague(user, 'Gra', /Grace Hopper/)
    await addTyped(user, 'Marie Curie', 'marie@acme.example')
    await screen.findByText(a.busy('11:00–12:00'), undefined, { timeout: 3000 })
    const result = await axe.run(screen.getByTestId('meetings-schedule-page'), { rules: { 'color-contrast': { enabled: false } } })
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
    // The strip is decorative.
    for (const strip of screen.getAllByTestId('availability-strip')) expect(strip.getAttribute('aria-hidden')).toBe('true')
  })
})
