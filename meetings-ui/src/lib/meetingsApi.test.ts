import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('shell/session', () => ({
  apiFetch: vi.fn(),
  getMeetingsApiBaseUrl: vi.fn(() => 'http://meetings-api.test'),
  getAuthBaseUrl: vi.fn(() => 'http://auth.test'),
}))

import { apiFetch } from 'shell/session'
import { ApiError } from './api'
import * as api from './meetingsApi'
import type { ScheduleFields, ScheduleInput, ScheduleValidationProblem } from './types'

beforeEach(() => {
  vi.mocked(apiFetch).mockReset()
  vi.mocked(apiFetch).mockImplementation(async () => new Response(JSON.stringify({}), { status: 200 }))
})

type Row = {
  name: keyof typeof api
  call: () => Promise<unknown>
  method: string
  /** Path and query, relative to the meetings-api origin (or the auth origin for the directory). */
  url: string
  body?: unknown
  ifMatch?: string
  /** Further request headers the contract fixes (`Idempotency-Key`, `If-None-Match`). */
  headers?: Record<string, string>
  /** What the server answers, when the client reads the body (the default is `{}`). */
  reply?: unknown
}

const SCHEDULE_FIELDS: ScheduleFields = {
  title: 'Kick-off',
  format: 'online',
  language: 'it',
  plannedStart: '2026-12-01T09:00:00.000Z',
  plannedEnd: '2026-12-01T10:00:00.000Z',
  timeZone: 'Europe/Rome',
  participants: [
    { kind: 'user', userId: 'u2' },
    { kind: 'external', name: 'Marie Curie', email: 'marie@acme.example' },
  ],
}

const SCHEDULE_INPUT: ScheduleInput = {
  ...SCHEDULE_FIELDS,
  host: { app: 'crm', entityType: 'deal', entityId: 'd1' },
  originTaskId: 't1',
}

const POST = 'POST'
const PATCH = 'PATCH'
const PUT = 'PUT'
const DELETE = 'DELETE'
const GET = 'GET'

