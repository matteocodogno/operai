/**
 * @vitest-environment jsdom
 *
 * The meeting page follows Google Calendar (specs/20261126-meeting-scheduling T47; design.md F8, S2, Accessibility;
 * AC-5.1 to AC-5.4): a minute-by-minute read of `schedule-state` with the page's tag, a polite announcement of what Google
 * changed that moves no focus, the switch to the cancelled state, and the cases where it does not read at all.
 */
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { formatDateTimeRange } from '@operai/ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { scheduleStateEtag } from '../lib/meetingsApi'
import { createAppRouter } from '../router'
import { en } from '../strings'
import {
  GRACE,
  PLANNED_END,
  cancelledMeeting,
  crmDealHost,
  fakeApi,
  problem,
  readyMeeting,
  scheduleState,
  scheduledMeeting,
} from '../test-support/fakeApi'
import type { FakeHandler } from '../test-support/fakeApi'
import type { Meeting } from '../lib/types'

const session = vi.hoisted(() => ({ apiFetch: vi.fn(), navigateSuite: vi.fn() }))

vi.mock('shell/session', () => ({
  apiFetch: session.apiFetch,
  getMeetingsApiBaseUrl: () => 'http://meetings-api.test',
  getAuthBaseUrl: () => 'http://auth.test',
  navigateSuite: session.navigateSuite,
  registerNavigationBlocker: () => () => undefined,
  usePermissions: () => ({ epoch: 0, apps: ['meetings'], roles: [], departments: [], permissions: [] }),
}))

vi.mock('../components/meeting/ConsentCard', () => ({ default: () => <div data-testid="stub-consent" /> }))
vi.mock('../components/meeting/RecordingPanel', () => ({ default: () => <div data-testid="stub-recording" /> }))
vi.mock('../components/meeting/UploadCard', () => ({ default: () => <div data-testid="stub-upload" /> }))
vi.mock('../components/meeting/TextCard', () => ({ default: () => <div data-testid="stub-text" /> }))
vi.mock('../components/agenda/AgendaCard', () => ({ default: () => <div data-testid="stub-agenda" /> }))
vi.mock('../components/attachments/AttachmentsCard', () => ({ default: () => <div data-testid="stub-attachments" /> }))
vi.mock('../components/notes/NotesCard', () => ({ default: () => <div data-testid="stub-notes" /> }))
vi.mock('../components/summaries/SummariesPanel', () => ({ default: () => <div data-testid="stub-summaries" /> }))
vi.mock('../components/transcript/TranscriptView', () => ({ default: () => <div data-testid="stub-transcript" /> }))

const MINUTE = 60_000
const NEW_START = '2026-12-02T14:00:00.000Z'
const NEW_END = '2026-12-02T15:30:00.000Z'

/** What the server holds: the page reads it through `GET /meetings/:id` and `GET /meetings/:id/schedule-state`. */
let server: Meeting

const stateOf = (meeting: Meeting) =>
  scheduleState({
    status: meeting.status,
    title: meeting.title,
    plannedStart: meeting.schedule!.plannedStart,
    plannedEnd: meeting.schedule!.plannedEnd,
    scheduleVersion: meeting.schedule!.version,
    lastSyncedAt: meeting.schedule!.lastSyncedAt,
    answers: meeting.participants.map((participant) => ({
      participantId: participant.id,
      answer: participant.answer ?? 'noAnswer',
    })),
  })

/** Google moved the meeting: the server's copy changes and its version moves on. */
const googleMoves = (overrides: Partial<Meeting> = {}) => {
  const schedule = server.schedule!
  server = {
    ...server,
    ...overrides,
    startsAt: NEW_START,
    plannedStart: NEW_START,
    plannedEnd: NEW_END,
    schedule: {
      ...schedule,
      version: schedule.version + 1,
      plannedStart: NEW_START,
      plannedEnd: NEW_END,
      lastSyncedAt: '2026-11-30T09:01:00.000Z',
    },
  }
}

