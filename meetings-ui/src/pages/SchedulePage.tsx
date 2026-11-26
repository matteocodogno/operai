import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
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
import { suiteLinkProps } from '../lib/hostLinks'
import { getCalendarPreflight, getInviteeCandidates, newIdempotencyKey, scheduleMeeting } from '../lib/meetingsApi'
import { scheduleErrorMessage, scheduleFailureOf } from '../lib/scheduleErrors'
import type { ScheduleFailure } from '../lib/scheduleErrors'
import type { HostRef, Meeting, MeetingFormat, MeetingLanguage, ScheduleInput, ScheduleParticipantInput } from '../lib/types'
import { strings } from '../strings'
import * as shellSession from 'shell/session'
import { navigateSuite } from 'shell/session'

// The one thing this page hands to the meeting page it navigates to: a flag in the history state (no query parameter to
// bookmark, gone on reload), so the new meeting can say "Meeting scheduled. Google Calendar sends the invitations."
declare module '@tanstack/react-router' {
  interface HistoryState {
    meetingScheduled?: boolean
  }
}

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
 * The Schedule meeting page, new mode (specs/20261126-meeting-scheduling T42; design.md S1, F1, F2; AC-1.1 to AC-1.9, AC-3.2):
 * opened from a host record (`?hostApp&hostType&hostId`) and, from a task, with `?title=` (the task's subject) and
 * `?originApp&originTask`. A page, not a dialog. The host is looked up as the caller; the calendar preflight answers before the
 * form is interactive, so a refusal never appears after the person typed. One `Idempotency-Key` is held for the life of the
 * form: the same request (a retry after a Google failure, a double click) is sent under the same key and creates one meeting.
 * Every Google failure keeps every typed value (AC-1.5). Add-to-calendar and edit modes are T44's, in this same file.
 */
export default function SchedulePage() {
  const t = strings.schedule
  const navigate = useNavigate()
  const search = useSearch({ strict: false })
  const hostRef = parseHostRef(search)
  const suggestedTitle = parseSuggestedTitle(search)
  const originTaskId = textParam(search['originTask']) || null
  const { lookedUp, problem: lookupProblem, retry: retryHost, names, hostText, markGone } = useHostLookup(hostRef)

  const preflight = useResource(fetchPreflight)
  const callerId = useShellSession().data?.user?.id ?? null

  // The contacts of the host's company (AC-2.2, AC-2.3): asked of the server, offered only when it answers with some.
  const hostApp = hostRef?.app ?? null
  const hostType = hostRef?.entityType ?? null
  const hostId = hostRef?.entityId ?? null
  const loadCandidates = useCallback(
    (signal: AbortSignal) => getInviteeCandidates(hostApp ?? '', hostType ?? '', hostId ?? '', { signal }),
    [hostApp, hostType, hostId],
  )

  const formRef = useRef<HTMLFormElement>(null)
  const failureRef = useRef<HTMLDivElement>(null)
  const submitting = useRef(false)
  const heldKey = useRef<HeldKey | null>(null)

  const [timeZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone)
  // `null` until the person types: until then the title is the suggested one, else the host record's.
  const [titleInput, setTitleInput] = useState<string | null>(null)
  const [format, setFormat] = useState<MeetingFormat>('online')
  const [language, setLanguage] = useState<MeetingLanguage>(() => resolveLocale())
  const [when, setWhen] = useState(defaultWindow)
  const [participants, setParticipants] = useState<ParticipantRow[]>([])

  const [errors, setErrors] = useState<ErrorMap>({})
  const [failure, setFailure] = useState<ScheduleFailure | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [denied, setDenied] = useState(false)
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

  // A Google failure banner takes focus once, where it appears (design.md Accessibility).
  useEffect(() => {
    if (failureTick > 0) failureRef.current?.focus()
  }, [failureTick])

  const title = titleInput ?? suggestedTitle ?? lookedUp?.title ?? ''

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

    const start = when.start === '' ? Number.NaN : new Date(when.start).getTime()
    const end = when.end === '' ? Number.NaN : new Date(when.end).getTime()
    if (Number.isNaN(start)) found['start'] = e.startRequired
    else if (start <= Date.now()) found['start'] = e.startPast
    if (Number.isNaN(end)) found['end'] = e.endRequired
    else if (!Number.isNaN(start) && end <= start) found['end'] = e.endBeforeStart
    else if (!Number.isNaN(start) && end - start > MAX_DURATION_MS) found['end'] = e.tooLong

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
      // No answer at all, or "this is being scheduled right now": the outcome is not known, so the key must stay.
      held.keep = !(error instanceof ApiError) || status === 409
      // The server remembers this key for another body: the next submit starts a fresh one (nothing is lost, the values stay).
      if (code === 'idempotency_key_reused') heldKey.current = null
    }

    const google = scheduleFailureOf(error, 'create')
    if (google !== null) {
      setFailure(google)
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
    setFormError(scheduleErrorMessage(error, 'create'))
  }

  const submit = async () => {
    if (submitting.current || hostRef === null) return
    setFailure(null)
    setFormError(null)
    const found = validate()
    setErrors(found)
    if (Object.keys(found).length > 0) {
      setFocusRequest((current) => ({ tick: current.tick + 1, target: orderedErrors(found)[0]?.key ?? null }))
      return
    }

    const input: ScheduleInput = {
      host: hostRef,
      ...(originTaskId !== null ? { originTaskId } : {}),
      title: title.trim(),
      format,
      language,
      // ISO 8601 with an instant (`Z`), never a local-naive time: the server refuses one without an offset.
      plannedStart: new Date(when.start).toISOString(),
      plannedEnd: new Date(when.end).toISOString(),
      timeZone,
      participants: participantInputs(participants),
    }
    const key = keyFor(JSON.stringify(input))

    submitting.current = true
    setBusy(true)
    let created: Meeting
    try {
      created = await scheduleMeeting(input, key)
    } catch (error) {
      submitting.current = false
      setBusy(false)
      onFailed(error)
      return
    }
    // The form stays busy until the page is gone: a second click can no longer create anything.
    await navigate({ to: '/m/$id', params: { id: created.id }, state: { meetingScheduled: true } })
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

  // Back and Cancel go where the person came from: the host record when it is open, else the meetings list.
  const hostBack =
    hostText !== null && hostText.kind === 'open' && lookedUp?.title != null
      ? { href: hostText.href, label: t.back.host(names.entity, lookedUp.title) }
      : null
  const back = hostBack ? (
    <a {...suiteLinkProps(hostBack.href)} className="link" data-testid="meetings-schedule-back">
      <Icon name="arrow-left" /> {hostBack.label}
    </a>
  ) : (
    <Link to="/" className="link" data-testid="meetings-schedule-back">
      <Icon name="arrow-left" /> {t.back.meetings}
    </Link>
  )
  const cancel = () => {
    if (hostBack !== null) navigateSuite(hostBack.href)
    else void navigate({ to: '/' })
  }

  const header = <PageHeader title={t.heading.new} titleId="meetings-schedule-page-heading" back={back} />
  const frame = (content: ReactNode) => (
    <section aria-labelledby="meetings-schedule-page-heading" data-testid="meetings-schedule-page">
      {header}
      {content}
    </section>
  )

  // A scheduled meeting never exists without a host (Non-goals): no reference, a closed, missing or unreachable one, is a
  // frame with Back only (no "start a standalone meeting").
  const problem = hostRef === null ? 'notFound' : lookupProblem

  if (denied) return frame(<PermissionDenied />)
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
  if (preflight.status === 'loading') {
    return frame(
      <Card title={t.details.title} aria-busy="true" data-testid="meetings-schedule-loading">
        <VisuallyHidden live role="status">
          {t.preflight.loading}
        </VisuallyHidden>
        <div className="flex flex-col gap-3">
          <Skeleton width={240} height={14} />
          <Skeleton width={320} height={14} />
          <Skeleton width={200} height={14} />
        </div>
      </Card>,
    )
  }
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

  return frame(
    <form ref={formRef} noValidate onSubmit={onSubmit} data-testid="meetings-schedule-form" className="flex flex-col gap-4">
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

      <ErrorSummary
        title={t.errors.summaryCreate}
        items={listed.map(({ key, text }) => ({ id: key, text }))}
        onGo={goTo}
        testId="meetings-schedule-error-summary"
      />

      <Card title={t.details.title} data-testid="meetings-schedule-details">
        <div className="flex flex-col gap-4">
          <FactList
            testId="meetings-schedule-linked"
            items={[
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
        onChange={(next) => {
          if (next.start !== when.start) clearErrors('start')
          if (next.end !== when.end) clearErrors('end')
          setWhen(next)
        }}
      />

      <ParticipantsEditor
        rows={participants}
        callerId={callerId}
        loadCandidates={hostRef !== null ? loadCandidates : null}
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
          {busy ? t.submit.busy : t.submit.label}
        </Button>
      </div>
    </form>,
  )
}
