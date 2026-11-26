/**
 * Test support for every meetings-ui test that talks to meetings-api (specs/20261104-meetings).
 *
 * `fakeApi` is a URL-dispatching stand-in for `shell/session`'s `apiFetch`: each route is
 * `METHOD /path` (a `:name` segment matches any one path segment and arrives in `params`) →
 * a handler answering `{status, body}`. The request reaches the real `lib/meetingsApi.ts` +
 * `lib/api.ts`, so a page test also exercises the request paths, query strings and headers the
 * contract fixes. An exact route beats a parameterised one. An unrouted request is a 404 Problem,
 * which is also what the server answers for "does not exist" and "not visible" (AC-5.3).
 *
 * The fixtures are typed with the wire types of `lib/types.ts`, so a contract change that is not
 * followed here fails the build, not a test at random. Defaults describe the commonest state (a
 * creator's draft); a test overrides exactly the fields it is about.
 */
import { vi } from 'vitest'
import type {
  Availability,
  CalendarEvent,
  CalendarEvents,
  CalendarPreflight,
  ConversationTurn,
  HostInfo,
  HostView,
  InviteeCandidates,
  Meeting,
  MeetingCan,
  EraseRow,
  MeetingRow,
  PersonRef,
  ScheduleState,
  Summary,
  Template,
  Transcript,
  TranscriptSegment,
} from '../lib/types'

export type FakeAnswer = { status: number; body?: unknown; headers?: Record<string, string> }
export type FakeParams = Record<string, string>
export type FakeHandler = (
  url: URL,
  init: RequestInit | undefined,
  params: FakeParams,
) => FakeAnswer | Promise<FakeAnswer>

const compile = (pattern: string): { method: string; regex: RegExp; names: string[]; exact: boolean } => {
  const [method = 'GET', path = ''] = pattern.split(' ')
  const names: string[] = []
  const source = path
    .split('/')
    .map((segment) => {
      if (!segment.startsWith(':')) return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      names.push(segment.slice(1))
      return '([^/]+)'
    })
    .join('/')
  return { method, regex: new RegExp(`^${source}$`), names, exact: names.length === 0 }
}

export function fakeApi(routes: Record<string, FakeHandler>) {
  // Exact routes first, so `GET /meetings/new` is never read as `GET /meetings/:id`.
  const compiled = Object.entries(routes)
    .map(([pattern, handler]) => ({ ...compile(pattern), handler }))
    .sort((a, b) => Number(b.exact) - Number(a.exact))

  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    for (const route of compiled) {
      if (route.method !== method) continue
      const match = route.regex.exec(url.pathname)
      if (!match) continue
      const params = Object.fromEntries(route.names.map((name, index) => [name, decodeURIComponent(match[index + 1]!)]))
      const answer = await route.handler(url, init, params)
      return answer.body === undefined
        ? new Response(null, { status: answer.status, headers: answer.headers })
        : new Response(JSON.stringify(answer.body), { status: answer.status, headers: answer.headers })
    }
    return new Response(JSON.stringify(problem(404, 'not_found')), { status: 404 })
  })
}

/** A Problem JSON body (RFC 7807) with the top-level `code` and any extension members. */
export const problem = (status: number, code?: string, extras: Record<string, unknown> = {}) => ({
  type: 'about:blank',
  title: `Problem ${status}`,
  status,
  ...(code !== undefined ? { code } : {}),
  ...extras,
})

export const page = <T>(items: T[], total = items.length, pageNumber = 1) => ({
  items,
  total,
  page: pageNumber,
  pageSize: 25 as const,
})

// ─── People ─────────────────────────────────────────────────────────────────

export const ADA: PersonRef = { id: 'u-ada', name: 'Ada Lovelace', status: 'active' }
export const GRACE: PersonRef = { id: 'u-grace', name: 'Grace Hopper', status: 'active' }
export const GONE: PersonRef = { id: 'u-gone', name: null, status: 'deleted' }

// ─── Meetings ───────────────────────────────────────────────────────────────

/** Nothing allowed: a read-only participant, a frozen meeting, or an unresolved capability. */
export const CAN_NONE: MeetingCan = {
  edit: false,
  changeSource: false,
  changeLanguage: false,
  manageParticipants: false,
  link: false,
  setVisibility: false,
  capture: false,
  editTranscript: false,
  retryProcessing: false,
  deleteAudio: false,
  deleteMeeting: false,
  summarise: false,
  ask: false,
  retryHostNotice: false,
  editSchedule: false,
  cancel: false,
  addToCalendar: false,
}