/** One row per exported function: the route table of plan.md § API contracts, as the client sends it. */
const ROWS: Row[] = [
  // Hosts
  { name: 'listHosts', call: () => api.listHosts(), method: GET, url: '/hosts' },
  { name: 'getHost', call: () => api.getHost('crm', 'deal', 'd 1'), method: GET, url: '/hosts/crm/deal/d%201' },
  {
    name: 'listLinkableMeetings',
    call: () => api.listLinkableMeetings('crm', 'deal', 'd1', { q: 'kick', page: 2 }),
    method: GET,
    url: '/hosts/crm/deal/d1/linkable-meetings?q=kick&page=2',
  },
  {
    name: 'listHostMeetings',
    call: () => api.listHostMeetings('crm', 'deal', 'd1', { page: 3 }),
    method: GET,
    url: '/hosts/crm/deal/d1/meetings?page=3',
  },
  // Meetings
  {
    name: 'listMeetings',
    call: () => api.listMeetings({ q: 'plan', role: 'creator', status: 'ready', hostApp: 'crm', page: 2 }),
    method: GET,
    url: '/meetings?q=plan&role=creator&status=ready&hostApp=crm&page=2',
  },
  {
    name: 'createMeeting',
    call: () => api.createMeeting({ title: 'Kick-off', format: 'online', language: 'en', source: 'recorded' }),
    method: POST,
    url: '/meetings',
    body: { title: 'Kick-off', format: 'online', language: 'en', source: 'recorded' },
  },
  { name: 'getMeeting', call: () => api.getMeeting('m1'), method: GET, url: '/meetings/m1' },
  {
    name: 'updateMeeting',
    call: () => api.updateMeeting('m1', { host: null }),
    method: PATCH,
    url: '/meetings/m1',
    body: { host: null },
  },
  { name: 'deleteMeeting', call: () => api.deleteMeeting('m1'), method: DELETE, url: '/meetings/m1' },
  {
    name: 'replaceParticipants',
    call: () =>
      api.replaceParticipants('m1', [{ userId: 'u1' }, { name: 'Eve', organisation: 'Acme', email: 'eve@acme.example' }]),
    method: PUT,
    url: '/meetings/m1/participants',
    body: { participants: [{ userId: 'u1' }, { name: 'Eve', organisation: 'Acme', email: 'eve@acme.example' }] },
  },
  {
    name: 'confirmConsent',
    call: () => api.confirmConsent('m1', '2026-11-01'),
    method: POST,
    url: '/meetings/m1/consent',
    body: { noticeVersion: '2026-11-01' },
  },
  {
    name: 'retryHostNotice',
    call: () => api.retryHostNotice('m1'),
    method: POST,
    url: '/meetings/m1/host-notice/retry',
  },
  // Capture
  { name: 'startRecording', call: () => api.startRecording('m1'), method: POST, url: '/meetings/m1/recording/start' },
  {
    name: 'confirmChunk',
    call: () => api.confirmChunk('m1', 4, { sessionId: 's1', durationMs: 10000, capturedMs: 50000 }),
    method: POST,
    url: '/meetings/m1/recording/chunks/4/confirm',
    body: { sessionId: 's1', durationMs: 10000, capturedMs: 50000 },
  },
  {
    name: 'mintChunkUploadUrl',
    call: () => api.mintChunkUploadUrl('m1', 4, 's1'),
    method: POST,
    url: '/meetings/m1/recording/chunks/4/upload-url',
    body: { sessionId: 's1' },
  },
  {
    name: 'sendHeartbeat',
    call: () => api.sendHeartbeat('m1', { sessionId: 's1', paused: true, capturedMs: 1000 }),
    method: POST,
    url: '/meetings/m1/recording/heartbeat',
    body: { sessionId: 's1', paused: true, capturedMs: 1000 },
  },
  {
    name: 'stopRecording',
    call: () => api.stopRecording('m1', { sessionId: 's1', lastSeq: 9 }),
    method: POST,
    url: '/meetings/m1/recording/stop',
    body: { sessionId: 's1', lastSeq: 9 },
  },
  {
    name: 'processInterrupted',
    call: () => api.processInterrupted('m1'),
    method: POST,
    url: '/meetings/m1/recording/process',
  },
  {
    name: 'discardRecording',
    call: () => api.discardRecording('m1'),
    method: POST,
    url: '/meetings/m1/recording/discard',
  },
  {
    name: 'requestUpload',
    call: () => api.requestUpload('m1', { contentType: 'audio/mpeg', sizeBytes: 1234 }),
    method: POST,
    url: '/meetings/m1/upload',
    body: { contentType: 'audio/mpeg', sizeBytes: 1234 },
  },
  { name: 'confirmUpload', call: () => api.confirmUpload('m1'), method: POST, url: '/meetings/m1/upload/confirm' },
  {
    name: 'saveText',
    call: () => api.saveText('m1', 'hello'),
    method: PUT,
    url: '/meetings/m1/text',
    body: { text: 'hello' },
  },
  { name: 'retryProcessing', call: () => api.retryProcessing('m1'), method: POST, url: '/meetings/m1/retry' },
  { name: 'getAudioUrl', call: () => api.getAudioUrl('m1'), method: GET, url: '/meetings/m1/audio' },
  { name: 'deleteAudio', call: () => api.deleteAudio('m1'), method: DELETE, url: '/meetings/m1/audio' },
  // Transcript
  {
    name: 'getTranscript',
    call: () => api.getTranscript('m1'),
    method: GET,
    url: '/meetings/m1/transcript',
    reply: { version: 1, segments: [], speakers: [], parts: [], gaps: [], separateLabels: false },
  },
  {
    name: 'editSegment',
    call: () => api.editSegment('m1', 'seg1', 3, 'fixed'),
    method: PATCH,
    url: '/meetings/m1/transcript/segments/seg1',
    body: { text: 'fixed' },
    ifMatch: '"3"',
  },
  {
    name: 'setSpeaker',
    call: () => api.setSpeaker('m1', 'spk1', { text: 'Ada' }),
    method: PUT,
    url: '/meetings/m1/transcript/speakers/spk1',
    body: { text: 'Ada' },
  },
  {
    name: 'separateSpeaker',
    call: () => api.separateSpeaker('m1', 'k1'),
    method: POST,
    url: '/meetings/m1/transcript/speakers/k1/separate',
    reply: { speakers: [] },
  },
  {
    name: 'dismissGap',
    call: () => api.dismissGap('m1', { startMs: 1000, endMs: 70_000 }),
    method: POST,
    url: '/meetings/m1/transcript/gaps/dismiss',
    body: { startMs: 1000, endMs: 70_000 },
    reply: { gaps: [] },
  },
  // Summaries
  // Folders (ADR 20261113-personal-meeting-folders)
  { name: 'listFolders', call: () => api.listFolders(), method: GET, url: '/folders' },
  {
    name: 'createFolder',
    call: () => api.createFolder('Clients'),
    method: POST,
    url: '/folders',
    body: { name: 'Clients' },
  },
  {
    name: 'renameFolder',
    call: () => api.renameFolder('f1', 'ACME'),
    method: PATCH,
    url: '/folders/f1',
    body: { name: 'ACME' },
  },
  { name: 'deleteFolder', call: () => api.deleteFolder('f1'), method: DELETE, url: '/folders/f1' },
  {
    name: 'fileMeeting',
    call: () => api.fileMeeting('m1', null),
    method: PUT,
    url: '/meetings/m1/folder',
    body: { folderId: null },
  },
  { name: 'getNotes', call: () => api.getNotes('m1'), method: GET, url: '/meetings/m1/notes' },
  {
    name: 'saveNotes',
    call: () => api.saveNotes('m1', 0, { type: 'doc', content: [] }),
    method: PUT,
    url: '/meetings/m1/notes',
    body: { content: { type: 'doc', content: [] } },
    ifMatch: '"0"',
  },
  { name: 'getAgenda', call: () => api.getAgenda('m1'), method: GET, url: '/meetings/m1/agenda' },
  {
    name: 'saveAgenda',
    call: () =>
      api.saveAgenda('m1', 3, [
        { id: 'p1', title: 'Budget', note: null },
        { title: 'Hiring', note: 'Q3' },
      ]),
    method: PUT,
    url: '/meetings/m1/agenda',
    body: {
      points: [
        { id: 'p1', title: 'Budget', note: null },
        { title: 'Hiring', note: 'Q3' },
      ],
    },
    ifMatch: '"3"',
  },
  {
    name: 'setAgendaPointCovered',
    call: () => api.setAgendaPointCovered('m1', 'p/1', true),
    method: PUT,
    url: '/meetings/m1/agenda/points/p%2F1/covered',
    body: { covered: true },
  },
  { name: 'getAttachments', call: () => api.getAttachments('m1'), method: GET, url: '/meetings/m1/attachments' },
  {
    name: 'requestAttachmentUpload',
    call: () => api.requestAttachmentUpload('m1', { name: 'a.pdf', contentType: 'application/pdf', sizeBytes: 3 }),
    method: POST,
    url: '/meetings/m1/attachments/files',
    body: { name: 'a.pdf', contentType: 'application/pdf', sizeBytes: 3 },
  },
  {
    name: 'confirmAttachment',
    call: () => api.confirmAttachment('m1', 'a/1'),
    method: POST,
    url: '/meetings/m1/attachments/a%2F1/confirm',
  },
  {
    name: 'addAttachmentLink',
    call: () => api.addAttachmentLink('m1', { url: 'https://a.b', label: 'x' }),
    method: POST,
    url: '/meetings/m1/attachments/links',
    body: { url: 'https://a.b', label: 'x' },
  },
  {
    name: 'getAttachmentDownload',
    call: () => api.getAttachmentDownload('m1', 'a1'),
    method: GET,
    url: '/meetings/m1/attachments/a1/download',
  },
  {
    name: 'deleteAttachment',
    call: () => api.deleteAttachment('m1', 'a1'),
    method: DELETE,
    url: '/meetings/m1/attachments/a1',
    reply: undefined,
  },
  { name: 'listSummaries', call: () => api.listSummaries('m1'), method: GET, url: '/meetings/m1/summaries' },
  {
    name: 'generateSummary',
    call: () => api.generateSummary('m1', { templateId: 't1', language: 'it' }),
    method: POST,
    url: '/meetings/m1/summaries',
    body: { templateId: 't1', language: 'it' },
  },
  {
    name: 'suggestMeetingTitle',
    call: () => api.suggestMeetingTitle('m1'),
    method: POST,
    url: '/meetings/m1/title-suggestion',
  },
  {
    name: 'regenerateSummary',
    call: () => api.regenerateSummary('m1', 's1'),
    method: POST,
    url: '/meetings/m1/summaries/s1/regenerate',
  },
  {
    name: 'retrySummary',
    call: () => api.retrySummary('m1', 's1'),
    method: POST,
    url: '/meetings/m1/summaries/s1/retry',
  },
  {
    name: 'editSummary',
    call: () => api.editSummary('m1', 's1', 2, [{ heading: 'Decisions', body: 'None' }]),
    method: PATCH,
    url: '/meetings/m1/summaries/s1',
    body: { sections: [{ heading: 'Decisions', body: 'None' }] },
    ifMatch: '"2"',
  },
  {
    name: 'deleteSummary',
    call: () => api.deleteSummary('m1', 's1'),
    method: DELETE,
    url: '/meetings/m1/summaries/s1',
  },
  // Templates
  {
    name: 'listTemplates',
    call: () => api.listTemplates({ meetingId: 'm1' }),
    method: GET,
    url: '/templates?meetingId=m1',
  },
  {
    name: 'createTemplate',
    call: () =>
      api.createTemplate({
        scope: 'shared',
        name: 'Weekly',
        sections: [{ heading: 'Notes', instruction: 'Key points' }],
      }),
    method: POST,
    url: '/templates',
    body: { scope: 'shared', name: 'Weekly', sections: [{ heading: 'Notes', instruction: 'Key points' }] },
  },
  {
    name: 'updateTemplate',
    call: () => api.updateTemplate('t1', 5, { name: 'Renamed' }),
    method: PATCH,
    url: '/templates/t1',
    body: { name: 'Renamed' },
    ifMatch: '"5"',
  },
  { name: 'deleteTemplate', call: () => api.deleteTemplate('t1'), method: DELETE, url: '/templates/t1' },
  {
    name: 'duplicateTemplate',
    call: () => api.duplicateTemplate('t1', 'it'),
    method: POST,
    url: '/templates/t1/duplicate',
    body: { language: 'it' },
  },
  // Conversation
  { name: 'getConversation', call: () => api.getConversation('m1'), method: GET, url: '/meetings/m1/conversation' },
  {
    name: 'askQuestion',
    call: () => api.askQuestion('m1', 'What was decided?'),
    method: POST,
    url: '/meetings/m1/conversation/questions',
    body: { question: 'What was decided?' },
  },
  {
    name: 'retryQuestion',
    call: () => api.retryQuestion('m1', 'q1'),
    method: POST,
    url: '/meetings/m1/conversation/questions/q1/retry',
  },
  {
    name: 'clearConversation',
    call: () => api.clearConversation('m1'),
    method: DELETE,
    url: '/meetings/m1/conversation',
  },
  // Scheduling (specs/20261126-meeting-scheduling)
  { name: 'getCalendarPreflight', call: () => api.getCalendarPreflight(), method: GET, url: '/calendar/v1/preflight' },
  {
    name: 'scheduleMeeting',
    call: () => api.scheduleMeeting(SCHEDULE_INPUT, 'key-1'),
    method: POST,
    url: '/meetings/schedule',
    body: SCHEDULE_INPUT,
    headers: { 'Idempotency-Key': 'key-1' },
  },
  {
    name: 'addMeetingToCalendar',
    call: () => api.addMeetingToCalendar('m 1', SCHEDULE_FIELDS, 'key-2'),
    method: POST,
    url: '/meetings/m%201/schedule',
    body: SCHEDULE_FIELDS,
    headers: { 'Idempotency-Key': 'key-2' },
  },
  {
    name: 'updateSchedule',
    call: () => api.updateSchedule('m1', 3, { title: 'Moved', plannedStart: '2026-12-02T09:00:00.000Z' }),
    method: PATCH,
    url: '/meetings/m1/schedule',
    body: { title: 'Moved', plannedStart: '2026-12-02T09:00:00.000Z' },
    ifMatch: '"s3"',
  },
  { name: 'cancelMeeting', call: () => api.cancelMeeting('m1'), method: POST, url: '/meetings/m1/cancel' },
  {
    name: 'getScheduleState',
    call: () => api.getScheduleState('m1'),
    method: GET,
    url: '/meetings/m1/schedule-state',
  },
  {
    name: 'lookupMeetings',
    call: () => api.lookupMeetings(['m1', 'm2']),
    method: POST,
    url: '/meetings/lookup',
    body: { ids: ['m1', 'm2'] },
  },
  {
    name: 'getInviteeCandidates',
    call: () => api.getInviteeCandidates('crm', 'deal', 'd 1'),
    method: GET,
    url: '/hosts/crm/deal/d%201/invitee-candidates',
  },
  {
    name: 'listCalendarEvents',
    call: () => api.listCalendarEvents('2026-11-30T00:00:00+01:00', '2026-12-07T00:00:00+01:00'),
    method: GET,
    url: '/calendar/v1/events?from=2026-11-30T00%3A00%3A00%2B01%3A00&to=2026-12-07T00%3A00%3A00%2B01%3A00',
  },
  {
    name: 'getAvailability',
    call: () => api.getAvailability({ from: '2026-12-01T06:00:00.000Z', to: '2026-12-01T19:00:00.000Z', userIds: ['u1', 'u2'] }),
    method: POST,
    url: '/calendar/v1/availability',
    body: { from: '2026-12-01T06:00:00.000Z', to: '2026-12-01T19:00:00.000Z', userIds: ['u1', 'u2'] },
  },
  // Erase
  {
    name: 'listEraseMeetings',
    call: () => api.listEraseMeetings({ q: 'old', creatorId: 'u1', from: '2026-01-01', to: '2026-02-01', page: 2 }),
    method: GET,
    url: '/erase/meetings?q=old&creatorId=u1&from=2026-01-01&to=2026-02-01&page=2',
  },
]