const stateRoute: FakeHandler = (_url, init) => {
  const state = stateOf(server)
  const etag = scheduleStateEtag(state)
  const sent = new Headers(init?.headers).get('If-None-Match')
  return sent === etag ? { status: 304, headers: { ETag: etag } } : { status: 200, body: state, headers: { ETag: etag } }
}

const serve = (initial: Meeting, extra: Record<string, FakeHandler> = {}) => {
  server = initial
  const api = fakeApi({
    'GET /meetings/:id': () => ({ status: 200, body: server }),
    'GET /meetings/:id/schedule-state': stateRoute,
    'GET /hosts': () => ({ status: 200, body: { items: [crmDealHost] } }),
    'GET /meetings/:id/conversation': () => ({ status: 200, body: { turns: [] } }),
    ...extra,
  })
  session.apiFetch.mockImplementation(api)
  return api
}

const stateCalls = (api: ReturnType<typeof fakeApi>) =>
  api.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/meetings/m1/schedule-state')

const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
}

const advance = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

const loaded = async () => {
  const history = createMemoryHistory({ initialEntries: ['/meetings/m/m1'] })
  const router = createAppRouter('/meetings', undefined, history)
  render(<RouterProvider router={router} />)
  await router.load()
  await screen.findByTestId('meetings-meeting-page')
  await vi.waitFor(() => expect(screen.queryByTestId('meetings-loading')).toBeNull())
  return router
}

const announcement = () => screen.getByTestId('meetings-google-announcement')
const t = en.meeting

beforeEach(() => {
  window.scrollTo = () => undefined
  session.apiFetch.mockReset()
  session.navigateSuite.mockReset()
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.setSystemTime(new Date('2026-11-30T09:00:00.000Z'))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  Object.defineProperty(document, 'hidden', { configurable: true, value: false })
})

