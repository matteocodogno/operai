/**
 * meetingsApi — one typed function per meetings-api route (specs/20261104-meetings plan.md § API
 * contracts), plus the one `auth` read the participant picker needs. No UI, no state: pages and
 * hooks call these; `api.ts` owns the transport, the Problem mapping and `If-Match`.
 *
 * Reads take an optional `init` (an `AbortSignal`). Every id taken from data is path-encoded, so
 * an id can never change the route it is spliced into. Writes of a versioned record
 * (a transcript segment, a summary, a template) take the `version` they were read at and send it
 * as `If-Match` (ADR 20260807-optimistic-concurrency-version-if-match-cas-amends-0004, plan G8). Money does not exist here; durations are integer ms and
 * instants are ISO 8601 strings.
 */
import { resolveLocale } from '@operai/ui'
import { getAuthBaseUrl, getMeetingsApiBaseUrl } from 'shell/session'
import { ApiError, getJson, query, requestJson, sendJson } from './api'
import type {
  Agenda,
  AgendaPointInput,
  Attachment,
  AttachmentList,
  Availability,
  CalendarEvents,
  CalendarPreflight,
  ChunkConfirm,
  ConversationTurn,
  DirectoryUser,
  DerivedStatus,
  EraseRow,
  HostInfo,
  HostRef,
  HostView,
  InviteeCandidates,
  Meeting,
  MeetingFolder,
  MeetingFormat,
  MeetingLanguage,
  MeetingRow,
  MeetingSource,
  Notes,
  NotesDoc,
  Page,
  PresignedPost,
  RecordingStart,
  ScheduleFields,
  ScheduleInput,
  SchedulePatch,
  ScheduleState,
  Speaker,
  Summary,
  SummarySection,
  Template,
  TemplateInput,
  TimeRange,
  Transcript,
  TranscriptSegment,
} from './types'

type Init = RequestInit

const enc = encodeURIComponent
const meetingPath = (id: string) => `/meetings/${enc(id)}`
const hostPath = (app: string, type: string, id: string) => `/hosts/${enc(app)}/${enc(type)}/${enc(id)}`

// ─── Hosts ──────────────────────────────────────────────────────────────────

/** The public part of every registered host: labels (incl. the visibility hint and notice sentence), recommendations. */
export const listHosts = (init?: Init) => getJson<{ items: HostInfo[] }>('/hosts', init)

/** Resolves one host entity as the caller: 422 `host_not_registered` / `host_entity_not_found`, 503 `host_unavailable`. */
export const getHost = (app: string, type: string, id: string, init?: Init) =>
  getJson<{ host: HostView }>(hostPath(app, type, id), init)

/** The caller's own meetings, as creator, that can be linked to this entity (plan G2). */
export const listLinkableMeetings = (
  app: string,
  type: string,
  id: string,
  params: { q?: string; page?: number } = {},
  init?: Init,
) => getJson<Page<MeetingRow>>(`${hostPath(app, type, id)}/linkable-meetings${query(params)}`, init)

/** What the caller may open on this entity; `hostReadersUnavailable` when the host could not be asked (AC-11.2). */
export const listHostMeetings = (app: string, type: string, id: string, params: { page?: number } = {}, init?: Init) =>
  getJson<Page<MeetingRow> & { hostReadersUnavailable?: boolean }>(
    `${hostPath(app, type, id)}/meetings${query(params)}`,
    init,
  )

// ─── Meetings ───────────────────────────────────────────────────────────────

export type MeetingListQuery = {
  q?: string
  role?: 'creator' | 'participant'
  status?: DerivedStatus
  hostApp?: string
  /** One of the caller's folder ids, or `none` (ADR 20261113-personal-meeting-folders). */
  folder?: string
  page?: number
}

export const listMeetings = (params: MeetingListQuery = {}, init?: Init) =>
  getJson<Page<MeetingRow>>(`/meetings${query(params)}`, init)

// ─── Folders (each person's own, ADR 20261113-personal-meeting-folders) ──────────────────────────────────

export const listFolders = (init?: Init) => getJson<{ items: MeetingFolder[] }>('/folders', init)

export const createFolder = (name: string) => sendJson<MeetingFolder>('/folders', 'POST', { name })

export const renameFolder = (id: string, name: string) =>
  sendJson<MeetingFolder>(`/folders/${encodeURIComponent(id)}`, 'PATCH', { name })