/** What a creator holding `meetings:access` may do on a fresh draft. */
export const CAN_CREATOR_DRAFT: MeetingCan = {
  ...CAN_NONE,
  edit: true,
  changeSource: true,
  changeLanguage: true,
  manageParticipants: true,
  link: true,
  capture: true,
  deleteMeeting: true,
}

/** What a creator may do on a ready meeting: everything except capture and the source/language locks. */
export const CAN_CREATOR_READY: MeetingCan = {
  ...CAN_NONE,
  edit: true,
  manageParticipants: true,
  link: true,
  editTranscript: true,
  deleteAudio: true,
  deleteMeeting: true,
  summarise: true,
  ask: true,
}

export const meeting = (overrides: Partial<Meeting> = {}): Meeting => ({
  id: 'm1',
  title: 'Kick-off with Acme',
  startsAt: '2026-11-03T09:30:00.000Z',
  format: 'online',
  status: 'draft',
  host: null,
  summaryCount: 0,
  creator: ADA,
  language: 'en',
  source: 'recorded',
  stage: null,
  failure: null,
  noSpeech: false,
  durationMs: null,
  role: 'creator',
  frozen: false,
  consent: null,
  participants: [],
  hostVisible: false,
  hostVisibleOffered: false,
  audio: { state: 'none' },
  recording: null,
  hostNotice: null,
  transcriptVersion: 1,
  capabilities: 'resolved',
  can: CAN_CREATOR_DRAFT,
  scheduled: false,
  plannedStart: null,
  plannedEnd: null,
  schedule: null,
  cancelled: null,
  ...overrides,
})

/** A ready meeting seen by its creator, with audio kept. */
export const readyMeeting = (overrides: Partial<Meeting> = {}): Meeting =>
  meeting({
    status: 'ready',
    durationMs: 3_600_000,
    consent: { by: ADA, at: '2026-11-03T09:29:00.000Z', noticeVersion: '2026-11-01' },
    audio: { state: 'kept', until: '2026-12-03T09:30:00.000Z' },
    can: CAN_CREATOR_READY,
    ...overrides,
  })

/** A ready meeting seen by an Operai participant: nothing to change, everything to read. */
export const participantMeeting = (overrides: Partial<Meeting> = {}): Meeting =>
  readyMeeting({ role: 'participant', can: CAN_NONE, ...overrides })

export const eraseRow = (overrides: Partial<EraseRow> = {}): EraseRow => ({
  id: 'm1',
  title: 'Kick-off with Acme',
  startsAt: '2026-11-03T09:30:00.000Z',
  creator: ADA,
  status: 'ready',
  scheduled: false,
  plannedEnd: null,
  ...overrides,
})

export const meetingRow = (overrides: Partial<MeetingRow> = {}): MeetingRow => ({
  id: 'm1',
  title: 'Kick-off with Acme',
  startsAt: '2026-11-03T09:30:00.000Z',
  format: 'online',
  status: 'ready',
  host: null,
  role: 'creator',
  summaryCount: 1,
  creator: ADA,
  scheduled: false,
  plannedStart: null,
  plannedEnd: null,
  ...overrides,
})

// ─── Hosts ──────────────────────────────────────────────────────────────────

/** The CRM deal registration as `GET /hosts` serves it (plan § Host integration contract). */
export const crmDealHost: HostInfo = {
  app: 'crm',
  entityType: 'deal',
  labels: {
    en: {
      app: 'CRM',
      entity: 'Deal',
      visibilityHint: 'and can see deal financials',
      noticeFailed: "The deal's activity could not be added",
    },
    it: {
      app: 'CRM',
      entity: 'Opportunità',
      visibilityHint: "e possono vedere i dati economici dell'opportunità",
      noticeFailed: "Non è stato possibile aggiungere l'attività all'opportunità",
    },
  },
  offersHostVisible: true,
  recommendedTemplates: ['builtin:sales-discovery'],
}

export const hostView = (overrides: Partial<HostView> = {}): HostView => ({
  app: 'crm',
  entityType: 'deal',
  entityId: 'd1',
  state: 'open',
  title: 'Acme renewal',
  href: '/crm/deals/d1',
  ...overrides,
})

// ─── Transcript, summaries, templates, conversation ─────────────────────────

