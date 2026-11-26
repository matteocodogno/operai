import { describe, expect, it } from 'vitest'
import {
  CAN_CREATOR_DRAFT,
  CAN_CREATOR_SCHEDULED,
  CAN_NONE,
  cancelledMeeting,
  fakeApi,
  meeting,
  meetingRow,
  page,
  participantMeeting,
  problem,
  readyMeeting,
  scheduleRoutes,
  scheduledMeeting,
  scheduledRow,
} from './fakeApi'

const call = async (api: ReturnType<typeof fakeApi>, url: string, init?: RequestInit) => {
  const response = await api(url, init)
  return { status: response.status, body: response.status === 204 ? undefined : await response.json() }
}

describe('fakeApi', () => {
  it('dispatches on method and path', async () => {
    const api = fakeApi({
      'GET /meetings': () => ({ status: 200, body: { list: true } }),
      'POST /meetings': () => ({ status: 201, body: { created: true } }),
    })
    expect(await call(api, 'http://x.test/meetings')).toEqual({ status: 200, body: { list: true } })
    expect(await call(api, 'http://x.test/meetings', { method: 'POST' })).toEqual({
      status: 201,
      body: { created: true },
    })
  })

  it('passes :name segments as decoded params and the URL with its query', async () => {
    const api = fakeApi({
      'GET /meetings/:id/summaries/:sid': (url, _init, params) => ({ status: 200, body: { params, q: url.search } }),
    })
    const { body } = await call(api, 'http://x.test/meetings/a%2Fb/summaries/s1?x=1')
    expect(body).toEqual({ params: { id: 'a/b', sid: 's1' }, q: '?x=1' })
  })

  it('an exact route beats a parameterised one, whatever the declaration order', async () => {
    const api = fakeApi({
      'GET /meetings/:id': () => ({ status: 200, body: { which: 'param' } }),
      'GET /meetings/new': () => ({ status: 200, body: { which: 'exact' } }),
    })
    expect((await call(api, 'http://x.test/meetings/new')).body).toEqual({ which: 'exact' })
    expect((await call(api, 'http://x.test/meetings/m1')).body).toEqual({ which: 'param' })
  })

  it('a param matches ONE segment: it does not swallow a longer path', async () => {
    const api = fakeApi({ 'GET /meetings/:id': () => ({ status: 200, body: {} }) })
    expect((await call(api, 'http://x.test/meetings/m1/transcript')).status).toBe(404)
  })

  it('an unrouted request is the same 404 Problem the server gives for "not visible" (AC-5.3)', async () => {
    const api = fakeApi({})
    expect(await call(api, 'http://x.test/meetings/nope')).toEqual({
      status: 404,
      body: { type: 'about:blank', title: 'Problem 404', status: 404, code: 'not_found' },
    })
  })

  it('a handler without a body answers a bodyless response (204)', async () => {
    const api = fakeApi({ 'DELETE /meetings/:id': () => ({ status: 204 }) })
    expect((await api('http://x.test/meetings/m1', { method: 'DELETE' })).status).toBe(204)
  })

  it('records its calls so a test can assert what was sent', async () => {
    const api = fakeApi({ 'PUT /meetings/:id/text': () => ({ status: 200, body: {} }) })
    await api('http://x.test/meetings/m1/text', { method: 'PUT', body: JSON.stringify({ text: 'hi' }) })
    expect(api).toHaveBeenCalledTimes(1)
    expect(JSON.parse((api.mock.calls[0]![1] as RequestInit).body as string)).toEqual({ text: 'hi' })
  })
})

describe('fixtures', () => {
  it('problem builds an RFC 7807 body with the code and extension members', () => {
    expect(problem(409, 'chunks_missing', { missing: [3] })).toMatchObject({
      status: 409,
      code: 'chunks_missing',
      missing: [3],
    })
    expect(problem(503)).not.toHaveProperty('code')
  })

  it('page defaults the total to the item count', () => {
    expect(page([1, 2, 3])).toEqual({ items: [1, 2, 3], total: 3, page: 1, pageSize: 25 })
  })

  it('a participant meeting can do nothing, and the default draft can capture', () => {
    expect(participantMeeting().can).toEqual(CAN_NONE)
    expect(participantMeeting().role).toBe('participant')
    expect(meeting().can).toEqual(CAN_CREATOR_DRAFT)
    expect(meeting().can.capture).toBe(true)
  })

  it('a ready meeting keeps its audio and its consent facts, and cannot capture any more', () => {
    const ready = readyMeeting()
    expect(ready.audio.state).toBe('kept')
    expect(ready.consent?.noticeVersion).toBe('2026-11-01')
    expect(ready.can.capture).toBe(false)
  })
})

