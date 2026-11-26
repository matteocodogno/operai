/**
 * @vitest-environment jsdom
 *
 * `AvailabilityCard` (specs/20261126-meeting-scheduling T43; design.md S1 §4, F3 §4, Accessibility; AC-8.4, AC-8.5): one row per
 * Operai person with a decorative strip and a text verdict, a read debounced by 500 ms, the whole-card warning on failure, a polite
 * summary that only speaks once an answer has settled, and a request that spans every day the planned time touches. Only busy
 * intervals are ever shown: a response that carries titles, places or invitees leaks none of them.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('shell/session', () => ({
  apiFetch: vi.fn(),
  getMeetingsApiBaseUrl: vi.fn(() => 'http://meetings-api.test'),
  getAuthBaseUrl: vi.fn(() => 'http://auth.test'),
  navigateSuite: vi.fn(),
}))

import { apiFetch } from 'shell/session'
import { en } from '../../strings'
import { fakeApi, problem } from '../../test-support/fakeApi'
import type { FakeHandler } from '../../test-support/fakeApi'
import { AvailabilityCard } from './AvailabilityCard'
import type { AvailabilityPerson } from './AvailabilityCard'

const t = en.schedule.availability

const ADA: AvailabilityPerson = { userId: 'u-ada', name: 'You' }
const GRACE: AvailabilityPerson = { userId: 'u-grace', name: 'Grace Hopper' }
const LINUS: AvailabilityPerson = { userId: 'u-linus', name: 'Linus Torvalds' }

/** A local wall-clock instant of Fri 27.11.2026, as an ISO string. */
const at = (h: number, m = 0, day = 27) => new Date(2026, 10, day, h, m).toISOString()
const local = (h: number, m = 0, day = 27) => {
  const two = (n: number) => String(n).padStart(2, '0')
  return `2026-11-${two(day)}T${two(h)}:${two(m)}`
}

type Body = { from: string; to: string; userIds: string[] }

const bodies = (): Body[] =>
  vi
    .mocked(apiFetch)
    .mock.calls.filter(([, init]) => init?.method === 'POST')
    .map(([, init]) => JSON.parse(String(init?.body)) as Body)

const serve = (handler: FakeHandler) => {
  const api = fakeApi({ 'POST /calendar/v1/availability': handler })
  vi.mocked(apiFetch).mockImplementation(api as unknown as typeof apiFetch)
}

const settle = async (ms = 500) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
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
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(new Date(2026, 10, 26, 10, 20))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.mocked(apiFetch).mockReset()
})

const verdictOf = (name: string) =>
  within(screen.getByText(name).closest('li')!).getByTestId('meetings-schedule-availability-verdict').textContent

