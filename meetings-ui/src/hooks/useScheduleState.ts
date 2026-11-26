import { formatDateTimeRange } from '@operai/ui'
import { useCallback, useEffect, useRef, useState } from 'react'
import { getMeeting, getScheduleState } from '../lib/meetingsApi'
import type { Meeting, ScheduleState } from '../lib/types'
import { strings } from '../strings'

/** The wait between two reads of `GET /meetings/{id}/schedule-state` (design.md F8; the server syncs Google within 5 minutes, AC-5.1). */
export const SCHEDULE_POLL_MS = 60_000
/** Consecutive failed reads before the page says so (design.md S2 state F). */
export const FAILURES_BEFORE_WARNING = 3
/** A scheduled meeting is watched until this long after its planned end (design.md F8: "not more than 1 day past"). */
export const WATCH_AFTER_END_MS = 24 * 60 * 60 * 1000

/** Whether a meeting is one whose calendar event Operai still follows: a scheduled `draft` (AC-5.1, AC-5.6). */
export const isFollowingGoogle = (meeting: Meeting): boolean =>
  meeting.scheduled && meeting.status === 'draft' && meeting.schedule !== null

const sameInstant = (a: string | null, b: string | null): boolean => {
  if (a === b) return true
  if (a === null || b === null) return false
  const left = Date.parse(a)
  const right = Date.parse(b)
  return !Number.isNaN(left) && left === right
}

/** Whether the database's view says something the page does not show yet (time, title, status, answers, the sync itself). */
const differs = (meeting: Meeting, state: ScheduleState): boolean => {
  const { schedule } = meeting
  if (schedule === null) return true
  if (state.status !== meeting.status || state.title !== meeting.title) return true
  if (!sameInstant(state.plannedStart, schedule.plannedStart) || !sameInstant(state.plannedEnd, schedule.plannedEnd)) return true
  if (state.scheduleVersion !== schedule.version || !sameInstant(state.lastSyncedAt, schedule.lastSyncedAt)) return true
  return state.answers.some(({ participantId, answer }) => {
    const known = meeting.participants.find((participant) => participant.id === participantId)
    return known === undefined || (known.answer ?? 'noAnswer') !== answer
  })
}

/** What a person using a screen reader is told about a change made in Google, from the page's last view to the fresh one (F8). */
const announcementFor = (before: Meeting, after: Meeting): string => {
  const t = strings.meeting.polling
  if (after.status === 'cancelled' && before.status !== 'cancelled') return t.cancelled
  const parts: string[] = []
  const was = before.schedule
  const now = after.schedule
  if (was !== null && now !== null && (!sameInstant(was.plannedStart, now.plannedStart) || !sameInstant(was.plannedEnd, now.plannedEnd))) {
    try {
      parts.push(t.timeChanged(formatDateTimeRange(now.plannedStart, now.plannedEnd)))
    } catch {
      // An unreadable date is the server's to fix; the page has already taken the meeting, so it must not count as a failed read.
    }
  }
  if (before.title !== after.title) parts.push(t.titleChanged(after.title))
  return parts.join(' ')
}

export type UseScheduleStateOptions = {
  /** The meeting as the page shows it; the poll compares against the latest one, never a copy taken at the start. */
  meeting: Meeting
  /** Puts a fresh meeting on the page. */
  replace: (meeting: Meeting) => void
  /** `false` reads nothing: not a followed meeting, or a dialog is open (design.md Accessibility: polling pauses while one is). */
  enabled: boolean
}

export type ScheduleStateWatch = {
  /** The polite sentence for the live region: empty until Google changes something; the page renders it without moving focus. */
  announcement: string
  /** Three consecutive reads failed; cleared by the next one that works. */
  failed: boolean
  /** Reads now (the warning's Retry). */
  retry: () => void
}