export const segment = (overrides: Partial<TranscriptSegment> = {}): TranscriptSegment => ({
  id: 'seg1',
  ordinal: 1,
  startMs: 12_000,
  endMs: 18_000,
  speakerKey: 'spk1',
  part: 1,
  text: 'We agreed to ship on Friday.',
  edited: false,
  version: 1,
  ...overrides,
})

export const transcript = (overrides: Partial<Transcript> = {}): Transcript => ({
  version: 1,
  segments: [
    segment(),
    segment({
      id: 'seg2',
      ordinal: 2,
      startMs: 20_000,
      endMs: 25_000,
      speakerKey: 'spk2',
      text: 'Café review on Monday.',
    }),
  ],
  speakers: [
    { key: 'spk1', label: { kind: 'default', index: 1 }, parts: [1], joined: false },
    { key: 'spk2', label: { kind: 'default', index: 2 }, parts: [1], joined: false },
  ],
  parts: [{ index: 1, startMs: 0, endMs: 600_000 }],
  gaps: [],
  separateLabels: false,
  ...overrides,
})

/**
 * A three-part transcript (G-11, H-1): consecutive parts overlap by 60 s. Part 2 starts at 1 h, part 3
 * at 2 h. Each part's labels are separate (`separateLabels`), the AC-6.15 case.
 */
export const threePartTranscript = (): Transcript =>
  transcript({
    segments: [
      segment({
        id: 'a1',
        ordinal: 1,
        startMs: 0,
        endMs: 5_000,
        speakerKey: 'p1:1',
        part: 1,
        text: 'Opening of part one.',
      }),
      segment({
        id: 'b1',
        ordinal: 2,
        startMs: 3_600_000,
        endMs: 3_620_000,
        speakerKey: 'p2:1',
        part: 2,
        text: 'Start of part two.',
      }),
      segment({
        id: 'c1',
        ordinal: 3,
        startMs: 7_200_000,
        endMs: 7_230_000,
        speakerKey: 'p3:1',
        part: 3,
        text: 'Start of part three.',
      }),
    ],
    speakers: [
      { key: 'p1:1', label: { kind: 'default', index: 1 }, parts: [1], joined: false },
      { key: 'p2:1', label: { kind: 'default', index: 2 }, parts: [2], joined: false },
      { key: 'p3:1', label: { kind: 'default', index: 3 }, parts: [3], joined: false },
    ],
    parts: [
      { index: 1, startMs: 0, endMs: 3_660_000 },
      { index: 2, startMs: 3_600_000, endMs: 7_260_000 },
      { index: 3, startMs: 7_200_000, endMs: 10_800_000 },
    ],
    separateLabels: true,
  })

export const summary = (overrides: Partial<Summary> = {}): Summary => ({
  id: 's1',
  template: { name: 'Sales discovery', source: 'builtin' },
  language: 'en',
  author: ADA,
  status: 'ready',
  sections: [
    { heading: 'Decisions', body: 'Ship on Friday.' },
    { heading: 'Risks', body: 'Not discussed.', notDiscussed: true },
  ],
  edited: false,
  stale: false,
  createdAt: '2026-11-03T11:00:00.000Z',
  version: 1,
  can: { edit: true, delete: true, retry: false },
  ...overrides,
})

export const template = (overrides: Partial<Template> = {}): Template => ({
  id: 't1',
  source: 'personal',
  name: 'Weekly sync',
  sections: [
    { heading: 'Decisions', instruction: 'List what was decided.' },
    { heading: 'Actions', instruction: 'Who does what by when.' },
  ],
  generalInstructions: null,
  recommended: false,
  version: 1,
  ...overrides,
})

export const turn = (overrides: Partial<ConversationTurn> = {}): ConversationTurn => ({
  id: 'q1',
  question: 'When do we ship?',
  status: 'answered',
  answer: {
    text: 'On Friday.',
    notInMeeting: false,
    citations: [{ segmentId: 'seg1', ordinal: 1, startMs: 12_000, speaker: 'Speaker 1' }],
  },
  createdAt: '2026-11-03T11:05:00.000Z',
  ...overrides,
})

// ─── Scheduling (specs/20261126-meeting-scheduling plan.md § API contracts) ─────────────────────

export const PLANNED_START = '2026-12-01T09:00:00.000Z'
export const PLANNED_END = '2026-12-01T10:00:00.000Z'

