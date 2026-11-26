/**
 * scheduleErrors — the Google failure vocabulary of scheduling in one place (specs/20261126-meeting-scheduling
 * design.md Conventions › Google failure vocabulary; plan § API contracts). A failed schedule, add-to-calendar,
 * change, cancel or delete request is sorted into the four things the UI words differently:
 *
 * - `unavailable`  `calendar_unavailable` (503): Google could not be reached; nothing was created or changed.
 * - `refused`      `calendar_refused` (502): Google rejected the event; nothing was created or changed.
 * - `notAvailable` `calendar_not_available` (422): this account has no usable calendar (AC-1.9).
 * - `stale`        `stale` (412) and `calendar_changed` (409), or a missing precondition (428): the meeting changed in
 *                  Google since it was read (AC-4.2, AC-5.1); the typed values are lost on reload.
 *
 * Pages never switch on status codes. Everything else a scheduling request can answer (`use_schedule`,
 * `already_scheduled`, …) has its message in `strings.schedule.errors.codes`; any other code falls back to the
 * suite-wide `errorMessage`. The form keeps every typed value on all of them (AC-1.5, AC-4.2).
 */
import { strings } from '../strings'
import { ApiError } from './api'
import { codeOf, errorMessage } from './errors'

export type ScheduleFailureKey = 'unavailable' | 'refused' | 'notAvailable' | 'stale'

/** What the request was doing: the sentence "nothing was created / changed / cancelled / deleted" differs. */
export type ScheduleContext = 'create' | 'update' | 'cancel' | 'delete'

export type ScheduleFailure = {
  key: ScheduleFailureKey
  /** The banner's heading; null when the failure is one inline sentence (cancel and delete dialogs, stale). */
  title: string | null
  body: string
  /** True when the same request, with the same `Idempotency-Key`, may be sent again as it is. */
  retryable: boolean
}

/** The key a code maps to, or null: `calendar_*` and the stale-write codes only. */
const KEY_OF_CODE: Record<string, ScheduleFailureKey> = {
  calendar_unavailable: 'unavailable',
  calendar_refused: 'refused',
  calendar_not_available: 'notAvailable',
  stale: 'stale',
  calendar_changed: 'stale',
}

/** The failure key of an error, or null when it is not one of the four. 412 and 428 are always a stale write. */
export function scheduleFailureKey(error: unknown): ScheduleFailureKey | null {
  if (!(error instanceof ApiError)) return null
  if (error.status === 412 || error.status === 428) return 'stale'
  const code = codeOf(error)
  return code !== null && Object.prototype.hasOwnProperty.call(KEY_OF_CODE, code) ? KEY_OF_CODE[code]! : null
}

/**
 * The banner or inline copy for a failed scheduling request, or null when it is none of the four (the caller then
 * uses `scheduleErrorMessage`). `context` words what did not happen: for `cancel` and `delete` the answer is one sentence
 * with no title, shown inside the dialog.
 */
export function scheduleFailureOf(error: unknown, context: ScheduleContext): ScheduleFailure | null {
  const key = scheduleFailureKey(error)
  if (key === null) return null
  const t = strings.schedule
  const changing = context === 'update'

  if (key === 'stale') return { key, title: null, body: t.stale, retryable: false }
  if (key === 'notAvailable') {
    return { key, title: t.notAvailable.title, body: t.notAvailable.body, retryable: false }
  }
  if (context === 'cancel') {
    return { key, title: null, body: strings.meeting.cancel.failed, retryable: true }
  }
  if (context === 'delete') {
    return { key, title: null, body: strings.meeting.delete.calendarFailed, retryable: true }
  }
  if (key === 'refused') {
    return {
      key,
      title: t.failure.refused.title,
      body: changing ? t.failure.refused.bodyUpdated : t.failure.refused.body,
      retryable: true,
    }
  }
  return {
    key,
    title: t.failure.unavailable.title,
    body: changing ? t.failure.updated : t.failure.created,
    retryable: true,
  }
}

/** An own key only: a code of `constructor` must not resolve to an Object.prototype member. */
const isScheduleCode = (code: string | null): code is keyof typeof strings.schedule.errors.codes =>
  code !== null && Object.prototype.hasOwnProperty.call(strings.schedule.errors.codes, code)

const DEFAULT_RETRY_SECONDS = 60

/** Whole minutes to wait for a 429 `schedule_rate_limited`: body `retryAfterSeconds`, else the header, rounded up. */
function retryMinutes(error: ApiError): number {
  const raw = error.extras.retryAfterSeconds
  const seconds = typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : (error.retryAfterSeconds ?? DEFAULT_RETRY_SECONDS)
  return Math.max(1, Math.ceil(seconds / 60))
}

/**
 * The message of any failed scheduling request: the four failures' sentence, else the scheduling code's message, else
 * the suite-wide `errorMessage` (which knows `not_draft`, `host_unavailable`, `creator_only`, …).
 */
export function scheduleErrorMessage(error: unknown, context: ScheduleContext = 'create'): string {
  const failure = scheduleFailureOf(error, context)
  if (failure !== null) return failure.body
  const code = codeOf(error)
  if (error instanceof ApiError && error.status === 429 && code === 'schedule_rate_limited') {
    return strings.schedule.errors.rateLimited(retryMinutes(error))
  }
  if (isScheduleCode(code)) return strings.schedule.errors.codes[code]
  return errorMessage(error)
}