export const deleteFolder = (id: string) => sendJson<void>(`/folders/${encodeURIComponent(id)}`, 'DELETE')

/** `null` takes the meeting out of every folder of the caller's. */
export const fileMeeting = (id: string, folderId: string | null) =>
  sendJson<{ folderId: string | null }>(`${meetingPath(id)}/folder`, 'PUT', { folderId })

export type CreateMeetingInput = {
  title: string
  format: MeetingFormat
  /** Defaults to now on the server; may be in the past. */
  startsAt?: string
  language: MeetingLanguage
  source: MeetingSource
  host?: HostRef
  /** The agenda's first points (optional). */
  agenda?: { title: string; note: string | null }[]
}

export const createMeeting = (input: CreateMeetingInput) => sendJson<Meeting>('/meetings', 'POST', input)

export const getMeeting = (id: string, init?: Init) => getJson<Meeting>(meetingPath(id), init)

export type MeetingPatch = {
  title?: string
  startsAt?: string
  format?: MeetingFormat
  language?: MeetingLanguage
  source?: MeetingSource
  /** `null` removes the link (AC-1.7). */
  host?: HostRef | null
  hostVisible?: boolean
}

export const updateMeeting = (id: string, patch: MeetingPatch) => sendJson<Meeting>(meetingPath(id), 'PATCH', patch)

/** 204; 503 `storage_unavailable` means nothing was deleted. */
export const deleteMeeting = (id: string) => sendJson<void>(meetingPath(id), 'DELETE')

/** An Operai person by id, or an external by name; an external's `email` is optional on an unscheduled draft (AC-2.5). */
export type ParticipantInput = { userId: string } | { name: string; organisation?: string; email?: string }

/** A full replace, at most 30 (AC-5.1). */
export const replaceParticipants = (id: string, participants: ParticipantInput[]) =>
  sendJson<Meeting>(`${meetingPath(id)}/participants`, 'PUT', { participants })

export const confirmConsent = (id: string, noticeVersion: string) =>
  sendJson<Meeting>(`${meetingPath(id)}/consent`, 'POST', { noticeVersion })

export const retryHostNotice = (id: string) => sendJson<Meeting>(`${meetingPath(id)}/host-notice/retry`, 'POST')

// ─── Capture ────────────────────────────────────────────────────────────────

export const startRecording = (id: string) => sendJson<RecordingStart>(`${meetingPath(id)}/recording/start`, 'POST')

export const confirmChunk = (
  id: string,
  seq: number,
  body: { sessionId: string; durationMs: number; capturedMs?: number },
) => sendJson<ChunkConfirm>(`${meetingPath(id)}/recording/chunks/${seq}/confirm`, 'POST', body)

/** Re-mints the policy of a chunk whose five minutes ran out while the tab was offline. */
export const mintChunkUploadUrl = (id: string, seq: number, sessionId: string) =>
  sendJson<PresignedPost>(`${meetingPath(id)}/recording/chunks/${seq}/upload-url`, 'POST', { sessionId })

export const sendHeartbeat = (id: string, body: { sessionId: string; paused: boolean; capturedMs: number }) =>
  sendJson<void>(`${meetingPath(id)}/recording/heartbeat`, 'POST', body)

/** 202 `processing`, or 409 `chunks_missing { missing }` until 0..lastSeq are all stored. */
export const stopRecording = (id: string, body: { sessionId: string; lastSeq: number }) =>
  sendJson<Meeting>(`${meetingPath(id)}/recording/stop`, 'POST', body)

/** Only from `interrupted` (AC-2.8). */
export const processInterrupted = (id: string) => sendJson<Meeting>(`${meetingPath(id)}/recording/process`, 'POST')

export const discardRecording = (id: string) => sendJson<Meeting>(`${meetingPath(id)}/recording/discard`, 'POST')

export const requestUpload = (id: string, body: { contentType: string; sizeBytes: number }) =>
  sendJson<PresignedPost>(`${meetingPath(id)}/upload`, 'POST', body)

/** 202 `processing`; 422 `upload_rejected { reason }` leaves the meeting a draft (AC-3.2). */
export const confirmUpload = (id: string) => sendJson<Meeting>(`${meetingPath(id)}/upload/confirm`, 'POST')

export const saveText = (id: string, text: string) => sendJson<Meeting>(`${meetingPath(id)}/text`, 'PUT', { text })