describe('rows and verdicts (AC-8.4, AC-8.5)', () => {
  it('says free, busy with the times via formatTime, and "Availability unknown", one row per person with the caller first', async () => {
    serve(() => ({
      status: 200,
      body: {
        items: [
          { userId: 'u-ada', state: 'known', busy: [] },
          { userId: 'u-grace', state: 'known', busy: [{ start: at(10, 30), end: at(11, 30) }] },
          { userId: 'u-linus', state: 'unknown' },
        ],
      },
    }))
    render(<AvailabilityCard start={local(11)} end={local(12)} people={[ADA, GRACE, LINUS]} />)
    await settle()

    const rows = screen.getAllByTestId('meetings-schedule-availability-row')
    expect(rows.map((row) => row.getAttribute('data-user-id'))).toEqual(['u-ada', 'u-grace', 'u-linus'])
    expect(verdictOf('You')).toBe(t.free)
    expect(verdictOf('Grace Hopper')).toBe(t.busy('10:30–11:30'))
    expect(verdictOf('Linus Torvalds')).toBe(t.unknown)
    expect(screen.getByText(t.note)).not.toBeNull()
  })

  it('the heading names the day the planned time starts on', async () => {
    serve(() => ({ status: 200, body: { items: [{ userId: 'u-ada', state: 'known', busy: [] }] } }))
    render(<AvailabilityCard start={local(11)} end={local(12)} people={[ADA]} />)
    await settle()
    expect(screen.getByRole('heading', { level: 3, name: t.title('27.11.2026') })).not.toBeNull()
  })

  it('draws one decorative strip per readable person (none for unknown), aria-hidden and without text', async () => {
    serve(() => ({
      status: 200,
      body: {
        items: [
          { userId: 'u-ada', state: 'known', busy: [{ start: at(8), end: at(9) }] },
          { userId: 'u-grace', state: 'unknown' },
        ],
      },
    }))
    render(<AvailabilityCard start={local(11)} end={local(12)} people={[ADA, GRACE]} />)
    await settle()
    const strips = screen.getAllByTestId('availability-strip')
    expect(strips).toHaveLength(1)
    expect(strips[0]!.getAttribute('aria-hidden')).toBe('true')
    expect(strips[0]!.textContent).toBe('')
  })

  it('a busy hour elsewhere in the day does not make anybody busy at the planned time; touching is not overlapping', async () => {
    serve(() => ({
      status: 200,
      body: {
        items: [
          { userId: 'u-ada', state: 'known', busy: [{ start: at(8), end: at(9) }, { start: at(10), end: at(11) }, { start: at(12), end: at(13) }] },
          { userId: 'u-grace', state: 'known', busy: [{ start: at(11, 59), end: at(12, 30) }] },
        ],
      },
    }))
    render(<AvailabilityCard start={local(11)} end={local(12)} people={[ADA, GRACE]} />)
    await settle()
    expect(verdictOf('You')).toBe(t.free)
    expect(verdictOf('Grace Hopper')).toBe(t.busy('11:59–12:30'))
  })

  it('lists every busy interval that touches the planned time', async () => {
    serve(() => ({
      status: 200,
      body: { items: [{ userId: 'u-ada', state: 'known', busy: [{ start: at(10), end: at(11, 15) }, { start: at(11, 45), end: at(13) }] }] },
    }))
    render(<AvailabilityCard start={local(11)} end={local(12)} people={[ADA]} />)
    await settle()
    expect(verdictOf('You')).toBe(t.busy('10:00–11:15, 11:45–13:00'))
  })

  it('never renders a title, a place or an invitee a response happens to carry', async () => {
    serve(() => ({
      status: 200,
      body: {
        items: [
          {
            userId: 'u-ada',
            state: 'known',
            summary: 'Secret merger call',
            busy: [{ start: at(11), end: at(12), title: 'Secret merger call', location: 'Room Atlantis', attendees: ['spy@evil.example'] }],
          },
        ],
      },
    }))
    const { container } = render(<AvailabilityCard start={local(11)} end={local(12)} people={[ADA]} />)
    await settle()
    expect(verdictOf('You')).toBe(t.busy('11:00–12:00'))
    for (const leaked of ['Secret merger', 'Atlantis', 'spy@evil']) expect(container.textContent).not.toContain(leaked)
    expect(container.innerHTML).not.toContain('Atlantis')
  })

  it('treats a person the answer leaves out, or whose intervals cannot be read, as unknown (never as free)', async () => {
    serve(() => ({
      status: 200,
      body: { items: [{ userId: 'u-grace', state: 'known', busy: [{ start: 'not a date', end: at(12) }] }, { userId: 'u-grace', state: 'known', busy: [] }] },
    }))
    render(<AvailabilityCard start={local(11)} end={local(12)} people={[ADA, GRACE]} />)
    await settle()
    expect(verdictOf('You')).toBe(t.unknown)
    expect(verdictOf('Grace Hopper')).toBe(t.unknown)
  })
})

