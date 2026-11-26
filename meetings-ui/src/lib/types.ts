/**
 * Wire types of meetings-api (specs/20261104-meetings plan.md § API contracts › Conventions).
 *
 * Declarations only, no logic: they mirror the contract so the placeholder cards of T53 can
 * export their final prop types before the data layer (T54) exists. T54 extends this file
 * with the transcript, summary, template, conversation and capture shapes.
 *
 * Instants are ISO 8601 strings; durations are integer milliseconds.
 */

export type PersonRef = { id: string; name: string | null; status: 'active' | 'deleted' | 'unknown' }

export type HostRef = { app: string; entityType: string; entityId: string }

/** A host entity as the caller may see it: `title`/`href` only when `state` is `open`. */
export type HostView = HostRef & {
  state: 'open' | 'closed' | 'missing' | 'unavailable'
  title: string | null
  href: string | null
}

export type Page<T> = { items: T[]; total: number; page: number; pageSize: 25 }

/**
 * `cancelled` is a status of its own (AC-4.7, scheduling plan N5): a scheduled meeting whose event was cancelled
 * from Operai, from Google or by the creator's deactivation. It is read-only and only its creator can delete it.
 */
export type DerivedStatus = 'draft' | 'recording' | 'interrupted' | 'processing' | 'ready' | 'failed' | 'cancelled'

export type MeetingFormat = 'in_person' | 'online'
export type MeetingLanguage = 'en' | 'it'
export type MeetingSource = 'recorded' | 'uploaded' | 'text'

export type PresignedPost = { url: string; fields: Record<string, string>; expiresAt: string }

export type MeetingRow = {
  id: string
  title: string
  startsAt: string
  format: MeetingFormat
  status: DerivedStatus
  host: HostView | null
  role: 'creator' | 'participant'
  summaryCount: number
  creator: PersonRef
  /** A calendar event exists for it (scheduling plan, row additions N7). "Scheduled" is a flag, not a status. */
  scheduled: boolean
  /** The planned range of a scheduled meeting, ISO 8601 with offset; null while unscheduled. */
  plannedStart: string | null
  plannedEnd: string | null
  /** The caller's OWN folder for this meeting (ADR 20261113-personal-meeting-folders); only `GET /meetings` carries it. */
  folderId?: string | null
}

/** One of the caller's own meeting folders (ADR 20261113-personal-meeting-folders). */
export type MeetingFolder = {
  id: string
  name: string
  /** The meetings in it the caller can still open. */
  meetingCount: number
}

/** An invitee's answer to the Google invitation (AC-5.4); `noAnswer` is a value, not an absence. */
export type InviteeAnswer = 'accepted' | 'declined' | 'tentative' | 'noAnswer'

/**
 * `answer` is null while the meeting is unscheduled and for the organiser; an external's `email` is null until one is
 * given (it is optional on an unscheduled draft, AC-2.5). An Operai participant's address is never returned. Both
 * additions are optional in the type: absent reads as null (a server or a fixture that predates scheduling).
 */
export type Participant =
  | { id: string; kind: 'operai'; person: PersonRef; answer?: InviteeAnswer | null }
  | {
      id: string
      kind: 'external'
      name: string
      organisation: string | null
      email?: string | null
      answer?: InviteeAnswer | null
    }

/** What the caller may do on this meeting, decided by the server (plan G1, G5): the UI never re-derives it. */
export type MeetingCan = {
  edit: boolean
  changeSource: boolean
  changeLanguage: boolean
  manageParticipants: boolean
  link: boolean
  setVisibility: boolean
  capture: boolean
  editTranscript: boolean
  retryProcessing: boolean
  deleteAudio: boolean
  deleteMeeting: boolean
  summarise: boolean
  ask: boolean
  retryHostNotice: boolean
  /** Creator, scheduled `draft` (AC-4.1, AC-4.6). */
  editSchedule: boolean
  /** Creator, scheduled `draft` (AC-4.3). */
  cancel: boolean
  /** Creator, hosted `draft` with no event (AC-7.2). */
  addToCalendar: boolean
}