export const retryProcessing = (id: string) => sendJson<Meeting>(`${meetingPath(id)}/retry`, 'POST')

/** A 15-minute presigned URL; 409 `audio_unavailable` once the audio is gone. */
export const getAudioUrl = (id: string, init?: Init) =>
  getJson<{ url: string; expiresAt: string }>(`${meetingPath(id)}/audio`, init)

export const deleteAudio = (id: string) => sendJson<Meeting>(`${meetingPath(id)}/audio`, 'DELETE')

// ─── Transcript ─────────────────────────────────────────────────────────────

/**
 * The transcript, with the fields of plan H-6 defaulted when a backend that predates them answers: no
 * gaps, labels not separate, rows with no part, labels not joined. The UI then shows what it always did.
 */
export async function getTranscript(id: string, init?: Init): Promise<Transcript> {
  const body = await getJson<Transcript>(`${meetingPath(id)}/transcript`, init)
  return {
    ...body,
    segments: body.segments.map((segment) => ({ ...segment, part: segment.part ?? null })),
    speakers: body.speakers.map(withParts),
    parts: body.parts ?? [],
    gaps: body.gaps ?? [],
    separateLabels: body.separateLabels ?? false,
  }
}

const withParts = (speaker: Speaker): Speaker => ({
  ...speaker,
  parts: speaker.parts ?? [],
  joined: speaker.joined ?? false,
})

/**
 * "Separate by part" (AC-6.16): the lowest part keeps the key, each further part gets its own. 403 for
 * anyone but the creator or on a frozen meeting, 409 `not_ready` / `not_joined`, 404 for an unknown key.
 * Answers the transcript's whole speaker list.
 */
export async function separateSpeaker(id: string, key: string): Promise<{ speakers: Speaker[] }> {
  const body = await sendJson<{ speakers: Speaker[] }>(
    `${meetingPath(id)}/transcript/speakers/${enc(key)}/separate`,
    'POST',
  )
  return { speakers: body.speakers.map(withParts) }
}

/** "No speech here" (A10): the creator marks a possible gap; the answer is the gaps still open. */
export async function dismissGap(id: string, gap: TimeRange): Promise<{ gaps: TimeRange[] }> {
  return sendJson<{ gaps: TimeRange[] }>(`${meetingPath(id)}/transcript/gaps/dismiss`, 'POST', {
    startMs: gap.startMs,
    endMs: gap.endMs,
  })
}

/** `version` is the segment's own (`If-Match`); the answer bumps the meeting's `transcriptVersion` (AC-6.3, AC-6.8). */
export const editSegment = (id: string, segmentId: string, version: number, text: string) =>
  sendJson<TranscriptSegment>(`${meetingPath(id)}/transcript/segments/${enc(segmentId)}`, 'PATCH', { text }, version)

/** A participant, free text, or `null` to go back to "Speaker n" (AC-6.2). */
export const setSpeaker = (id: string, key: string, value: { participantId: string } | { text: string } | null) =>
  sendJson<Speaker>(`${meetingPath(id)}/transcript/speakers/${enc(key)}`, 'PUT', value)

// ─── Agenda ─────────────────────────────────────────────────────────────────

export const getAgenda = (id: string, init?: Init) => getJson<Agenda>(`${meetingPath(id)}/agenda`, init)

/** The whole list (add, edit, remove, reorder) at `version`: 409 `version_conflict` when someone changed it meanwhile. */
export const saveAgenda = (id: string, version: number, points: AgendaPointInput[]) =>
  sendJson<Agenda>(`${meetingPath(id)}/agenda`, 'PUT', { points }, version)

/** One point's covered mark; no precondition. 404 `agenda_point_not_found` when the point was removed meanwhile. */
export const setAgendaPointCovered = (id: string, pointId: string, covered: boolean) =>
  sendJson<Agenda>(`${meetingPath(id)}/agenda/points/${enc(pointId)}/covered`, 'PUT', { covered })

// ─── Attachments ────────────────────────────────────────────────────────────

export const getAttachments = (id: string, init?: Init) =>
  getJson<AttachmentList>(`${meetingPath(id)}/attachments`, init)

/** 201 with the policy to POST the file to the bucket; 422 `unsupported_type` / `file_too_large`, 409 `too_many_files`. */
export const requestAttachmentUpload = (id: string, file: { name: string; contentType: string; sizeBytes: number }) =>
  sendJson<{ attachmentId: string; upload: PresignedPost }>(`${meetingPath(id)}/attachments/files`, 'POST', file)

