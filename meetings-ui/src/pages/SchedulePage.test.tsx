/**
 * @vitest-environment jsdom
 *
 * The Schedule meeting page, new mode (specs/20261126-meeting-scheduling T42; AC-1.1, 1.2, 1.3, 1.5, 1.6, 1.7, 1.8, 1.9, 3.2;
 * design.md S1, F1, F2): rendered inside the real `./App` router on a memory history, against `fakeApi` and the scheduling
 * routes of `scheduleRoutes()` (the server's contract rules: a required `Idempotency-Key`, the same key answers the same meeting).
 * "Now" is fixed (Thu 26.11.2026 10:20, local) so the defaults and the "future" rule are exact; only `Date` is faked.
 */
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const session = vi.hoisted(() => ({ apps: ['meetings'] as string[] }))

vi.mock('shell/session', () => ({
  apiFetch: vi.fn(),
  getMeetingsApiBaseUrl: vi.fn(() => 'http://meetings-api.test'),
  getAuthBaseUrl: vi.fn(() => 'http://auth.test'),
  navigateSuite: vi.fn(),
  registerNavigationBlocker: vi.fn(() => () => undefined),
  usePermissions: vi.fn(() => ({ epoch: 0, apps: session.apps, roles: [], departments: [], permissions: [] })),
}))

import { apiFetch, navigateSuite } from 'shell/session'
import { createAppRouter } from '../router'
import { en } from '../strings'
import { crmDealHost, fakeApi, hostView, preflight, problem, scheduleRoutes } from '../test-support/fakeApi'
import type { FakeHandler } from '../test-support/fakeApi'

const NOW = new Date(2026, 10, 26, 10, 20)
const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone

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
  vi.mocked(navigateSuite).mockReset()
})

const serve = (routes: Record<string, FakeHandler> = {}) => {
  const api = fakeApi({
    'GET /hosts': () => ({ status: 200, body: { items: [crmDealHost] } }),
    'GET /hosts/:app/:type/:id': () => ({ status: 200, body: { host: hostView() } }),
    ...scheduleRoutes(),
    ...routes,
  })
  vi.mocked(apiFetch).mockImplementation(api as unknown as typeof apiFetch)
  return api
}

const DEAL = '/meetings/schedule?hostApp=crm&hostType=deal&hostId=d1'
const TASK = `${DEAL}&title=Call%20the%20client&originApp=crm&originTask=t9`

const renderAt = async (url = DEAL) => {
  const router = createAppRouter('/meetings', undefined, createMemoryHistory({ initialEntries: [url] }))
  render(<RouterProvider router={router} />)
  await screen.findByTestId('meetings-schedule-page')
  return router
}

/** The form, once the preflight answered. */
const renderForm = async (url = DEAL) => {
  const router = await renderAt(url)
  await screen.findByTestId('meetings-schedule-form')
  return router
}

const posts = () =>
  vi
    .mocked(apiFetch)
    .mock.calls.filter(([, init]) => init?.method === 'POST')
    .map(([input, init]) => ({
      path: new URL(String(input)).pathname,
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      key: new Headers(init?.headers).get('Idempotency-Key'),
    }))

const titleInput = () => screen.getByLabelText(new RegExp(`^${en.newMeeting.fields.title}`)) as HTMLInputElement
const startsInput = () => screen.getByLabelText(new RegExp(`^${en.schedule.when.starts}`)) as HTMLInputElement
const endsInput = () => screen.getByLabelText(new RegExp(`^${en.schedule.when.ends}`)) as HTMLInputElement
const submit = () => screen.getByRole('button', { name: en.schedule.submit.label })
const setValue = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } })
const isoOf = (local: string) => new Date(local).toISOString()

