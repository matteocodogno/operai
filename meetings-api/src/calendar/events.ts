/**
 * The Calendar page's read (specs/20261126-meeting-scheduling T29; plan § Calendar page and availability, amendment 4; AC-8.2, AC-8.3,
 * AC-8.4, AC-8.6, AC-8.7, A5, A10): the caller's own `primary` events for a period, joined to the Operai meetings the caller can open,
 * and the caller's scheduled meetings of the period from the database.
 *
 *   - Google is read ONLY through `CalendarAccess.forRequest(c).listWindow`: the subject is the verified JWT's email, the calendar is
 *     `primary`, the domain rule and the 30 per minute window are applied there. Never another person's calendar (AC-8.4).
 *   - At most `MAX_PAGES` pages (1 000 items). A further `nextPageToken` is ignored and logged with the closed code `window_truncated`.
 *   - `eventType = workingLocation` is dropped here (A10): the UI cannot filter what it is never sent. Out-of-office and focus time stay.
 *   - The Operai join is by Google event id against `calendar_event` (the id is the same on the organiser's and the invitees' copies),
 *     then the one visibility rule (`resolveAccess`). A meeting the caller cannot open is an ordinary Google event, with nothing in it
 *     to say otherwise (AC-8.3). No Google private property is read.
 *   - Google failing never fails the request: `not_available` → `google: "not_available"`; `unavailable` and `refused` →
 *     `google: "unavailable"`; both with `events: []`, and `operaiMeetings` from the database always (AC-8.6). A partial read is
 *     discarded: the page shows one state, not half of one.
 *   - Nothing of Google's is stored. The only log lines carry a closed code and a count or an HTTP status, never a title, an id or an address.
 */

import type { CalendarSession } from "./access";
import { CalendarError, type WindowEvent } from "./calendarClient";
import { db } from "../lib/db";
import type { Prisma } from "../lib/generated/prisma/client";
import { resolve as resolveAtHost } from "../hosts/client";
import { hostRegistry } from "../hosts/registry";
import type { ResolveResult } from "../hosts/registry";
import { ROW_SELECT, buildMeetingRows, type MeetingRow, type RowSource } from "../meetings/rows";
import { resolveAccess, type Caller, type VisibilityDeps, type VisibilityMeeting } from "../meetings/visibility";
import type { HostView } from "../meetings/view";

// ─── Limits ──────────────────────────────────────────────────────────────────

/** The longest period one request may ask for (plan: ≤ 8 days). */
export const MAX_WINDOW_MS = 8 * 24 * 3_600_000;
/** Google pages read per request, and the items they hold at 250 a page. */
export const MAX_PAGES = 4;
export const MAX_ITEMS = 1_000;
/** The caller's own scheduled meetings of one period: far above any real week, a bound for a pathological one. */
export const MAX_OPERAI_MEETINGS = 200;

/** Closed code of the one log line a truncated read writes. */
export const WINDOW_TRUNCATED = "window_truncated";
/** Closed code of the log line of a window Google refused (it should never get one: the route validated it). */
export const WINDOW_REFUSED = "window_refused";

// ─── Answer ──────────────────────────────────────────────────────────────────

export type GoogleState = "ok" | "unavailable" | "not_available";

export interface CalendarEventView {
  /** Google's event id. */
  readonly id: string;
  /** Empty when the event has none (the UI shows its "(no title)"). */
  readonly title: string;
  /** An RFC 3339 instant as Google gave it; for an all-day event the first day, `YYYY-MM-DD`. */
  readonly start: string;
  /** An RFC 3339 instant as Google gave it; for an all-day event the day AFTER the last one (exclusive), `YYYY-MM-DD`. */
  readonly end: string;
  readonly allDay: boolean;
  /** The caller's own answer is "declined" (A5). */
  readonly declined: boolean;
  /** The Operai meeting this event is the calendar event of, when the caller can open it. Otherwise `null`: an ordinary event. */
  readonly operai: { readonly meetingId: string; readonly host: HostView | null } | null;
}

export interface EventsAnswer {
  readonly google: GoogleState;
  readonly events: CalendarEventView[];
  readonly operaiMeetings: MeetingRow[];
}

// ─── Reading Google ──────────────────────────────────────────────────────────

