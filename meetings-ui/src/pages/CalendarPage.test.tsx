/**
 * @vitest-environment jsdom
 *
 * The Calendar page (specs/20261126-meeting-scheduling T50; AC-8.1, AC-8.2, AC-8.6, AC-8.7, AC-1.9; design S6): rendered in
 * the real gated router under the real `MeetingsShell`, against `fakeApi` standing in for `shell/session`'s `apiFetch`.
 * Today is Thursday 26 November 2026, so the default week is 23-29 November.
 */
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import type { RouterHistory } from '@tanstack/react-router'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('shell/session', () => ({
  apiFetch: vi.fn(),
  getMeetingsApiBaseUrl: vi.fn(() => 'http://meetings-api.test'),
  getAuthBaseUrl: vi.fn(() => 'http://auth.test'),
  navigateSuite: vi.fn(),
  registerNavigationBlocker: vi.fn(() => () => undefined),
  usePermissions: vi.fn(() => ({ epoch: 0, apps: ['meetings'], roles: [], departments: [], permissions: [] })),
}))

import { apiFetch, navigateSuite } from 'shell/session'
import MeetingsShell from '../components/MeetingsShell'
import { clearResourceCache } from '../hooks/useResource'
import { createAppRouter, createMyMeetingsRouter } from '../router'
import { en } from '../strings'
import {
  calendarEvent,
  calendarEvents,
  crmDealHost,
  fakeApi,
  hostView,
  meetingRow,
  problem,
} from '../test-support/fakeApi'
import type { FakeAnswer } from '../test-support/fakeApi'

const t = en.calendar

beforeEach(() => {
  window.scrollTo = () => undefined
  clearResourceCache()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 10, 26, 10, 0, 0))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.mocked(apiFetch).mockReset()
  vi.mocked(navigateSuite).mockReset()
})

/** A local wall-clock instant, whatever the time zone of the machine running the tests. */
const at = (day: number, hour: number, minute = 0, month = 10) => new Date(2026, month, day, hour, minute).toISOString()

const serve = (events: () => FakeAnswer | Promise<FakeAnswer>) => {
  const api = fakeApi({
    'GET /hosts': () => ({ status: 200, body: { items: [crmDealHost] } }),
    'GET /calendar/v1/events': events,
  })
  vi.mocked(apiFetch).mockImplementation(api)
  return api
}

const eventRequests = () =>
  vi
    .mocked(apiFetch)
    .mock.calls.map(([input]) => new URL(String(input)))
    .filter((url) => url.pathname === '/calendar/v1/events')
    .map((url) => ({ from: url.searchParams.get('from')!, to: url.searchParams.get('to')! }))

const renderCalendar = async (url = '/meetings/calendar') => {
  const history: RouterHistory = createMemoryHistory({ initialEntries: [url] })
  const router = createAppRouter('/meetings', MeetingsShell, history)
  render(<RouterProvider router={router} />)
  await screen.findByTestId('meetings-calendar-page')
  return { router, history }
}

const period = () => screen.getByTestId('calendar-period').textContent

describe('the tab and the route (AC-8.1, A4)', () => {
  it('the Calendar tab sits between Meetings and Templates and leads to /meetings/calendar', async () => {
    serve(() => ({ status: 200, body: calendarEvents({ events: [] }) }))
    await renderCalendar()
    const nav = screen.getByRole('navigation', { name: en.nav.landmarkLabel })
    const names = within(nav)
      .getAllByRole('link')
      .map((link) => link.textContent)
    expect(names.slice(0, 3)).toEqual([en.nav.tabs.meetings, en.nav.tabs.calendar, en.nav.tabs.templates])
    expect(within(nav).getByRole('link', { name: en.nav.tabs.calendar }).getAttribute('href')).toBe('/meetings/calendar')
  })

  it('exists only in the gated tool: the ungated /my-meetings router has no Calendar page', async () => {
    const router = createMyMeetingsRouter('/my-meetings', undefined, createMemoryHistory({ initialEntries: ['/my-meetings/calendar'] }))
    render(<RouterProvider router={router} />)
    expect(await screen.findByTestId('meetings-not-found')).not.toBeNull()
    expect(screen.queryByTestId('meetings-calendar-page')).toBeNull()
  })

  it('a user the server refuses (403) gets PermissionDenied, not the page', async () => {
    serve(() => ({ status: 403, body: problem(403, 'meetings_access_required') }))
    await renderCalendar()
    expect(await screen.findByTestId('meetings-permission-denied')).not.toBeNull()
    expect(screen.queryByTestId('calendar-grid')).toBeNull()
  })
})