describe('opening it from a host (AC-1.1, AC-1.8)', () => {
  it('looks the host up as the caller, prefills the title and shows "Deal · <title>"', async () => {
    const api = serve()
    await renderForm()
    expect(api).toHaveBeenCalledWith('http://meetings-api.test/hosts/crm/deal/d1', expect.anything())
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    expect(screen.getByRole('heading', { level: 2, name: en.schedule.heading.new })).not.toBeNull()
    const linked = screen.getByTestId('meetings-schedule-linked')
    expect(within(linked).getByText(en.schedule.details.linkedTo)).not.toBeNull()
    expect(within(linked).getByText('Deal · Acme renewal')).not.toBeNull()
    expect(within(linked).queryByText(en.schedule.details.fromTask)).toBeNull()
  })

  it('the host line is a skeleton while the host loads, and the form is already usable', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    serve({
      'GET /hosts/:app/:type/:id': async () => {
        await gate
        return { status: 200, body: { host: hostView() } }
      },
    })
    await renderForm()
    expect(screen.getByText(en.schedule.details.loadingHost)).not.toBeNull()
    expect(screen.queryByText('Deal · Acme renewal')).toBeNull()
    release()
    expect(await screen.findByText('Deal · Acme renewal')).not.toBeNull()
  })

  it('Back names the host and is a real link to it', async () => {
    serve()
    await renderForm()
    const back = await screen.findByRole('link', { name: new RegExp(en.schedule.back.host('Deal', 'Acme renewal')) })
    expect(back.getAttribute('href')).toBe('/crm/deals/d1')
    await userEvent.click(back)
    expect(navigateSuite).toHaveBeenCalledWith('/crm/deals/d1')
  })

  it('starts at the next full hour and lasts one hour; the hint names the time zone', async () => {
    serve()
    await renderForm()
    expect(startsInput().value).toBe('2026-11-26T11:00')
    expect(endsInput().value).toBe('2026-11-26T12:00')
    expect(screen.getByText(en.schedule.when.timeZone(ZONE))).not.toBeNull()
    expect(screen.getByTestId('meetings-schedule-duration').textContent).toBe(en.schedule.when.duration('1 h'))
  })

  it('Format shows the Online video-call hint (only while Online is selected) and Language the schedule hint (AC-1.7)', async () => {
    serve()
    await renderForm()
    const format = screen.getByRole('radiogroup', { name: new RegExp(en.newMeeting.fields.format) })
    const language = screen.getByRole('radiogroup', { name: new RegExp(en.newMeeting.fields.language) })
    expect(within(format.parentElement as HTMLElement).getByText(en.schedule.details.formatOnlineHint)).not.toBeNull()
    expect(within(language.parentElement as HTMLElement).getByText(en.schedule.details.languageHint)).not.toBeNull()
    expect(screen.queryByText(en.newMeeting.fields.languageHint)).toBeNull()
    await userEvent.click(screen.getByRole('radio', { name: en.newMeeting.format.in_person }))
    expect(screen.queryByText(en.schedule.details.formatOnlineHint)).toBeNull()
  })

  it('Online is the default and the Invitation card says a video-call link is added; In person says none (AC-1.7)', async () => {
    serve()
    await renderForm()
    const card = screen.getByTestId('meetings-schedule-invitation')
    expect(within(card).getByText(en.schedule.invitation.videoCall)).not.toBeNull()
    await userEvent.click(screen.getByRole('radio', { name: en.newMeeting.format.in_person }))
    expect(within(card).getByText(en.schedule.invitation.noVideoCall)).not.toBeNull()
    expect(within(card).queryByText(en.schedule.invitation.videoCall)).toBeNull()
  })

  it("the notice is the preflight's text in the chosen language, as a quotation in that language (AC-3.2)", async () => {
    serve()
    await renderForm()
    const notice = screen.getByTestId('meetings-schedule-notice')
    expect(notice.tagName).toBe('BLOCKQUOTE')
    expect(notice.textContent).toBe(preflight().recordingNotice.en)
    expect(notice.getAttribute('lang')).toBe('en')

    await userEvent.click(screen.getByRole('radio', { name: en.newMeeting.language.it }))
    expect(screen.getByTestId('meetings-schedule-notice').textContent).toBe(preflight().recordingNotice.it)
    expect(screen.getByTestId('meetings-schedule-notice').getAttribute('lang')).toBe('it')
    // not one word of the notice lives in meetings-ui: the server's text only
    expect(JSON.stringify(en)).not.toContain(preflight().recordingNotice.en)
  })

  it('says nobody else is invited yet (the participants are T43), and shows no participants it cannot edit', async () => {
    serve()
    await renderForm()
    expect(within(screen.getByTestId('meetings-schedule-invitation')).getByText(en.schedule.invitation.invitees(0))).not.toBeNull()
  })
})

describe('opening it from a task (AC-1.2)', () => {
  it('shows "From task", prefills the title with the subject and sends originTaskId', async () => {
    serve()
    const router = await renderForm(TASK)
    expect(titleInput().value).toBe('Call the client')
    const linked = screen.getByTestId('meetings-schedule-linked')
    expect(within(linked).getByText(en.schedule.details.fromTask)).not.toBeNull()
    expect(within(linked).getByText('Call the client')).not.toBeNull()

    await userEvent.click(submit())
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/m\/m-scheduled-/))
    expect(posts()[0]?.body).toMatchObject({
      originTaskId: 't9',
      title: 'Call the client',
      host: { app: 'crm', entityType: 'deal', entityId: 'd1' },
    })
  })

  it('without a task there is no originTaskId and no "From task"', async () => {
    serve()
    await renderForm(`${DEAL}&title=Kick-off`)
    expect(titleInput().value).toBe('Kick-off')
    expect(screen.queryByText(en.schedule.details.fromTask)).toBeNull()
    await userEvent.click(submit())
    await waitFor(() => expect(posts()).toHaveLength(1))
    expect(posts()[0]?.body).not.toHaveProperty('originTaskId')
  })
})