export type WindowRead = { readonly google: "ok"; readonly items: WindowEvent[] } | { readonly google: Exclude<GoogleState, "ok"> };

/**
 * The caller's events of `[from, to)`, page after page, at most `MAX_PAGES`. A `CalendarRateLimitedError` is NOT caught here: the
 * route answers it as a 429. Every closed Google failure becomes a state.
 */
export async function readWindow(session: Pick<CalendarSession, "listWindow">, from: string, to: string): Promise<WindowRead> {
  const items: WindowEvent[] = [];
  let pageToken: string | undefined;
  try {
    for (let page = 1; ; page++) {
      const result = await session.listWindow({ timeMin: from, timeMax: to, ...(pageToken !== undefined ? { pageToken } : {}) });
      items.push(...result.items);
      if (result.nextPageToken === undefined || result.nextPageToken === "") break;
      if (page >= MAX_PAGES) {
        console.warn(`[calendar] events window code=${WINDOW_TRUNCATED} pages=${MAX_PAGES}`);
        break;
      }
      pageToken = result.nextPageToken;
    }
  } catch (error) {
    if (!(error instanceof CalendarError)) throw error;
    if (error.code === "not_available") return { google: "not_available" };
    if (error.code === "refused") console.warn(`[calendar] events window code=${WINDOW_REFUSED} status=${error.status ?? "none"}`);
    // `unavailable`, `refused`, and `changed` (which a read cannot produce): the calendar cannot be shown right now.
    return { google: "unavailable" };
  }
  return { google: "ok", items: items.slice(0, MAX_ITEMS) };
}

/** One Google item as the page shows it, or `null` for one it never shows (a working location, or one with no usable time). */
export function shownEvent(item: WindowEvent): Omit<CalendarEventView, "operai"> | null {
  if (item.eventType === "workingLocation") return null;
  const timed = item.start.dateTime !== undefined && item.end.dateTime !== undefined;
  const allDay = !timed && item.start.date !== undefined && item.end.date !== undefined;
  if (!timed && !allDay) return null;
  return {
    id: item.id,
    title: item.summary ?? "",
    start: (timed ? item.start.dateTime : item.start.date) as string,
    end: (timed ? item.end.dateTime : item.end.date) as string,
    allDay,
    declined: item.selfResponse === "declined",
  };
}

// ─── The Operai side ─────────────────────────────────────────────────────────

/** The columns the join needs of a meeting: what `resolveAccess` reads, and what a row is built from. */
const JOIN_SELECT = {
  ...ROW_SELECT,
  hostVisible: true,
  participants: { where: { userId: { not: null } }, select: { userId: true } },
} satisfies Prisma.MeetingSelect;

type JoinedMeeting = Prisma.MeetingGetPayload<{ select: typeof JOIN_SELECT }>;

const visibilityOf = ({ participants, ...meeting }: JoinedMeeting): VisibilityMeeting => ({
  id: meeting.id,
  creatorUserId: meeting.creatorUserId,
  hostApp: meeting.hostApp,
  hostEntityType: meeting.hostEntityType,
  hostEntityId: meeting.hostEntityId,
  hostVisible: meeting.hostVisible,
  participantUserIds: participants.flatMap((p) => (p.userId === null ? [] : [p.userId])),
});

/**
 * The ids, among `meetings`, the caller can open by the one rule every meeting route uses (`resolveAccess`). The host-reader
 * candidates are asked in ONE call per host type with the caller's own token, then `resolveAccess` decides from that answer;
 * a meeting that cannot be a host-reader grant costs no host call.
 */