describe('the read: debounce, window and people', () => {
  const quiet = () => serve(() => ({ status: 200, body: { items: [] } }))

  it('waits 500 ms and then asks once; rows say Checking… meanwhile', async () => {
    quiet()
    render(<AvailabilityCard start={local(11)} end={local(12)} people={[ADA, GRACE]} />)
    expect(screen.getAllByText(t.checking)).toHaveLength(2)
    await settle(499)
    expect(bodies()).toHaveLength(0)
    await settle(1)
    expect(bodies()).toHaveLength(1)
    expect(screen.queryByText(t.checking)).toBeNull()
  })

  it('a burst of changes inside the window is one request, for the last values', async () => {
    quiet()
    const { rerender } = render(<AvailabilityCard start={local(11)} end={local(12)} people={[ADA]} />)
    await settle(300)
    rerender(<AvailabilityCard start={local(13)} end={local(14)} people={[ADA]} />)
    await settle(300)
    rerender(<AvailabilityCard start={local(15)} end={local(16)} people={[ADA, GRACE]} />)
    await settle(499)
    expect(bodies()).toHaveLength(0)
    await settle(1)
    expect(bodies()).toHaveLength(1)
    expect(bodies()[0]!.userIds).toEqual(['u-ada', 'u-grace'])
  })

  it('reads again when the date, the start, the end or the set of colleagues changes', async () => {
    quiet()
    const { rerender } = render(<AvailabilityCard start={local(11)} end={local(12)} people={[ADA]} />)
    await settle()
    rerender(<AvailabilityCard start={local(11)} end={local(12)} people={[ADA, GRACE]} />)
    await settle()
    rerender(<AvailabilityCard start={local(11, 30)} end={local(12)} people={[ADA, GRACE]} />)
    await settle()
    rerender(<AvailabilityCard start={local(11, 30)} end={local(12, 30)} people={[ADA, GRACE]} />)
    await settle()
    rerender(<AvailabilityCard start={local(11, 30, 30)} end={local(12, 30, 30)} people={[ADA, GRACE]} />)
    await settle()
    expect(bodies()).toHaveLength(5)
    // An unchanged render asks for nothing.
    rerender(<AvailabilityCard start={local(11, 30, 30)} end={local(12, 30, 30)} people={[ADA, GRACE]} />)
    await settle()
    expect(bodies()).toHaveLength(5)
  })

  it('asks for the whole day the planned time is on', async () => {
    quiet()
    render(<AvailabilityCard start={local(11)} end={local(12)} people={[ADA]} />)
    await settle()
    expect(bodies()[0]).toEqual({ from: '2026-11-27T00:00:00+01:00', to: '2026-11-28T00:00:00+01:00', userIds: ['u-ada'] })
  })

  it('spans every day the planned time touches, so a meeting across midnight reads both sides', async () => {
    quiet()
    render(<AvailabilityCard start={local(23)} end={local(1, 0, 28) /* 01:00 the next day */} people={[ADA]} />)
    await settle()
    expect(bodies()[0]).toMatchObject({ from: '2026-11-27T00:00:00+01:00', to: '2026-11-29T00:00:00+01:00' })
    expect(Date.parse(bodies()[0]!.to) - Date.parse(bodies()[0]!.from)).toBeLessThanOrEqual(50 * 60 * 60 * 1000)
  })

  it('an end exactly at midnight touches no further day', async () => {
    quiet()
    render(<AvailabilityCard start={local(23)} end={local(0, 0, 28)} people={[ADA]} />)
    await settle()
    expect(bodies()[0]).toMatchObject({ from: '2026-11-27T00:00:00+01:00', to: '2026-11-28T00:00:00+01:00' })
  })

  it('asks for nothing, and shows nothing, while the planned time is unusable', async () => {
    quiet()
    const { container, rerender } = render(<AvailabilityCard start="" end={local(12)} people={[ADA]} />)
    await settle()
    expect(container.firstChild).toBeNull()
    rerender(<AvailabilityCard start={local(12)} end={local(11)} people={[ADA]} />)
    await settle()
    expect(container.firstChild).toBeNull()
    rerender(<AvailabilityCard start={local(11)} end={local(15)} people={[ADA]} />) // over the 3 h rule
    await settle()
    expect(container.firstChild).toBeNull()
    expect(bodies()).toHaveLength(0)
  })

  it('shows nothing and asks nothing with nobody to ask about', async () => {
    quiet()
    const { container } = render(<AvailabilityCard start={local(11)} end={local(12)} people={[]} />)
    await settle()
    expect(container.firstChild).toBeNull()
    expect(bodies()).toHaveLength(0)
  })

  it('shows only the caller when nobody else is invited, and never asks twice for one person', async () => {
    quiet()
    render(<AvailabilityCard start={local(11)} end={local(12)} people={[ADA, { userId: 'u-ada', name: 'Ada again' }]} />)
    await settle()
    expect(screen.getAllByTestId('meetings-schedule-availability-row')).toHaveLength(1)
    expect(bodies()[0]!.userIds).toEqual(['u-ada'])
  })

  it('never shows a verdict for another time: a change goes back to Checking… at once', async () => {
    serve(() => ({ status: 200, body: { items: [{ userId: 'u-ada', state: 'known', busy: [] }] } }))
    const { rerender } = render(<AvailabilityCard start={local(11)} end={local(12)} people={[ADA]} />)
    await settle()
    expect(verdictOf('You')).toBe(t.free)
    rerender(<AvailabilityCard start={local(13)} end={local(14)} people={[ADA]} />)
    expect(verdictOf('You')).toBe(t.checking)
    await settle()
    expect(verdictOf('You')).toBe(t.free)
  })

  it('drops an answer that arrives after the inputs changed', async () => {
    const releases: (() => void)[] = []
    serve(
      () =>
        new Promise((resolve) => {
          releases.push(() => resolve({ status: 200, body: { items: [{ userId: 'u-ada', state: 'known', busy: [] }] } }))
        }),
    )
    const { rerender } = render(<AvailabilityCard start={local(11)} end={local(12)} people={[ADA]} />)
    await settle()
    rerender(<AvailabilityCard start={local(15)} end={local(16)} people={[ADA]} />)
    await settle()
    expect(releases).toHaveLength(2)
    await act(async () => {
      releases[0]!() // the answer for the old time, late
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(verdictOf('You')).toBe(t.checking)
  })
})

describe('the contract', () => {
  it('reads only { items: [...] }: another shape is the whole-card warning, never a verdict', async () => {
    serve(() => ({ status: 200, body: { rows: [{ userId: 'u-ada', state: 'free', busy: [] }] } }))
    render(<AvailabilityCard start={local(11)} end={local(12)} people={[ADA]} />)
    await settle()
    expect(screen.getByTestId('meetings-schedule-availability-failed')).not.toBeNull()
    expect(screen.queryAllByTestId('meetings-schedule-availability-row')).toHaveLength(0)
  })

  it('a state other than known or unknown is unknown', async () => {
    serve(() => ({ status: 200, body: { items: [{ userId: 'u-ada', state: 'free', busy: [] }] } }))
    render(<AvailabilityCard start={local(11)} end={local(12)} people={[ADA]} />)
    await settle()
    expect(verdictOf('You')).toBe(t.unknown)
  })
})

describe('the live summary (polite, after the debounce)', () => {
  const summary = () => screen.getByTestId('meetings-schedule-availability-summary')

  it('is silent while checking, then says how many are free at that time', async () => {
    serve(() => ({
      status: 200,
      body: {
        items: [
          { userId: 'u-ada', state: 'known', busy: [] },
          { userId: 'u-grace', state: 'known', busy: [{ start: at(11), end: at(12) }] },
          { userId: 'u-linus', state: 'unknown' },
        ],
      },
    }))
    render(<AvailabilityCard start={local(11)} end={local(12)} people={[ADA, GRACE, LINUS]} />)
    expect(summary().textContent).toBe('')
    expect(summary().getAttribute('aria-live')).toBe('polite')
    await settle()
    expect(summary().textContent).toBe(t.summary(1, 3))
  })

  it('goes silent again as soon as the inputs change, and speaks only after the new answer', async () => {
    serve(() => ({ status: 200, body: { items: [{ userId: 'u-ada', state: 'known', busy: [] }] } }))
    const { rerender } = render(<AvailabilityCard start={local(11)} end={local(12)} people={[ADA]} />)
    await settle()
    expect(summary().textContent).toBe(t.summary(1, 1))
    rerender(<AvailabilityCard start={local(11, 15)} end={local(12)} people={[ADA]} />)
    expect(summary().textContent).toBe('')
    await settle()
    expect(summary().textContent).toBe(t.summary(1, 1))
  })
})

describe('failure (whole card)', () => {
  it('a failed read is one warning with Retry, no rows and no summary; Retry asks again', async () => {
    let calls = 0
    serve(() => {
      calls += 1
      return calls === 1
        ? { status: 503, body: problem(503, 'identity_unavailable') }
        : { status: 200, body: { items: [{ userId: 'u-ada', state: 'known', busy: [] }] } }
    })
    render(<AvailabilityCard start={local(11)} end={local(12)} people={[ADA, GRACE]} />)
    await settle()
    const warning = screen.getByTestId('meetings-schedule-availability-failed')
    expect(warning.textContent).toContain(t.failed)
    expect(screen.queryAllByTestId('meetings-schedule-availability-row')).toHaveLength(0)
    expect(screen.getByTestId('meetings-schedule-availability-summary').textContent).toBe('')

    fireEvent.click(within(warning).getByRole('button', { name: en.common.retry }))
    await settle(0)
    expect(bodies()).toHaveLength(2)
    expect(screen.queryByTestId('meetings-schedule-availability-failed')).toBeNull()
    expect(verdictOf('You')).toBe(t.free)
    // The colleague the second answer leaves out is unknown, not free.
    expect(verdictOf('Grace Hopper')).toBe(t.unknown)
  })

  it('a 429 is the same warning (the form is never blocked by it)', async () => {
    serve(() => ({ status: 429, body: problem(429, 'rate_limited'), headers: { 'Retry-After': '30' } }))
    render(<AvailabilityCard start={local(11)} end={local(12)} people={[ADA]} />)
    await settle()
    expect(screen.getByTestId('meetings-schedule-availability-failed').textContent).toContain(t.failed)
  })

  it('a network failure is the same warning', async () => {
    vi.mocked(apiFetch).mockRejectedValue(new TypeError('Failed to fetch'))
    render(<AvailabilityCard start={local(11)} end={local(12)} people={[ADA]} />)
    await settle()
    expect(screen.getByTestId('meetings-schedule-availability-failed')).not.toBeNull()
  })

  it('a new time after a failure asks again by itself', async () => {
    let calls = 0
    serve(() => {
      calls += 1
      return calls === 1
        ? { status: 503, body: problem(503, 'identity_unavailable') }
        : { status: 200, body: { items: [{ userId: 'u-ada', state: 'known', busy: [] }] } }
    })
    const { rerender } = render(<AvailabilityCard start={local(11)} end={local(12)} people={[ADA]} />)
    await settle()
    expect(screen.getByTestId('meetings-schedule-availability-failed')).not.toBeNull()
    rerender(<AvailabilityCard start={local(13)} end={local(14)} people={[ADA]} />)
    await settle()
    expect(screen.queryByTestId('meetings-schedule-availability-failed')).toBeNull()
    expect(verdictOf('You')).toBe(t.free)
  })
})