describe('week and day views in the URL (AC-8.1)', () => {
  it('opens on the current week, Monday first, asking for [Monday 00:00, next Monday 00:00) with the local offset', async () => {
    serve(() => ({ status: 200, body: calendarEvents({ events: [] }) }))
    await renderCalendar()
    await waitFor(() => expect(eventRequests()).toHaveLength(1))
    const [{ from, to }] = eventRequests() as [{ from: string; to: string }]
    expect(from).toMatch(/^2026-11-23T00:00:00[+-]\d\d:\d\d$/)
    expect(to).toMatch(/^2026-11-30T00:00:00[+-]\d\d:\d\d$/)
    expect(period()).toBe('23–29 November 2026')
    const days = await screen.findAllByTestId('calendar-day')
    expect(days.map((day) => day.getAttribute('data-date'))).toEqual([
      '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29',
    ])
    expect(screen.getByRole('button', { name: t.view.week }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: t.view.day }).getAttribute('aria-pressed')).toBe('false')
  })

  it('?view=day&date=… shows that day only and round-trips through the URL', async () => {
    serve(() => ({ status: 200, body: calendarEvents({ events: [] }) }))
    const { router } = await renderCalendar('/meetings/calendar?view=day&date=2026-12-03')
    const days = await screen.findAllByTestId('calendar-day')
    expect(days.map((day) => day.getAttribute('data-date'))).toEqual(['2026-12-03'])
    expect(period()).toBe('Thursday 3 December 2026')
    expect(router.state.location.search).toEqual({ view: 'day', date: '2026-12-03' })
    const [{ from, to }] = eventRequests() as [{ from: string; to: string }]
    expect(from).toMatch(/^2026-12-03T00:00:00/)
    expect(to).toMatch(/^2026-12-04T00:00:00/)
    expect(screen.getByRole('button', { name: t.view.day }).getAttribute('aria-pressed')).toBe('true')
  })

  it('a week of a date in the middle of it starts on its Monday; a week across two months says both', async () => {
    serve(() => ({ status: 200, body: calendarEvents({ events: [] }) }))
    await renderCalendar('/meetings/calendar?date=2026-12-02')
    await screen.findAllByTestId('calendar-day')
    expect(period()).toBe('30 November 2026 – 6 December 2026')
    expect(screen.getAllByTestId('calendar-day')[0]!.getAttribute('data-date')).toBe('2026-11-30')
  })

  it('an unreadable view or date is dropped: the current week, no error page', async () => {
    serve(() => ({ status: 200, body: calendarEvents({ events: [] }) }))
    await renderCalendar('/meetings/calendar?view=month&date=2026-02-31')
    await screen.findAllByTestId('calendar-day')
    expect(period()).toBe('23–29 November 2026')
    expect(screen.getByRole('button', { name: t.view.week }).getAttribute('aria-pressed')).toBe('true')
  })

  it('Week and Day switch the view and keep the date in the URL', async () => {
    serve(() => ({ status: 200, body: calendarEvents({ events: [] }) }))
    const user = userEvent.setup()
    const { router } = await renderCalendar('/meetings/calendar?date=2026-12-02')
    await screen.findAllByTestId('calendar-day')
    await user.click(screen.getByRole('button', { name: t.view.day }))
    await waitFor(() => expect(router.state.location.search).toEqual({ view: 'day', date: '2026-12-02' }))
    expect(await screen.findAllByTestId('calendar-day')).toHaveLength(1)
    expect(period()).toBe('Wednesday 2 December 2026')
    await user.click(screen.getByRole('button', { name: t.view.week }))
    await waitFor(() => expect(screen.getAllByTestId('calendar-day')).toHaveLength(7))
  })
})

