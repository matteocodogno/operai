import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router'
import {
  Banner,
  Button,
  Card,
  ErrorSummary,
  FactList,
  Icon,
  PageHeader,
  Skeleton,
  StatePanel,
  VisuallyHidden,
  focusFirstInvalid,
  resolveLocale,
} from '@operai/ui'
import { HostProblemFrame } from '../components/meetingForm/HostProblemFrame'
import { MeetingBasicsFields, TITLE_MAX } from '../components/meetingForm/MeetingBasicsFields'
import { HOST_NOT_FOUND_CODES, useHostLookup } from '../components/meetingForm/useHostLookup'
import { LoadFailure, StaleWriteBanner } from '../components/LoadState'
import PermissionDenied from '../components/PermissionDenied'
import { AvailabilityCard } from '../components/schedule/AvailabilityCard'
import { InvitationCard } from '../components/schedule/InvitationCard'
import {
  EMAIL_MAX,
  EMAIL_PATTERN,
  MAX_PARTICIPANTS,
  PARTICIPANT_EMAIL_ID,
  ParticipantsEditor,
} from '../components/schedule/ParticipantsEditor'
import type { ParticipantRow } from '../components/schedule/ParticipantsEditor'
import { END_ID, MAX_DURATION_MS, START_ID, WhenCard } from '../components/schedule/WhenCard'
import { useResource } from '../hooks/useResource'
import { ApiError } from '../lib/api'
import { codeOf, statusOf } from '../lib/errors'
import { describeHost, suiteLinkProps, useHosts } from '../lib/hostLinks'
import {
  addMeetingToCalendar,
  getCalendarPreflight,
  getInviteeCandidates,
  getMeeting,
  newIdempotencyKey,
  scheduleMeeting,
  updateSchedule,
} from '../lib/meetingsApi'
import { scheduleErrorMessage, scheduleFailureOf } from '../lib/scheduleErrors'
import type { ScheduleFailure } from '../lib/scheduleErrors'
import type {
  HostRef,
  Meeting,
  MeetingFormat,
  MeetingLanguage,
  Participant,
  ScheduleFields,
  ScheduleInput,
  SchedulePatch,
  ScheduleParticipantInput,
} from '../lib/types'
import { strings } from '../strings'
import * as shellSession from 'shell/session'
import { navigateSuite } from 'shell/session'

// What this page hands to the meeting page it navigates to: a flag in the history state (no query parameter to bookmark,
// gone on reload). `meetingScheduled` (a new meeting, or an existing one added to the calendar) lets the meeting page say
// "Meeting scheduled. Google Calendar sends the invitations."; `meetingScheduleUpdated` (an edit was saved) lets it say
// "Schedule updated. Google sends the update to the invitees." (strings.schedule.saved.updated).
declare module '@tanstack/react-router' {
  interface HistoryState {
    meetingScheduled?: boolean
    meetingScheduleUpdated?: boolean
  }
}

/** `new`: from a host record; `add`: an existing hosted draft gets its event (US-7); `edit`: a scheduled draft's schedule (US-4). */
type Mode = 'new' | 'add' | 'edit'

const HEADING_ID = 'meetings-schedule-page-heading'

/** What the page names an error by. `participants[i]…` and `other:<field>` carry a name no control of this page has. */
type ErrorKey = string
type ErrorMap = Record<ErrorKey, string>

const TITLE_TEST_ID = 'meetings-schedule-title'

/** The order the summary lists problems in: the order the page shows its controls (Details, When, Participants). */
const rankOf = (key: ErrorKey): number => {
  switch (key) {
    case 'title':
      return 0
    case 'format':
      return 1
    case 'language':
      return 2
    case 'start':
      return 3
    case 'end':
      return 4
    default:
      return key.startsWith('participants') ? 5 : 6
  }
}

const orderedErrors = (errors: ErrorMap): { key: ErrorKey; text: string }[] =>
  Object.entries(errors)
    .map(([key, text]) => ({ key, text }))
    .sort((a, b) => rankOf(a.key) - rankOf(b.key))

const PARTICIPANT_FIELD = /^participants(?:\[(\d+)\](?:\.(\w+))?)?$/

/**
 * One `{ field, code }` of a 422 `validation` as the key of the control it belongs to and the sentence for it (AC-1.3, A2).
 * `plannedStart` / `plannedEnd` are the wire names; the page's controls are `start` / `end`. A pair this page has no sentence
 * for says "Some fields need attention." and is listed in the summary only, so a code the server adds later is never silent.
 * `participantNames[i]` words "Add an email address for <name>"; without it the plain email sentence is used.
 */