describe('submitting (AC-1.4, AC-1.6)', () => {
  it('sends the planned time as instants, the zone, the host, no participants, under an Idempotency-Key, and opens the meeting', async () => {
    serve()
    const router = await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await userEvent.clear(titleInput())
    await userEvent.type(titleInput(), '  Renewal call ')
    await userEvent.click(screen.getByRole('radio', { name: en.newMeeting.format.in_person }))
    await userEvent.click(screen.getByRole('radio', { name: en.newMeeting.language.it }))
    setValue(startsInput(), '2026-11-27T15:00')
    setValue(endsInput(), '2026-11-27T16:30')
    await userEvent.click(submit())

    await waitFor(() => expect(router.state.location.pathname).toBe('/m/m-scheduled-1'))
    expect(router.state.location.state).toMatchObject({ meetingScheduled: true })
    const sent = posts()
    expect(sent).toHaveLength(1)
    expect(sent[0]?.path).toBe('/meetings/schedule')
    expect(sent[0]?.key).toMatch(/^[0-9a-f-]{36}$/)
    expect(sent[0]?.body).toEqual({
      host: { app: 'crm', entityType: 'deal', entityId: 'd1' },
      title: 'Renewal call',
      format: 'in_person',
      language: 'it',
      plannedStart: isoOf('2026-11-27T15:00'),
      plannedEnd: isoOf('2026-11-27T16:30'),
      timeZone: ZONE,
      participants: [],
    })
    // an instant with an offset (Z), never a local-naive time the server would refuse
    expect(String(sent[0]?.body['plannedStart'])).toMatch(/Z$/)
    expect(String(sent[0]?.body['plannedEnd'])).toMatch(/Z$/)
  })

  it('a double click sends one request and the button is busy meanwhile (AC-1.6)', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    const routes = scheduleRoutes()
    serve({
      'POST /meetings/schedule': async (url, init, params) => {
        await gate
        return routes['POST /meetings/schedule']!(url, init, params)
      },
    })
    const router = await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    const button = submit()
    fireEvent.click(button)
    fireEvent.click(button)
    fireEvent.click(button)

    const busy = await screen.findByRole('button', { name: en.schedule.submit.busy })
    expect(busy.getAttribute('aria-busy')).toBe('true')
    expect(screen.getByTestId('meetings-schedule-cancel').hasAttribute('disabled')).toBe(true)
    expect(posts()).toHaveLength(1)
    release()
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/m\/m-scheduled-/))
    expect(posts()).toHaveLength(1)
  })

  it('Enter in the title submits like the button', async () => {
    serve()
    const router = await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await userEvent.type(titleInput(), '{Enter}')
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/m\/m-scheduled-/))
  })
})

describe('client validation names every invalid field and sends nothing (AC-1.3)', () => {
  it('a start in the past', async () => {
    serve()
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    setValue(startsInput(), '2026-11-26T09:00')
    setValue(endsInput(), '2026-11-26T10:00')
    await userEvent.click(submit())

    const summary = await screen.findByTestId('meetings-schedule-error-summary')
    expect(summary.getAttribute('role')).toBe('alert')
    expect(within(summary).getByText(en.schedule.errors.summaryCreate)).not.toBeNull()
    expect(within(summary).getByRole('button', { name: en.schedule.errors.startPast })).not.toBeNull()
    expect(screen.getAllByText(en.schedule.errors.startPast)).toHaveLength(2)
    expect(startsInput().getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(startsInput())
    expect(posts()).toHaveLength(0)
  })

  it('a start of exactly now is not in the future', async () => {
    serve()
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    setValue(startsInput(), '2026-11-26T10:20')
    setValue(endsInput(), '2026-11-26T11:00')
    await userEvent.click(submit())
    expect(await screen.findAllByText(en.schedule.errors.startPast)).toHaveLength(2)
    expect(posts()).toHaveLength(0)
  })

  it('an end before the start', async () => {
    serve()
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    setValue(endsInput(), '2026-11-26T10:30')
    await userEvent.click(submit())
    expect(await screen.findAllByText(en.schedule.errors.endBeforeStart)).toHaveLength(2)
    expect(endsInput().getAttribute('aria-invalid')).toBe('true')
    expect(posts()).toHaveLength(0)
  })

  it('an end equal to the start', async () => {
    serve()
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    setValue(endsInput(), '2026-11-26T11:00')
    await userEvent.click(submit())
    expect(await screen.findAllByText(en.schedule.errors.endBeforeStart)).toHaveLength(2)
    expect(posts()).toHaveLength(0)
  })

  it('3 h 15 is named as the error on Ends, live and on submit; exactly 3 h is sent', async () => {
    serve()
    const router = await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    setValue(endsInput(), '2026-11-26T14:15')
    expect(screen.getByText(en.schedule.errors.tooLong)).not.toBeNull()
    await userEvent.click(submit())
    expect(await screen.findAllByText(en.schedule.errors.tooLong)).toHaveLength(2)
    expect(posts()).toHaveLength(0)

    setValue(endsInput(), '2026-11-26T14:00')
    // fixing the field clears its error and its line of the summary
    expect(screen.queryByText(en.schedule.errors.tooLong)).toBeNull()
    expect(screen.queryByTestId('meetings-schedule-error-summary')).toBeNull()
    await userEvent.click(submit())
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/m\/m-scheduled-/))
    expect(posts()[0]?.body['plannedEnd']).toBe(isoOf('2026-11-26T14:00'))
  })

  it('empty times are named, a blank title is named, all together, in the order of the page', async () => {
    serve()
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await userEvent.clear(titleInput())
    setValue(startsInput(), '')
    setValue(endsInput(), '')
    await userEvent.click(submit())

    const summary = await screen.findByTestId('meetings-schedule-error-summary')
    const items = within(summary)
      .getAllByRole('button')
      .map((button) => button.textContent)
    expect(items).toEqual([en.newMeeting.errors.titleRequired, en.schedule.errors.startRequired, en.schedule.errors.endRequired])
    expect(document.activeElement).toBe(titleInput())
    expect(posts()).toHaveLength(0)
  })

  it('a title over 200 characters is named', async () => {
    serve()
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    fireEvent.change(titleInput(), { target: { value: 'x'.repeat(201) } })
    await userEvent.click(submit())
    expect(await screen.findAllByText(en.newMeeting.errors.titleTooLong)).toHaveLength(2)
    expect(posts()).toHaveLength(0)
  })

  it('each summary line moves focus to its field', async () => {
    serve()
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await userEvent.clear(titleInput())
    setValue(endsInput(), '2026-11-26T10:30')
    await userEvent.click(submit())
    const summary = await screen.findByTestId('meetings-schedule-error-summary')
    await userEvent.click(within(summary).getByRole('button', { name: en.schedule.errors.endBeforeStart }))
    expect(document.activeElement).toBe(endsInput())
    await userEvent.click(within(summary).getByRole('button', { name: en.newMeeting.errors.titleRequired }))
    expect(document.activeElement).toBe(titleInput())
  })
})