describe('keyboard paging and the live period (AC-8.1)', () => {
  it('Tab to Next week and Enter moves a week; Previous week and Today come back; the period is a polite live region', async () => {
    serve(() => ({ status: 200, body: calendarEvents({ events: [] }) }))
    const user = userEvent.setup()
    const { router } = await renderCalendar()
    await screen.findAllByTestId('calendar-day')
    const controls = screen.getByRole('group', { name: t.controlsLabel })
    expect(within(controls).getAllByRole('button').map((b) => b.textContent)).toEqual([
      t.nav.previousWeek, t.nav.today, t.nav.nextWeek, t.view.week, t.view.day,
    ])
    expect(screen.getByTestId('calendar-period').getAttribute('aria-live')).toBe('polite')
    expect(screen.getByTestId('calendar-period').tagName).toBe('H3')

    screen.getByRole('button', { name: t.nav.previousWeek }).focus()
    await user.tab()
    await user.tab()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: t.nav.nextWeek }))
    await user.keyboard('{Enter}')
    await waitFor(() => expect(period()).toBe('30 November 2026 – 6 December 2026'))
    expect(router.state.location.search).toEqual({ view: 'week', date: '2026-11-30' })
    await waitFor(() => expect(eventRequests()).toHaveLength(2))
    expect(eventRequests()[1]!.from).toMatch(/^2026-11-30T00:00:00/)
    expect(eventRequests()[1]!.to).toMatch(/^2026-12-07T00:00:00/)

    await user.keyboard('{Enter}')
    await waitFor(() => expect(period()).toBe('7–13 December 2026'))

    await user.click(screen.getByRole('button', { name: t.nav.previousWeek }))
    await waitFor(() => expect(period()).toBe('30 November 2026 – 6 December 2026'))
    await user.click(screen.getByRole('button', { name: t.nav.today }))
    await waitFor(() => expect(period()).toBe('23–29 November 2026'))
  })

  it('in the day view the buttons are named by day and Enter moves one day, across a month end', async () => {
    serve(() => ({ status: 200, body: calendarEvents({ events: [] }) }))
    const user = userEvent.setup()
    await renderCalendar('/meetings/calendar?view=day&date=2026-11-30')
    await screen.findAllByTestId('calendar-day')
    expect(screen.queryByRole('button', { name: t.nav.nextWeek })).toBeNull()
    const next = screen.getByRole('button', { name: t.nav.nextDay })
    next.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(period()).toBe('Tuesday 1 December 2026'))
    await user.click(screen.getByRole('button', { name: t.nav.previousDay }))
    await user.click(screen.getByRole('button', { name: t.nav.previousDay }))
    await waitFor(() => expect(period()).toBe('Sunday 29 November 2026'))
  })
})

describe('loading (design S6 L)', () => {
  it('first load shows the skeleton with its status line; then the grid', async () => {
    let release: (answer: FakeAnswer) => void = () => undefined
    const gate = new Promise<FakeAnswer>((resolve) => (release = resolve))
    serve(() => gate)
    await renderCalendar()
    expect(screen.getByTestId('meetings-loading')).not.toBeNull()
    expect(screen.getByText(t.loading)).not.toBeNull()
    expect(screen.queryByTestId('calendar-grid')).toBeNull()
    await act(async () => release({ status: 200, body: calendarEvents({ events: [] }) }))
    expect(await screen.findByTestId('calendar-grid')).not.toBeNull()
  })

  it('paging keeps the previous period on screen, aria-busy, until the next one arrives', async () => {
    let release: (answer: FakeAnswer) => void = () => undefined
    let calls = 0
    serve(() => {
      calls += 1
      if (calls === 1) return { status: 200, body: calendarEvents({ events: [calendarEvent({ id: 'a', title: 'Week one event', start: at(24, 10), end: at(24, 11) })] }) }
      return new Promise<FakeAnswer>((resolve) => (release = resolve))
    })
    const user = userEvent.setup()
    await renderCalendar()
    expect(await screen.findByText('Week one event')).not.toBeNull()
    await user.click(screen.getByRole('button', { name: t.nav.nextWeek }))
    await waitFor(() => expect(period()).toBe('30 November 2026 – 6 December 2026'))
    const grid = screen.getByTestId('calendar-grid')
    expect(grid.getAttribute('aria-busy')).toBe('true')
    expect(screen.getByText('Week one event')).not.toBeNull()
    expect(screen.getAllByTestId('calendar-day')[0]!.getAttribute('data-date')).toBe('2026-11-23')
    expect(screen.queryByTestId('calendar-empty')).toBeNull()
    await act(async () =>
      release({ status: 200, body: calendarEvents({ events: [calendarEvent({ id: 'b', title: 'Week two event', start: at(1, 10, 0, 11), end: at(1, 11, 0, 11) })] }) }),
    )
    expect(await screen.findByText('Week two event')).not.toBeNull()
    expect(screen.queryByText('Week one event')).toBeNull()
    expect(screen.getByTestId('calendar-grid').getAttribute('aria-busy')).toBeNull()
    expect(screen.getAllByTestId('calendar-day')[0]!.getAttribute('data-date')).toBe('2026-11-30')
  })
})