function describeFieldError(
  field: string,
  code: string,
  participantNames: readonly string[],
): { key: ErrorKey; text: string } {
  const t = strings.schedule.errors
  const generic = strings.common.fixErrors
  switch (field) {
    case 'title':
      if (code === 'too_long') return { key: 'title', text: strings.newMeeting.errors.titleTooLong }
      return { key: 'title', text: code === 'required' || code === 'invalid' ? strings.newMeeting.errors.titleRequired : generic }
    case 'format':
    case 'language':
      return { key: field, text: generic }
    case 'plannedStart':
      if (code === 'not_in_future') return { key: 'start', text: t.startPast }
      return { key: 'start', text: code === 'required' || code === 'invalid' ? t.startRequired : generic }
    case 'plannedEnd':
      if (code === 'not_after_start') return { key: 'end', text: t.endBeforeStart }
      if (code === 'too_long') return { key: 'end', text: t.tooLong }
      return { key: 'end', text: code === 'required' || code === 'invalid' ? t.endRequired : generic }
    case 'timeZone':
      return { key: `other:${field}`, text: generic }
    default:
      break
  }

  const match = PARTICIPANT_FIELD.exec(field)
  if (match === null) return { key: `other:${field}`, text: generic }
  const [, indexText, sub] = match
  if (indexText === undefined) {
    return { key: 'participants', text: code === 'too_many' ? strings.schedule.participants.limit : generic }
  }
  const index = Number(indexText)
  const key = `participants[${index}]${sub !== undefined ? `.${sub}` : ''}`
  if (code === 'duplicate' || code === 'is_creator') return { key, text: t.alreadyAdded }
  switch (sub) {
    case 'email': {
      const name = participantNames[index]
      return { key, text: code === 'required' && name !== undefined ? t.emailNeeded(name) : t.email }
    }
    case 'name':
      return { key, text: code === 'too_long' ? t.nameTooLong : code === 'required' ? t.nameRequired : generic }
    case 'organisation':
      return { key, text: code === 'too_long' ? t.organisationTooLong : generic }
    default:
      return { key, text: generic }
  }
}

/** The `errors: [{ field, code }]` of a 422 `validation`; malformed entries are skipped (the shape is not ours to trust). */
function validationErrorsOf(error: unknown): { field: string; code: string }[] {
  if (!(error instanceof ApiError) || error.status !== 422 || error.code !== 'validation') return []
  const listed = error.extras['errors']
  if (!Array.isArray(listed)) return []
  return listed.flatMap((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null) return []
    const { field, code } = entry as Record<string, unknown>
    return typeof field === 'string' && field !== '' && typeof code === 'string' ? [{ field, code }] : []
  })
}

/**
 * The host reference of the link that opened this page (`?hostApp=crm&hostType=deal&hostId=…`). An incomplete reference is no
 * reference. The router's search parser reads a numeric-looking value as a number, so values go back through `String`.
 */
const textParam = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '')

const parseHostRef = (search: Record<string, unknown>): HostRef | null => {
  const app = textParam(search['hostApp'])
  const entityType = textParam(search['hostType'])
  const entityId = textParam(search['hostId'])
  return app && entityType && entityId ? { app, entityType, entityId } : null
}

/** A suggested title (`?title=`, the task's subject from a task): only a prefill; blank or over-long is ignored. */
const parseSuggestedTitle = (search: Record<string, unknown>): string | null => {
  const value = textParam(search['title'])
  return value !== '' && value.length <= TITLE_MAX ? value : null
}

const two = (n: number) => String(n).padStart(2, '0')
const toLocalInput = (date: Date) =>
  `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}`

/** Next full hour and one hour after it (design.md S1 §2): the start is always in the future. */
const defaultWindow = () => {
  const first = new Date()
  first.setMinutes(0, 0, 0)
  first.setHours(first.getHours() + 1)
  return { start: toLocalInput(first), end: toLocalInput(new Date(first.getTime() + 60 * 60 * 1000)) }
}

const fetchPreflight = (signal: AbortSignal) => getCalendarPreflight({ signal })

type SessionHook = () => { data: { user?: { id?: string } } | null }

/**
 * The shell's `useSession`, read once. A shell (or a test double) that does not provide it leaves the caller unknown: the
 * page then still works, it only cannot ask for the caller's own availability or keep the caller out of the colleague list.
 */
const useShellSession: SessionHook = (() => {
  try {
    const hook = (shellSession as unknown as { useSession?: SessionHook }).useSession
    if (typeof hook === 'function') return hook
  } catch {
    // The export is not there.
  }
  return () => ({ data: null })
})()

