/**
 * @vitest-environment jsdom
 *
 * The meeting helpers of Projects (specs/20261126-meeting-scheduling AC-1.2, AC-6.6, A1): the schedule link, the
 * defensive read of a task's `scheduledMeetings`, and the batched `POST /meetings/lookup` that gives a title only for
 * the ids meetings-api answers for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const session = vi.hoisted(() => ({ apiFetch: vi.fn(), base: 'http://meetings-api.test' }))

vi.mock('shell/session', () => ({
  usePermissions: () => ({ epoch: 0, apps: [], roles: [], departments: [], permissions: [] }),
  apiFetch: session.apiFetch,
  getMeetingsApiBaseUrl: () => session.base,
}))

import { lookupMeetingTitles, meetingHref, newMeetingHref, scheduleMeetingHref, scheduledMeetingsOf } from './meetings'

const answer = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status })

const askedIds = (call: number): string[] =>
  (JSON.parse(String(session.apiFetch.mock.calls[call]![1].body)) as { ids: string[] }).ids

beforeEach(() => {
  session.base = 'http://meetings-api.test'
  session.apiFetch.mockReset()
})
afterEach(() => vi.restoreAllMocks())

describe('scheduleMeetingHref (AC-1.2)', () => {
  it('carries the project as host, the task title and the task as origin', () => {
    const url = new URL(scheduleMeetingHref('p 1', 't/9', '  Kick-off & scope '), 'http://suite.test')
    expect(url.pathname).toBe('/meetings/schedule')
    expect([...url.searchParams.keys()]).toEqual(['hostApp', 'hostType', 'hostId', 'title', 'originApp', 'originTask'])
    expect(Object.fromEntries(url.searchParams)).toEqual({
      hostApp: 'projects',
      hostType: 'project',
      hostId: 'p 1',
      title: 'Kick-off & scope',
      originApp: 'activities',
      originTask: 't/9',
    })
  })

  it('omits a blank title', () => {
    expect(scheduleMeetingHref('p1', 't1', ' ')).toBe(
      '/meetings/schedule?hostApp=projects&hostType=project&hostId=p1&originApp=activities&originTask=t1',
    )
  })
})

describe('the other links', () => {
  it('newMeetingHref omits a blank title', () => {
    expect(newMeetingHref('p 1', '  ')).toBe('/meetings/new?hostApp=projects&hostType=project&hostId=p+1')
  })

  it('meetingHref is built from the id, path-encoded', () => {
    expect(meetingHref('m1')).toBe('/my-meetings/m/m1')
    expect(meetingHref('a/../b')).toBe('/my-meetings/m/a%2F..%2Fb')
  })
})

describe('scheduledMeetingsOf (AC-6.6, AC-6.7)', () => {
  it('is empty for a task from an older server, or a value that is not a list', () => {
    expect(scheduledMeetingsOf({})).toEqual([])
    expect(scheduledMeetingsOf({ scheduledMeetings: 'x' })).toEqual([])
    expect(scheduledMeetingsOf({ scheduledMeetings: null })).toEqual([])
  })

  it('orders by planned start, keeping the server order for the same instant', () => {
    const meetings = scheduledMeetingsOf({
      scheduledMeetings: [
        { meetingId: 'b', plannedStart: '2026-12-02T09:00:00.000Z', cancelled: false },
        { meetingId: 'c', plannedStart: '2026-12-01T09:00:00.000Z', cancelled: true },
        { meetingId: 'a', plannedStart: '2026-12-01T09:00:00.000Z', cancelled: false },
      ],
    })
    expect(meetings.map((m) => m.meetingId)).toEqual(['c', 'a', 'b'])
    expect(meetings[0]).toEqual({ meetingId: 'c', plannedStart: '2026-12-01T09:00:00.000Z', cancelled: true })
  })

  it('leaves out what cannot be shown: no id, no real instant, not an object; a missing flag reads as not cancelled', () => {
    const meetings = scheduledMeetingsOf({
      scheduledMeetings: [
        null,
        'm',
        { plannedStart: '2026-12-01T09:00:00.000Z' },
        { meetingId: '', plannedStart: '2026-12-01T09:00:00.000Z' },
        { meetingId: 'bad', plannedStart: 'not a date' },
        { meetingId: 'num', plannedStart: 5 },
        { meetingId: 'ok', plannedStart: '2026-12-01T09:00:00.000Z' },
      ],
    })
    expect(meetings).toEqual([{ meetingId: 'ok', plannedStart: '2026-12-01T09:00:00.000Z', cancelled: false }])
  })
})

describe('lookupMeetingTitles (A1)', () => {
  it('posts the ids and returns only the titles it was answered with', async () => {
    session.apiFetch.mockResolvedValue(answer(200, { items: [{ id: 'm1', title: 'Kick-off' }] }))
    const titles = await lookupMeetingTitles(['m1', 'm2'])
    expect(session.apiFetch).toHaveBeenCalledTimes(1)
    const [url, init] = session.apiFetch.mock.calls[0]!
    expect(url).toBe('http://meetings-api.test/meetings/lookup')
    expect(init.method).toBe('POST')
    expect(askedIds(0)).toEqual(['m1', 'm2'])
    expect([...titles]).toEqual([['m1', 'Kick-off']])
  })

  it('shares ONE request between calls of the same tick, and gives each caller only its own ids', async () => {
    session.apiFetch.mockResolvedValue(
      answer(200, {
        items: [
          { id: 'm1', title: 'One' },
          { id: 'm2', title: 'Two' },
        ],
      }),
    )
    const [a, b, c] = await Promise.all([lookupMeetingTitles(['m1']), lookupMeetingTitles(['m1', 'm2']), lookupMeetingTitles([])])
    expect(session.apiFetch).toHaveBeenCalledTimes(1)
    expect(askedIds(0)).toEqual(['m1', 'm2'])
    expect([...a.keys()]).toEqual(['m1'])
    expect([...b.keys()].sort()).toEqual(['m1', 'm2'])
    expect(c.size).toBe(0)
  })

  it('asks for at most 50 ids per request', async () => {
    const ids = Array.from({ length: 120 }, (_, i) => `m${i}`)
    session.apiFetch.mockImplementation(async (_url: string, init: RequestInit) => {
      const asked = (JSON.parse(String(init.body)) as { ids: string[] }).ids
      return answer(200, { items: asked.map((id) => ({ id, title: `T ${id}` })) })
    })
    const titles = await lookupMeetingTitles(ids)
    expect(session.apiFetch.mock.calls.map((_, i) => askedIds(i).length)).toEqual([50, 50, 20])
    expect(titles.size).toBe(120)
  })

  it('a chunk that fails leaves only its ids without a title', async () => {
    const ids = Array.from({ length: 60 }, (_, i) => `m${i}`)
    session.apiFetch
      .mockResolvedValueOnce(answer(503))
      .mockResolvedValueOnce(answer(200, { items: [{ id: 'm55', title: 'Late' }] }))
    const titles = await lookupMeetingTitles(ids)
    expect([...titles]).toEqual([['m55', 'Late']])
  })

  it('never trusts an id it did not ask for, or an item without a usable title', async () => {
    session.apiFetch.mockResolvedValue(
      answer(200, {
        items: [
          { id: 'other', title: 'Not asked' },
          { id: 'm1', title: '   ' },
          { id: 'm2' },
          { id: 5, title: 'x' },
          null,
          { id: 'm3', title: 'Real' },
        ],
      }),
    )
    const titles = await lookupMeetingTitles(['m1', 'm2', 'm3'])
    expect([...titles]).toEqual([['m3', 'Real']])
  })

  it.each([
    ['a refusal', () => Promise.resolve(answer(403))],
    ['a server error', () => Promise.resolve(answer(500))],
    ['a network failure', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['a body that is not JSON', () => Promise.resolve(new Response('<html>', { status: 200 }))],
    ['a body without items', () => Promise.resolve(answer(200, { nope: true }))],
    ['items that are not a list', () => Promise.resolve(answer(200, { items: 'm1' }))],
  ])('%s is no title, never an error', async (_name, respond) => {
    session.apiFetch.mockImplementation(respond)
    expect((await lookupMeetingTitles(['m1'])).size).toBe(0)
  })

  it('without a configured meetings-api there is no request and no title', async () => {
    session.base = ''
    expect((await lookupMeetingTitles(['m1'])).size).toBe(0)
    expect(session.apiFetch).not.toHaveBeenCalled()
  })

  it('keeps nothing between calls: the next call asks again', async () => {
    session.apiFetch
      .mockResolvedValueOnce(answer(200, { items: [{ id: 'm1', title: 'First' }] }))
      .mockResolvedValueOnce(answer(200, { items: [] }))
    expect((await lookupMeetingTitles(['m1'])).get('m1')).toBe('First')
    expect((await lookupMeetingTitles(['m1'])).size).toBe(0)
    expect(session.apiFetch).toHaveBeenCalledTimes(2)
  })
})