describe('events (AC-8.2, AC-8.3)', () => {
  it('shows the events with their time and title, a declined one marked, an Operai meeting linked with its host', async () => {
    serve(() => ({
      status: 200,
      body: calendarEvents({
        events: [
          calendarEvent({ id: 'e1', title: 'Dentist', start: at(24, 9), end: at(24, 10) }),
          calendarEvent({ id: 'e2', title: 'Skipped sync', start: at(25, 9), end: at(25, 10), declined: true }),
          calendarEvent({
            id: 'e3',
            title: 'Renewal call',
            start: at(26, 14),
            end: at(26, 15),
            operai: { meetingId: 'm9', host: hostView({ title: 'Acme renewal', href: '/crm/deals/d1' }) },
          }),
        ],
      }),
    }))
    await renderCalendar()
    expect(await screen.findByText('Dentist')).not.toBeNull()
    const declined = screen.getByText('Skipped sync').closest('li')!
    expect(within(declined).getByText(t.event.declined)).not.toBeNull()
    const operai = screen.getByText('Renewal call').closest('li')!
    expect(within(operai).getByText(t.operaiMeeting)).not.toBeNull()
    expect(within(operai).getByRole('link', { name: 'Renewal call' }).getAttribute('href')).toBe('/my-meetings/m/m9')
    expect(await within(operai).findByRole('link', { name: 'Deal · Acme renewal' })).not.toBeNull()
    expect(within(screen.getByText('Dentist').closest('li')!).queryByRole('link')).toBeNull()
  })

  it('an empty week says so on screen and in the live region; the grid still shows', async () => {
    serve(() => ({ status: 200, body: calendarEvents({ events: [] }) }))
    await renderCalendar()
    expect(await screen.findByTestId('calendar-empty')).toHaveProperty('textContent', t.empty.week)
    expect(screen.getByTestId('calendar-live').textContent).toBe(t.empty.week)
    expect(screen.getAllByTestId('calendar-day')).toHaveLength(7)
  })

  it('an empty day uses the day sentence', async () => {
    serve(() => ({ status: 200, body: calendarEvents({ events: [] }) }))
    await renderCalendar('/meetings/calendar?view=day')
    expect(await screen.findByTestId('calendar-empty')).toHaveProperty('textContent', t.empty.day)
    expect(screen.getByTestId('calendar-live').textContent).toBe(t.empty.day)
  })

  it('no empty text when there are events', async () => {
    serve(() => ({ status: 200, body: calendarEvents({ events: [calendarEvent({ start: at(24, 9), end: at(24, 10) })] }) }))
    await renderCalendar()
    await screen.findByText('Dentist')
    expect(screen.queryByTestId('calendar-empty')).toBeNull()
    expect(screen.getByTestId('calendar-live').textContent).toBe('')
  })
})