/**
 * useScheduleState — keeps a scheduled draft in step with Google Calendar by reading `GET /meetings/{id}/schedule-state` every
 * 60 s (AC-5.1 to AC-5.4; design.md F8). The request carries `If-None-Match` built from what the page shows, so an unchanged
 * meeting costs a 304 and changes nothing. A 200 that differs from the page re-reads the whole meeting, because the server's
 * `can`, `cancelled` and participants move with it, then announces what Google changed (planned time, title, cancellation).
 * Changed answers update in place and say nothing.
 *
 *   - Nothing is read while the tab is hidden; it resumes, at once if a minute has passed, when the tab shows again.
 *   - It stops for good when the meeting leaves `draft`, when it is no longer scheduled, and a day after its planned end.
 *   - A failed read (or a failed re-read) keeps the page as it is and counts; `failed` turns on at the third in a row.
 *     The comparison point only moves when a re-read succeeded, so a failed one is retried by the next poll.
 */
export function useScheduleState({ meeting, replace, enabled }: UseScheduleStateOptions): ScheduleStateWatch {
  const [announcement, setAnnouncement] = useState('')
  const [failed, setFailed] = useState(false)

  const latest = useRef(meeting)
  const replaceRef = useRef(replace)
  const failures = useRef(0)
  /** The pair the tag is built from: what the page shows, or the body of a 200 that said nothing new. */
  const known = useRef({
    scheduleVersion: meeting.schedule?.version ?? 0,
    lastSyncedAt: meeting.schedule?.lastSyncedAt ?? null,
  })
  const readNow = useRef<(() => void) | null>(null)

  useEffect(() => {
    latest.current = meeting
    replaceRef.current = replace
  })
  const version = meeting.schedule?.version ?? 0
  const syncedAt = meeting.schedule?.lastSyncedAt ?? null
  useEffect(() => {
    known.current = { scheduleVersion: version, lastSyncedAt: syncedAt }
  }, [version, syncedAt])

  const { id } = meeting
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    const { signal } = controller
    let timer: ReturnType<typeof setTimeout> | undefined
    let running = false
    let lastRead = Date.now()

    /** Whether the meeting is still worth watching: followed, and not more than a day past its planned end. */
    const worthWatching = (): boolean => {
      const current = latest.current
      if (!isFollowingGoogle(current) || current.schedule === null) return false
      const end = Date.parse(current.schedule.plannedEnd)
      return Number.isNaN(end) || Date.now() <= end + WATCH_AFTER_END_MS
    }

    const schedule = (wait: number) => {
      clearTimeout(timer)
      if (signal.aborted || document.hidden || !worthWatching()) return
      timer = setTimeout(() => void read(), wait)
    }

    /** A 200: re-read the whole meeting when something shows, announce what Google changed, and remember the new tag. */
    const apply = async (state: ScheduleState): Promise<void> => {
      if (!differs(latest.current, state)) {
        known.current = { scheduleVersion: state.scheduleVersion, lastSyncedAt: state.lastSyncedAt }
        return
      }
      const next = await getMeeting(id, { signal })
      if (signal.aborted) return
      const before = latest.current
      replaceRef.current(next)
      const sentence = announcementFor(before, next)
      if (sentence !== '') setAnnouncement(sentence)
    }

    const read = async (): Promise<void> => {
      clearTimeout(timer)
      if (running || signal.aborted) return
      if (document.hidden || !worthWatching()) return
      running = true
      lastRead = Date.now()
      try {
        const state = await getScheduleState(id, known.current, { signal })
        if (signal.aborted) return
        if (state !== null) await apply(state)
        if (signal.aborted) return
        failures.current = 0
        setFailed(false)
      } catch {
        if (signal.aborted) return
        failures.current += 1
        if (failures.current >= FAILURES_BEFORE_WARNING) setFailed(true)
      } finally {
        running = false
      }
      schedule(SCHEDULE_POLL_MS)
    }

    // A tab that comes back reads at once when a minute has gone by, and otherwise waits out what is left of it.
    const onVisibility = () => {
      if (document.hidden) {
        clearTimeout(timer)
        return
      }
      if (!running) schedule(Math.max(0, SCHEDULE_POLL_MS - (Date.now() - lastRead)))
    }
    document.addEventListener('visibilitychange', onVisibility)
    readNow.current = () => void read()
    schedule(SCHEDULE_POLL_MS)

    return () => {
      controller.abort()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
      readNow.current = null
    }
  }, [id, enabled])

  const retry = useCallback(() => readNow.current?.(), [])

  return { announcement, failed, retry }
}