describe('Google fails (AC-1.5)', () => {
  const failThenSucceed = (status: number, code: string) => {
    let attempt = 0
    const routes = scheduleRoutes()
    return serve({
      'POST /meetings/schedule': (url, init, params) => {
        attempt += 1
        return attempt === 1
          ? { status, body: problem(status, code) }
          : routes['POST /meetings/schedule']!(url, init, params)
      },
    })
  }

  it.each([
    ['calendar_unavailable', 503, en.schedule.failure.unavailable.title, en.schedule.failure.created],
    ['calendar_refused', 502, en.schedule.failure.refused.title, en.schedule.failure.refused.body],
  ])('%s: a focused danger banner, every typed value kept, nothing created', async (code, status, title, body) => {
    failThenSucceed(status, code)
    const router = await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await userEvent.clear(titleInput())
    await userEvent.type(titleInput(), 'Typed title')
    await userEvent.click(screen.getByRole('radio', { name: en.newMeeting.format.in_person }))
    await userEvent.click(screen.getByRole('radio', { name: en.newMeeting.language.it }))
    setValue(startsInput(), '2026-11-27T15:00')
    setValue(endsInput(), '2026-11-27T16:30')
    await userEvent.click(submit())

    const banner = await screen.findByTestId('meetings-schedule-failure')
    expect(banner.getAttribute('role')).toBe('alert')
    expect(within(banner).getByText(title)).not.toBeNull()
    expect(within(banner).getByText(body)).not.toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(banner))
    // the form is still there, with every value as typed
    expect(titleInput().value).toBe('Typed title')
    expect(startsInput().value).toBe('2026-11-27T15:00')
    expect(endsInput().value).toBe('2026-11-27T16:30')
    expect((screen.getByRole('radio', { name: en.newMeeting.format.in_person }) as HTMLInputElement).checked).toBe(true)
    expect((screen.getByRole('radio', { name: en.newMeeting.language.it }) as HTMLInputElement).checked).toBe(true)
    expect(router.state.location.pathname).toBe('/schedule')
    expect(screen.getByRole('button', { name: en.schedule.submit.label })).not.toBeNull()
  })

  it('Try again resends the same request under the same Idempotency-Key', async () => {
    failThenSucceed(503, 'calendar_unavailable')
    const router = await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await userEvent.click(submit())
    const banner = await screen.findByTestId('meetings-schedule-failure')
    await userEvent.click(within(banner).getByRole('button', { name: en.schedule.failure.tryAgain }))

    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/m\/m-scheduled-/))
    const sent = posts()
    expect(sent).toHaveLength(2)
    expect(sent[0]?.key).not.toBeNull()
    expect(sent[1]?.key).toBe(sent[0]?.key)
    expect(sent[1]?.body).toEqual(sent[0]?.body)
  })

  it('submitting again with the button after a failure also reuses the key', async () => {
    failThenSucceed(502, 'calendar_refused')
    const router = await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await userEvent.click(submit())
    await screen.findByTestId('meetings-schedule-failure')
    await userEvent.click(submit())
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/m\/m-scheduled-/))
    const sent = posts()
    expect(sent.map((request) => request.key)).toEqual([sent[0]?.key, sent[0]?.key])
  })

  it('the banner leaves while the retry runs, and a second failure takes focus again', async () => {
    serve({ 'POST /meetings/schedule': () => ({ status: 503, body: problem(503, 'calendar_unavailable') }) })
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await userEvent.click(submit())
    const first = await screen.findByTestId('meetings-schedule-failure')
    await userEvent.click(within(first).getByRole('button', { name: en.schedule.failure.tryAgain }))
    await waitFor(() => expect(posts()).toHaveLength(2))
    const second = await screen.findByTestId('meetings-schedule-failure')
    await waitFor(() => expect(document.activeElement).toBe(second))
  })

  it('changed values after a definite failure get a new key; an unchanged retry keeps it', async () => {
    serve({ 'POST /meetings/schedule': () => ({ status: 503, body: problem(503, 'calendar_unavailable') }) })
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await userEvent.click(submit())
    await screen.findByTestId('meetings-schedule-failure')
    await userEvent.click(submit())
    await waitFor(() => expect(posts()).toHaveLength(2))
    await userEvent.type(titleInput(), ' (moved)')
    await userEvent.click(submit())
    await waitFor(() => expect(posts()).toHaveLength(3))
    const [one, two, three] = posts()
    expect(two?.key).toBe(one?.key)
    expect(three?.key).not.toBe(one?.key)
    expect(three?.body['title']).toBe('Acme renewal (moved)')
  })

  it('a request that got no answer keeps its key even when the values changed (it may have been created)', async () => {
    let attempt = 0
    const routes = scheduleRoutes()
    vi.mocked(apiFetch).mockImplementation(
      fakeApi({
        'GET /hosts': () => ({ status: 200, body: { items: [crmDealHost] } }),
        'GET /hosts/:app/:type/:id': () => ({ status: 200, body: { host: hostView() } }),
        'GET /calendar/v1/preflight': routes['GET /calendar/v1/preflight']!,
        'POST /meetings/schedule': (url, init, params) => routes['POST /meetings/schedule']!(url, init, params),
      }) as unknown as typeof apiFetch,
    )
    const inner = vi.mocked(apiFetch).getMockImplementation()!
    vi.mocked(apiFetch).mockImplementation(async (input, init) => {
      if (init?.method === 'POST') {
        attempt += 1
        if (attempt === 1) throw new TypeError('network down')
      }
      return inner(input, init)
    })
    const router = await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await userEvent.click(submit())
    const alert = await screen.findByTestId('meetings-schedule-form-error')
    expect(alert.textContent).toBe(en.common.networkError)
    expect(titleInput().value).toBe('Acme renewal')

    await userEvent.type(titleInput(), ' v2')
    await userEvent.click(submit())
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/m\/m-scheduled-/))
    const sent = posts()
    expect(sent).toHaveLength(2)
    expect(sent[1]?.key).toBe(sent[0]?.key)
  })

  it('idempotency_key_reused says so, keeps every value and the next submit starts a fresh key', async () => {
    let attempt = 0
    const routes = scheduleRoutes()
    serve({
      'POST /meetings/schedule': (url, init, params) => {
        attempt += 1
        return attempt === 1
          ? { status: 422, body: problem(422, 'idempotency_key_reused') }
          : routes['POST /meetings/schedule']!(url, init, params)
      },
    })
    const router = await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await userEvent.click(submit())
    expect((await screen.findByTestId('meetings-schedule-form-error')).textContent).toBe(
      en.schedule.errors.codes.idempotency_key_reused,
    )
    expect(titleInput().value).toBe('Acme renewal')
    await userEvent.click(submit())
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/m\/m-scheduled-/))
    const sent = posts()
    expect(sent[1]?.key).not.toBe(sent[0]?.key)
  })

  it('409 schedule_in_progress keeps the key and says to wait', async () => {
    serve({ 'POST /meetings/schedule': () => ({ status: 409, body: problem(409, 'schedule_in_progress'), headers: { 'Retry-After': '2' } }) })
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await userEvent.click(submit())
    expect((await screen.findByTestId('meetings-schedule-form-error')).textContent).toBe(en.schedule.errors.codes.schedule_in_progress)
    await userEvent.type(titleInput(), '!')
    await userEvent.click(submit())
    await waitFor(() => expect(posts()).toHaveLength(2))
    expect(posts()[1]?.key).toBe(posts()[0]?.key)
  })
})