describe('Google unavailable and not available (AC-8.6, AC-1.9)', () => {
  const meetings = [
    meetingRow({
      id: 'm1',
      title: 'Kick-off with Acme',
      scheduled: true,
      plannedStart: at(25, 10),
      plannedEnd: at(25, 11),
      host: hostView({ title: 'Acme renewal', href: '/crm/deals/d1' }),
    }),
    meetingRow({ id: 'm2', title: 'Not placed', scheduled: true, plannedStart: null, plannedEnd: null }),
  ]

  it('unavailable: warning banner with Retry, and the Operai meetings in the grid with their links intact', async () => {
    let google: 'unavailable' | 'ok' = 'unavailable'
    serve(() => ({
      status: 200,
      body: calendarEvents({ google, events: google === 'ok' ? [calendarEvent({ title: 'Dentist', start: at(24, 9), end: at(24, 10) })] : [], operaiMeetings: meetings }),
    }))
    const user = userEvent.setup()
    await renderCalendar()
    const banner = await screen.findByTestId('calendar-unavailable')
    expect(within(banner).getByText(t.unavailable.title)).not.toBeNull()
    expect(within(banner).getByText(t.unavailable.body)).not.toBeNull()
    const meeting = screen.getByText('Kick-off with Acme').closest('li')!
    expect(within(meeting).getByText(t.operaiMeeting)).not.toBeNull()
    expect(within(meeting).getByRole('link', { name: 'Kick-off with Acme' }).getAttribute('href')).toBe('/my-meetings/m/m1')
    expect(await within(meeting).findByRole('link', { name: 'Deal · Acme renewal' })).not.toBeNull()
    expect(screen.queryByText('Not placed')).toBeNull()
    expect(screen.queryByTestId('calendar-empty')).toBeNull()

    google = 'ok'
    await user.click(within(banner).getByRole('button', { name: en.common.retry }))
    expect(await screen.findByText('Dentist')).not.toBeNull()
    expect(screen.queryByTestId('calendar-unavailable')).toBeNull()
    expect(screen.queryByText('Kick-off with Acme')).toBeNull()
  })

  it('unavailable with no Operai meetings: banner and the empty text', async () => {
    serve(() => ({ status: 200, body: calendarEvents({ google: 'unavailable', events: [], operaiMeetings: [] }) }))
    await renderCalendar()
    expect(await screen.findByTestId('calendar-unavailable')).not.toBeNull()
    expect(screen.getByTestId('calendar-empty')).not.toBeNull()
  })

  it('not_available: the info banner with the AC-1.9 sentence plus the Operai-only grid', async () => {
    serve(() => ({ status: 200, body: calendarEvents({ google: 'not_available', events: [], operaiMeetings: meetings }) }))
    await renderCalendar()
    const banner = await screen.findByTestId('calendar-not-available')
    expect(within(banner).getByText(en.schedule.notAvailable.title)).not.toBeNull()
    expect(within(banner).getByText(en.schedule.notAvailable.body)).not.toBeNull()
    expect(screen.queryByTestId('calendar-unavailable')).toBeNull()
    expect(screen.getByText('Kick-off with Acme')).not.toBeNull()
  })
})

describe('failures', () => {
  it('503 shows the authorization banner with Retry, and Retry loads again', async () => {
    let fail = true
    serve(() => (fail ? { status: 503, body: problem(503) } : { status: 200, body: calendarEvents({ events: [] }) }))
    const user = userEvent.setup()
    await renderCalendar()
    const banner = await screen.findByTestId('meetings-load-error')
    expect(screen.queryByTestId('calendar-grid')).toBeNull()
    fail = false
    await user.click(within(banner).getByRole('button', { name: en.common.retry }))
    expect(await screen.findByTestId('calendar-grid')).not.toBeNull()
  })

  it('429 shows the load banner with Retry, not the page', async () => {
    serve(() => ({ status: 429, body: problem(429, 'rate_limited'), headers: { 'Retry-After': '30' } }))
    await renderCalendar()
    expect(await screen.findByTestId('meetings-load-error')).not.toBeNull()
    expect(screen.queryByTestId('meetings-permission-denied')).toBeNull()
  })

  it('a failed page keeps no stale banner from the previous period', async () => {
    let calls = 0
    serve(() => {
      calls += 1
      return calls === 1
        ? { status: 200, body: calendarEvents({ google: 'unavailable', events: [], operaiMeetings: [] }) }
        : { status: 503, body: problem(503) }
    })
    const user = userEvent.setup()
    await renderCalendar()
    await screen.findByTestId('calendar-unavailable')
    await user.click(screen.getByRole('button', { name: t.nav.nextWeek }))
    await screen.findByTestId('meetings-load-error')
    expect(screen.queryByTestId('calendar-unavailable')).toBeNull()
  })
})

describe('read only (AC-8.7)', () => {
  it('has no create control and no link to scheduling, and shows the hint and the zone sentence', async () => {
    serve(() => ({ status: 200, body: calendarEvents({ events: [calendarEvent({ start: at(24, 9), end: at(24, 10) })] }) }))
    await renderCalendar()
    await screen.findByText('Dentist')
    const page = screen.getByTestId('meetings-calendar-page')
    expect(within(page).getByText(t.scheduleHint)).not.toBeNull()
    expect(within(page).getByRole('heading', { level: 2, name: t.heading })).not.toBeNull()
    expect(page.textContent).toContain(Intl.DateTimeFormat().resolvedOptions().timeZone)
    const buttons = within(page).getAllByRole('button').map((b) => b.textContent)
    expect(buttons).toEqual([t.nav.previousWeek, t.nav.today, t.nav.nextWeek, t.view.week, t.view.day])
    for (const link of within(page).queryAllByRole('link')) {
      expect(link.getAttribute('href') ?? '').not.toMatch(/schedule|\/new/)
    }
    expect(within(page).queryByRole('button', { name: /schedule|new|create|add/i })).toBeNull()
  })
})
