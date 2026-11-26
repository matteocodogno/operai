import { describe, expect, it } from 'vitest'
import { en, it as italian } from '../strings'
import { ApiError } from './api'
import { scheduleErrorMessage, scheduleFailureKey, scheduleFailureOf } from './scheduleErrors'

const problem = (status: number, code?: string) => new ApiError({ status, title: 'Problem', code })

describe('scheduleFailureKey: the four failures of design.md § Google failure vocabulary', () => {
  it.each([
    [503, 'calendar_unavailable', 'unavailable'],
    [502, 'calendar_refused', 'refused'],
    [422, 'calendar_not_available', 'notAvailable'],
    [412, 'stale', 'stale'],
    [409, 'calendar_changed', 'stale'],
  ] as const)('%i %s is %s', (status, code, key) => {
    expect(scheduleFailureKey(problem(status, code))).toBe(key)
  })

  it('a 428 (no precondition) is a stale write whatever its code, so is a 412', () => {
    expect(scheduleFailureKey(problem(428))).toBe('stale')
    expect(scheduleFailureKey(problem(428, 'precondition_required'))).toBe('stale')
    expect(scheduleFailureKey(problem(412))).toBe('stale')
  })

  it('is null for anything else: another code, no code, a network failure, a non-error', () => {
    expect(scheduleFailureKey(problem(409, 'not_draft'))).toBeNull()
    expect(scheduleFailureKey(problem(500))).toBeNull()
    expect(scheduleFailureKey(new TypeError('Failed to fetch'))).toBeNull()
    expect(scheduleFailureKey(undefined)).toBeNull()
  })

  it('does not read an Object.prototype member as a code', () => {
    expect(scheduleFailureKey(problem(400, 'constructor'))).toBeNull()
    expect(scheduleFailureKey(problem(400, 'toString'))).toBeNull()
  })
})

describe('scheduleFailureOf', () => {
  it('Google unreachable on create: the banner says nothing was created and what was entered is kept (AC-1.5)', () => {
    expect(scheduleFailureOf(problem(503, 'calendar_unavailable'), 'create')).toEqual({
      key: 'unavailable',
      title: en.schedule.failure.unavailable.title,
      body: en.schedule.failure.created,
      retryable: true,
    })
  })

  it('Google unreachable on a change: nothing was changed (AC-4.2)', () => {
    expect(scheduleFailureOf(problem(503, 'calendar_unavailable'), 'update')?.body).toBe(en.schedule.failure.updated)
  })

  it('Google refusing the event reads differently from not reaching it, on create and on update', () => {
    const created = scheduleFailureOf(problem(502, 'calendar_refused'), 'create')
    const updated = scheduleFailureOf(problem(502, 'calendar_refused'), 'update')
    expect(created).toMatchObject({ key: 'refused', title: en.schedule.failure.refused.title, body: en.schedule.failure.refused.body })
    expect(updated?.body).toBe(en.schedule.failure.refused.bodyUpdated)
    expect(created?.title).not.toBe(scheduleFailureOf(problem(503, 'calendar_unavailable'), 'create')?.title)
  })

  it('an account without a calendar is its own message and is not retryable (AC-1.9)', () => {
    expect(scheduleFailureOf(problem(422, 'calendar_not_available'), 'create')).toEqual({
      key: 'notAvailable',
      title: en.schedule.notAvailable.title,
      body: en.schedule.notAvailable.body,
      retryable: false,
    })
  })

  it('a stale write says the typed values will be lost, with no title, and is not retried as it is', () => {
    for (const error of [problem(412, 'stale'), problem(409, 'calendar_changed'), problem(428)]) {
      expect(scheduleFailureOf(error, 'update')).toEqual({ key: 'stale', title: null, body: en.schedule.stale, retryable: false })
    }
  })

  it('cancel and delete are one inline sentence, whichever Google failure it was (A3)', () => {
    for (const code of ['calendar_unavailable', 'calendar_refused'] as const) {
      const status = code === 'calendar_refused' ? 502 : 503
      expect(scheduleFailureOf(problem(status, code), 'cancel')).toMatchObject({ title: null, body: en.meeting.cancel.failed, retryable: true })
      expect(scheduleFailureOf(problem(status, code), 'delete')).toMatchObject({ title: null, body: en.meeting.delete.calendarFailed, retryable: true })
    }
  })

  it('is null when the error is not a Google failure, so the caller falls back to scheduleErrorMessage', () => {
    expect(scheduleFailureOf(problem(409, 'already_scheduled'), 'create')).toBeNull()
  })

  it('every failure sentence exists, non-empty, in both languages', () => {
    for (const catalog of [en, italian]) {
      expect(catalog.schedule.stale.trim()).not.toBe('')
      for (const text of [
        catalog.schedule.failure.created,
        catalog.schedule.failure.updated,
        catalog.schedule.failure.unavailable.title,
        catalog.schedule.failure.refused.title,
        catalog.schedule.failure.refused.body,
        catalog.schedule.failure.refused.bodyUpdated,
        catalog.schedule.notAvailable.title,
        catalog.schedule.notAvailable.body,
        catalog.meeting.cancel.failed,
        catalog.meeting.delete.calendarFailed,
      ]) {
        expect(text.trim()).not.toBe('')
      }
    }
  })
})