describe('every exported function is covered by this table', () => {
  it('lists each function of the client exactly once (a new route without a row fails here)', () => {
    const exported = Object.keys(api).filter((key) => typeof api[key as keyof typeof api] === 'function')
    const withRows = ROWS.map((row) => row.name)
    // Not routes: the directory is tested below, and the two scheduling helpers are pure functions.
    const notRoutes = ['listDirectory', 'scheduleEntityTag', 'scheduleStateEtag', 'newIdempotencyKey']
    expect(withRows.sort()).toEqual([...exported.filter((name) => !notRoutes.includes(name))].sort())
  })
})

describe('the plan route table', () => {
  it.each(ROWS)('$name sends $method $url', async ({ call, method, url, body, ifMatch, reply, headers: extra }) => {
    if (reply !== undefined) {
      vi.mocked(apiFetch).mockImplementation(async () => new Response(JSON.stringify(reply), { status: 200 }))
    }
    await call()
    const [target, init] = vi.mocked(apiFetch).mock.calls[0]! as [string, RequestInit | undefined]
    expect(target).toBe(`http://meetings-api.test${url}`)
    expect(init?.method ?? 'GET').toBe(method)
    if (body !== undefined) expect(JSON.parse(init!.body as string)).toEqual(body)
    else expect(init?.body).toBeUndefined()
    const headers = (init?.headers ?? {}) as Record<string, string>
    expect(headers['If-Match']).toBe(ifMatch)
    for (const [name, value] of Object.entries(extra ?? {})) expect(headers[name]).toBe(value)
  })

  it('answers with the parsed JSON body', async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify({ id: 'm1' }), { status: 200 }))
    await expect(api.getMeeting('m1')).resolves.toEqual({ id: 'm1' })
  })

  it('a transcript from a backend that predates plan H-6 reads as no gaps, no separate labels, no parts', async () => {
    vi.mocked(apiFetch).mockResolvedValue(
      new Response(
        JSON.stringify({
          version: 2,
          segments: [
            { id: 's1', ordinal: 1, startMs: 0, endMs: 1, speakerKey: 'a', text: 'Hi', edited: false, version: 1 },
          ],
          speakers: [{ key: 'a', label: { kind: 'default', index: 1 } }],
        }),
        { status: 200 },
      ),
    )
    const transcript = await api.getTranscript('m1')
    expect(transcript.gaps).toEqual([])
    expect(transcript.separateLabels).toBe(false)
    expect(transcript.parts).toEqual([])
    expect(transcript.segments[0]!.part).toBeNull()
    expect(transcript.speakers[0]).toMatchObject({ parts: [], joined: false })
  })

  it('a bodyless 204 (delete) resolves undefined', async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response(null, { status: 204 }))
    await expect(api.deleteMeeting('m1')).resolves.toBeUndefined()
  })

  it('passes the AbortSignal of a read through to apiFetch', async () => {
    const controller = new AbortController()
    await api.getMeeting('m1', { signal: controller.signal })
    expect((vi.mocked(apiFetch).mock.calls[0]![1] as RequestInit).signal).toBe(controller.signal)
  })

  it('encodes every path segment taken from data (an id with a slash cannot change the route)', async () => {
    await api.getMeeting('a/../b')
    expect(vi.mocked(apiFetch).mock.calls[0]![0]).toBe('http://meetings-api.test/meetings/a%2F..%2Fb')
  })
})