describe('MeetingPage: a change made in Google (F8)', () => {
  it('announces a moved planned time politely with the new range, shows it, and moves no focus (AC-5.1)', async () => {
    const api = serve(scheduledMeeting())
    await loaded()
    // The page takes focus to its heading once, on arrival; the person then moves to Edit schedule.
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2 })))
    const edit = screen.getByRole('link', { name: en.schedule.heading.edit })
    edit.focus()
    expect(document.activeElement).toBe(edit)
    expect(announcement().getAttribute('aria-live')).toBe('polite')
    expect(announcement().textContent).toBe('')

    googleMoves()
    await advance(MINUTE)

    const range = formatDateTimeRange(NEW_START, NEW_END)
    await vi.waitFor(() => expect(announcement().textContent).toBe(t.polling.timeChanged(range)))
    expect(screen.getByTestId('meetings-meeting-page').textContent).toContain(range)
    expect(within(screen.getByTestId('meetings-details-card')).getByText(range, { exact: false })).not.toBeNull()
    expect(stateCalls(api)).toHaveLength(1)
    // Focus stays where it was: no toast, no focus move.
    expect(document.activeElement).toBe(screen.getByRole('link', { name: en.schedule.heading.edit }))
    expect(screen.queryByTestId('meetings-saved')).toBeNull()
  })

  it('announces a changed title and shows it as the heading (AC-5.3)', async () => {
    serve(scheduledMeeting())
    await loaded()
    server = { ...server, title: 'Renamed in Google', schedule: { ...server.schedule!, version: 1, lastSyncedAt: '2026-11-30T09:01:00.000Z' } }
    await advance(MINUTE)

    await vi.waitFor(() => expect(announcement().textContent).toBe(t.polling.titleChanged('Renamed in Google')))
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Renamed in Google')
  })

  it('switches to the cancelled state when Google cancelled it, and says so politely (AC-5.2)', async () => {
    serve(scheduledMeeting())
    await loaded()
    expect(screen.getByTestId('stub-consent')).not.toBeNull()
    const base = server.schedule!
    server = cancelledMeeting({
      cancelled: { at: '2026-11-30T09:00:30.000Z', via: 'google' },
      schedule: { ...base, version: base.version + 1, lastSyncedAt: '2026-11-30T09:01:00.000Z' },
    })
    await advance(MINUTE)

    await vi.waitFor(() => expect(screen.getByTestId('meetings-cancelled-banner')).not.toBeNull())
    expect(announcement().textContent).toBe(t.polling.cancelled)
    expect(screen.queryByTestId('stub-consent')).toBeNull()
    expect(screen.getByText(en.common.status.meeting.cancelled)).not.toBeNull()
    expect(screen.queryByRole('button', { name: t.cancel.action })).toBeNull()
  })

  it('a changed answer shows in place and announces nothing (AC-5.4)', async () => {
    serve(scheduledMeeting())
    await loaded()
    const card = screen.getByTestId('meetings-participants-card')
    expect(within(card).getAllByTestId('meetings-participant-answer').at(-1)!.textContent).toContain(en.participants.answer.none)

    const base = server.schedule!
    server = {
      ...server,
      schedule: { ...base, version: base.version + 1, lastSyncedAt: '2026-11-30T09:01:00.000Z' },
      participants: server.participants.map((participant) =>
        participant.id === 'p2' ? { ...participant, answer: 'accepted' as const } : participant,
      ),
    }
    await advance(MINUTE)

    await vi.waitFor(() =>
      expect(
        within(screen.getByTestId('meetings-participants-card'))
          .getAllByTestId('meetings-participant-answer')
          .every((badge) => badge.textContent?.includes(en.participants.answer.accepted)),
      ).toBe(true),
    )
    expect(announcement().textContent).toBe('')
  })

  it('a 304 changes nothing, and the request carries the tag of what the page shows', async () => {
    const api = serve(scheduledMeeting())
    await loaded()
    const before = screen.getByTestId('meetings-meeting-page').innerHTML
    const tag = scheduleStateEtag({ scheduleVersion: server.schedule!.version, lastSyncedAt: server.schedule!.lastSyncedAt })

    await advance(MINUTE * 3)

    const calls = stateCalls(api)
    expect(calls).toHaveLength(3)
    for (const [, init] of calls) expect(new Headers(init?.headers).get('If-None-Match')).toBe(tag)
    expect(api.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/meetings/m1')).toHaveLength(1)
    expect(announcement().textContent).toBe('')
    expect(screen.getByTestId('meetings-meeting-page').innerHTML).toBe(before)
    expect(screen.queryByTestId('meetings-schedule-state-failed')).toBeNull()
  })

  it('after a change the next read carries the new tag and gets a 304', async () => {
    const api = serve(scheduledMeeting())
    await loaded()
    googleMoves()
    await advance(MINUTE)
    await vi.waitFor(() => expect(announcement().textContent).not.toBe(''))

    await advance(MINUTE)
    const calls = stateCalls(api)
    expect(calls).toHaveLength(2)
    expect(new Headers(calls[1]![1]?.headers).get('If-None-Match')).toBe(
      scheduleStateEtag({ scheduleVersion: 1, lastSyncedAt: '2026-11-30T09:01:00.000Z' }),
    )
    expect(announcement().textContent).toBe(t.polling.timeChanged(formatDateTimeRange(NEW_START, NEW_END)))
  })
})