export type Meeting = Omit<MeetingRow, 'role'> & {
  language: MeetingLanguage
  source: MeetingSource
  stage: 'preparing' | 'transcribing' | null
  failure: { code: string } | null
  noSpeech: boolean
  durationMs: number | null
  role: 'creator' | 'participant' | 'host_reader'
  /** null = the creator's identity cannot be checked right now (AC-5.11). */
  frozen: boolean | null
  consent: { by: PersonRef; at: string; noticeVersion: string } | null
  participants: Participant[]
  hostVisible: boolean
  hostVisibleOffered: boolean
  audio: { state: 'kept'; until: string } | { state: 'deleted' } | { state: 'none' }
  /** `lostMs` is creator-only: a lower bound of audio lost while offline, or null when unknown (plan G3). */
  recording: { live: boolean; durationMs: number; lostMs: number | null } | null
  /** Creator only: the host did not accept the last notice (AC-11.9, AC-14.8). */
  hostNotice: { state: 'failed'; event: 'linked' | 'changed' } | null
  transcriptVersion: number
  capabilities: 'resolved' | 'unavailable'
  can: MeetingCan
  /** A calendar event exists for it. A scheduled meeting stays `draft` until it is recorded. */
  scheduled: boolean
  schedule: MeetingSchedule | null
  /** Set once `status` is `cancelled`: when, and by whom (AC-4.7, AC-10.1). */
  cancelled: { at: string; via: 'creator' | 'google' | 'deactivation' } | null
}

/** The calendar side of a scheduled meeting (plan § Meeting view additions). */
export type MeetingSchedule = {
  /**
   * `scheduleVersion`: the precondition of a schedule change (`If-Match: "s<version>"`, built from this field because
   * `requestJson` cannot read the `ETag` header). Bumped by Operai's changes and by Google's.
   */
  version: number
  plannedStart: string
  plannedEnd: string
  /** IANA zone the creator scheduled it in. */
  timeZone: string
  organiser: PersonRef
  /** False once the meeting is no longer `draft`: "The event no longer follows this meeting" (AC-4.6). */
  following: boolean
  /** When the answers were last read from Google; null before the first sync. */
  lastSyncedAt: string | null
}

/** The public part of a host registration, from `GET /hosts` (plan § Host integration contract). */
export type HostLabels = { app: string; entity: string; visibilityHint: string; noticeFailed: string }

export type HostInfo = {
  app: string
  entityType: string
  labels: Record<'en' | 'it', HostLabels>
  offersHostVisible: boolean
  recommendedTemplates: string[]
}

// ─── Capture (plan § API contracts › Capture) ───────────────────────────────

/** `POST …/recording/start`: the session and the policy for seq 0; each confirm returns the next policy. */
export type RecordingStart = {
  sessionId: string
  chunkSeconds: 10
  maxChunkBytes: number
  next: PresignedPost
}

export type ChunkConfirm = { storedChunks: number; durationMs: number; next: PresignedPost }

// ─── Transcript ─────────────────────────────────────────────────────────────

/** `startMs`/`endMs` are null for a text meeting (passages have no time). */
export type TranscriptSegment = {
  id: string
  ordinal: number
  startMs: number | null
  endMs: number | null
  speakerKey: string | null
  /** 1-based transcript part (AC-6.2); null for a text meeting and for rows older than the parts. */
  part: number | null
  text: string
  edited: boolean
  version: number
}

export type SpeakerLabel =
  { kind: 'default'; index: number } | { kind: 'participant'; participantId: string } | { kind: 'text'; text: string }

/**
 * `parts` = the transcript parts the key's segments come from, ascending (`[]` for a text meeting);
 * `joined` = it covers more than one part, matched automatically (AC-6.14, AC-6.16).
 */
export type Speaker = { key: string; label: SpeakerLabel; parts: number[]; joined: boolean }

/**
 * A transcript part (AC-6.2): `index` is 1-based; `startMs`/`endMs` are the audio it covers, in meeting
 * time. Consecutive parts overlap (plan H-1). `[]` for a text meeting or no speech.
 */
export type TranscriptPart = { index: number; startMs: number; endMs: number }

/** A stretch of meeting time where speech may be missing (AC-6.12); ascending, merged, never edited. */
export type TimeRange = { startMs: number; endMs: number }