const EMAIL_RULE = new RegExp(EMAIL_PATTERN)

/** The invitees of the request, in row order (the server names a problem by this index). A colleague is an id, never an address. */
const participantInputs = (rows: readonly ParticipantRow[]): ScheduleParticipantInput[] =>
  rows.map((row) =>
    row.kind === 'user'
      ? { kind: 'user', userId: row.userId }
      : {
          kind: 'external',
          name: row.name.trim(),
          ...(row.organisation !== undefined && row.organisation !== '' ? { organisation: row.organisation } : {}),
          email: row.email.trim(),
        },
  )

/** The rows an existing meeting starts the form with (the creator is the organiser, never a row). An external's missing email is an empty field to fill (AC-7.3). */
function rowsOf(meeting: Meeting): ParticipantRow[] {
  return meeting.participants.flatMap((participant: Participant): ParticipantRow[] => {
    const key = `meeting-participant-${participant.id}`
    if (participant.kind === 'operai') {
      if (participant.person.id === meeting.creator.id) return []
      const { person } = participant
      const name =
        person.name ?? (person.status === 'deleted' ? strings.participants.card.deletedUser : strings.participants.card.unknownUser)
      return [{ key, kind: 'user', userId: person.id, name }]
    }
    return [
      {
        key,
        kind: 'external',
        name: participant.name,
        email: participant.email ?? '',
        ...(participant.organisation !== null && participant.organisation !== '' ? { organisation: participant.organisation } : {}),
      },
    ]
  })
}

/** The planned time of a scheduled meeting as the form's `datetime-local` values (the viewer's wall-clock time). */
const windowOf = (meeting: Meeting) =>
  meeting.schedule === null
    ? { start: '', end: '' }
    : { start: toLocalInput(new Date(meeting.schedule.plannedStart)), end: toLocalInput(new Date(meeting.schedule.plannedEnd)) }

const PARTICIPANT_KEY = /^participants\[(\d+)\]/

/** Takes focus to what a participants problem is about: the list's adder, a row's own Email field, else the row's Remove. */
function focusParticipant(form: HTMLFormElement | null, target: ErrorKey): void {
  if (form === null) return
  if (target === 'participants') {
    form.querySelector<HTMLElement>('[data-testid="meetings-schedule-colleague-input"]')?.focus()
    return
  }
  const index = PARTICIPANT_KEY.exec(target)?.[1]
  if (index === undefined) return
  const control =
    document.getElementById(`${PARTICIPANT_EMAIL_ID}${index}`) ?? form.querySelector<HTMLElement>(`[data-participant-index="${index}"]`)
  control?.focus()
}

/** The idempotency key held for the life of the form, and what it was last used for (AC-1.6). */
type HeldKey = { key: string; fingerprint: string; keep: boolean }

/**
 * Whether the server (or Google) said "no" before anything was created: a 4xx (except 409, "this is being scheduled right
 * now": the first request is still running) or a 502 / 503. Anything else (no answer at all, a 500, a gateway timeout) may
 * have created the meeting, so the key must stay and the server decides.
 */
const isDefiniteFailure = (error: unknown): boolean => {
  const status = statusOf(error)
  if (status === null || status === 409) return false
  return (status >= 400 && status < 500) || status === 502 || status === 503
}

/** The page's frame: the section, its heading (one h2) and Back. */
function Frame({ title, back, children }: { title: string; back: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={HEADING_ID} data-testid="meetings-schedule-page">
      <PageHeader title={title} titleId={HEADING_ID} back={back} />
      {children}
    </section>
  )
}

/** Back, in add and edit mode: to the meeting this page changes. */
function MeetingBack({ id }: { id: string }) {
  return (
    <Link to="/m/$id" params={{ id }} className="link" data-testid="meetings-schedule-back">
      <Icon name="arrow-left" /> {strings.schedule.back.meeting}
    </Link>
  )
}

/** The skeleton of a page that is not interactive yet; `label` is the polite status line. */
function LoadingCard({ label }: { label: string }) {
  return (
    <Card title={strings.schedule.details.title} aria-busy="true" data-testid="meetings-schedule-loading">
      <VisuallyHidden live role="status">
        {label}
      </VisuallyHidden>
      <div className="flex flex-col gap-3">
        <Skeleton width={240} height={14} />
        <Skeleton width={320} height={14} />
        <Skeleton width={200} height={14} />
      </div>
    </Card>
  )
}