describe('scheduling fixtures', () => {
  it('an unscheduled meeting has no event, no planned time and no cancellation, and no schedule action', () => {
    const draft = meeting()
    expect(draft).toMatchObject({ scheduled: false, schedule: null, cancelled: null, plannedStart: null, plannedEnd: null })
    expect(draft.can).toMatchObject({ editSchedule: false, cancel: false, addToCalendar: false })
    expect(meetingRow()).toMatchObject({ scheduled: false, plannedStart: null, plannedEnd: null })
  })

  it('a scheduled draft is a draft with a calendar event: planned range, answers, host and the schedule actions', () => {
    const scheduled = scheduledMeeting()
    expect(scheduled.status).toBe('draft')
    expect(scheduled.schedule).toMatchObject({ version: 0, following: true, timeZone: 'Europe/Rome' })
    expect(scheduled.can).toEqual(CAN_CREATOR_SCHEDULED)
    expect(scheduled.can).toMatchObject({ editSchedule: true, cancel: true, link: false, edit: false })
    expect(scheduled.participants.map((participant) => participant.answer)).toEqual(['accepted', 'noAnswer'])
    expect(scheduledRow()).toMatchObject({ scheduled: true, status: 'draft' })
  })

  it('a cancelled meeting can do nothing but be deleted by its creator (AC-4.7)', () => {
    const cancelled = cancelledMeeting()
    expect(cancelled.status).toBe('cancelled')
    expect(cancelled.cancelled).toMatchObject({ via: 'creator' })
    expect(cancelled.can).toEqual({ ...CAN_NONE, deleteMeeting: true })
  })

  it('an Operai participant of a scheduled meeting has no email; an external has one (AC-2.5)', () => {
    const [operai, external] = scheduledMeeting().participants
    expect(operai).not.toHaveProperty('email')
    expect(external).toMatchObject({ kind: 'external', email: 'marie@acme.example' })
  })
})