describe('scheduleErrorMessage: 429 schedule_rate_limited (plan amendment 6 F7)', () => {
  const limited = (retryAfterSeconds: number, extra: Partial<ConstructorParameters<typeof ApiError>[0]> = {}) =>
    new ApiError({
      status: 429,
      title: 'Too Many Requests',
      code: 'schedule_rate_limited',
      detail: 'Too many scheduling changes; try again later',
      extras: { retryAfterSeconds },
      ...extra,
    })

  it('rounds the seconds up to minutes, in EN and IT, never showing the server detail', () => {
    const message = scheduleErrorMessage(limited(61))
    expect(message).toBe("You've made many scheduling changes in a short time. Try again in 2 minutes.")
    expect(message).not.toContain('Too many')
    expect(italian.schedule.errors.rateLimited(2)).toBe(
      'Hai fatto molte modifiche alla pianificazione in poco tempo. Riprova tra 2 minuti.',
    )
  })

  it('is at least one minute, singular for one, and falls back to the Retry-After header', () => {
    expect(scheduleErrorMessage(limited(5))).toContain('in 1 minute.')
    expect(scheduleErrorMessage(limited(3600))).toContain('in 60 minutes.')
    expect(scheduleErrorMessage(limited(0, { extras: {}, retryAfterSeconds: 120 }))).toContain('in 2 minutes.')
  })

  it('applies to every context and leaves an unknown 429 on the generic failure', () => {
    expect(scheduleErrorMessage(limited(61), 'cancel')).toContain('2 minutes')
    const unknown = new ApiError({ status: 429, title: 'Too Many Requests', code: 'other_limit', extras: { retryAfterSeconds: 61 } })
    expect(scheduleErrorMessage(unknown)).toBe(en.common.unknownError)
  })
})

describe('scheduleErrorMessage', () => {
  it('words the four failures as scheduleFailureOf does', () => {
    expect(scheduleErrorMessage(problem(503, 'calendar_unavailable'))).toBe(en.schedule.failure.created)
    expect(scheduleErrorMessage(problem(503, 'calendar_unavailable'), 'update')).toBe(en.schedule.failure.updated)
  })

  it('words each scheduling code from the schedule catalog', () => {
    for (const code of Object.keys(en.schedule.errors.codes)) {
      expect(scheduleErrorMessage(problem(409, code))).toBe(en.schedule.errors.codes[code as keyof typeof en.schedule.errors.codes])
    }
  })

  it('has every scheduling code in both languages, non-empty', () => {
    expect(Object.keys(italian.schedule.errors.codes).sort()).toEqual(Object.keys(en.schedule.errors.codes).sort())
    for (const catalog of [en, italian]) {
      for (const [code, message] of Object.entries(catalog.schedule.errors.codes)) expect(message.trim(), code).not.toBe('')
    }
  })

  it('names every code the plan adds: nothing it can answer falls to the raw server detail', () => {
    for (const code of [
      'meeting_cancelled',
      'use_schedule',
      'scheduled_host_locked',
      'already_scheduled',
      'no_host',
      'not_scheduled',
      'already_cancelled',
      'schedule_in_progress',
      'idempotency_key_reused',
      'origin_task_not_found',
      'origin_task_host_mismatch',
      'origin_task_without_parent',
      'activities_unavailable',
    ]) {
      expect(en.schedule.errors.codes, code).toHaveProperty(code)
    }
  })

  it('a 503 activities_unavailable is its own sentence, never the server detail, and is not one of the four Google failures', () => {
    const error = new ApiError({ status: 503, title: 'Service Unavailable', detail: 'upstream activities-api timed out', code: 'activities_unavailable' })
    expect(scheduleFailureKey(error)).toBeNull()
    expect(scheduleErrorMessage(error)).toBe(en.schedule.errors.codes.activities_unavailable)
    expect(scheduleErrorMessage(error, 'update')).toBe(en.schedule.errors.codes.activities_unavailable)
    expect(scheduleErrorMessage(error)).not.toContain('timed out')
  })

  it('falls back to the suite-wide message for a code it does not own, then to the generic line', () => {
    expect(scheduleErrorMessage(problem(409, 'not_draft'))).toBe(en.common.errors.not_draft)
    expect(scheduleErrorMessage(problem(403, 'creator_only'))).toBe(en.common.errors.creator_only)
    expect(scheduleErrorMessage(new TypeError('Failed to fetch'))).toBe(en.common.networkError)
    expect(scheduleErrorMessage(problem(500))).toBe(en.common.unknownError)
  })

  it('does not read an Object.prototype member as a scheduling code', () => {
    expect(scheduleErrorMessage(problem(400, 'constructor'))).toBe(en.common.unknownError)
  })
})