describe('the calendar is not available for the account (AC-1.9)', () => {
  it('at preflight it replaces the form: the explanation and Back, nothing to submit', async () => {
    serve({ 'GET /calendar/v1/preflight': () => ({ status: 200, body: preflight({ calendar: 'unavailable' }) }) })
    await renderAt()
    const panel = await screen.findByTestId('meetings-schedule-not-available')
    expect(within(panel).getByRole('heading', { name: en.schedule.notAvailable.title })).not.toBeNull()
    expect(within(panel).getByText(en.schedule.notAvailable.body)).not.toBeNull()
    expect(within(panel).getByRole('link', { name: /Back to Deal · Acme renewal|Back to meetings/ })).not.toBeNull()
    expect(screen.queryByTestId('meetings-schedule-form')).toBeNull()
    expect(screen.queryByRole('button', { name: en.schedule.submit.label })).toBeNull()
    expect(posts()).toHaveLength(0)
  })

  it('at submit it is the danger banner above the form, and the typed values stay', async () => {
    serve({ 'POST /meetings/schedule': () => ({ status: 422, body: problem(422, 'calendar_not_available') }) })
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await userEvent.type(titleInput(), ' typed')
    await userEvent.click(submit())

    const banner = await screen.findByTestId('meetings-schedule-failure')
    expect(banner.getAttribute('role')).toBe('alert')
    expect(within(banner).getByText(en.schedule.notAvailable.title)).not.toBeNull()
    expect(within(banner).getByText(en.schedule.notAvailable.body)).not.toBeNull()
    // there is nothing to try again: the same request would be refused the same way
    expect(within(banner).queryByRole('button', { name: en.schedule.failure.tryAgain })).toBeNull()
    expect(titleInput().value).toBe('Acme renewal typed')
    expect(screen.getByTestId('meetings-schedule-form')).not.toBeNull()
  })
})

