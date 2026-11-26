/**
 * Meetings from Projects (specs/20261104-meetings A18, specs/20261126-meeting-scheduling). A meeting is linked to a
 * PROJECT (host `projects/project`); started or scheduled from a task, it is linked to the task's project and its
 * title starts as the task's. The pages belong to Meetings, at `/meetings/new` and `/meetings/schedule`, outside this
 * router's basepath: plain anchors, which the shell routes.
 *
 * The task's "Scheduled meeting" lines (AC-6.6, A1): activities-api tells every reader of a task WHEN its meetings
 * are, never their titles. The title comes from meetings-api `POST /meetings/lookup`, which answers only for the
 * meetings the caller can open and says nothing about the others, so a reader who cannot open a meeting gets
 * the date-time alone (no title, no link). Every failure reads as "no title": the safe direction.
 */
import { useEffect, useState } from 'react'
import { apiFetch, getMeetingsApiBaseUrl, usePermissions } from 'shell/session'
import type { ScheduledMeeting } from './types'

// `shell/session` already exports this at runtime (shell/src/lib/session.ts), and federation/remotes.d.ts is
// the file that declares what the shell offers; it does not list `getMeetingsApiBaseUrl` yet, so the declaration
// is merged here. Delete this block when remotes.d.ts declares it (a duplicate then fails the build, loudly).
declare module 'shell/session' {
  export const getMeetingsApiBaseUrl: () => string
}

export const MEETINGS_HOST = { hostApp: 'projects', entityType: 'project' } as const

/**
 * `originApp` of a scheduled meeting: the task's own store. The origin task is an activities-api task id
 * (plan § Tasks); Meetings reads only `originTask`, `originApp` just names where that id lives.
 */
export const SCHEDULE_ORIGIN_APP = 'activities'

/** The new-meeting page, linked to a project, with an optional suggested title. */
export const newMeetingHref = (projectId: string, title?: string): string => {
  const params = new URLSearchParams({ hostApp: MEETINGS_HOST.hostApp, hostType: MEETINGS_HOST.entityType, hostId: projectId })
  if (title && title.trim() !== '') params.set('title', title.trim())
  return `/meetings/new?${params.toString()}`
}

/**
 * The schedule page (AC-1.2): host = the task's project, title = the task's, origin = the task. The query is
 * `?hostApp&hostType&hostId&title&originApp&originTask` (design § Routes).
 */
export const scheduleMeetingHref = (projectId: string, taskId: string, title?: string): string => {
  const params = new URLSearchParams({ hostApp: MEETINGS_HOST.hostApp, hostType: MEETINGS_HOST.entityType, hostId: projectId })
  if (title && title.trim() !== '') params.set('title', title.trim())
  params.set('originApp', SCHEDULE_ORIGIN_APP)
  params.set('originTask', taskId)
  return `/meetings/schedule?${params.toString()}`
}

/** A meeting's page in "My meetings", built from the id alone and only ever for an id the lookup returned. */
export const meetingHref = (meetingId: string): string => `/my-meetings/m/${encodeURIComponent(meetingId)}`

/** UX gating only (meetings-api decides): who holds `meetings:access` may start or schedule one. */
export const useCanStartMeetings = (): boolean =>
  usePermissions().permissions.some((p) => p.resource === 'meetings' && p.action === 'access')

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * The meetings scheduled from a task, in planned order. Read defensively: an older activities-api sends none, and an
 * entry that is not `{ meetingId, plannedStart, cancelled }` with a real instant cannot be shown, so it is left out.
 */
export const scheduledMeetingsOf = (task: object): ScheduledMeeting[] => {
  const raw = (task as { scheduledMeetings?: unknown }).scheduledMeetings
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

/** One `POST /meetings/lookup` for at most 50 ids: the titles of the ones the caller can open, `null` on any failure. */
const lookupChunk = async (ids: readonly string[]): Promise<Map<string, string> | null> => {
  const base = getMeetingsApiBaseUrl()
  if (typeof base !== 'string' || base === '') return null
  try {
    const response = await apiFetch(`${base}/meetings/lookup`, {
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