describe('scheduleRoutes (the contract rules a page test can rely on)', () => {
  const FIELDS = { title: 'Kick-off', plannedStart: '2026-12-01T09:00:00.000Z', plannedEnd: '2026-12-01T10:00:00.000Z' }
  const send = (api: ReturnType<typeof fakeApi>, path: string, method: string, headers: Record<string, string>, body?: unknown) =>
    call(api, `http://x.test${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })

  it('answers the preflight as available, with the recording notice in both languages', async () => {
    const { body } = await call(fakeApi(scheduleRoutes()), 'http://x.test/calendar/v1/preflight')
    expect(body).toMatchObject({ calendar: 'available', recordingNotice: { en: expect.any(String), it: expect.any(String) } })
  })

  it('creates on the first Idempotency-Key (201), answers the SAME meeting for the same key and body (200), one meeting', async () => {
    const api = fakeApi(scheduleRoutes())
    const first = await send(api, '/meetings/schedule', 'POST', { 'Idempotency-Key': 'k1' }, FIELDS)
    const again = await send(api, '/meetings/schedule', 'POST', { 'Idempotency-Key': 'k1' }, FIELDS)
    expect(first.status).toBe(201)
    expect(again.status).toBe(200)
    expect((again.body as { id: string }).id).toBe((first.body as { id: string }).id)
    const other = await send(api, '/meetings/schedule', 'POST', { 'Idempotency-Key': 'k2' }, FIELDS)
    expect((other.body as { id: string }).id).not.toBe((first.body as { id: string }).id)
  })

  it('the same key with a different body is 422 idempotency_key_reused; no key at all is refused', async () => {
    const api = fakeApi(scheduleRoutes())
    await send(api, '/meetings/schedule', 'POST', { 'Idempotency-Key': 'k1' }, FIELDS)
    const reused = await send(api, '/meetings/schedule', 'POST', { 'Idempotency-Key': 'k1' }, { ...FIELDS, title: 'Other' })
    expect(reused).toMatchObject({ status: 422, body: { code: 'idempotency_key_reused' } })
    expect((await send(api, '/meetings/schedule', 'POST', {}, FIELDS)).status).toBe(422)
  })

  it('a change needs If-Match: 428 without it, 412 stale for an old version, 200 and a bumped version for the current', async () => {
    const api = fakeApi(scheduleRoutes())
    expect((await send(api, '/meetings/m1/schedule', 'PATCH', {}, { title: 'x' })).status).toBe(428)
    expect(await send(api, '/meetings/m1/schedule', 'PATCH', { 'If-Match': '"s5"' }, { title: 'x' })).toMatchObject({
      status: 412,
      body: { code: 'stale' },
    })
    const moved = await send(api, '/meetings/m1/schedule', 'PATCH', { 'If-Match': '"s0"' }, { title: 'Moved' })
    expect(moved.body).toMatchObject({ title: 'Moved', schedule: { version: 1 } })
    // The version moved on, so the same tag is now stale.
    expect((await send(api, '/meetings/m1/schedule', 'PATCH', { 'If-Match': '"s0"' }, { title: 'again' })).status).toBe(412)
    expect((await send(api, '/meetings/m1/schedule', 'PATCH', { 'If-Match': '"s1"' }, { title: 'again' })).status).toBe(200)
  })

  it('schedule-state answers 304 for the entity tag it just gave, and the new version after a change', async () => {
    const api = fakeApi(scheduleRoutes())
    const first = await api('http://x.test/meetings/m1/schedule-state')
    const tag = first.headers.get('ETag')!
    // The tag is derivable from the body alone, which is how the client builds If-None-Match.
    const body = (await first.json()) as { scheduleVersion: number; lastSyncedAt: string }
    expect(tag).toBe(`"s${body.scheduleVersion}.${Date.parse(body.lastSyncedAt)}"`)
    const notModified = await api('http://x.test/meetings/m1/schedule-state', { headers: { 'If-None-Match': tag } })
    expect(notModified.status).toBe(304)
    await send(api, '/meetings/m1/schedule', 'PATCH', { 'If-Match': '"s0"' }, { title: 'x' })
    expect((await api('http://x.test/meetings/m1/schedule-state', { headers: { 'If-None-Match': tag } })).status).toBe(200)
  })

  it('cancel answers the cancelled meeting; lookup echoes only what it is asked; routes can be overridden', async () => {
    const api = fakeApi({
      ...scheduleRoutes(),
      'POST /meetings/:id/cancel': () => ({ status: 503, body: problem(503, 'calendar_unavailable') }),
    })
    expect(await send(api, '/meetings/m1/cancel', 'POST', {})).toMatchObject({ status: 503, body: { code: 'calendar_unavailable' } })
    const plain = fakeApi(scheduleRoutes())
    expect((await send(plain, '/meetings/m1/cancel', 'POST', {})).body).toMatchObject({ status: 'cancelled' })
    expect((await send(plain, '/meetings/lookup', 'POST', {}, { ids: ['a', 'b'] })).body).toEqual({
      items: [
        { id: 'a', title: 'Meeting a' },
        { id: 'b', title: 'Meeting b' },
      ],
    })
  })

  it('serves the host candidates, the calendar and the availability with the plan shapes', async () => {
    const api = fakeApi(scheduleRoutes())
    expect((await call(api, 'http://x.test/hosts/crm/deal/d1/invitee-candidates')).body).toMatchObject({ state: 'ok', organisation: 'Acme' })
    expect((await call(api, 'http://x.test/calendar/v1/events?from=a&to=b')).body).toMatchObject({ google: 'ok', operaiMeetings: [] })
    expect((await send(api, '/calendar/v1/availability', 'POST', {}, {})).body).toMatchObject({ items: [{ state: 'known' }, { state: 'known' }] })
  })
})