describe('the preflight (design S1: L and F)', () => {
  it('the form is not interactive until it answers: a skeleton with a polite status, no inputs', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    serve({
      'GET /calendar/v1/preflight': async () => {
        await gate
        return { status: 200, body: preflight() }
      },
    })
    await renderAt()
    expect(screen.getByTestId('meetings-schedule-loading').getAttribute('aria-busy')).toBe('true')
    expect(screen.getByText(en.schedule.preflight.loading)).not.toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByTestId('meetings-schedule-form')).toBeNull()
    release()
    expect(await screen.findByTestId('meetings-schedule-form')).not.toBeNull()
  })

  it('a failed check (503) is a warning with Retry, and the form comes after a successful retry', async () => {
    let attempt = 0
    serve({
      'GET /calendar/v1/preflight': () => {
        attempt += 1
        return attempt === 1
          ? { status: 503, body: problem(503, 'calendar_unavailable') }
          : { status: 200, body: preflight() }
      },
    })
    await renderAt()
    const banner = await screen.findByTestId('meetings-schedule-preflight-failed')
    expect(within(banner).getByText(en.schedule.preflight.failed.title)).not.toBeNull()
    expect(screen.queryByRole('button', { name: en.schedule.submit.label })).toBeNull()
    await userEvent.click(within(banner).getByRole('button', { name: en.common.retry }))
    expect(await screen.findByTestId('meetings-schedule-form')).not.toBeNull()
  })

  it('403 is the permission-denied panel with no form', async () => {
    serve({ 'GET /calendar/v1/preflight': () => ({ status: 403, body: problem(403, 'meetings_access_required') }) })
    await renderAt()
    expect(await screen.findByTestId('meetings-permission-denied')).not.toBeNull()
    expect(screen.queryByTestId('meetings-schedule-form')).toBeNull()
  })
})

describe('host problems show a frame with Back only (AC-1.8; F1 exits)', () => {
  it.each(['host_entity_not_found', 'host_not_registered'])('%s: not found, no standalone way out', async (code) => {
    serve({ 'GET /hosts/:app/:type/:id': () => ({ status: 422, body: problem(422, code) }) })
    await renderAt()
    const panel = await screen.findByTestId('meetings-schedule-host-not-found')
    expect(within(panel).getByRole('heading', { name: en.newMeeting.host.notFound.title })).not.toBeNull()
    expect(within(panel).queryByRole('button')).toBeNull()
    expect(screen.queryByRole('button', { name: en.newMeeting.host.notFound.standalone })).toBeNull()
    expect(screen.getByRole('link', { name: new RegExp(en.schedule.back.meetings) })).not.toBeNull()
    expect(screen.queryByTestId('meetings-schedule-form')).toBeNull()
    expect(screen.queryByRole('button', { name: en.schedule.submit.label })).toBeNull()
  })

  it('a closed or missing record reads the same', async () => {
    serve({ 'GET /hosts/:app/:type/:id': () => ({ status: 200, body: { host: hostView({ state: 'closed', title: null, href: null }) } }) })
    await renderAt()
    expect(await screen.findByTestId('meetings-schedule-host-not-found')).not.toBeNull()
  })

  it('503 names the problem and offers Retry only; the form is not shown', async () => {
    let attempt = 0
    serve({
      'GET /hosts/:app/:type/:id': () => {
        attempt += 1
        return attempt === 1 ? { status: 503, body: problem(503, 'host_unavailable') } : { status: 200, body: { host: hostView() } }
      },
    })
    await renderAt()
    const banner = await screen.findByTestId('meetings-schedule-host-unavailable')
    expect(within(banner).getByText(en.newMeeting.host.unavailable.title('deal'))).not.toBeNull()
    expect(within(banner).queryByRole('button', { name: en.newMeeting.host.unavailable.standalone })).toBeNull()
    expect(screen.queryByTestId('meetings-schedule-form')).toBeNull()
    await userEvent.click(within(banner).getByRole('button', { name: en.common.retry }))
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
  })

  it('403 is the permission-denied panel', async () => {
    serve({ 'GET /hosts/:app/:type/:id': () => ({ status: 403, body: problem(403, 'meetings_access_required') }) })
    await renderAt()
    expect(await screen.findByTestId('meetings-permission-denied')).not.toBeNull()
    expect(screen.queryByTestId('meetings-schedule-form')).toBeNull()
  })

  it('no host in the link is no way to schedule: a meeting is never scheduled without one', async () => {
    const api = serve()
    await renderAt('/meetings/schedule')
    expect(await screen.findByTestId('meetings-schedule-host-not-found')).not.toBeNull()
    expect(screen.queryByTestId('meetings-schedule-form')).toBeNull()
    expect(api.mock.calls.some(([input]) => String(input).includes('/hosts/crm'))).toBe(false)
  })

  it('an incomplete host reference is no reference', async () => {
    serve()
    await renderAt('/meetings/schedule?hostApp=crm&hostType=deal')
    expect(await screen.findByTestId('meetings-schedule-host-not-found')).not.toBeNull()
  })

  it('the record vanishing between lookup and submit ends in the same frame; nothing was created', async () => {
    serve({ 'POST /meetings/schedule': () => ({ status: 422, body: problem(422, 'host_entity_not_found') }) })
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await userEvent.click(submit())
    expect(await screen.findByTestId('meetings-schedule-host-not-found')).not.toBeNull()
    expect(screen.queryByTestId('meetings-schedule-form')).toBeNull()
  })
})