/** After the bucket accepted the file: 409 `upload_missing` / `upload_expired`, 422 `upload_mismatch`. */
export const confirmAttachment = (id: string, attachmentId: string) =>
  sendJson<Attachment>(`${meetingPath(id)}/attachments/${enc(attachmentId)}/confirm`, 'POST')

/** 201; 422 `invalid_url`, 409 `too_many_links`. An empty label is left out. */
export const addAttachmentLink = (id: string, body: { url: string; label?: string }) =>
  sendJson<Attachment>(`${meetingPath(id)}/attachments/links`, 'POST', body)

/** A 60-second presigned GET that forces a download; 410 `attachment_expired`, 404 `attachment_not_found`. */
export const getAttachmentDownload = (id: string, attachmentId: string) =>
  getJson<{ url: string; expiresAt: string }>(`${meetingPath(id)}/attachments/${enc(attachmentId)}/download`)

export const deleteAttachment = (id: string, attachmentId: string) =>
  sendJson<void>(`${meetingPath(id)}/attachments/${enc(attachmentId)}`, 'DELETE')

// ─── Notes (the caller's own, private) ──────────────────────────────────────

export const getNotes = (id: string, init?: Init) => getJson<Notes>(`${meetingPath(id)}/notes`, init)

/** Saves the caller's notes at `version` (0 for the first save): 409 `version_conflict` when saved meanwhile elsewhere. */
export const saveNotes = (id: string, version: number, content: NotesDoc) =>
  sendJson<Notes>(`${meetingPath(id)}/notes`, 'PUT', { content }, version)

// ─── Summaries ──────────────────────────────────────────────────────────────

export const listSummaries = (id: string, init?: Init) =>
  getJson<{ items: Summary[] }>(`${meetingPath(id)}/summaries`, init)

/**
 * A title proposed by the AI from the transcript (creator, `ready` with speech); nothing is saved: the caller puts it in
 * the edit field. 409 `not_ready` / `no_speech`, 429 `ai_rate_limited`, 503 `title_suggestion_failed`.
 */
export const suggestMeetingTitle = (id: string) =>
  sendJson<{ title: string }>(`${meetingPath(id)}/title-suggestion`, 'POST')

/** 202 with the new (`generating`) summary; 409 `not_ready` / `no_speech` / `summary_limit` / `agenda_empty`, 429 `ai_rate_limited`. */
export const generateSummary = (
  id: string,
  body: { templateId: string; language: MeetingLanguage; followAgenda?: boolean },
) => sendJson<Summary>(`${meetingPath(id)}/summaries`, 'POST', body)

export const regenerateSummary = (id: string, summaryId: string) =>
  sendJson<Summary>(`${meetingPath(id)}/summaries/${enc(summaryId)}/regenerate`, 'POST')

export const retrySummary = (id: string, summaryId: string) =>
  sendJson<Summary>(`${meetingPath(id)}/summaries/${enc(summaryId)}/retry`, 'POST')

export const editSummary = (id: string, summaryId: string, version: number, sections: SummarySection[]) =>
  sendJson<Summary>(`${meetingPath(id)}/summaries/${enc(summaryId)}`, 'PATCH', { sections }, version)

export const deleteSummary = (id: string, summaryId: string) =>
  sendJson<void>(`${meetingPath(id)}/summaries/${enc(summaryId)}`, 'DELETE')

// ─── Templates ──────────────────────────────────────────────────────────────

/**
 * Recommended-for-the-host first, then personal, shared, built-in (AC-8.5). Built-ins come back in
 * `language` (`Accept-Language`), the page's language unless a caller says otherwise.
 */
export const listTemplates = (
  params: { meetingId?: string } = {},
  options: { language?: MeetingLanguage; signal?: AbortSignal } = {},
) =>
  getJson<{ items: Template[] }>(`/templates${query(params)}`, {
    headers: { 'Accept-Language': options.language ?? resolveLocale() },
    ...(options.signal ? { signal: options.signal } : {}),
  })

export const createTemplate = (input: TemplateInput) => sendJson<Template>('/templates', 'POST', input)

/** `version` is the one `GET /templates` carried (`If-Match`): 428 / 409 `version_conflict` otherwise (plan G8). */
export const updateTemplate = (
  id: string,
  version: number,
  patch: Partial<Pick<TemplateInput, 'name' | 'sections' | 'generalInstructions'>>,
) => sendJson<Template>(`/templates/${enc(id)}`, 'PATCH', patch, version)