async function openableIds(meetings: readonly JoinedMeeting[], caller: Caller, deps: VisibilityDeps): Promise<Set<string>> {
  const registry = deps.registry ?? hostRegistry();
  const resolveHost = deps.resolveHost ?? resolveAtHost;
  const records = meetings.map(visibilityOf);

  const wanted = new Map<string, { host: NonNullable<ReturnType<typeof registry.get>>; ids: Set<string> }>();
  for (const meeting of records) {
    if (meeting.creatorUserId === caller.userId || meeting.participantUserIds.includes(caller.userId)) continue;
    if (!meeting.hostVisible || !caller.holdsAccess) continue;
    if (meeting.hostApp === null || meeting.hostEntityType === null || meeting.hostEntityId === null) continue;
    const host = registry.get(meeting.hostApp, meeting.hostEntityType);
    if (!host) continue;
    const key = `${meeting.hostApp}/${meeting.hostEntityType}`;
    const entry = wanted.get(key) ?? { host, ids: new Set<string>() };
    entry.ids.add(meeting.hostEntityId);
    wanted.set(key, entry);
  }
  const answers = new Map<string, ResolveResult>();
  await Promise.all(
    [...wanted].map(async ([key, { host, ids }]) => {
      answers.set(key, await resolveHost(host, caller.authorization, [...ids]));
    }),
  );

  const decide: VisibilityDeps = {
    registry,
    resolveHost: async (host, authorization, entityIds) => answers.get(`${host.app}/${host.entityType}`) ?? resolveHost(host, authorization, entityIds),
  };
  const open = new Set<string>();
  await Promise.all(
    records.map(async (meeting) => {
      if ((await resolveAccess(meeting, caller, decide)).role !== null) open.add(meeting.id);
    }),
  );
  return open;
}

/** The caller's own scheduled meetings (creator or Operai participant) whose planned time touches `[from, to)`, not cancelled. */
async function ownScheduledMeetings(userId: string, from: Date, to: Date): Promise<JoinedMeeting[]> {
  return db.meeting.findMany({
    where: {
      AND: [
        { OR: [{ creatorUserId: userId }, { participants: { some: { userId } } }] },
        { calendarEvent: { isNot: null } },
        { status: { not: "cancelled" } },
        { startsAt: { lt: to } },
        // Ends after the period starts; a planned end is always set on a scheduled meeting, `startsAt` stands in for a missing one.
        { OR: [{ plannedEndsAt: { gt: from } }, { plannedEndsAt: null, startsAt: { gte: from } }] },
      ],
    },
    select: JOIN_SELECT,
    orderBy: [{ startsAt: "asc" }, { id: "asc" }],
    take: MAX_OPERAI_MEETINGS,
  });
}

// ─── The whole answer ────────────────────────────────────────────────────────

export interface EventsDeps {
  readonly visibility?: VisibilityDeps;
  readonly now?: Date;
}

export async function loadEvents(
  session: Pick<CalendarSession, "listWindow">,
  caller: Caller,
  from: string,
  to: string,
  deps: EventsDeps = {},
): Promise<EventsAnswer> {
  const read = await readWindow(session, from, to);
  const shown = read.google === "ok" ? read.items.flatMap((item) => (shownEvent(item) ?? [])) : [];

  const [joined, own] = await Promise.all([
    shown.length === 0
      ? Promise.resolve([] as { googleEventId: string; meeting: JoinedMeeting }[])
      : db.calendarEvent.findMany({
          where: { googleEventId: { in: [...new Set(shown.map((e) => e.id))] } },
          select: { googleEventId: true, meeting: { select: JOIN_SELECT } },
        }),
    ownScheduledMeetings(caller.userId, new Date(from), new Date(to)),
  ]);

  const openable = await openableIds(joined.map((j) => j.meeting), caller, deps.visibility ?? {});
  const byEvent = new Map(joined.filter((j) => openable.has(j.meeting.id)).map((j) => [j.googleEventId, j.meeting.id]));

  // One build for both lists: a host is asked once however many rows share it.
  const sources = new Map<string, RowSource>();
  for (const meeting of own) sources.set(meeting.id, meeting);
  for (const { meeting } of joined) if (openable.has(meeting.id)) sources.set(meeting.id, meeting);
  const rows = new Map(
    (
      await buildMeetingRows([...sources.values()], {
        authorization: caller.authorization,
        now: deps.now ?? new Date(),
        roleOf: (row) => (row.creatorUserId === caller.userId ? "creator" : "participant"),
        ...(deps.visibility ? { deps: deps.visibility } : {}),
      })
    ).map((row) => [row.id, row]),
  );

  const events: CalendarEventView[] = shown.map((event) => {
    const meetingId = byEvent.get(event.id);
    return { ...event, operai: meetingId === undefined ? null : { meetingId, host: rows.get(meetingId)?.host ?? null } };
  });
  const operaiMeetings = own.flatMap((meeting) => rows.get(meeting.id) ?? []);
  return { google: read.google, events, operaiMeetings };
}
