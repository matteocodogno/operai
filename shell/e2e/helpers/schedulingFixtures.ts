/**
 * Test-only fixture bridge for the scheduling journeys (specs/20261126-meeting-scheduling, T61):
 * `e2e/meetings-scheduling.spec.ts` and `e2e/calendar-page.spec.ts`.
 *
 * It adds to the two fixture modules the suite already has (it re-uses them, it replaces nothing):
 *
 *   - `meetingsFixtures.ts`    people with `meetings:access` / without it (`mtg-*`), meetings-api and CRM calls
 *   - `activitiesFixtures.ts`  people who can open CRM and projects (`act-*`), CRM / project / task creation
 *
 * What the journeys need from the stack (the checks in `assertCalendarStack` name each one when it is missing):
 *
 *   meetings-api   MEETINGS_CALENDAR=on, MEETINGS_CALENDAR_PROVIDER=fake (refused in production by design: the fake is in
 *                  memory, nothing reaches Google), MEETINGS_CALENDAR_DOMAINS containing `operai.test` (the e2e people's
 *                  addresses; AC-1.9 refuses any other domain before any Google call), MEETINGS_CALENDAR_WEBHOOK_URL,
 *                  MEETINGS_CALENDAR_WEBHOOK_HOSTS, SUITE_PUBLIC_URL and ACTIVITIES_API_URL (all required with `on`, see
 *                  meetings-api/README.md § Calendar scheduling)
 *   auth           SERVICE_CLIENTS: `meetings-api` holds `users.status.read task-meetings.write` (and activities-api accepts
 *                  `task-meetings.write`), or the task line of the task journeys never appears
 *   crm-api, projects-api, activities-api   the versions of this feature (host `invitees`, company host, notice fields)
 *   shell build    the crm-ui / projects-ui / meetings-ui remotes of this feature (the Playwright config builds them)
 *
 * WHAT THE FAKE PROVIDER CAN AND CANNOT DO FROM HERE. `FakeGoogleCalendar` lives in meetings-api's process memory and has no
 * HTTP surface, so a Playwright process cannot make "a person moves the event in Google" happen in it. The one journey that
 * needs that (`meetings-scheduling.spec.ts`, "a move made in Google") therefore simulates Google's side at the browser
 * boundary (`simulateGoogleMove`): the page's own 60 s read of the meeting is answered with a moved range, exactly the
 * stand-in the suite already uses for "a service is down" (`blockMeetingsApi`, `stubActivitiesApi`). The server half of the
 * move (push, sync, planned time updated within 5 minutes) is proved by meetings-api's integration tests with the fake
 * (plan § Test strategy, AC-5.1 to AC-5.3) and by the owner's smoke M (T63).
 */
import { type Page, type Route } from '@playwright/test'
import type { SeededSession } from './adminSession'
import { MEETINGS_API_URL, meetingsCall } from './meetingsFixtures'

export { MEETINGS_API_URL }

type Json = Record<string, unknown>

// ─── Time ───────────────────────────────────────────────────────────────────

const pad = (n: number) => String(n).padStart(2, '0')

/** The viewer's IANA zone, the one the form and the Calendar page use. */
export const localZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone

/** `YYYY-MM-DDTHH:mm` of a local date-time: what a `datetime-local` input takes. */
export const toLocalInput = (d: Date): string =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`

/** `YYYY-MM-DD` of a local day (the Calendar page's `?date=`). */
export const toDateParam = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

/** An RFC 3339 instant with the local offset (what meetings-api asks for: "ISO 8601 with an offset"). */
export function toRfc3339(d: Date): string {
  const offset = -d.getTimezoneOffset()
  const sign = offset < 0 ? '-' : '+'
  const abs = Math.abs(offset)
  return `${toLocalInput(d)}:${pad(d.getSeconds())}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
}

export interface Slot {
  start: Date
  end: Date
  /** `datetime-local` values for the form. */
  localStart: string
  localEnd: string
  /** ISO 8601 with offset, for the API. */
  plannedStart: string
  plannedEnd: string
  timeZone: string
}

/**
 * A future slot: `daysAhead` days from today at `hour`:00 local, one hour long (`minutes`). Days ahead are counted from the
 * run, so two journeys that need different days take different `daysAhead`. Never in the past (AC-1.3), and `daysAhead >= 1`
 * keeps it clear of "now" at any time of day.
 */