describe('a 422 validation answer (T15: errors: [{ field, code }])', () => {
  const refuse = (errors: { field: string; code: string }[]) =>
    serve({ 'POST /meetings/schedule': () => ({ status: 422, body: problem(422, 'validation', { errors }) }) })

  const submitRefused = async () => {
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await userEvent.click(submit())
    return screen.findByTestId('meetings-schedule-error-summary')
  }

  it.each([
    ['title', 'required', en.newMeeting.errors.titleRequired],
    ['title', 'too_long', en.newMeeting.errors.titleTooLong],
    ['plannedStart', 'required', en.schedule.errors.startRequired],
    ['plannedStart', 'invalid', en.schedule.errors.startRequired],
    ['plannedStart', 'not_in_future', en.schedule.errors.startPast],
    ['plannedEnd', 'required', en.schedule.errors.endRequired],
    ['plannedEnd', 'invalid', en.schedule.errors.endRequired],
    ['plannedEnd', 'not_after_start', en.schedule.errors.endBeforeStart],
    ['plannedEnd', 'too_long', en.schedule.errors.tooLong],
  ])('%s / %s is placed on its field and in the summary', async (field, code, message) => {
    refuse([{ field, code }])
    const summary = await submitRefused()
    expect(within(summary).getByRole('button', { name: message })).not.toBeNull()
    // the same sentence under its own field
    expect(screen.getAllByText(message)).toHaveLength(2)
    const control = field === 'title' ? titleInput() : field === 'plannedStart' ? startsInput() : endsInput()
    expect(control.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(control)
  })

  it.each([
    ['participants[0].email', 'required', en.schedule.errors.email],
    ['participants[0].email', 'invalid', en.schedule.errors.email],
    ['participants[2].email', 'too_long', en.schedule.errors.email],
    ['participants[1].email', 'duplicate', en.schedule.errors.alreadyAdded],
    ['participants[1]', 'is_creator', en.schedule.errors.alreadyAdded],
    ['participants[3].name', 'required', en.schedule.errors.nameRequired],
    ['participants[3].name', 'too_long', en.schedule.errors.nameTooLong],
    ['participants[3].organisation', 'too_long', en.schedule.errors.organisationTooLong],
    ['participants', 'too_many', en.schedule.participants.limit],
  ])('%s / %s is in the summary with its message (the rows are T43)', async (field, code, message) => {
    refuse([{ field, code }])
    const summary = await submitRefused()
    expect(within(summary).getByRole('button', { name: message })).not.toBeNull()
  })

  it('names every invalid field at once, in the order of the page, one line per field', async () => {
    refuse([
      { field: 'participants[0].email', code: 'invalid' },
      { field: 'plannedEnd', code: 'not_after_start' },
      { field: 'title', code: 'too_long' },
      { field: 'plannedStart', code: 'not_in_future' },
      { field: 'title', code: 'required' },
    ])
    const summary = await submitRefused()
    expect(within(summary).getAllByRole('button').map((button) => button.textContent)).toEqual([
      en.newMeeting.errors.titleTooLong,
      en.schedule.errors.startPast,
      en.schedule.errors.endBeforeStart,
      en.schedule.errors.email,
    ])
    expect(titleInput().getAttribute('aria-invalid')).toBe('true')
    expect(startsInput().getAttribute('aria-invalid')).toBe('true')
    expect(endsInput().getAttribute('aria-invalid')).toBe('true')
    // every value is kept
    expect(titleInput().value).toBe('Acme renewal')
    expect(startsInput().value).toBe('2026-11-26T11:00')
  })

  it('a field or code this page has no sentence for is still listed, never silent', async () => {
    refuse([
      { field: 'timeZone', code: 'invalid' },
      { field: 'title', code: 'something_new' },
      { field: 'hostBananas', code: 'required' },
    ])
    const summary = await submitRefused()
    const items = within(summary).getAllByRole('button')
    expect(items.map((button) => button.textContent)).toEqual([
      en.common.fixErrors,
      en.common.fixErrors,
      en.common.fixErrors,
    ])
  })

  it('a 422 with no usable list shows the server message and keeps the form', async () => {
    serve({ 'POST /meetings/schedule': () => ({ status: 422, body: problem(422, 'validation', { errors: 'nope' }) }) })
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await userEvent.click(submit())
    expect(await screen.findByTestId('meetings-schedule-form-error')).not.toBeNull()
    expect(screen.queryByTestId('meetings-schedule-error-summary')).toBeNull()
  })

  it('editing a refused field clears its own line and leaves the others', async () => {
    refuse([
      { field: 'title', code: 'required' },
      { field: 'plannedEnd', code: 'not_after_start' },
    ])
    await submitRefused()
    await userEvent.type(titleInput(), '!')
    expect(screen.queryByText(en.newMeeting.errors.titleRequired)).toBeNull()
    expect(screen.getAllByText(en.schedule.errors.endBeforeStart)).toHaveLength(2)
  })
})

describe('other refusals', () => {
  it.each(['origin_task_not_found', 'origin_task_host_mismatch', 'origin_task_without_parent'] as const)(
    '%s says so in an alert, and every value stays',
    async (code) => {
      serve({ 'POST /meetings/schedule': () => ({ status: 422, body: problem(422, code) }) })
      await renderForm(TASK)
      await userEvent.click(submit())
      const alert = await screen.findByTestId('meetings-schedule-form-error')
      expect(alert.getAttribute('role')).toBe('alert')
      expect(alert.textContent).toBe(en.schedule.errors.codes[code])
      expect(titleInput().value).toBe('Call the client')
    },
  )

  it('403 on submit is the permission-denied panel', async () => {
    serve({ 'POST /meetings/schedule': () => ({ status: 403, body: problem(403, 'meetings_access_required') }) })
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await userEvent.click(submit())
    expect(await screen.findByTestId('meetings-permission-denied')).not.toBeNull()
    expect(screen.queryByTestId('meetings-schedule-form')).toBeNull()
  })

  it('503 activities_unavailable at submit shows its own sentence, not the server detail, and keeps the form', async () => {
    serve({
      'POST /meetings/schedule': () => ({
        status: 503,
        body: { ...problem(503, 'activities_unavailable'), detail: 'upstream activities-api timed out' },
      }),
    })
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await userEvent.click(submit())
    expect((await screen.findByTestId('meetings-schedule-form-error')).textContent).toBe(en.schedule.errors.codes.activities_unavailable)
    expect(titleInput().value).toBe('Acme renewal')
  })

  it('503 host_unavailable at submit keeps the form and says the linked app is not responding', async () => {
    serve({ 'POST /meetings/schedule': () => ({ status: 503, body: problem(503, 'host_unavailable') }) })
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    await userEvent.click(submit())
    expect((await screen.findByTestId('meetings-schedule-form-error')).textContent).toBe(en.common.errors.host_unavailable)
    expect(titleInput().value).toBe('Acme renewal')
  })
})

describe('Cancel', () => {
  it('goes back to the host record when it is open', async () => {
    serve()
    await renderForm()
    await screen.findByRole('link', { name: new RegExp(en.schedule.back.host('Deal', 'Acme renewal')) })
    await userEvent.click(screen.getByTestId('meetings-schedule-cancel'))
    expect(navigateSuite).toHaveBeenCalledWith('/crm/deals/d1')
    expect(posts()).toHaveLength(0)
  })

  it('goes to the meetings list while the host is not (yet) open', async () => {
    serve({ 'GET /hosts/:app/:type/:id': () => new Promise(() => undefined) as never })
    const router = await renderForm()
    await userEvent.click(screen.getByTestId('meetings-schedule-cancel'))
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    expect(navigateSuite).not.toHaveBeenCalled()
  })
})

describe('the invitation language defaults to the language of the page (AC-3.2)', () => {
  it('an Italian page starts with Italian selected, shows the Italian notice and sends language it', async () => {
    document.documentElement.lang = 'it'
    try {
      serve()
      const router = await renderForm()
      await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
      expect((screen.getByRole('radio', { name: en.newMeeting.language.it }) as HTMLInputElement).checked).toBe(true)
      expect(screen.getByTestId('meetings-schedule-notice').textContent).toBe(preflight().recordingNotice.it)
      await userEvent.click(submit())
      await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/m\/m-scheduled-/))
      expect(posts()[0]?.body['language']).toBe('it')
    } finally {
      document.documentElement.removeAttribute('lang')
    }
  })
})

describe('accessibility', () => {
  it('the form has no axe violation, and one h2 with h3 cards', async () => {
    serve()
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(1)
    expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual([
      en.schedule.details.title,
      en.schedule.when.title,
      en.schedule.participants.title,
      en.schedule.invitation.title,
    ])
    const result = await axe.run(screen.getByTestId('meetings-schedule-page'), { rules: { 'color-contrast': { enabled: false } } })
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
  })

  it('a refused form with its summary and a Google banner has no axe violation either', async () => {
    serve({ 'POST /meetings/schedule': () => ({ status: 503, body: problem(503, 'calendar_unavailable') }) })
    await renderForm()
    await waitFor(() => expect(titleInput().value).toBe('Acme renewal'))
    setValue(endsInput(), '2026-11-26T10:30')
    await userEvent.click(submit())
    await screen.findByTestId('meetings-schedule-error-summary')
    setValue(endsInput(), '2026-11-26T12:00')
    await userEvent.click(submit())
    await screen.findByTestId('meetings-schedule-failure')
    const result = await axe.run(screen.getByTestId('meetings-schedule-page'), { rules: { 'color-contrast': { enabled: false } } })
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
  })
})