/** What the creator may do on a scheduled draft: the schedule actions, no "Edit details", no relinking (AC-4.6, AC-4.8). */
export const CAN_CREATOR_SCHEDULED: MeetingCan = {
  ...CAN_NONE,
  changeSource: true,
  // The server never offers the dialog on a scheduled draft: its people change on the schedule page (`editSchedule`).
  manageParticipants: false,
  capture: true,
  deleteMeeting: true,
  editSchedule: true,
  cancel: true,
}

/** A scheduled draft seen by its creator: a host, a colleague who accepted and an external who has not answered. */
export const scheduledMeeting = (overrides: Partial<Meeting> = {}): Meeting =>
  meeting({
    startsAt: PLANNED_START,
    scheduled: true,
    plannedStart: PLANNED_START,
    plannedEnd: PLANNED_END,
    schedule: {
      version: 0,
      plannedStart: PLANNED_START,
      plannedEnd: PLANNED_END,
      timeZone: 'Europe/Rome',
      organiser: ADA,
      following: true,
      lastSyncedAt: '2026-11-26T08:00:00.000Z',
    },
    host: hostView(),
    participants: [
      { id: 'p1', kind: 'operai', person: GRACE, answer: 'accepted' },
      {
        id: 'p2',
        kind: 'external',
        name: 'Marie Curie',
        organisation: 'Acme',
        email: 'marie@acme.example',
        answer: 'noAnswer',
      },
    ],
    can: CAN_CREATOR_SCHEDULED,
    ...overrides,
  })

/** What cancelling leaves: read-only, and only the creator may still delete it (AC-4.7). */
export const cancelledMeeting = (overrides: Partial<Meeting> = {}): Meeting =>
  scheduledMeeting({
    status: 'cancelled',
    cancelled: { at: '2026-11-27T08:00:00.000Z', via: 'creator' },
    can: { ...CAN_NONE, deleteMeeting: true },
    ...overrides,
  })

export const scheduledRow = (overrides: Partial<MeetingRow> = {}): MeetingRow =>
  meetingRow({
    status: 'draft',
    startsAt: PLANNED_START,
    scheduled: true,
    plannedStart: PLANNED_START,
    plannedEnd: PLANNED_END,
    summaryCount: 0,
    ...overrides,
  })

export const preflight = (overrides: Partial<CalendarPreflight> = {}): CalendarPreflight => ({
  calendar: 'available',
  recordingNotice: {
    en: 'This meeting may be recorded.',
    it: 'Questa riunione potrebbe essere registrata.',
  },
  ...overrides,
})

export const scheduleState = (overrides: Partial<ScheduleState> = {}): ScheduleState => ({
  status: 'draft',
  scheduled: true,
  plannedStart: PLANNED_START,
  plannedEnd: PLANNED_END,
  title: 'Kick-off with Acme',
  scheduleVersion: 0,
  lastSyncedAt: '2026-11-26T08:00:00.000Z',
  answers: [
    { participantId: 'p1', answer: 'accepted' },
    { participantId: 'p2', answer: 'noAnswer' },
  ],
  ...overrides,
})

export const inviteeCandidates = (overrides: Partial<Extract<InviteeCandidates, { state: 'ok' }>> = {}): InviteeCandidates => ({
  state: 'ok',
  organisation: 'Acme',
  contacts: [{ key: 'c1', name: 'Marie Curie', email: 'marie@acme.example' }],
  ...overrides,
})

export const calendarEvent = (overrides: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: 'ev1',
  title: 'Dentist',
  start: '2026-12-01T13:00:00.000Z',
  end: '2026-12-01T14:00:00.000Z',
  allDay: false,
  declined: false,
  operai: null,
  ...overrides,
})

export const calendarEvents = (overrides: Partial<CalendarEvents> = {}): CalendarEvents => ({
  google: 'ok',
  events: [calendarEvent()],
  operaiMeetings: [],
  ...overrides,
})

export const availability = (overrides: Partial<Availability> = {}): Availability => ({
  items: [
    { userId: ADA.id, state: 'known', busy: [] },
    { userId: GRACE.id, state: 'known', busy: [{ start: '2026-12-01T09:30:00.000Z', end: '2026-12-01T10:30:00.000Z' }] },
  ],
  ...overrides,
})

const headerOf = (init: RequestInit | undefined, name: string): string | null => new Headers(init?.headers).get(name)

const bodyOf = (init: RequestInit | undefined): unknown =>
  typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined

/**
 * The scheduling routes with the server's contract rules, for a page test to spread into `fakeApi({ ...scheduleRoutes(), … })`
 * and override per route. State is per call: a created meeting is remembered under its `Idempotency-Key`, so the same key
 * answers 200 with the same meeting (AC-1.6) and a different body under it answers 422 `idempotency_key_reused`; a
 * `PATCH …/schedule` needs `If-Match: "s<n>"` (428 without it, 412 `stale` when `n` is not the current version) and bumps it.
 */
export function scheduleRoutes(options: { meeting?: Meeting } = {}): Record<string, FakeHandler> {
  const created = new Map<string, { body: string; meeting: Meeting }>()
  const versions = new Map<string, number>()
  let sequence = 0

  const create = (path: string, init: RequestInit | undefined, build: () => Meeting): FakeAnswer => {
    const key = headerOf(init, 'Idempotency-Key')
    if (key === null || key === '') return { status: 422, body: problem(422, 'validation', { errors: [{ field: 'Idempotency-Key', code: 'required' }] }) }
    const body = JSON.stringify(bodyOf(init))
    const seen = created.get(`${path} ${key}`)
    if (seen !== undefined) {
      return seen.body === body
        ? { status: 200, body: seen.meeting, headers: { ETag: '"s0"' } }
        : { status: 422, body: problem(422, 'idempotency_key_reused') }
    }
    const made = build()
    created.set(`${path} ${key}`, { body, meeting: made })
    versions.set(made.id, 0)
    return { status: 201, body: made, headers: { ETag: '"s0"' } }
  }

  return {
    'GET /calendar/v1/preflight': () => ({ status: 200, body: preflight() }),
    'POST /meetings/schedule': (_url, init) =>
      create('/meetings/schedule', init, () => {
        const input = bodyOf(init) as { title: string; plannedStart: string; plannedEnd: string; host: { app: string; entityType: string; entityId: string } }
        sequence += 1
        return scheduledMeeting({
          id: `m-scheduled-${sequence}`,
          title: input.title,
          startsAt: input.plannedStart,
          plannedStart: input.plannedStart,
          plannedEnd: input.plannedEnd,
        })
      }),
    'POST /meetings/:id/schedule': (url, init, params) =>
      create(url.pathname, init, () => scheduledMeeting({ ...(options.meeting ?? {}), id: params['id']! })),
    'PATCH /meetings/:id/schedule': (_url, init, params) => {
      const id = params['id']!
      const ifMatch = headerOf(init, 'If-Match')
      if (ifMatch === null) return { status: 428, body: problem(428, 'precondition_required') }
      const current = versions.get(id) ?? 0
      if (ifMatch !== `"s${current}"`) return { status: 412, body: problem(412, 'stale') }
      versions.set(id, current + 1)
      const base = options.meeting ?? scheduledMeeting({ id })
      return {
        status: 200,
        // The answer carries the bumped `schedule.version`: the next change is built from it.
        body: {
          ...base,
          ...(bodyOf(init) as object),
          schedule: base.schedule === null ? null : { ...base.schedule, version: current + 1 },
        },
        headers: { ETag: `"s${current + 1}"` },
      }
    },
    'POST /meetings/:id/cancel': (_url, _init, params) => ({
      status: 200,
      body: cancelledMeeting({ id: params['id']! }),
    }),
    'GET /meetings/:id/schedule-state': (_url, init, params) => {
      const version = versions.get(params['id']!) ?? 0
      const state = scheduleState({ scheduleVersion: version })
      // The tag is `"s<scheduleVersion>.<lastSyncedAt epoch ms>"`: the same the client rebuilds from the body.
      const etag = `"s${version}.${Date.parse(state.lastSyncedAt!)}"`
      return headerOf(init, 'If-None-Match') === etag
        ? { status: 304, headers: { ETag: etag } }
        : { status: 200, body: state, headers: { ETag: etag } }
    },
    'POST /meetings/lookup': (_url, init) => {
      const { ids } = bodyOf(init) as { ids: string[] }
      return { status: 200, body: { items: ids.map((id) => ({ id, title: `Meeting ${id}` })) } }
    },
    'GET /hosts/:app/:type/:id/invitee-candidates': () => ({ status: 200, body: inviteeCandidates() }),
    'GET /calendar/v1/events': () => ({ status: 200, body: calendarEvents() }),
    'POST /calendar/v1/availability': () => ({ status: 200, body: availability() }),
  }
}