export function futureSlot(daysAhead: number, hour = 10, minutes = 60): Slot {
  const start = new Date()
  start.setDate(start.getDate() + daysAhead)
  start.setHours(hour, 0, 0, 0)
  const end = new Date(start.getTime() + minutes * 60_000)
  return {
    start,
    end,
    localStart: toLocalInput(start),
    localEnd: toLocalInput(end),
    plannedStart: toRfc3339(start),
    plannedEnd: toRfc3339(end),
    timeZone: localZone(),
  }
}

// ─── The stack ──────────────────────────────────────────────────────────────

/**
 * Fails the run, naming what to set, when the calendar is not usable by `session` on this stack. The preflight is the
 * server's own question ("can this account's calendar be acted on?"): `404` = `MEETINGS_CALENDAR` is off (every calendar route
 * answers the 404 of a path that does not exist), `unavailable` = the address is outside `MEETINGS_CALENDAR_DOMAINS` (or the
 * provider is `real` and refuses it). A journey that starts from a stack without the fake would fail for the wrong reason.
 */
export async function assertCalendarStack(session: SeededSession): Promise<void> {
  const res = await fetch(`${MEETINGS_API_URL}/calendar/v1/preflight`, {
    headers: { Authorization: `Bearer ${session.token}` },
  })
  const text = await res.text()
  if (res.status === 404) {
    throw new Error(
      '[schedulingFixtures] ENVIRONMENT: GET /calendar/v1/preflight answered 404, so meetings-api runs with MEETINGS_CALENDAR=off (or an ' +
        'older build). Start it with MEETINGS_CALENDAR=on and MEETINGS_CALENDAR_PROVIDER=fake (see the header of this file).',
    )
  }
  if (!res.ok) {
    throw new Error(`[schedulingFixtures] ENVIRONMENT: GET /calendar/v1/preflight -> ${res.status}: ${text.slice(0, 300)}`)
  }
  const body = JSON.parse(text) as { calendar?: string }
  if (body.calendar !== 'available') {
    throw new Error(
      '[schedulingFixtures] ENVIRONMENT: the calendar is "unavailable" for an @operai.test account. meetings-api must run with ' +
        'MEETINGS_CALENDAR_PROVIDER=fake and MEETINGS_CALENDAR_DOMAINS containing operai.test (e.g. welld.ch,welld.it,operai.test): ' +
        'the real provider, or a domain list without it, refuses these people (AC-1.9).',
    )
  }
}

// ─── meetings-api (setup only) ──────────────────────────────────────────────

export interface ScheduledMeetingRow {
  id: string
  title: string
  status: string
  scheduled: boolean
  [key: string]: unknown
}

export interface ScheduleInput {
  host: { app: string; entityType: string; entityId: string }
  title: string
  slot: Slot
  format?: 'in_person' | 'online'
  language?: 'en' | 'it'
  originTaskId?: string
}

let keyCounter = 0
const newKey = (): string => `e2e-${Date.now()}-${Math.floor(Math.random() * 1e9)}-${++keyCounter}`

/** Schedules a meeting through the API (setup only: the journeys that test the form use the form). One fresh idempotency key. */
export async function scheduleViaApi(session: SeededSession, input: ScheduleInput): Promise<ScheduledMeetingRow> {
  const { body } = await meetingsCall<ScheduledMeetingRow>(
    session,
    'POST',
    '/meetings/schedule',
    {
      host: input.host,
      title: input.title,
      format: input.format ?? 'in_person',
      language: input.language ?? 'en',
      plannedStart: input.slot.plannedStart,
      plannedEnd: input.slot.plannedEnd,
      timeZone: input.slot.timeZone,
      participants: [],
      ...(input.originTaskId !== undefined ? { originTaskId: input.originTaskId } : {}),
    },
    [200, 201],
    { 'Idempotency-Key': newKey() },
  ).catch((error: unknown) => {
    throw new Error(
      `${String(error instanceof Error ? error.message : error)} (is the stack the one described at the top of helpers/schedulingFixtures.ts?)`,
    )
  })
  return body
}