export const deleteTemplate = (id: string) => sendJson<void>(`/templates/${enc(id)}`, 'DELETE')

/** A personal copy; for a built-in, in `language` (AC-8.4). */
export const duplicateTemplate = (id: string, language?: MeetingLanguage) =>
  sendJson<Template>(`/templates/${enc(id)}/duplicate`, 'POST', language ? { language } : {})

// ─── Conversation (the caller's own) ────────────────────────────────────────

export const getConversation = (id: string, init?: Init) =>
  getJson<{ turns: ConversationTurn[] }>(`${meetingPath(id)}/conversation`, init)

/** 201 with the turn (`answered` or `failed`; synchronous); 409 `no_speech` / `not_ready`, 429 `ai_rate_limited`. */
export const askQuestion = (id: string, question: string) =>
  sendJson<ConversationTurn>(`${meetingPath(id)}/conversation/questions`, 'POST', { question })

export const retryQuestion = (id: string, turnId: string) =>
  sendJson<ConversationTurn>(`${meetingPath(id)}/conversation/questions/${enc(turnId)}/retry`, 'POST')

export const clearConversation = (id: string) => sendJson<void>(`${meetingPath(id)}/conversation`, 'DELETE')

// ─── Scheduling (specs/20261126-meeting-scheduling plan.md § API contracts) ─────────────────────────────────

/**
 * Whether the caller's Google calendar can be acted on, plus the recording notice in both languages (AC-1.9, AC-3.2).
 * 503 `calendar_unavailable` means the check itself failed (the form's F state), not that the account is refused.
 */
export const getCalendarPreflight = (init?: Init) => getJson<CalendarPreflight>('/calendar/v1/preflight', init)

/**
 * The entity tag a schedule change must carry (`If-Match: "s<n>"`, AC-4.1): `n` is `schedule.version` of the meeting view
 * (or `scheduleVersion` of schedule-state), read from the response BODY, never from the `ETag` header.
 */
export const scheduleEntityTag = (scheduleVersion: number): string => {
  if (!Number.isInteger(scheduleVersion) || scheduleVersion < 0) throw new Error('scheduleVersion must be a non-negative integer')
  return `"s${scheduleVersion}"`
}

/** One key for the life of a form, reset only after a definite failure (AC-1.6): a retry then creates nothing twice. */
export const newIdempotencyKey = (): string => crypto.randomUUID()

/** A POST that must be repeatable: the server answers the same meeting for the same key (200 on a repeat, 201 the first time). */
const postIdempotent = <T>(path: string, body: unknown, idempotencyKey: string): Promise<T> => {
  if (idempotencyKey.trim() === '') throw new Error('An Idempotency-Key is required to schedule a meeting')
  return requestJson<T>(getMeetingsApiBaseUrl(), path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify(body),
  })
}

/**
 * Creates a `draft` meeting and its calendar event in one step (AC-1.4). 422 `validation { errors[] }` and the host / origin
 * / `calendar_not_available` codes, 409 `schedule_in_progress`, 502 `calendar_refused`, 503 `calendar_unavailable`: in every
 * failure nothing was created (AC-1.5), so the same `idempotencyKey` may be sent again.
 */
export const scheduleMeeting = (input: ScheduleInput, idempotencyKey: string) =>
  postIdempotent<Meeting>('/meetings/schedule', input, idempotencyKey)

/** Puts an existing hosted draft in the calendar with the form's current values (AC-7.1); every error of `scheduleMeeting` plus 409 `not_draft` / `already_scheduled` / `no_host`. */
export const addMeetingToCalendar = (id: string, fields: ScheduleFields, idempotencyKey: string) =>
  postIdempotent<Meeting>(`${meetingPath(id)}/schedule`, fields, idempotencyKey)

/**
 * Changes the schedule of a scheduled draft (AC-4.1, AC-4.2). `version` is the meeting's `schedule.version`; it is sent as
 * `If-Match: "s<version>"`: 428 when it is absent, 412 `stale` or 409 `calendar_changed` when the meeting changed
 * meanwhile, 502/503 with nothing changed.
 */