/**
 * The Schedule meeting page (specs/20261126-meeting-scheduling T42, T44; design.md S1, F1, F2, F4, F5): three modes of one
 * form. New (`/schedule`, from a host record), add to calendar (`/m/$id/schedule` of a hosted draft with no event, AC-7.1)
 * and edit (`/m/$id/schedule` of a scheduled draft, AC-4.1). The two meeting modes load the meeting as the caller and show
 * the form only when the server's `can` says so (AC-4.5, AC-4.6, AC-7.2): anything else is the permission panel.
 */
export default function SchedulePage() {
  const { id } = useParams({ strict: false }) as { id?: string }
  return id === undefined ? <ScheduleForm meeting={null} /> : <MeetingScheduleGate key={id} id={id} />
}

/** Loads the meeting of `/m/$id/schedule` and hands it to the form once the caller may change it. */
function MeetingScheduleGate({ id }: { id: string }) {
  const fetcher = useCallback((signal: AbortSignal) => getMeeting(id, { signal }), [id])
  // No cache key: a reload (after a stale write) goes through `loading`, so the form is rebuilt from the fresh meeting.
  const resource = useResource(fetcher)
  const frame = (content: ReactNode) => (
    <Frame title={strings.meeting.fallbackTitle} back={<MeetingBack id={id} />}>
      {content}
    </Frame>
  )

  if (resource.status === 'loading') return frame(<LoadingCard label={strings.meeting.loading} />)
  const meeting = resource.data
  if (resource.status === 'error' || meeting === null) {
    // Any 403 on the read replaces the page, as on the meeting page: a refusal code is not a retryable warning here.
    if (statusOf(resource.error) === 403) return frame(<PermissionDenied />)
    return frame(<LoadFailure error={resource.error} onRetry={resource.retry} notFound={strings.meeting.notFound} />)
  }
  // The creator of a scheduled draft may edit; the creator of a hosted draft with no event may add it. Nobody else, never later.
  const allowed = meeting.scheduled
    ? meeting.can.editSchedule === true && meeting.schedule !== null
    : meeting.can.addToCalendar === true
  if (!allowed) return frame(<PermissionDenied />)
  return <ScheduleForm meeting={meeting} onReload={resource.retry} />
}

/**
 * The form, new mode (T42) and, with `meeting`, the add-to-calendar and edit modes (T44). The host is looked up as the
 * caller (new mode) or read from the meeting (the other two, read-only: AC-4.8); the calendar preflight answers before the
 * form is interactive, so a refusal never appears after the person typed. In new and add mode one `Idempotency-Key` is held
 * for the life of the form: the same request (a retry after a Google failure, a double click) is sent under the same key and
 * creates one event. Edit mode sends only what changed, under `If-Match: "s<schedule.version>"`; a stale write is the
 * reload banner. Every Google failure keeps every typed value (AC-1.5, AC-4.2).
 */