/** The meeting as `session` reads it. */
export async function readMeeting(session: SeededSession, id: string): Promise<ScheduledMeetingRow> {
  return (await meetingsCall<ScheduledMeetingRow>(session, 'GET', `/meetings/${id}`)).body
}

/** The meeting id of a meeting page URL (`/meetings/m/<id>` or `/my-meetings/m/<id>`, with or without `/schedule`). */
export function meetingIdFromUrl(url: string): string {
  const match = /\/(?:my-)?meetings\/m\/([^/?#]+)/.exec(url)
  if (!match?.[1]) throw new Error(`[schedulingFixtures] no meeting id in ${url}`)
  return match[1]
}

// ─── The form ───────────────────────────────────────────────────────────────

/**
 * Fills the schedule form's When card. Start first, then end: changing the start moves the end by the same amount until the
 * end has been edited by hand (design F1), so the end is always set last, explicitly.
 */
export async function fillWhen(page: Page, slot: Slot): Promise<void> {
  await page.getByTestId('meetings-schedule-starts').fill(slot.localStart)
  await page.getByTestId('meetings-schedule-ends').fill(slot.localEnd)
}

// ─── Browser-side stand-ins ─────────────────────────────────────────────────

/**
 * Makes the Calendar page see "Google cannot be read" (AC-8.6) for every read of `GET /calendar/v1/events` of this page: the real
 * answer is fetched and only `google` / `events` are replaced, so `operaiMeetings` (the fallback's content, which meetings-api
 * computes from its own database) is the server's. Returns a function that lifts it.
 */
export async function stubGoogleUnavailable(page: Page): Promise<() => Promise<void>> {
  const handler = async (route: Route) => {
    const real = await route.fetch()
    const body = (await real.json()) as Json
    await route.fulfill({
      response: real,
      contentType: 'application/json',
      body: JSON.stringify({ ...body, google: 'unavailable', events: [] }),
    })
  }
  const pattern = `${MEETINGS_API_URL}/calendar/v1/events**`
  await page.route(pattern, handler)
  return () => page.unroute(pattern, handler)
}

export interface GoogleMove {
  plannedStart: string
  plannedEnd: string
}

/**
 * Stands in for "a person moved the event in Google, and meetings-api synced it" on ONE meeting page (see the header: the fake has
 * no HTTP surface). Until `armed()` is called every read is the server's own; after it, the page's reads of
 * `GET /meetings/<id>/schedule-state` and `GET /meetings/<id>` carry the moved range and the next schedule version, which is what
 * the sync writes. Only the planned range and the version move; everything else is the server's answer.
 */
export async function simulateGoogleMove(
  page: Page,
  meetingId: string,
  move: GoogleMove,
): Promise<{ arm: () => void; moved: () => boolean }> {
  let armed = false
  const stateUrl = new RegExp(`/meetings/${meetingId}/schedule-state(\\?.*)?$`)
  const meetingUrl = new RegExp(`/meetings/${meetingId}(\\?.*)?$`)

  await page.route(stateUrl, async (route) => {
    const real = await route.fetch()
    if (!armed || real.status() !== 200) return route.fulfill({ response: real })
    const state = (await real.json()) as { scheduleVersion: number } & Json
    return route.fulfill({
      response: real,
      contentType: 'application/json',
      body: JSON.stringify({
        ...state,
        plannedStart: move.plannedStart,
        plannedEnd: move.plannedEnd,
        scheduleVersion: state.scheduleVersion + 1,
        lastSyncedAt: new Date().toISOString(),
      }),
    })
  })
  await page.route(meetingUrl, async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const real = await route.fetch()
    if (!armed || real.status() !== 200) return route.fulfill({ response: real })
    const meeting = (await real.json()) as { schedule: ({ version: number } & Json) | null } & Json
    if (meeting.schedule === null) return route.fulfill({ response: real })
    return route.fulfill({
      response: real,
      contentType: 'application/json',
      body: JSON.stringify({
        ...meeting,
        plannedStart: move.plannedStart,
        plannedEnd: move.plannedEnd,
        schedule: {
          ...meeting.schedule,
          plannedStart: move.plannedStart,
          plannedEnd: move.plannedEnd,
          version: meeting.schedule.version + 1,
          lastSyncedAt: new Date().toISOString(),
        },
      }),
    })
  })
  return {
    arm: () => {
      armed = true
    },
    moved: () => armed,
  }
}