describe('MeetingPage: when it does not read', () => {
  it('stops while the tab is hidden and picks up the change when it shows again', async () => {
    const api = serve(scheduledMeeting())
    await loaded()
    setHidden(true)
    googleMoves()
    await advance(MINUTE * 5)
    expect(stateCalls(api)).toHaveLength(0)
    expect(announcement().textContent).toBe('')

    setHidden(false)
    await advance(10)
    await vi.waitFor(() => expect(announcement().textContent).not.toBe(''))
    expect(stateCalls(api)).toHaveLength(1)
  })

  it('pauses while a dialog is open and resumes when it closes', async () => {
    const api = serve(scheduledMeeting())
    await loaded()
    await userEvent.click(screen.getByRole('button', { name: t.cancel.action }))
    const dialog = await screen.findByRole('alertdialog', { name: t.cancel.title })

    googleMoves()
    await advance(MINUTE * 3)
    expect(stateCalls(api)).toHaveLength(0)

    await userEvent.click(within(dialog).getByRole('button', { name: t.cancel.keep }))
    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await advance(MINUTE)
    await vi.waitFor(() => expect(announcement().textContent).not.toBe(''))
    expect(stateCalls(api)).toHaveLength(1)
  })

  it('does not read a meeting that is not a draft (AC-5.6)', async () => {
    const base = scheduledMeeting()
    const api = serve(readyMeeting({ ...base, status: 'ready', schedule: { ...base.schedule!, following: false } }))
    await loaded()
    await advance(MINUTE * 5)
    expect(stateCalls(api)).toHaveLength(0)
  })

  it('does not read an unscheduled draft', async () => {
    const base = scheduledMeeting()
    const api = serve({ ...base, scheduled: false, schedule: null })
    await loaded()
    await advance(MINUTE * 5)
    expect(stateCalls(api)).toHaveLength(0)
  })

  it('stops a day after the planned end', async () => {
    // Opened 5 minutes before the day ends: the reads at +1, +2, +3, +4 and +5 minutes; none after.
    vi.setSystemTime(new Date(Date.parse(PLANNED_END) + 24 * 60 * MINUTE - 5 * MINUTE))
    const api = serve(scheduledMeeting())
    await loaded()
    await advance(MINUTE * 5)
    const reads = stateCalls(api).length
    expect(reads).toBeGreaterThanOrEqual(4)
    await advance(MINUTE * 10)
    expect(stateCalls(api)).toHaveLength(reads)
  })

  it('does not start when the day after the end has already passed', async () => {
    vi.setSystemTime(new Date(Date.parse(PLANNED_END) + 25 * 60 * MINUTE))
    const api = serve(scheduledMeeting())
    await loaded()
    await advance(MINUTE * 5)
    expect(stateCalls(api)).toHaveLength(0)
  })
})

describe('MeetingPage: the reads fail', () => {
  it('stays silent for two failures, warns at the third with Retry, and Retry clears it when it works', async () => {
    let failing = true
    const api = serve(scheduledMeeting(), {
      'GET /meetings/:id/schedule-state': (url, init, params) =>
        failing ? { status: 503, body: problem(503, 'unavailable') } : stateRoute(url, init, params),
    })
    await loaded()

    await advance(MINUTE * 2)
    expect(stateCalls(api)).toHaveLength(2)
    expect(screen.queryByTestId('meetings-schedule-state-failed')).toBeNull()
    // The page itself stays as it was.
    expect(screen.getByTestId('stub-consent')).not.toBeNull()

    await advance(MINUTE)
    const warning = await screen.findByTestId('meetings-schedule-state-failed')
    expect(warning.textContent).toContain(t.polling.refreshFailed)

    failing = false
    await userEvent.click(within(warning).getByRole('button', { name: en.common.retry }))
    await vi.waitFor(() => expect(screen.queryByTestId('meetings-schedule-state-failed')).toBeNull())
    expect(stateCalls(api)).toHaveLength(4)
  })

  it('a failed read keeps the last data on screen', async () => {
    serve(scheduledMeeting(), { 'GET /meetings/:id/schedule-state': () => ({ status: 500, body: problem(500) }) })
    await loaded()
    await advance(MINUTE * 4)
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Kick-off with Acme')
    expect(within(screen.getByTestId('meetings-participants-card')).getByText(GRACE.name!)).not.toBeNull()
  })
})
