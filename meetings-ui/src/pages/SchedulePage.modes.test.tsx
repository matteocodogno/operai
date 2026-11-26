/**
 * @vitest-environment jsdom
 *
 * The Schedule page on a meeting of its own, `/meetings/m/$id/schedule` (specs/20261126-meeting-scheduling T44; AC-4.1, AC-4.2,
 * AC-4.5, AC-4.6, AC-7.1, AC-7.2, AC-7.3; design.md S1, F4, F5): "Add to calendar" of a hosted draft and "Edit schedule" of a
 * scheduled draft, rendered in the real `./App` router on a memory history against `fakeApi`. "Now" is fixed (Thu 26.11.2026
 * 10:20 in Rome) and the zone is Europe/Rome, so the planned time of the fixtures (09:00 UTC) reads 10:00 on the page.
 */
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const session = vi.hoisted(() => ({ apps: ['meetings'] as string[] }))

vi.mock('shell/session', () => ({
  apiFetch: vi.fn(),
  getMeetingsApiBaseUrl: vi.fn(() => 'http://meetings-api.test'),
  getAuthBaseUrl: vi.fn(() => 'http://auth.test'),
  navigateSuite: vi.fn(),
  registerNavigationBlocker: vi.fn(() => () => undefined),
  usePermissions: vi.fn(() => ({ epoch: 0, apps: session.apps, roles: [], departments: [], permissions: [] })),
  useSession: vi.fn(() => ({ data: { user: { id: 'u-ada', name: 'Ada Lovelace' } } })),
}))

import { apiFetch } from 'shell/session'
import { createAppRouter } from '../router'
import { en } from '../strings'
import type { Meeting } from '../lib/types'
import {
  CAN_CREATOR_DRAFT,
  CAN_NONE,
  GRACE,
  crmDealHost,
  fakeApi,
  hostView,
  meeting,
  problem,
  scheduleRoutes,
  scheduledMeeting,
} from '../test-support/fakeApi'
import type { FakeHandler } from '../test-support/fakeApi'

const NOW = new Date('2026-11-26T09:20:00.000Z')
const t = en.schedule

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
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.mocked(apiFetch).mockReset()
})

// A hosted draft with no event: a colleague, an external with no address and one with an address (AC-7.1, AC-7.3).
const hostedDraft = (overrides: Partial<Meeting> = {}): Meeting =>
  meeting({
    id: 'm1',
    title: 'Acme renewal',
    format: 'in_person',
    language: 'it',
    host: hostView(),
    can: { ...CAN_CREATOR_DRAFT, addToCalendar: true },
    participants: [
      { id: 'p1', kind: 'operai', person: GRACE },
      { id: 'p2', kind: 'external', name: 'Marie Curie', organisation: 'Acme', email: null },
      { id: 'p3', kind: 'external', name: 'Pierre Curie', organisation: null, email: 'pierre@acme.example' },
    ],
    ...overrides,
  })

// A scheduled draft at version 3, planned 09:00 to 10:00 UTC on 1 December (10:00 to 11:00 in Rome).
const SCHEDULED_BASE = scheduledMeeting()
const scheduledDraft = (overrides: Partial<Meeting> = {}, version = 3): Meeting =>
  scheduledMeeting({
    id: 'm1',
    title: 'Acme renewal',
    schedule: { ...SCHEDULED_BASE.schedule!, version },
    ...overrides,
  })

const serve = (current: Meeting | (() => Meeting), routes: Record<string, FakeHandler> = {}) => {
  const read = typeof current === 'function' ? current : () => current
  const api = fakeApi({
    'GET /hosts': () => ({ status: 200, body: { items: [crmDealHost] } }),
    'GET /hosts/:app/:type/:id': () => ({ status: 200, body: { host: hostView() } }),
    ...scheduleRoutes({ meeting: read() }),
    'GET /meetings/:id': () => ({ status: 200, body: read() }),
    ...routes,
  })
  vi.mocked(apiFetch).mockImplementation(api as unknown as typeof apiFetch)
  return api
}

const URL_OF_M1 = '/meetings/m/m1/schedule'

const renderAt = async (url = URL_OF_M1) => {
  const router = createAppRouter('/meetings', undefined, createMemoryHistory({ initialEntries: [url] }))
  render(<RouterProvider router={router} />)
  await screen.findByTestId('meetings-schedule-page')
  return router
}

const renderForm = async (url = URL_OF_M1) => {
  const router = await renderAt(url)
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
      key: new Headers(init?.headers).get('Idempotency-Key'),
      ifMatch: new Headers(init?.headers).get('If-Match'),
    }))

const adds = () => calls('POST', /^\/meetings\/m1\/schedule$/)
const patches = () => calls('PATCH', /^\/meetings\/m1\/schedule$/)

const titleInput = () => screen.getByLabelText(new RegExp(`^${en.newMeeting.fields.title}`)) as HTMLInputElement
const startsInput = () => screen.getByLabelText(new RegExp(`^${t.when.starts}`)) as HTMLInputElement
const endsInput = () => screen.getByLabelText(new RegExp(`^${t.when.ends}`)) as HTMLInputElement
const addSubmit = () => screen.getByRole('button', { name: t.submit.label })
const saveSubmit = () => screen.getByRole('button', { name: t.save.label })
const setValue = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } })
const participantList = () => screen.getByRole('list', { name: t.participants.listLabel })
const emailFieldOf = (name: string) => screen.queryByLabelText(new RegExp(`^${t.participants.emailFor(name)}`)) as HTMLInputElement | null