export type Transcript = {
  version: number
  segments: TranscriptSegment[]
  speakers: Speaker[]
  parts: TranscriptPart[]
  /** `[]` = no notice (AC-6.12). */
  gaps: TimeRange[]
  /** More than one part and at least one label of a later part is separate: the AC-6.15 notice. */
  separateLabels: boolean
}

// ─── Templates ──────────────────────────────────────────────────────────────

export type TemplateSource = 'builtin' | 'shared' | 'personal'

export type TemplateSection = { heading: string; instruction: string }

/** `version` is the `If-Match` precondition of `PATCH /templates/:id` (plan G8). */
export type Template = {
  id: string
  source: TemplateSource
  name: string
  sections: TemplateSection[]
  generalInstructions: string | null
  recommended: boolean
  version: number
}

export type TemplateInput = {
  scope: 'personal' | 'shared'
  name: string
  sections: TemplateSection[]
  generalInstructions?: string
}

// ─── Summaries ──────────────────────────────────────────────────────────────

export type SummaryStatus = 'generating' | 'ready' | 'failed'

/** A `notDiscussed` section carries the server's own text in `body` (AC-7.2). */
export type SummarySection = { heading: string; body: string; notDiscussed?: boolean }

/** `can` is per item (plan G4): the UI never re-derives edit, delete or retry. */
export type Summary = {
  id: string
  template: { name: string; source: TemplateSource }
  language: MeetingLanguage
  author: PersonRef
  status: SummaryStatus
  sections?: SummarySection[]
  edited: boolean
  /** The transcript changed after this summary was made (AC-6.8). */
  stale: boolean
  /** Written by the service from the gaps the summary was made under (AC-7.13); null/absent = none. */
  possiblyIncomplete?: { gaps: TimeRange[] } | null
  /** The agenda the summary followed, as it was when it was asked for; null/absent when it used none. */
  agenda?: AgendaItem[] | null
  createdAt: string
  version: number
  can: { edit: boolean; delete: boolean; retry: boolean }
}

// ─── Conversation ───────────────────────────────────────────────────────────

export type TurnStatus = 'pending' | 'answered' | 'failed'

export type Citation = { segmentId: string; ordinal: number; startMs: number | null; speaker: string | null }

export type ConversationTurn = {
  id: string
  question: string
  status: TurnStatus
  answer: {
    text: string
    notInMeeting: boolean
    citations: Citation[]
    /** The transcript was marked possibly incomplete when this was asked (AC-9.9); absent on older rows. */
    possiblyIncomplete?: boolean
  } | null
  createdAt: string
}

// ─── Erase and the user directory ───────────────────────────────────────────

export type EraseRow = {
  id: string
  title: string
  startsAt: string
  creator: PersonRef
  /** With `scheduled` and `plannedEnd`: what the delete dialog needs for its calendar line (AC-4.4, A8, design F7). */
  status: DerivedStatus
  scheduled: boolean
  plannedEnd: string | null
}

/** `auth GET /authz/users/directory`; called WITHOUT `appId` for participants (plan G9, ADR 20261104-user-directory-gate-meetings-access). */
export type DirectoryUser = { id: string; name: string | null; email: string; entity: string | null }

// ─── Agenda ─────────────────────────────────────────────────────────────────

/** A point as a summary keeps it. */
export type AgendaItem = { title: string; note: string | null }

export type AgendaPoint = AgendaItem & { id: string; covered: boolean }

/** `version` is the If-Match of a list change; a covered mark never changes it. */
export type Agenda = { version: number; points: AgendaPoint[]; can: { edit: boolean } }

/** A point as written: an existing one keeps its `id` (and its covered mark), a new one has none. */
export type AgendaPointInput = { id?: string; title: string; note: string | null }

// ─── Attachments ────────────────────────────────────────────────────────────

export type AttachmentAiContext = 'used' | 'not_supported' | 'too_large' | 'expired' | 'label_only'

export type FileAttachment = {
  id: string
  kind: 'file'
  name: string
  contentType: string
  sizeBytes: number
  addedByUserId: string
  addedAt: string
  expiresAt: string
  expired: boolean
  aiContext: Exclude<AttachmentAiContext, 'label_only'>
}

export type LinkAttachment = {
  id: string
  kind: 'link'
  url: string
  label: string
  addedByUserId: string
  addedAt: string
  aiContext: 'label_only'
}

