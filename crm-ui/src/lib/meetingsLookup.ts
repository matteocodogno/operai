/**
 * The scheduled-meeting lines of a task (specs/20261126-meeting-scheduling AC-6.6, AC-6.7, A1): activities-api tells every
 * reader of a task WHEN its meetings are (`scheduledMeetings`), never their titles. The title comes from meetings-api
 * `POST /meetings/lookup`, which answers only for the meetings the caller can open and says nothing about the others,
 * so a reader who cannot open a meeting gets the date-time alone (no title, no link). Every failure reads as "no title":
 * the safe direction. projects-ui keeps its own copy of this file (the `RecordHoursAction` / `MeetingsSection` precedent).
 */
import { useEffect, useState } from 'react'
import * as session from 'shell/session'
import type { ScheduledMeeting } from './types'

/** A meeting's page in "My meetings", built from the id alone and only ever for an id the lookup returned. */
export const meetingHref = (meetingId: string): string => `/my-meetings/m/${encodeURIComponent(meetingId)}`

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * The meetings scheduled from a task, in planned order. Read defensively: an older activities-api sends none, and an
 * entry that is not `{ meetingId, plannedStart, cancelled }` with a real instant cannot be shown, so it is left out.
 */
export const scheduledMeetingsOf = (activity: object): ScheduledMeeting[] => {
  const raw = (activity as { scheduledMeetings?: unknown }).scheduledMeetings
  if (!Array.isArray(raw)) return []
  const meetings: ScheduledMeeting[] = []
  for (const entry of raw as unknown[]) {
    if (!isRecord(entry)) continue
    const { meetingId, plannedStart, cancelled } = entry
    if (typeof meetingId !== 'string' || meetingId === '') continue
    if (typeof plannedStart !== 'string' || Number.isNaN(new Date(plannedStart).getTime())) continue
    meetings.push({ meetingId, plannedStart, cancelled: cancelled === true })
  }
  // Stable: two meetings at the same instant keep the server's order.
  return meetings
    .map((meeting, index) => ({ meeting, index }))
    .sort(
      (a, b) =>
        new Date(a.meeting.plannedStart).getTime() - new Date(b.meeting.plannedStart).getTime() || a.index - b.index,
    )
    .map(({ meeting }) => meeting)
}

/** meetings-api accepts at most this many ids per lookup (plan § API contracts). */
export const LOOKUP_MAX_IDS = 50

type Waiter = { ids: readonly string[]; resolve: (titles: ReadonlyMap<string, string>) => void }

const EMPTY_TITLES: ReadonlyMap<string, string> = new Map()
let waiting: Waiter[] = []

/**
 * meetings-api's origin, from the shell. `shell/session` exports `getMeetingsApiBaseUrl` at runtime
 * (shell/src/lib/session.ts), but crm-ui's federation/remotes.d.ts does not declare it yet, so it is read off the
 * namespace; a shell without it, or a mock without it, reads as "no meetings-api": no title.
 * DRIFT: replace with a named import once remotes.d.ts declares `getMeetingsApiBaseUrl`.
 */
const meetingsBaseUrl = (): string | null => {
  try {
    const read = (session as unknown as { getMeetingsApiBaseUrl?: () => string }).getMeetingsApiBaseUrl
    const base = typeof read === 'function' ? read() : ''
    return typeof base === 'string' && base !== '' ? base : null
  } catch {
    return null
  }
}

/** One `POST /meetings/lookup` for at most 50 ids: the titles of the ones the caller can open, `null` on any failure. */
const lookupChunk = async (ids: readonly string[]): Promise<Map<string, string> | null> => {
  const base = meetingsBaseUrl()
  if (base === null) return null
  try {
    const response = await session.apiFetch(`${base}/meetings/lookup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    })
    if (!response.ok) return null
    const body: unknown = await response.json()
    const items = isRecord(body) && Array.isArray(body['items']) ? (body['items'] as unknown[]) : []
    const asked = new Set(ids)
    const titles = new Map<string, string>()
    for (const item of items) {
      // Only what was asked and carries a title: an id the server was not asked about is never trusted into a link.
      if (!isRecord(item) || typeof item['id'] !== 'string' || typeof item['title'] !== 'string') continue
      if (asked.has(item['id']) && item['title'].trim() !== '') titles.set(item['id'], item['title'])
    }
    return titles
  } catch {
    return null
  }
}

const flush = async (): Promise<void> => {
  const batch = waiting
  waiting = []
  const all = [...new Set(batch.flatMap((waiter) => waiter.ids))]
  const found = new Map<string, string>()
  for (let at = 0; at < all.length; at += LOOKUP_MAX_IDS) {
    // Chunks answer independently: one failing leaves its ids without a title and the others unaffected.
    const chunk = await lookupChunk(all.slice(at, at + LOOKUP_MAX_IDS))
    if (chunk) for (const [id, title] of chunk) found.set(id, title)
  }
  for (const waiter of batch) {
    const mine = new Map<string, string>()
    for (const id of waiter.ids) {
      const title = found.get(id)
      if (title !== undefined) mine.set(id, title)
    }
    waiter.resolve(mine)
  }
}

/**
 * The titles of the meetings among `ids` that the caller can open. Calls made in the same tick (every row of a list
 * rendering at once) share ONE request per 50 distinct ids, so a list costs one lookup, not one per row. Never
 * rejects: a failure is an empty answer. Nothing is kept between calls, so a title is never shown from an
 * earlier answer after the meeting stopped being openable (the next render asks again).
 */
export const lookupMeetingTitles = (ids: readonly string[]): Promise<ReadonlyMap<string, string>> =>
  new Promise((resolve) => {
    if (ids.length === 0) return resolve(EMPTY_TITLES)
    const first = waiting.length === 0
    waiting.push({ ids, resolve })
    if (first) queueMicrotask(() => void flush())
  })

/**
 * The title of each of `ids` the caller can open, once known; empty while loading, on failure and for every id the
 * caller cannot open. A changed set of ids drops the old answer at once rather than showing it against new ids.
 */
export const useMeetingTitles = (ids: readonly string[]): ReadonlyMap<string, string> => {
  const wantedIds = JSON.stringify([...new Set(ids)].sort())
  const [answer, setAnswer] = useState<{ forIds: string; titles: ReadonlyMap<string, string> }>({
    forIds: '',
    titles: EMPTY_TITLES,
  })
  useEffect(() => {
    const wanted = JSON.parse(wantedIds) as string[]
    if (wanted.length === 0) return
    let live = true
    void lookupMeetingTitles(wanted).then((titles) => {
      if (live) setAnswer({ forIds: wantedIds, titles })
    })
    return () => {
      live = false
    }
  }, [wantedIds])
  return answer.forIds === wantedIds ? answer.titles : EMPTY_TITLES
}