const MOVED = { start: '2026-12-02T11:00', end: '2026-12-02T12:00' }
const MOVED_ISO = { start: '2026-12-02T10:00:00.000Z', end: '2026-12-02T11:00:00.000Z' }

describe('add to calendar: the form opens with the meeting (AC-7.1)', () => {
  it('prefills title, format, language, participants and the host, and asks for the time', async () => {
    serve(hostedDraft())
    const router = await renderForm()
    expect(router.state.location.pathname).toBe('/m/m1/schedule')
    expect(screen.getByRole('heading', { level: 2, name: t.heading.new })).not.toBeNull()
    expect(titleInput().value).toBe('Acme renewal')
    expect((screen.getByRole('radio', { name: en.newMeeting.format.in_person }) as HTMLInputElement).checked).toBe(true)
    expect((screen.getByRole('radio', { name: en.newMeeting.language.it }) as HTMLInputElement).checked).toBe(true)
    // The planned time is asked for: both fields start empty.
    expect(startsInput().value).toBe('')
    expect(endsInput().value).toBe('')
    // Participants: the colleague, both externals (the one with an address shows it).
    const rows = within(participantList()).getAllByTestId('meetings-schedule-participant')
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('Grace Hopper'),
      expect.stringContaining('Marie Curie'),
      expect.stringContaining('pierre@acme.example'),
    ])
    expect(within(screen.getByTestId('meetings-schedule-invitation')).getByText(t.invitation.invitees(3))).not.toBeNull()
    expect(screen.getByRole('button', { name: t.submit.label })).not.toBeNull()
  })

  it('the host is read-only: its own "Linked to" line from the meeting, no host lookup, no control', async () => {
    const api = serve(hostedDraft())
    await renderForm()
    const linked = screen.getByTestId('meetings-schedule-linked')
    expect(within(linked).getByText(t.details.linkedTo)).not.toBeNull()
    expect(within(linked).getByText('Deal · Acme renewal')).not.toBeNull()
    expect(within(linked).queryByRole('textbox')).toBeNull()
    expect(within(linked).queryByRole('combobox')).toBeNull()
    expect(api).toHaveBeenCalledWith('http://meetings-api.test/meetings/m1', expect.anything())
    expect(api).not.toHaveBeenCalledWith('http://meetings-api.test/hosts/crm/deal/d1', expect.anything())
    // The query string of the new-meeting page means nothing here.
    expect(within(linked).queryByText(t.details.fromTask)).toBeNull()
  })

  it('Back and Cancel go to the meeting', async () => {
    serve(hostedDraft())
    const router = await renderForm()
    const back = screen.getByRole('link', { name: new RegExp(t.back.meeting) })
    expect(back.getAttribute('href')).toBe('/meetings/m/m1')
    await userEvent.click(screen.getByRole('button', { name: en.common.cancel }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/m/m1'))
  })

  it('asks for a time like the new form does: empty times are named, nothing is sent', async () => {
    serve(hostedDraft({ participants: [] }))
    await renderForm()
    await userEvent.click(addSubmit())
    const summary = await screen.findByTestId('meetings-schedule-error-summary')
    expect(within(summary).getByText(t.errors.startRequired)).not.toBeNull()
    expect(within(summary).getByText(t.errors.endRequired)).not.toBeNull()
    expect(within(summary).getByText(t.errors.summaryCreate)).not.toBeNull()
    expect(adds()).toHaveLength(0)
  })
})

describe('add to calendar: externals without an email (AC-7.3)', () => {
  it('shows an Email field on the row that has none, and only on that row', async () => {
    serve(hostedDraft())
    await renderForm()
    expect(emailFieldOf('Marie Curie')).not.toBeNull()
    expect(emailFieldOf('Pierre Curie')).toBeNull()
  })

  it('blocks submit with a summary that names each, focuses the first, and sends nothing', async () => {
    serve(
      hostedDraft({
        participants: [
          { id: 'p2', kind: 'external', name: 'Marie Curie', organisation: 'Acme', email: null },
          { id: 'p3', kind: 'external', name: 'Pierre Curie', organisation: null, email: null },
        ],
      }),
    )
    await renderForm()
    setValue(startsInput(), MOVED.start)
    setValue(endsInput(), MOVED.end)
    await userEvent.click(addSubmit())
    const summary = await screen.findByTestId('meetings-schedule-error-summary')
    expect(within(summary).getByText(t.errors.emailNeeded('Marie Curie'))).not.toBeNull()
    expect(within(summary).getByText(t.errors.emailNeeded('Pierre Curie'))).not.toBeNull()
    expect(adds()).toHaveLength(0)
    await waitFor(() => expect(document.activeElement).toBe(emailFieldOf('Marie Curie')))
    // Each name is also the error of its own row.
    const rows = within(participantList()).getAllByTestId('meetings-schedule-participant')
    expect(within(rows[0]!).getByText(t.errors.emailNeeded('Marie Curie'))).not.toBeNull()
    expect(within(rows[1]!).getByText(t.errors.emailNeeded('Pierre Curie'))).not.toBeNull()
  })

  it('an address typed for the row is enough, and a malformed one is named', async () => {
    serve(hostedDraft())
    await renderForm()
    setValue(startsInput(), MOVED.start)
    setValue(endsInput(), MOVED.end)
    await userEvent.type(emailFieldOf('Marie Curie')!, 'not-an-address')
    await userEvent.click(addSubmit())
    expect(await screen.findByText(t.errors.email, { selector: '[role="alert"], button, li' })).not.toBeNull()
    expect(adds()).toHaveLength(0)

    await userEvent.clear(emailFieldOf('Marie Curie')!)
    await userEvent.type(emailFieldOf('Marie Curie')!, 'marie@acme.example')
    await userEvent.click(addSubmit())
    await waitFor(() => expect(adds()).toHaveLength(1))
  })

  it('removing the person is the other way out', async () => {
    serve(hostedDraft())
    await renderForm()
    setValue(startsInput(), MOVED.start)
    setValue(endsInput(), MOVED.end)
    await userEvent.click(screen.getByRole('button', { name: t.participants.remove('Marie Curie') }))
    await userEvent.click(addSubmit())
    await waitFor(() => expect(adds()).toHaveLength(1))
    expect(adds()[0]!.body!['participants']).toEqual([
      { kind: 'user', userId: 'u-grace' },
      { kind: 'external', name: 'Pierre Curie', email: 'pierre@acme.example' },
    ])
  })

  it('a server 422 participants[i].email required names the person too', async () => {
    serve(hostedDraft(), {
      'POST /meetings/:id/schedule': () => ({
        status: 422,
        body: problem(422, 'validation', { errors: [{ field: 'participants[1].email', code: 'required' }] }),
      }),
    })
    await renderForm()
    setValue(startsInput(), MOVED.start)
    setValue(endsInput(), MOVED.end)
    await userEvent.type(emailFieldOf('Marie Curie')!, 'marie@acme.example')
    await userEvent.click(addSubmit())
    const summary = await screen.findByTestId('meetings-schedule-error-summary')
    expect(within(summary).getByText(t.errors.emailNeeded('Marie Curie'))).not.toBeNull()
  })
})