export type Attachment = FileAttachment | LinkAttachment

export type AttachmentLimits = {
  maxFiles: number
  maxLinks: number
  maxFileBytes: number
  contentTypes: string[]
  aiContentTypes: string[]
}

export type AttachmentList = { attachments: Attachment[]; can: { edit: boolean }; limits: AttachmentLimits }

// ─── Notes ──────────────────────────────────────────────────────────────────

/** The caller's own notes on a meeting: a rich-text document (null and `version` 0 while there are none yet). */
export type NotesDoc = { type: 'doc'; content?: unknown[]; [key: string]: unknown }
export type Notes = { content: NotesDoc | null; version: number; updatedAt: string | null }

// ─── Scheduling (specs/20261126-meeting-scheduling plan.md § API contracts) ─────────────────────

/** `GET /calendar/v1/preflight`: `unavailable` = the account has no usable calendar (AC-1.9); a failed check is a 503. */
export type CalendarPreflight = {
  calendar: 'available' | 'unavailable'
  /** The recording notice in both languages, from the server's one constant (AC-3.2): never written in the UI. */
  recordingNotice: { en: string; it: string }
}

/** One invalid field of a 422 `validation`: the UI maps each `code` to its own message (`participants[2].email`, …). */
export type ScheduleFieldError = { field: string; code: string }

/** The body of a 422 `{ code: "validation", errors: [{ field, code }] }` (it reaches the UI as `ApiError.extras.errors`). */
export type ScheduleValidationProblem = { code: 'validation'; errors: ScheduleFieldError[] }

/** A person invited to a scheduled meeting; the creator is never listed (the server refuses it). */
export type ScheduleParticipantInput =
  | { kind: 'user'; userId: string }
  | { kind: 'external'; name: string; organisation?: string; email: string }

/** The form's values, as `POST /meetings/schedule` and `POST /meetings/{id}/schedule` take them (the host is the first's only). */
export type ScheduleFields = {
  title: string
  format: MeetingFormat
  language: MeetingLanguage
  /** ISO 8601, in the future. */
  plannedStart: string
  /** After `plannedStart`, at most 3 hours later. */
  plannedEnd: string
  /** IANA name of the viewer's zone. */
  timeZone: string
  /** At most 30. */
  participants: ScheduleParticipantInput[]
}

export type ScheduleInput = ScheduleFields & {
  host: HostRef
  /** The task this meeting is scheduled from (AC-1.2). */
  originTaskId?: string
}

/** `PATCH /meetings/{id}/schedule`: only what changed. */
export type SchedulePatch = Partial<ScheduleFields>

/** `GET /meetings/{id}/schedule-state`: the database's view, never Google's; what the polling hook compares. */
export type ScheduleState = {
  status: DerivedStatus
  scheduled: true
  plannedStart: string
  plannedEnd: string
  title: string
  scheduleVersion: number
  lastSyncedAt: string | null
  answers: { participantId: string; answer: InviteeAnswer }[]
}

/** `GET /hosts/{app}/{type}/{id}/invitee-candidates`: the host company's contacts with an email (AC-2.2, AC-2.3). */
export type InviteeCandidates =
  | { state: 'ok'; organisation: string; contacts: { key: string; name: string; email: string }[] }
  | { state: 'none' }

/** One event of the viewer's own Google calendar; `operai` only when the viewer can open the meeting (AC-8.3). */
export type CalendarEvent = {
  id: string
  title: string
  start: string
  end: string
  allDay: boolean
  declined: boolean
  operai: { meetingId: string; host: HostView | null } | null
}

/** `GET /calendar/v1/events`: `google` says whether `events` is Google's answer; `operaiMeetings` is the fallback (AC-8.6). */
export type CalendarEvents = {
  google: 'ok' | 'unavailable' | 'not_available'
  events: CalendarEvent[]
  operaiMeetings: MeetingRow[]
}

export type BusyInterval = { start: string; end: string }

/** One person's free/busy: busy intervals only, never what the events are (AC-8.4); `unknown` for any reason (AC-8.5). */
export type AvailabilityItem = { userId: string; state: 'known'; busy: BusyInterval[] } | { userId: string; state: 'unknown' }

export type Availability = { items: AvailabilityItem[] }