function ScheduleForm({ meeting, onReload }: { meeting: Meeting | null; onReload?: () => void }) {
  const t = strings.schedule
  const navigate = useNavigate()
  const search = useSearch({ strict: false })
  const existing = meeting !== null
  const mode: Mode = meeting === null ? 'new' : meeting.scheduled ? 'edit' : 'add'
  const schedule = meeting?.schedule ?? null
  // The query of `/schedule` means nothing on a meeting's own page: its host is the meeting's.
  const hostRef = existing ? null : parseHostRef(search)
  const suggestedTitle = existing ? null : parseSuggestedTitle(search)
  const originTaskId = existing ? null : textParam(search['originTask']) || null
  const { lookedUp, problem: lookupProblem, retry: retryHost, names, hostText, markGone } = useHostLookup(hostRef)
  const hosts = useHosts()

  const preflight = useResource(fetchPreflight)
  const callerId = useShellSession().data?.user?.id ?? null

  // The contacts of the host's company (AC-2.2, AC-2.3): asked of the server, offered only when it answers with some.
  const meetingHost = meeting?.host ?? null
  const candidateHost: HostRef | null = existing ? (meetingHost !== null && meetingHost.state === 'open' ? meetingHost : null) : hostRef
  const hostApp = candidateHost?.app ?? null
  const hostType = candidateHost?.entityType ?? null
  const hostId = candidateHost?.entityId ?? null
  const loadCandidates = useCallback(
    (signal: AbortSignal) => getInviteeCandidates(hostApp ?? '', hostType ?? '', hostId ?? '', { signal }),
    [hostApp, hostType, hostId],
  )

  const formRef = useRef<HTMLFormElement>(null)
  const failureRef = useRef<HTMLDivElement>(null)
  const submitting = useRef(false)
  const heldKey = useRef<HeldKey | null>(null)

  // What the form started with: an edit sends only what differs from it.
  const [baseline] = useState(() => {
    const rows = meeting === null ? [] : rowsOf(meeting)
    return {
      rows,
      window: meeting !== null && meeting.scheduled ? windowOf(meeting) : null,
      participants: JSON.stringify(participantInputs(rows)),
    }
  })

  const [timeZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone)
  // `null` until the person types: until then the title is the meeting's, else the suggested one, else the host record's.
  const [titleInput, setTitleInput] = useState<string | null>(null)
  const [format, setFormat] = useState<MeetingFormat>(meeting?.format ?? 'online')
  const [language, setLanguage] = useState<MeetingLanguage>(() => meeting?.language ?? resolveLocale())
  // New: the next full hour. Add to calendar: empty, the person chooses (AC-7.1). Edit: the current planned time.
  const [when, setWhen] = useState(() => (meeting === null ? defaultWindow() : (baseline.window ?? { start: '', end: '' })))
  const [participants, setParticipants] = useState<ParticipantRow[]>(baseline.rows)

  const [errors, setErrors] = useState<ErrorMap>({})
  const [failure, setFailure] = useState<ScheduleFailure | null>(null)
  const [stale, setStale] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [denied, setDenied] = useState(false)
  // The meeting vanished under the form (a 404 on save): the load failure's own "not found" panel.
  const [gone, setGone] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const [focusRequest, setFocusRequest] = useState<{ tick: number; target: ErrorKey | null }>({ tick: 0, target: null })
  const [failureTick, setFailureTick] = useState(0)

  // After a refused submit, the first invalid control takes focus once the errors are on screen.
  useEffect(() => {
    const { tick, target } = focusRequest
    if (tick === 0) return
    // A problem with a participant row may have no invalid control to find (a row with an address has no field): go to the row.
    if (target !== null && (target === 'participants' || PARTICIPANT_KEY.test(target))) focusParticipant(formRef.current, target)
    else focusFirstInvalid(formRef.current)
  }, [focusRequest])

  // A Google failure banner (or the stale one) takes focus once, where it appears (design.md Accessibility).
  useEffect(() => {
    if (failureTick > 0) failureRef.current?.focus()
  }, [failureTick])

  const title = titleInput ?? (meeting !== null ? meeting.title : (suggestedTitle ?? lookedUp?.title ?? ''))

  // An edit that leaves the time as it was does not check it again: a meeting Google moved into the past, or made longer than
  // 3 h, can still change its title (the rules of AC-1.3 apply to a change of the time). The server decides the rest.
  const timeChanged = baseline.window === null || when.start !== baseline.window.start || when.end !== baseline.window.end
  const checksTime = mode !== 'edit' || timeChanged

  const clearErrors = (...keys: ErrorKey[]) =>
    setErrors((current) => {
      if (!keys.some((key) => key in current)) return current
      const next = { ...current }
      for (const key of keys) delete next[key]
      return next
    })

  const validate = (): ErrorMap => {
    const e = strings.schedule.errors
    const found: ErrorMap = {}
    const trimmed = title.trim()
    if (trimmed === '') found['title'] = strings.newMeeting.errors.titleRequired
    else if (trimmed.length > TITLE_MAX) found['title'] = strings.newMeeting.errors.titleTooLong

    if (checksTime) {
      const start = when.start === '' ? Number.NaN : new Date(when.start).getTime()
      const end = when.end === '' ? Number.NaN : new Date(when.end).getTime()
      if (Number.isNaN(start)) found['start'] = e.startRequired
      else if (start <= Date.now()) found['start'] = e.startPast
      if (Number.isNaN(end)) found['end'] = e.endRequired
      else if (!Number.isNaN(start) && end <= start) found['end'] = e.endBeforeStart
      else if (!Number.isNaN(start) && end - start > MAX_DURATION_MS) found['end'] = e.tooLong
    }

    if (participants.length > MAX_PARTICIPANTS) found['participants'] = strings.schedule.participants.limit
    participants.forEach((row, index) => {
      if (row.kind !== 'external') return
      const address = row.email.trim()
      if (address === '') found[`participants[${index}].email`] = e.emailNeeded(row.name)
      else if (address.length > EMAIL_MAX || !EMAIL_RULE.test(address)) found[`participants[${index}].email`] = e.email
    })
    return found
  }

  /**
   * The key for this request. The same request (a retry, a double click, a Google failure) keeps the key. A changed one gets a
   * new key, except right after an answer that never arrived or a 409 in progress: the first may have created the meeting, so
   * the key stays and the server decides (it answers the first meeting, or `idempotency_key_reused`).
   */
  const keyFor = (fingerprint: string): string => {
    const held = heldKey.current
    if (held !== null && (held.fingerprint === fingerprint || held.keep)) {
      held.fingerprint = fingerprint
      return held.key
    }
    heldKey.current = { key: newIdempotencyKey(), fingerprint, keep: false }
    return heldKey.current.key
  }

  const onFailed = (error: unknown) => {
    const status = statusOf(error)
    const code = codeOf(error)
    if (status === 403) {
      setDenied(true)
      return
    }
    const held = heldKey.current
    if (held !== null) {
      // No answer at all, a 500, or "this is being scheduled right now": the outcome is not known, so the key must stay.
      held.keep = !isDefiniteFailure(error)
      // The server remembers this key for another body: the next submit starts a fresh one (nothing is lost, the values stay).
      if (code === 'idempotency_key_reused') heldKey.current = null
    }
    if (existing && status === 404) {
      setGone(error)
      return
    }

    const google = scheduleFailureOf(error, mode === 'edit' ? 'update' : 'create')
    if (google !== null) {
      // A stale write is its own banner (reload); the other three are the Google failure banner.
      if (google.key === 'stale') setStale(true)
      else setFailure(google)
      setFailureTick((tick) => tick + 1)
      return
    }
    if (hostRef !== null && status === 422 && code !== null && HOST_NOT_FOUND_CODES.has(code)) {
      markGone()
      return
    }
    const listed = validationErrorsOf(error)
    if (listed.length > 0) {
      const named: ErrorMap = {}
      for (const { field, code: fieldCode } of listed) {
        const { key, text } = describeFieldError(
          field,
          fieldCode,
          participants.map((row) => row.name),
        )
        named[key] ??= text
      }
      setErrors(named)
      setFocusRequest((current) => ({ tick: current.tick + 1, target: orderedErrors(named)[0]?.key ?? null }))
      return
    }
    setFormError(scheduleErrorMessage(error, mode === 'edit' ? 'update' : 'create'))
  }

  /** What an edit changed, and nothing else (`If-Match` guards the rest). The time goes as a pair, with the zone it was typed in. */
  const changesOf = (fields: ScheduleFields): SchedulePatch => {
    const patch: SchedulePatch = {}
    if (meeting === null) return patch
    if (fields.title !== meeting.title) patch.title = fields.title
    if (fields.format !== meeting.format) patch.format = fields.format
    if (fields.language !== meeting.language) patch.language = fields.language
    if (timeChanged) {
      patch.plannedStart = fields.plannedStart
      patch.plannedEnd = fields.plannedEnd
      patch.timeZone = fields.timeZone
    }
    if (JSON.stringify(fields.participants) !== baseline.participants) patch.participants = fields.participants
    return patch
  }

  /** Sends the request of the mode: the saved meeting, or `null` for an edit that changed nothing (no request, no confirmation). */
  const send = async (fields: ScheduleFields): Promise<Meeting | null> => {
    if (mode === 'new') {
      if (hostRef === null) return null
      const input: ScheduleInput = {
        host: hostRef,
        ...(originTaskId !== null ? { originTaskId } : {}),
        ...fields,
      }
      return scheduleMeeting(input, keyFor(JSON.stringify(input)))
    }
    if (meeting === null) return null
    if (mode === 'add') return addMeetingToCalendar(meeting.id, fields, keyFor(JSON.stringify(fields)))
    const patch = changesOf(fields)
    if (Object.keys(patch).length === 0 || schedule === null) return null
    return updateSchedule(meeting.id, schedule.version, patch)
  }

  const submit = async () => {
    if (submitting.current || (mode === 'new' && hostRef === null)) return
    setFailure(null)
    setStale(false)
    setFormError(null)
    const found = validate()
    setErrors(found)
    if (Object.keys(found).length > 0) {
      setFocusRequest((current) => ({ tick: current.tick + 1, target: orderedErrors(found)[0]?.key ?? null }))
      return
    }

    const fields: ScheduleFields = {
      title: title.trim(),
      format,
      language,
      // ISO 8601 with an instant (`Z`), never a local-naive time: the server refuses one without an offset.
      plannedStart: when.start === '' ? '' : new Date(when.start).toISOString(),
      plannedEnd: when.end === '' ? '' : new Date(when.end).toISOString(),
      timeZone,
      participants: participantInputs(participants),
    }

    submitting.current = true
    setBusy(true)
    let saved: Meeting | null
    try {
      saved = await send(fields)
    } catch (error) {
      submitting.current = false
      setBusy(false)
      onFailed(error)
      return
    }
    // The form stays busy until the page is gone: a second click can no longer change anything.
    if (saved !== null) {
      await navigate({
        to: '/m/$id',
        params: { id: saved.id },
        state: mode === 'edit' ? { meetingScheduleUpdated: true } : { meetingScheduled: true },
      })
    } else if (meeting !== null) {
      await navigate({ to: '/m/$id', params: { id: meeting.id } })
    }
  }

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    void submit()
  }

  const goTo = (key: ErrorKey) => {
    const form = formRef.current
    if (form === null) return
    const focusRadios = (index: number) => {
      const group = form.querySelectorAll<HTMLElement>('[role="radiogroup"]')[index]
      group?.querySelector<HTMLElement>('input[type="radio"]:checked, input[type="radio"]')?.focus()
    }
    if (key === 'title') form.querySelector<HTMLElement>(`[data-testid="${TITLE_TEST_ID}"]`)?.focus()
    else if (key === 'format') focusRadios(0)
    else if (key === 'language') focusRadios(1)
    else if (key === 'start') document.getElementById(START_ID)?.focus()
    else if (key === 'end') document.getElementById(END_ID)?.focus()
    else focusParticipant(form, key)
  }

  // Back and Cancel go where the person came from: the meeting (add, edit), the host record when it is open, else the list.
  const hostBack =
    hostText !== null && hostText.kind === 'open' && lookedUp?.title != null
      ? { href: hostText.href, label: t.back.host(names.entity, lookedUp.title) }
      : null
  const back =
    meeting !== null ? (
      <MeetingBack id={meeting.id} />
    ) : hostBack ? (
      <a {...suiteLinkProps(hostBack.href)} className="link" data-testid="meetings-schedule-back">
        <Icon name="arrow-left" /> {hostBack.label}
      </a>
    ) : (
      <Link to="/" className="link" data-testid="meetings-schedule-back">
        <Icon name="arrow-left" /> {t.back.meetings}
      </Link>
    )
  const cancel = () => {
    if (meeting !== null) void navigate({ to: '/m/$id', params: { id: meeting.id } })
    else if (hostBack !== null) navigateSuite(hostBack.href)
    else void navigate({ to: '/' })
  }

  const frame = (content: ReactNode) => (
    <Frame title={mode === 'edit' ? t.heading.edit : t.heading.new} back={back}>
      {content}
    </Frame>
  )

  // A scheduled meeting never exists without a host (Non-goals): no reference, a closed, missing or unreachable one, is a
  // frame with Back only (no "start a standalone meeting"). An existing meeting has its host already.
  const problem = existing ? null : hostRef === null ? 'notFound' : lookupProblem

  if (denied) return frame(<PermissionDenied />)
  if (gone !== null) {
    return frame(<LoadFailure error={gone} onRetry={() => onReload?.()} notFound={strings.meeting.notFound} />)
  }
  if (problem !== null) {
    return frame(<HostProblemFrame problem={problem} entityName={names.entity} onRetry={retryHost} testIdPrefix="meetings-schedule" />)
  }
  if (preflight.status === 'error' && statusOf(preflight.error) === 403) return frame(<PermissionDenied />)
  if (preflight.status === 'ready' && preflight.data?.calendar === 'unavailable') {
    return frame(
      <StatePanel title={t.notAvailable.title} focusOnMount headingLevel={3} testId="meetings-schedule-not-available" action={back}>
        {t.notAvailable.body}
      </StatePanel>,
    )
  }
  if (preflight.status === 'loading') return frame(<LoadingCard label={t.preflight.loading} />)
  if (preflight.status === 'error' || preflight.data === null) {
    return frame(
      <Banner
        tone="warning"
        title={t.preflight.failed.title}
        onRetry={preflight.retry}
        retryLabel={strings.common.retry}
        data-testid="meetings-schedule-preflight-failed"
      >
        {t.preflight.failed.body}
      </Banner>,
    )
  }

  const notice = preflight.data.recordingNotice[language]
  const listed = orderedErrors(errors)
  const rowErrors: Record<number, string> = {}
  for (const { key, text } of listed) {
    const index = PARTICIPANT_KEY.exec(key)?.[1]
    if (index !== undefined && rowErrors[Number(index)] === undefined) rowErrors[Number(index)] = text
  }
  const basicsErrors = {
    ...(errors['title'] !== undefined ? { title: errors['title'] } : {}),
    ...(errors['format'] !== undefined ? { format: errors['format'] } : {}),
    ...(errors['language'] !== undefined ? { language: errors['language'] } : {}),
  }

  // The "Linked to" fact: the looked-up record (new), or the meeting's own host, read-only (add, edit; AC-4.8).
  const meetingHostText = meetingHost !== null ? describeHost(meetingHost, hosts) : null
  const hostFact =
    meeting !== null
      ? meetingHostText !== null && meetingHostText.kind !== 'missing'
        ? [{ id: 'host', term: t.details.linkedTo, value: meetingHostText.text }]
        : []
      : [
          {
            id: 'host',
            term: t.details.linkedTo,
            value:
              hostText !== null && hostText.kind !== 'missing' ? (
                hostText.text
              ) : (
                <>
                  <VisuallyHidden live role="status">
                    {t.details.loadingHost}
                  </VisuallyHidden>
                  <Skeleton width={160} height={14} />
                </>
              ),
          },
        ]

  return frame(
    <form ref={formRef} noValidate onSubmit={onSubmit} data-testid="meetings-schedule-form" data-mode={mode} className="flex flex-col gap-4">
      {failure !== null && (
        <Banner
          ref={failureRef}
          tabIndex={-1}
          tone="danger"
          title={failure.title ?? undefined}
          {...(failure.retryable ? { onRetry: () => void submit(), retryLabel: t.failure.tryAgain } : {})}
          data-testid="meetings-schedule-failure"
        >
          {failure.body}
        </Banner>
      )}

      {stale && (
        <div ref={failureRef} tabIndex={-1} data-testid="meetings-schedule-stale">
          <StaleWriteBanner onReload={() => onReload?.()} body={t.stale} />
        </div>
      )}

      <ErrorSummary
        title={mode === 'edit' ? t.errors.summaryUpdate : t.errors.summaryCreate}
        items={listed.map(({ key, text }) => ({ id: key, text }))}
        onGo={goTo}
        testId="meetings-schedule-error-summary"
      />

      <Card title={t.details.title} data-testid="meetings-schedule-details">
        <div className="flex flex-col gap-4">
          <FactList
            testId="meetings-schedule-linked"
            items={[
              ...hostFact,
              ...(originTaskId !== null && suggestedTitle !== null
                ? [{ id: 'task', term: t.details.fromTask, value: suggestedTitle }]
                : []),
            ]}
          />

          <MeetingBasicsFields
            title={title}
            onTitleChange={(value) => {
              setTitleInput(value)
              clearErrors('title')
            }}
            format={format}
            onFormatChange={(value) => {
              setFormat(value)
              clearErrors('format')
            }}
            language={language}
            onLanguageChange={(value) => {
              setLanguage(value)
              clearErrors('language')
            }}
            errors={basicsErrors}
            titleTestId={TITLE_TEST_ID}
            formatHint={{ online: t.details.formatOnlineHint }}
            languageHint={t.details.languageHint}
          />
        </div>
      </Card>

      <WhenCard
        start={when.start}
        end={when.end}
        timeZone={timeZone}
        startError={errors['start']}
        endError={errors['end']}
        disabled={busy}
        endFollowsStart={mode !== 'edit'}
        onChange={(next) => {
          if (next.start !== when.start) clearErrors('start')
          if (next.end !== when.end) clearErrors('end')
          setWhen(next)
        }}
      />

      <ParticipantsEditor
        rows={participants}
        callerId={callerId}
        loadCandidates={candidateHost !== null ? loadCandidates : null}
        rowErrors={rowErrors}
        listError={errors['participants']}
        disabled={busy}
        onChange={(next) => {
          // Row errors name a row by its place in the list: once the list changes they no longer point at anyone.
          setErrors((current) => {
            const kept = Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith('participants')))
            return Object.keys(kept).length === Object.keys(current).length ? current : kept
          })
          setParticipants(next)
        }}
      />

      <AvailabilityCard
        start={when.start}
        end={when.end}
        people={[
          ...(callerId !== null ? [{ userId: callerId, name: strings.schedule.participants.you }] : []),
          ...participants.flatMap((row) => (row.kind === 'user' ? [{ userId: row.userId, name: row.name }] : [])),
        ]}
      />

      <InvitationCard invitees={participants.length} notice={notice} language={language} format={format} />

      {formError && (
        <p className="form-error" role="alert" data-testid="meetings-schedule-form-error">
          {formError}
        </p>
      )}

      <div className="flex justify-end gap-2">
        <Button variant="ghost" disabled={busy} onClick={cancel} data-testid="meetings-schedule-cancel">
          {strings.common.cancel}
        </Button>
        <Button type="submit" variant="primary" busy={busy} data-testid="meetings-schedule-submit">
          {mode === 'edit' ? (busy ? t.save.busy : t.save.label) : busy ? t.submit.busy : t.submit.label}
        </Button>
      </div>
    </form>,
  )
}