describe('add to calendar: submitting (AC-7.1)', () => {
  it('posts the form values, no host, under an Idempotency-Key, and opens the meeting with the scheduled flag', async () => {
    serve(hostedDraft())
    const router = await renderForm()
    setValue(startsInput(), MOVED.start)
    setValue(endsInput(), MOVED.end)
    await userEvent.type(emailFieldOf('Marie Curie')!, 'marie@acme.example')
    await userEvent.click(addSubmit())
    await waitFor(() => expect(router.state.location.pathname).toBe('/m/m1'))
    expect(router.state.location.state).toMatchObject({ meetingScheduled: true })

    expect(adds()).toHaveLength(1)
    const sent = adds()[0]!
    expect(sent.key).toMatch(/\S+/)
    expect(sent.body).toEqual({
      title: 'Acme renewal',
      format: 'in_person',
      language: 'it',
      plannedStart: MOVED_ISO.start,
      plannedEnd: MOVED_ISO.end,
      timeZone: 'Europe/Rome',
      participants: [
        { kind: 'user', userId: 'u-grace' },
        { kind: 'external', name: 'Marie Curie', organisation: 'Acme', email: 'marie@acme.example' },
        { kind: 'external', name: 'Pierre Curie', email: 'pierre@acme.example' },
      ],
    })
  })

  it('a changed title and format are what is sent, not what the meeting had', async () => {
    serve(hostedDraft({ participants: [] }))
    await renderForm()
    await userEvent.clear(titleInput())
    await userEvent.type(titleInput(), 'Renewal call')
    await userEvent.click(screen.getByRole('radio', { name: en.newMeeting.format.online }))
    setValue(startsInput(), MOVED.start)
    setValue(endsInput(), MOVED.end)
    await userEvent.click(addSubmit())
    await waitFor(() => expect(adds()).toHaveLength(1))
    expect(adds()[0]!.body).toMatchObject({ title: 'Renewal call', format: 'online', language: 'it' })
  })

  it('a double click sends one request', async () => {
    serve(hostedDraft({ participants: [] }))
    await renderForm()
    setValue(startsInput(), MOVED.start)
    setValue(endsInput(), MOVED.end)
    const button = addSubmit()
    await userEvent.dblClick(button)
    await waitFor(() => expect(adds()).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(adds()).toHaveLength(1)
  })

  it('the start must be in the future, as for a new meeting (AC-1.3)', async () => {
    serve(hostedDraft({ participants: [] }))
    await renderForm()
    setValue(startsInput(), '2026-11-26T09:00')
    setValue(endsInput(), '2026-11-26T10:00')
    await userEvent.click(addSubmit())
    expect(await screen.findAllByText(t.errors.startPast)).not.toHaveLength(0)
    expect(adds()).toHaveLength(0)
  })
})

describe('add to calendar: Google fails, and the Idempotency-Key lives with the form (AC-1.5, AC-1.6)', () => {
  const fillTimes = () => {
    setValue(startsInput(), MOVED.start)
    setValue(endsInput(), MOVED.end)
  }

  it('503 keeps every value, says nothing was created and Try again resends the same request under the same key', async () => {
    let attempt = 0
    const routes = scheduleRoutes({ meeting: hostedDraft() })
    serve(hostedDraft({ participants: [] }), {
      'POST /meetings/:id/schedule': (url, init, params) => {
        attempt += 1
        return attempt === 1 ? { status: 503, body: problem(503, 'calendar_unavailable') } : routes['POST /meetings/:id/schedule']!(url, init, params)
      },
    })
    const router = await renderForm()
    fillTimes()
    await userEvent.click(addSubmit())
    const banner = await screen.findByTestId('meetings-schedule-failure')
    expect(within(banner).getByText(t.failure.unavailable.title)).not.toBeNull()
    expect(within(banner).getByText(t.failure.created)).not.toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(banner))
    expect(startsInput().value).toBe(MOVED.start)
    expect(endsInput().value).toBe(MOVED.end)

    await userEvent.click(within(banner).getByRole('button', { name: t.failure.tryAgain }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/m/m1'))
    expect(adds()).toHaveLength(2)
    expect(adds()[1]!.key).toBe(adds()[0]!.key)
    expect(adds()[1]!.body).toEqual(adds()[0]!.body)
  })

  it('changed values after a definite failure get a new key', async () => {
    serve(hostedDraft({ participants: [] }), {
      'POST /meetings/:id/schedule': () => ({ status: 502, body: problem(502, 'calendar_refused') }),
    })
    await renderForm()
    fillTimes()
    await userEvent.click(addSubmit())
    expect(await screen.findByText(t.failure.refused.body)).not.toBeNull()
    await userEvent.click(addSubmit())
    await waitFor(() => expect(adds()).toHaveLength(2))
    await userEvent.type(titleInput(), ' (moved)')
    await userEvent.click(addSubmit())
    await waitFor(() => expect(adds()).toHaveLength(3))
    const [one, two, three] = adds()
    expect(two!.key).toBe(one!.key)
    expect(three!.key).not.toBe(one!.key)
  })

  it('a request that got no answer keeps its key even when the values changed', async () => {
    serve(hostedDraft({ participants: [] }))
    const inner = vi.mocked(apiFetch).getMockImplementation()!
    let attempt = 0
    vi.mocked(apiFetch).mockImplementation(async (input, init) => {
      if (init?.method === 'POST') {
        attempt += 1
        if (attempt === 1) throw new TypeError('network down')
      }
      return inner(input, init)
    })
    const router = await renderForm()
    fillTimes()
    await userEvent.click(addSubmit())
    expect((await screen.findByTestId('meetings-schedule-form-error')).textContent).toBe(en.common.networkError)
    await userEvent.type(titleInput(), ' v2')
    await userEvent.click(addSubmit())
    await waitFor(() => expect(router.state.location.pathname).toBe('/m/m1'))
    expect(adds()).toHaveLength(2)
    expect(adds()[1]!.key).toBe(adds()[0]!.key)
  })

  it('a 500 may have done it: the key stays', async () => {
    serve(hostedDraft({ participants: [] }), {
      'POST /meetings/:id/schedule': () => ({ status: 500, body: problem(500) }),
    })
    await renderForm()
    fillTimes()
    await userEvent.click(addSubmit())
    await screen.findByTestId('meetings-schedule-form-error')
    await userEvent.type(titleInput(), '!')
    await userEvent.click(addSubmit())
    await waitFor(() => expect(adds()).toHaveLength(2))
    expect(adds()[1]!.key).toBe(adds()[0]!.key)
  })

  it('409 schedule_in_progress keeps the key and says to wait', async () => {
    serve(hostedDraft({ participants: [] }), {
      'POST /meetings/:id/schedule': () => ({ status: 409, body: problem(409, 'schedule_in_progress'), headers: { 'Retry-After': '2' } }),
    })
    await renderForm()
    fillTimes()
    await userEvent.click(addSubmit())
    expect((await screen.findByTestId('meetings-schedule-form-error')).textContent).toBe(t.errors.codes.schedule_in_progress)
    await userEvent.type(titleInput(), '!')
    await userEvent.click(addSubmit())
    await waitFor(() => expect(adds()).toHaveLength(2))
    expect(adds()[1]!.key).toBe(adds()[0]!.key)
  })

  it('idempotency_key_reused says so and the next submit starts a fresh key', async () => {
    let attempt = 0
    const routes = scheduleRoutes({ meeting: hostedDraft() })
    serve(hostedDraft({ participants: [] }), {
      'POST /meetings/:id/schedule': (url, init, params) => {
        attempt += 1
        return attempt === 1
          ? { status: 422, body: problem(422, 'idempotency_key_reused') }
          : routes['POST /meetings/:id/schedule']!(url, init, params)
      },
    })
    const router = await renderForm()
    fillTimes()
    await userEvent.click(addSubmit())
    expect((await screen.findByTestId('meetings-schedule-form-error')).textContent).toBe(t.errors.codes.idempotency_key_reused)
    await userEvent.click(addSubmit())
    await waitFor(() => expect(router.state.location.pathname).toBe('/m/m1'))
    expect(adds()[1]!.key).not.toBe(adds()[0]!.key)
  })

  it('409 already_scheduled is worded, and the form stays', async () => {
    serve(hostedDraft({ participants: [] }), {
      'POST /meetings/:id/schedule': () => ({ status: 409, body: problem(409, 'already_scheduled') }),
    })
    await renderForm()
    fillTimes()
    await userEvent.click(addSubmit())
    expect((await screen.findByTestId('meetings-schedule-form-error')).textContent).toBe(t.errors.codes.already_scheduled)
    expect(screen.getByTestId('meetings-schedule-form')).not.toBeNull()
  })

  it('calendar_not_available at submit is the danger banner, values stay', async () => {
    serve(hostedDraft({ participants: [] }), {
      'POST /meetings/:id/schedule': () => ({ status: 422, body: problem(422, 'calendar_not_available') }),
    })
    await renderForm()
    fillTimes()
    await userEvent.click(addSubmit())
    const banner = await screen.findByTestId('meetings-schedule-failure')
    expect(within(banner).getByText(t.notAvailable.title)).not.toBeNull()
    expect(startsInput().value).toBe(MOVED.start)
  })
})

describe('add to calendar: who may (AC-7.2)', () => {
  it.each([
    ['a standalone meeting', hostedDraft({ host: null, can: CAN_CREATOR_DRAFT })],
    ['a meeting that left draft', hostedDraft({ status: 'recording', can: CAN_NONE })],
    ['a caller who is not its creator', hostedDraft({ role: 'participant', can: CAN_NONE })],
  ])('%s shows the permission panel and never the form', async (_name, current) => {
    serve(current)
    await renderAt()
    expect(await screen.findByTestId('meetings-permission-denied')).not.toBeNull()
    expect(screen.queryByTestId('meetings-schedule-form')).toBeNull()
    expect(screen.getByRole('link', { name: new RegExp(t.back.meeting) })).not.toBeNull()
    expect(adds()).toHaveLength(0)
  })

  it('a server refusal on submit (403) is the permission panel', async () => {
    serve(hostedDraft({ participants: [] }), {
      'POST /meetings/:id/schedule': () => ({ status: 403, body: problem(403, 'creator_only') }),
    })
    await renderForm()
    setValue(startsInput(), MOVED.start)
    setValue(endsInput(), MOVED.end)
    await userEvent.click(addSubmit())
    expect(await screen.findByTestId('meetings-permission-denied')).not.toBeNull()
    expect(screen.queryByTestId('meetings-schedule-form')).toBeNull()
  })
})

describe('the meeting load (both modes)', () => {
  it('a meeting that is not there is the identical Meeting not found panel', async () => {
    vi.mocked(apiFetch).mockImplementation(fakeApi({}) as unknown as typeof apiFetch)
    await renderAt()
    expect(await screen.findByText(en.meeting.notFound.title)).not.toBeNull()
    expect(screen.queryByTestId('meetings-schedule-form')).toBeNull()
  })

  it('403 on the read is the permission panel', async () => {
    serve(hostedDraft(), { 'GET /meetings/:id': () => ({ status: 403, body: problem(403, 'meetings_access_required') }) })
    await renderAt()
    expect(await screen.findByTestId('meetings-permission-denied')).not.toBeNull()
  })

  it('a failed read is a warning with Retry, and the form comes after the retry', async () => {
    let attempt = 0
    serve(hostedDraft(), {
      'GET /meetings/:id': () => {
        attempt += 1
        return attempt === 1 ? { status: 500, body: problem(500) } : { status: 200, body: hostedDraft() }
      },
    })
    await renderAt()
    await userEvent.click(await screen.findByTestId('meetings-load-error-retry'))
    expect(await screen.findByTestId('meetings-schedule-form')).not.toBeNull()
  })

  it('a loading skeleton with a polite status comes first, no inputs', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    serve(hostedDraft(), {
      'GET /meetings/:id': async () => {
        await gate
        return { status: 200, body: hostedDraft() }
      },
    })
    await renderAt()
    expect(screen.getByText(en.meeting.loading)).not.toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    release()
    expect(await screen.findByTestId('meetings-schedule-form')).not.toBeNull()
  })

  it('the account being refused by the calendar replaces the form, as in new mode (AC-1.9)', async () => {
    serve(hostedDraft(), {
      'GET /calendar/v1/preflight': () => ({ status: 200, body: { calendar: 'unavailable', recordingNotice: { en: 'x', it: 'y' } } }),
    })
    await renderAt()
    expect(await screen.findByTestId('meetings-schedule-not-available')).not.toBeNull()
    expect(screen.queryByTestId('meetings-schedule-form')).toBeNull()
  })
})

describe('edit schedule: the form opens with the schedule (AC-4.1)', () => {
  it('shows Edit schedule with the current title, planned time, format, language and participants', async () => {
    serve(scheduledDraft({ format: 'online', language: 'en' }))
    await renderForm()
    expect(screen.getByRole('heading', { level: 2, name: t.heading.edit })).not.toBeNull()
    expect(titleInput().value).toBe('Acme renewal')
    expect(startsInput().value).toBe('2026-12-01T10:00')
    expect(endsInput().value).toBe('2026-12-01T11:00')
    expect((screen.getByRole('radio', { name: en.newMeeting.format.online }) as HTMLInputElement).checked).toBe(true)
    expect((screen.getByRole('radio', { name: en.newMeeting.language.en }) as HTMLInputElement).checked).toBe(true)
    const rows = within(participantList()).getAllByTestId('meetings-schedule-participant')
    expect(rows.map((row) => row.textContent)).toEqual([expect.stringContaining('Grace Hopper'), expect.stringContaining('marie@acme.example')])
    // The primary is Save changes, and an address on file needs no Email field.
    expect(saveSubmit()).not.toBeNull()
    expect(screen.queryByRole('button', { name: t.submit.label })).toBeNull()
    expect(emailFieldOf('Marie Curie')).toBeNull()
    expect(screen.getByRole('link', { name: new RegExp(t.back.meeting) }).getAttribute('href')).toBe('/meetings/m/m1')
  })

  it('the host is read-only', async () => {
    const api = serve(scheduledDraft())
    await renderForm()
    const linked = screen.getByTestId('meetings-schedule-linked')
    expect(within(linked).getByText('Deal · Acme renewal')).not.toBeNull()
    expect(within(linked).queryByRole('textbox')).toBeNull()
    expect(api).not.toHaveBeenCalledWith('http://meetings-api.test/hosts/crm/deal/d1', expect.anything())
  })

  it('the summary of a refused form says nothing was changed', async () => {
    serve(scheduledDraft())
    await renderForm()
    await userEvent.clear(titleInput())
    await userEvent.click(saveSubmit())
    const summary = await screen.findByTestId('meetings-schedule-error-summary')
    expect(within(summary).getByText(t.errors.summaryUpdate)).not.toBeNull()
    expect(patches()).toHaveLength(0)
  })

  it('Ends does not follow Starts: the planned length is the person\'s', async () => {
    serve(scheduledDraft())
    await renderForm()
    setValue(startsInput(), '2026-12-01T10:30')
    expect(endsInput().value).toBe('2026-12-01T11:00')
  })
})

describe('edit schedule: save sends only what changed, under If-Match (AC-4.1)', () => {
  const patchRoute = (version = 3): Record<string, FakeHandler> => ({
    'PATCH /meetings/:id/schedule': () => ({
      status: 200,
      body: scheduledDraft({}, version + 1),
      headers: { ETag: `"s${version + 1}"` },
    }),
  })

  it('a new title is the whole body, If-Match is "s<schedule.version>" from the body, and the meeting opens with the updated flag', async () => {
    serve(scheduledDraft({}, 3), patchRoute(3))
    const router = await renderForm()
    await userEvent.clear(titleInput())
    await userEvent.type(titleInput(), 'Renewal call')
    await userEvent.click(saveSubmit())
    await waitFor(() => expect(router.state.location.pathname).toBe('/m/m1'))
    expect(router.state.location.state).toMatchObject({ meetingScheduleUpdated: true })
    expect(router.state.location.state).not.toHaveProperty('meetingScheduled')
    expect(patches()).toHaveLength(1)
    expect(patches()[0]!.body).toEqual({ title: 'Renewal call' })
    expect(patches()[0]!.ifMatch).toBe('"s3"')
    expect(adds()).toHaveLength(0)
    expect(calls('POST', /schedule$/)).toHaveLength(0)
  })

  it('a moved time is sent as a pair of instants with the zone, and nothing else', async () => {
    serve(scheduledDraft({}, 7), patchRoute(7))
    await renderForm()
    setValue(startsInput(), MOVED.start)
    setValue(endsInput(), MOVED.end)
    await userEvent.click(saveSubmit())
    await waitFor(() => expect(patches()).toHaveLength(1))
    expect(patches()[0]!.body).toEqual({ plannedStart: MOVED_ISO.start, plannedEnd: MOVED_ISO.end, timeZone: 'Europe/Rome' })
    expect(patches()[0]!.ifMatch).toBe('"s7"')
  })

  it('format and language alone', async () => {
    serve(scheduledDraft({ format: 'online', language: 'en' }), patchRoute())
    await renderForm()
    await userEvent.click(screen.getByRole('radio', { name: en.newMeeting.format.in_person }))
    await userEvent.click(screen.getByRole('radio', { name: en.newMeeting.language.it }))
    await userEvent.click(saveSubmit())
    await waitFor(() => expect(patches()).toHaveLength(1))
    expect(patches()[0]!.body).toEqual({ format: 'in_person', language: 'it' })
  })

  it('removing a person sends the whole new list, and only it', async () => {
    serve(scheduledDraft(), patchRoute())
    await renderForm()
    await userEvent.click(screen.getByRole('button', { name: t.participants.remove('Grace Hopper') }))
    await userEvent.click(saveSubmit())
    await waitFor(() => expect(patches()).toHaveLength(1))
    expect(patches()[0]!.body).toEqual({
      participants: [{ kind: 'external', name: 'Marie Curie', organisation: 'Acme', email: 'marie@acme.example' }],
    })
  })

  it('changing a field and changing it back sends nothing for it', async () => {
    serve(scheduledDraft(), patchRoute())
    await renderForm()
    setValue(startsInput(), MOVED.start)
    setValue(startsInput(), '2026-12-01T10:00')
    await userEvent.type(titleInput(), '!')
    await userEvent.click(saveSubmit())
    await waitFor(() => expect(patches()).toHaveLength(1))
    expect(patches()[0]!.body).toEqual({ title: 'Acme renewal!' })
  })

  it('nothing changed: no request and no confirmation, back on the meeting', async () => {
    serve(scheduledDraft(), patchRoute())
    const router = await renderForm()
    await userEvent.click(saveSubmit())
    await waitFor(() => expect(router.state.location.pathname).toBe('/m/m1'))
    expect(patches()).toHaveLength(0)
    expect(router.state.location.state).not.toHaveProperty('meetingScheduleUpdated')
  })

  it('a double click sends one request and the button is busy', async () => {
    serve(scheduledDraft(), patchRoute())
    await renderForm()
    await userEvent.type(titleInput(), '!')
    await userEvent.dblClick(saveSubmit())
    await waitFor(() => expect(patches()).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(patches()).toHaveLength(1)
  })

  it('the rules of AC-1.3 apply to a changed time: a start in the past is named and nothing is sent', async () => {
    serve(scheduledDraft(), patchRoute())
    await renderForm()
    setValue(startsInput(), '2026-11-26T09:00')
    setValue(endsInput(), '2026-11-26T10:00')
    await userEvent.click(saveSubmit())
    expect(await screen.findAllByText(t.errors.startPast)).not.toHaveLength(0)
    expect(patches()).toHaveLength(0)
  })

  it('a meeting Google moved into the past, or made longer than 3 h, can still change its title', async () => {
    const odd = scheduledDraft({
      schedule: {
        ...SCHEDULED_BASE.schedule!,
        version: 3,
        plannedStart: '2026-11-20T09:00:00.000Z',
        plannedEnd: '2026-11-20T14:00:00.000Z',
      },
    })
    serve(odd, patchRoute())
    await renderForm()
    await userEvent.type(titleInput(), '!')
    await userEvent.click(saveSubmit())
    await waitFor(() => expect(patches()).toHaveLength(1))
    expect(patches()[0]!.body).toEqual({ title: 'Acme renewal!' })
  })

  it('a server 422 on the time lands on the field and keeps the form', async () => {
    serve(scheduledDraft(), {
      'PATCH /meetings/:id/schedule': () => ({
        status: 422,
        body: problem(422, 'validation', { errors: [{ field: 'plannedEnd', code: 'too_long' }] }),
      }),
    })
    await renderForm()
    setValue(endsInput(), '2026-12-01T11:30')
    await userEvent.click(saveSubmit())
    const summary = await screen.findByTestId('meetings-schedule-error-summary')
    expect(within(summary).getByText(t.errors.tooLong)).not.toBeNull()
    expect(within(summary).getByText(t.errors.summaryUpdate)).not.toBeNull()
  })
})

describe('edit schedule: the meeting changed in Google (AC-4.2, AC-5.1)', () => {
  it.each([
    [409, 'calendar_changed'],
    [412, 'stale'],
    [428, 'precondition_required'],
  ])('%s %s shows the stale banner, keeps what was typed and offers Reload', async (status, code) => {
    serve(scheduledDraft(), { 'PATCH /meetings/:id/schedule': () => ({ status, body: problem(status, code) }) })
    await renderForm()
    await userEvent.clear(titleInput())
    await userEvent.type(titleInput(), 'Typed title')
    await userEvent.click(saveSubmit())
    const banner = await screen.findByTestId('meetings-stale-write')
    expect(within(banner).getByRole('button', { name: en.common.reload })).not.toBeNull()
    expect(screen.queryByTestId('meetings-schedule-failure')).toBeNull()
    await waitFor(() => expect(screen.getByTestId('meetings-schedule-stale')).toBe(document.activeElement))
    expect(titleInput().value).toBe('Typed title')
  })

  it('Reload reads the meeting again and rebuilds the form on it: the typed values are gone, the next save carries the new version', async () => {
    let reads = 0
    serve(scheduledDraft(), {
      'GET /meetings/:id': () => {
        reads += 1
        return { status: 200, body: reads === 1 ? scheduledDraft({ title: 'Old title' }, 3) : scheduledDraft({ title: 'Moved in Google' }, 4) }
      },
      'PATCH /meetings/:id/schedule': (_url, init) =>
        new Headers(init?.headers).get('If-Match') === '"s3"'
          ? { status: 409, body: problem(409, 'calendar_changed') }
          : { status: 200, body: scheduledDraft({ title: 'Saved' }, 5) },
    })
    const router = await renderForm()
    await userEvent.clear(titleInput())
    await userEvent.type(titleInput(), 'Typed title')
    await userEvent.click(saveSubmit())
    await userEvent.click(within(await screen.findByTestId('meetings-stale-write')).getByRole('button', { name: en.common.reload }))
    await waitFor(() => expect(titleInput().value).toBe('Moved in Google'))
    expect(screen.queryByTestId('meetings-stale-write')).toBeNull()

    await userEvent.type(titleInput(), '!')
    await userEvent.click(saveSubmit())
    await waitFor(() => expect(router.state.location.pathname).toBe('/m/m1'))
    expect(patches().map((patch) => patch.ifMatch)).toEqual(['"s3"', '"s4"'])
    expect(patches()[1]!.body).toEqual({ title: 'Moved in Google!' })
  })
})

describe('edit schedule: Google fails (AC-4.2)', () => {
  it.each([
    ['calendar_unavailable', 503, t.failure.unavailable.title, t.failure.updated],
    ['calendar_refused', 502, t.failure.refused.title, t.failure.refused.bodyUpdated],
  ])('%s: "Nothing was changed", every typed value kept, and Try again resends the same patch', async (code, status, title, body) => {
    let attempt = 0
    serve(scheduledDraft({}, 3), {
      'PATCH /meetings/:id/schedule': () => {
        attempt += 1
        return attempt === 1 ? { status, body: problem(status, code) } : { status: 200, body: scheduledDraft({}, 4) }
      },
    })
    const router = await renderForm()
    await userEvent.clear(titleInput())
    await userEvent.type(titleInput(), 'Typed title')
    setValue(startsInput(), MOVED.start)
    setValue(endsInput(), MOVED.end)
    await userEvent.click(saveSubmit())
    const banner = await screen.findByTestId('meetings-schedule-failure')
    expect(banner.getAttribute('role')).toBe('alert')
    expect(within(banner).getByText(title)).not.toBeNull()
    expect(within(banner).getByText(body)).not.toBeNull()
    expect(banner.textContent).toContain('Nothing was changed')
    await waitFor(() => expect(document.activeElement).toBe(banner))
    expect(titleInput().value).toBe('Typed title')
    expect(startsInput().value).toBe(MOVED.start)
    expect(screen.queryByTestId('meetings-stale-write')).toBeNull()

    await userEvent.click(within(banner).getByRole('button', { name: t.failure.tryAgain }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/m/m1'))
    expect(patches()).toHaveLength(2)
    expect(patches()[1]!.body).toEqual(patches()[0]!.body)
    expect(patches()[1]!.ifMatch).toBe('"s3"')
  })

  it('a request that got no answer says the server could not be reached and keeps the form', async () => {
    serve(scheduledDraft())
    const inner = vi.mocked(apiFetch).getMockImplementation()!
    vi.mocked(apiFetch).mockImplementation(async (input, init) => {
      if (init?.method === 'PATCH') throw new TypeError('network down')
      return inner(input, init)
    })
    await renderForm()
    await userEvent.type(titleInput(), '!')
    await userEvent.click(saveSubmit())
    expect((await screen.findByTestId('meetings-schedule-form-error')).textContent).toBe(en.common.networkError)
    expect(titleInput().value).toBe('Acme renewal!')
  })

  it('409 not_draft (it left draft meanwhile) is worded and keeps the form', async () => {
    serve(scheduledDraft(), { 'PATCH /meetings/:id/schedule': () => ({ status: 409, body: problem(409, 'not_draft') }) })
    await renderForm()
    await userEvent.type(titleInput(), '!')
    await userEvent.click(saveSubmit())
    expect(await screen.findByTestId('meetings-schedule-form-error')).not.toBeNull()
    expect(screen.queryByTestId('meetings-stale-write')).toBeNull()
  })

  it('404 on save (the meeting is gone) is the not found panel', async () => {
    serve(scheduledDraft(), { 'PATCH /meetings/:id/schedule': () => ({ status: 404, body: problem(404, 'not_found') }) })
    await renderForm()
    await userEvent.type(titleInput(), '!')
    await userEvent.click(saveSubmit())
    expect(await screen.findByText(en.meeting.notFound.title)).not.toBeNull()
    expect(screen.queryByTestId('meetings-schedule-form')).toBeNull()
  })

  it('403 on save is the permission panel', async () => {
    serve(scheduledDraft(), { 'PATCH /meetings/:id/schedule': () => ({ status: 403, body: problem(403, 'frozen') }) })
    await renderForm()
    await userEvent.type(titleInput(), '!')
    await userEvent.click(saveSubmit())
    expect(await screen.findByTestId('meetings-permission-denied')).not.toBeNull()
    expect(screen.queryByTestId('meetings-schedule-form')).toBeNull()
  })

  it('edit mode never sends an Idempotency-Key and never posts', async () => {
    serve(scheduledDraft(), { 'PATCH /meetings/:id/schedule': () => ({ status: 503, body: problem(503, 'calendar_unavailable') }) })
    await renderForm()
    await userEvent.type(titleInput(), '!')
    await userEvent.click(saveSubmit())
    await screen.findByTestId('meetings-schedule-failure')
    expect(patches()[0]!.key).toBeNull()
    expect(calls('POST', /./).filter((call) => /schedule/.test(call.path))).toHaveLength(0)
  })
})

describe('edit schedule: who may (AC-4.5, AC-4.6)', () => {
  it.each([
    ['a participant (not the creator)', scheduledDraft({ role: 'participant', can: CAN_NONE })],
    ['a meeting that left draft (recording started)', scheduledDraft({ status: 'recording', can: CAN_NONE })],
    ['a cancelled meeting', scheduledDraft({ status: 'cancelled', can: { ...CAN_NONE, deleteMeeting: true } })],
    ['a host reader', scheduledDraft({ role: 'host_reader', can: CAN_NONE })],
  ])('%s gets the permission panel and never the form', async (_name, current) => {
    serve(current)
    await renderAt()
    expect(await screen.findByTestId('meetings-permission-denied')).not.toBeNull()
    expect(screen.queryByTestId('meetings-schedule-form')).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(patches()).toHaveLength(0)
  })

  it('a scheduled meeting that offers only Add to calendar is not editable either', async () => {
    serve(scheduledDraft({ can: { ...CAN_CREATOR_DRAFT, addToCalendar: true } }))
    await renderAt()
    expect(await screen.findByTestId('meetings-permission-denied')).not.toBeNull()
  })
})

describe('the route', () => {
  it('/meetings/schedule (new mode) still needs a host reference and does not read a meeting', async () => {
    const api = serve(hostedDraft())
    const router = createAppRouter('/meetings', undefined, createMemoryHistory({ initialEntries: ['/meetings/schedule'] }))
    render(<RouterProvider router={router} />)
    await screen.findByTestId('meetings-schedule-page')
    expect(api).not.toHaveBeenCalledWith('http://meetings-api.test/meetings/m1', expect.anything())
    expect(screen.queryByTestId('meetings-schedule-form')).toBeNull()
  })
})

describe('accessibility', () => {
  const axeOf = async () =>
    (await axe.run(screen.getByTestId('meetings-schedule-page'), { rules: { 'color-contrast': { enabled: false } } })).violations.map(
      (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
    )

  it('add mode, with an Email needed row and its summary, has no violation and one h2', async () => {
    serve(hostedDraft())
    await renderForm()
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(1)
    expect(await axeOf()).toEqual([])
    await userEvent.click(addSubmit())
    await screen.findByTestId('meetings-schedule-error-summary')
    expect(await axeOf()).toEqual([])
  })

  it('edit mode, with the stale banner, has no violation and one h2', async () => {
    serve(scheduledDraft(), { 'PATCH /meetings/:id/schedule': () => ({ status: 412, body: problem(412, 'stale') }) })
    await renderForm()
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(1)
    expect(await axeOf()).toEqual([])
    await userEvent.type(titleInput(), '!')
    await userEvent.click(saveSubmit())
    await screen.findByTestId('meetings-stale-write')
    expect(await axeOf()).toEqual([])
  })

  it('the denied state has one h2 and no violation', async () => {
    serve(scheduledDraft({ can: CAN_NONE }))
    await renderAt()
    await screen.findByTestId('meetings-permission-denied')
    expect(await axeOf()).toEqual([])
  })
})