export const updateSchedule = (id: string, version: number, patch: SchedulePatch) =>
  requestJson<Meeting>(getMeetingsApiBaseUrl(), `${meetingPath(id)}/schedule`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'If-Match': scheduleEntityTag(version) },
    body: JSON.stringify(patch),
  })

/** Cancels the event and the meeting (AC-4.3): 409 `not_draft` / `not_scheduled` / `already_cancelled`, 502/503 with nothing changed. */
export const cancelMeeting = (id: string) => sendJson<Meeting>(`${meetingPath(id)}/cancel`, 'POST')

/**
 * The entity tag the server gave a schedule-state answer, rebuilt from its body: `"s<scheduleVersion>.<lastSyncedAt epoch
 * ms>"` (`.0` when never synced), so an answer update, which moves `lastSyncedAt`, still invalidates it.
 */
export const scheduleStateEtag = (state: Pick<ScheduleState, 'scheduleVersion' | 'lastSyncedAt'>): string => {
  const synced = state.lastSyncedAt === null ? Number.NaN : Date.parse(state.lastSyncedAt)
  return `"s${state.scheduleVersion}.${Number.isNaN(synced) ? 0 : synced}"`
}

/**
 * The database's view of a scheduled meeting, for the 60 s poll (AC-5.4). Pass the previous answer as `previous` and the
 * request carries `If-None-Match` built from its body (never from a header): a 304 resolves `null`, nothing changed.
 */
export async function getScheduleState(
  id: string,
  previous?: Pick<ScheduleState, 'scheduleVersion' | 'lastSyncedAt'> | null,
  init: Init = {},
): Promise<ScheduleState | null> {
  // `apiFetch` spreads `init.headers` as a plain record, so a `Headers` instance would be lost: normalise to one.
  const headers: Record<string, string> = Object.fromEntries(new Headers(init.headers))
  if (previous) headers['If-None-Match'] = scheduleStateEtag(previous)
  try {
    return await getJson<ScheduleState>(`${meetingPath(id)}/schedule-state`, { ...init, headers })
  } catch (error) {
    if (error instanceof ApiError && error.status === 304) return null
    throw error
  }
}

/** The titles of the meetings the caller can open; the rest are absent, indistinguishably (task lines, AC-6.6). At most 50 ids. */
export const lookupMeetings = (ids: string[], init?: Init) =>
  requestJson<{ items: { id: string; title: string }[] }>(getMeetingsApiBaseUrl(), '/meetings/lookup', {
    ...init,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  })

/** The host company's contacts that have an email; `none` for a project without a client company (AC-2.2, AC-2.3). */
export const getInviteeCandidates = (app: string, type: string, id: string, init?: Init) =>
  getJson<InviteeCandidates>(`${hostPath(app, type, id)}/invitee-candidates`, init)

/** The caller's own Google events of `[from, to)` (at most 8 days) with the Operai join, and the fallback list (AC-8.2, AC-8.6). */
export const listCalendarEvents = (from: string, to: string, init?: Init) =>
  getJson<CalendarEvents>(`/calendar/v1/events${query({ from, to })}`, init)

/** Free/busy of 1..31 users over `[from, to)` (at most 50 h): busy intervals only, `unknown` per user otherwise (AC-8.4, AC-8.5). */
export const getAvailability = (body: { from: string; to: string; userIds: string[] }, init?: Init) =>
  requestJson<Availability>(getMeetingsApiBaseUrl(), '/calendar/v1/availability', {
    ...init,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

// ─── Erase (capability meeting:erase) ───────────────────────────────────────

/** Title, date and creator only; no content ever (AC-4.7, AC-4.8). Deleting uses `deleteMeeting`. */
export const listEraseMeetings = (
  params: { q?: string; creatorId?: string; from?: string; to?: string; page?: number } = {},
  init?: Init,
) => getJson<Page<EraseRow>>(`/erase/meetings${query(params)}`, init)

// ─── auth: the user directory (participant picker, ADR 20261006-user-directory-endpoint-capability-gated / ADR 20261104-user-directory-gate-meetings-access) ─────

/**
 * Every active user. Deliberately WITHOUT `appId` (plan G9): a participant needs no tool grant
 * (AC-10.4), so everyone must be pickable; ADR 20261101-app-access-check-by-user-id-and-directory-app-filter's filter would hide people without `meetings`.
 */
export const listDirectory = (init?: Init) =>
  requestJson<{ users: DirectoryUser[] }>(getAuthBaseUrl(), '/authz/users/directory', init)