describe('listTemplates sends the UI language so built-ins come back localised (AC-8.5)', () => {
  it('as Accept-Language, taken from the resolved locale', async () => {
    await api.listTemplates({}, { language: 'it' })
    const init = vi.mocked(apiFetch).mock.calls[0]![1] as RequestInit
    expect((init.headers as Record<string, string>)['Accept-Language']).toBe('it')
  })

  it('defaults to the page language (English under the test browser)', async () => {
    await api.listTemplates({})
    const init = vi.mocked(apiFetch).mock.calls[0]![1] as RequestInit
    expect((init.headers as Record<string, string>)['Accept-Language']).toBe('en')
  })
})

describe('listDirectory (the participant picker, plan G9)', () => {
  it('reads auth, not meetings-api', async () => {
    await api.listDirectory()
    expect(vi.mocked(apiFetch).mock.calls[0]![0]).toBe('http://auth.test/authz/users/directory')
  })

  it('never narrows by appId: a participant needs no tool grant (AC-10.4)', async () => {
    await api.listDirectory()
    expect(String(vi.mocked(apiFetch).mock.calls[0]![0])).not.toContain('appId')
  })
})

describe('scheduling requests (specs/20261126-meeting-scheduling)', () => {
  const headersOf = (index = 0) => (vi.mocked(apiFetch).mock.calls[index]![1] as RequestInit).headers as Record<string, string>

  it('both schedule POSTs send the Idempotency-Key, and no other precondition', async () => {
    await api.scheduleMeeting(SCHEDULE_INPUT, 'k-a')
    await api.addMeetingToCalendar('m1', SCHEDULE_FIELDS, 'k-b')
    expect(headersOf(0)).toEqual({ 'Content-Type': 'application/json', 'Idempotency-Key': 'k-a' })
    expect(headersOf(1)).toEqual({ 'Content-Type': 'application/json', 'Idempotency-Key': 'k-b' })
  })

  it('refuses to send a schedule POST without a key: a retry could then create the meeting twice (AC-1.6)', () => {
    expect(() => api.scheduleMeeting(SCHEDULE_INPUT, '')).toThrow(/Idempotency-Key/)
    expect(() => api.addMeetingToCalendar('m1', SCHEDULE_FIELDS, '   ')).toThrow(/Idempotency-Key/)
    expect(apiFetch).not.toHaveBeenCalled()
  })

  it('newIdempotencyKey gives a fresh UUID each time', () => {
    const [a, b] = [api.newIdempotencyKey(), api.newIdempotencyKey()]
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(a).not.toBe(b)
  })

  it('a change carries If-Match "s<schedule.version>" taken from the body, never from a header (and 0 is a version)', async () => {
    await api.updateSchedule('m1', 0, { title: 'x' })
    expect(headersOf()['If-Match']).toBe('"s0"')
  })

  it('scheduleEntityTag refuses a version that is not a whole non-negative number', () => {
    expect(api.scheduleEntityTag(12)).toBe('"s12"')
    for (const bad of [-1, 1.5, Number.NaN]) expect(() => api.scheduleEntityTag(bad)).toThrow()
  })

  it('a refused schedule reaches the caller as an ApiError with the Problem code (nothing was created)', async () => {
    vi.mocked(apiFetch).mockResolvedValue(
      new Response(JSON.stringify({ type: 'about:blank', title: 'Bad Gateway', status: 502, code: 'calendar_refused' }), {
        status: 502,
      }),
    )
    const error = await api.scheduleMeeting(SCHEDULE_INPUT, 'k').catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 502, code: 'calendar_refused' })
  })

  it('the schedule-state tag is built from the BODY: "s<scheduleVersion>.<lastSyncedAt epoch ms>", .0 when never synced', () => {
    const synced = '2026-11-26T08:00:00.000Z'
    expect(api.scheduleStateEtag({ scheduleVersion: 4, lastSyncedAt: synced })).toBe(`"s4.${Date.parse(synced)}"`)
    expect(api.scheduleStateEtag({ scheduleVersion: 0, lastSyncedAt: null })).toBe('"s0.0"')
    // An answer update moves lastSyncedAt with the same version: the tag changes, so a 304 cannot hide it.
    expect(api.scheduleStateEtag({ scheduleVersion: 4, lastSyncedAt: '2026-11-26T08:05:00.000Z' })).not.toBe(
      api.scheduleStateEtag({ scheduleVersion: 4, lastSyncedAt: synced }),
    )
  })

  it('getScheduleState sends If-None-Match built from the previous answer, as a plain header record, and reads the state', async () => {
    const state = { status: 'draft', scheduled: true, scheduleVersion: 4, lastSyncedAt: null }
    vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify(state), { status: 200 }))
    const previous = { scheduleVersion: 3, lastSyncedAt: '2026-11-26T08:00:00.000Z' }
    await expect(api.getScheduleState('m1', previous, { headers: { 'X-Test': '1' } })).resolves.toEqual(state)
    expect(headersOf()).toEqual({ 'x-test': '1', 'If-None-Match': `"s3.${Date.parse(previous.lastSyncedAt)}"` })
  })

  it('the first read sends no If-None-Match', async () => {
    await api.getScheduleState('m1')
    expect(headersOf()).toEqual({})
  })

  it('a 304 from schedule-state is "nothing changed": null, not an error', async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response(null, { status: 304 }))
    await expect(api.getScheduleState('m1', { scheduleVersion: 4, lastSyncedAt: null })).resolves.toBeNull()
  })

  it('any other failure of schedule-state still throws (the polling hook counts it)', async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify({ status: 503, title: 'x', code: 'calendar_unavailable' }), { status: 503 }))
    await expect(api.getScheduleState('m1')).rejects.toMatchObject({ status: 503 })
  })

  it('availability passes the abort signal of a debounced call', async () => {
    const controller = new AbortController()
    await api.getAvailability({ from: 'a', to: 'b', userIds: ['u1'] }, { signal: controller.signal })
    const init = vi.mocked(apiFetch).mock.calls[0]![1] as RequestInit
    expect(init.signal).toBe(controller.signal)
    expect(init.method).toBe('POST')
  })
})

describe('the 422 validation shape (plan § API contracts)', () => {
  it('reaches the caller as errors: [{ field, code }] in ApiError.extras, one entry per invalid field', async () => {
    const body: ScheduleValidationProblem & { status: number; title: string } = {
      status: 422,
      title: 'Unprocessable',
      code: 'validation',
      errors: [
        { field: 'plannedStart', code: 'in_the_past' },
        { field: 'participants[1].email', code: 'invalid' },
      ],
    }
    vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify(body), { status: 422 }))
    const error = (await api.scheduleMeeting(SCHEDULE_INPUT, 'k').catch((caught: unknown) => caught)) as ApiError
    expect(error.code).toBe('validation')
    expect(error.extras['errors']).toEqual(body.errors)
  })
})
