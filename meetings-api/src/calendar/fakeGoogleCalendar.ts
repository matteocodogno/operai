/**
 * `FakeGoogleCalendar`: the in-memory `CalendarClient` (specs/20261126-meeting-scheduling plan.md § Google client,
 * "Dev and test"). Dev, test and e2e only: env.ts refuses `MEETINGS_CALENDAR_PROVIDER=fake` in production.
 * Nothing here touches the network.
 *
 * It behaves like Google where the scheduling code depends on it:
 *   - ids are the caller's (a–v, 0–9, 5 to 1024); a second insert of an id, even of a deleted one, is 409;
 *   - every write bumps `etag` and `updated`; `updated` is strictly increasing on the injectable clock even when the
 *     clock stands still, so "newer than the stored one" is always decidable;
 *   - `patch` with a stale `ifMatch` is `changed` (412) and writes nothing;
 *   - `delete` leaves a cancelled tombstone (visible with `showDeleted` and to every sync token); a later `get`,
 *     `patch` or `delete` of it is 410, of an id never seen 404;
 *   - `list` with a sync token returns only what changed since, cancelled ones included; an invalidated, foreign or
 *     malformed token is 410; pages are consistent with the sync token (a change made between two pages is
 *     reported by the next sync, never lost);
 *   - `freeBusy` answers merged busy intervals clipped to the window, and per-calendar `errors[]`.
 *
 * Failures never carry text. Every call is recorded (`calls`) with its subject and calendar id, the failed ones too.
 * Calendars are per subject (lower-cased email); a subject's calendar exists as soon as it is used.
 *
 * Test-only helpers (`simulate*`, `makeRecurring`, `invalidateSyncTokens`, `seedEvent`, `failFreeBusyFor`) stand in for
 * what happens in Google outside the app: a person edits, answers, deletes or makes recurring in their calendar. They
 * bump etag / `updated` like any write but are not calls of the client, so they are not in `calls`.
 */

import {
  CalendarError,
  type BusyInterval,
  type CalendarClient,
  type CalendarEvent,
  type CalendarMethod,
  type ConferenceData,
  type ConferenceRequest,
  type EventAttendee,
  type EventTime,
  type EventWriteResult,
  type FreeBusyInput,
  type FreeBusyResult,
  type InsertEventInput,
  type ListEventsInput,
  type ListEventsResult,
  type PatchEventInput,
  type ResponseStatus,
  type SendUpdates,
  type WatchInput,
  type WatchResult,
} from "./calendarClient";

/** What `inject` can make a call do, once. `committed-then-timeout`: the write lands, the call throws `unavailable`. */
export type InjectedFailure = "unavailable" | "refused" | "not_available" | "committed-then-timeout" | "412";

export interface RecordedCall {
  /** 1-based, in call order across the whole fake. */
  readonly n: number;
  readonly method: CalendarMethod;
  /** Lower-cased. */
  readonly subject: string;
  /** Always `primary`: the client builds no other calendar id. (`freeBusy` reads other calendars through `calendars`.) */
  readonly calendarId: "primary";
  readonly eventId?: string;
  readonly sendUpdates?: SendUpdates;
  readonly ifMatch?: string;
  readonly syncToken?: string;
  readonly channelId?: string;
  readonly calendars?: readonly string[];
  /** The failure injected into this call, if one fired. */
  readonly injected?: InjectedFailure;
}

export interface ActiveChannel {
  readonly id: string;
  readonly resourceId: string;
  readonly subject: string;
  readonly address: string;
  readonly token: string;
  readonly expiration: number;
}

export interface FakeGoogleCalendarOptions {
  /** Epoch milliseconds. Default: a fixed instant that never moves (writes still get strictly increasing `updated`). */
  readonly now?: () => number;
}

export interface FakeGoogleCalendar extends CalendarClient {
  /** Every call so far, in order. */
  readonly calls: readonly RecordedCall[];
  callsOf(method: CalendarMethod): RecordedCall[];
  /** Makes the next call to `method` (by `subject`, when given; any otherwise) fail as `failure`. Fires once; queued in order. */
  inject(method: CalendarMethod, failure: InjectedFailure, subject?: string): void;
  /** Every event of `subject`'s calendar, cancelled ones included, in change order. */
  eventsOf(subject: string): CalendarEvent[];
  /** The stored event, or undefined. */
  eventOf(subject: string, eventId: string): CalendarEvent | undefined;
  /** Channels created and not stopped. */
  channels(subject?: string): ActiveChannel[];

  /** A person edits the event in Google. */
  simulateEdit(subject: string, eventId: string, change: { summary?: string; start?: EventTime; end?: EventTime }): void;
  /** An attendee answers the invitation. */
  simulateRespond(subject: string, eventId: string, email: string, status: ResponseStatus): void;
  /** A person deletes the event in Google (the tombstone stays). */
  simulateDelete(subject: string, eventId: string): void;
  /** Makes the event recurring (as a person would in Google). */
  makeRecurring(subject: string, eventId: string, rule?: string): void;
  /** An instance of a recurring event (id `<parent>_<UTC start>`, `recurringEventId` = the parent), as Google reports one. */
  addInstance(subject: string, parentId: string, start: EventTime, end: EventTime): CalendarEvent;
  /** Every sync token issued so far for `subject` becomes invalid: the next `list` with one is 410. */
  invalidateSyncTokens(subject: string): void;
  /** Puts an event on `subject`'s calendar that Operai did not make (a colleague's own meeting, for free/busy and sync noise). */
  seedEvent(subject: string, event: { id: string; summary?: string; start: EventTime; end: EventTime; attendees?: readonly EventAttendee[] }): CalendarEvent;
  /** Makes `freeBusy` answer `errors: [{ domain: "global", reason }]` for `calendarId` until called again with `null`. */
  failFreeBusyFor(calendarId: string, reason: string | null): void;
}

type Writable<T> = { -readonly [K in keyof T]: T[K] };
interface Stored extends Writable<CalendarEvent> {
  seq: number;
}

interface Account {
  readonly events: Map<string, Stored>;
  /** Change counter of this calendar; every write takes the next value. */
  seq: number;
  /** Bumped by `invalidateSyncTokens`. */
  epoch: number;
}

interface Injection {
  readonly method: CalendarMethod;
  readonly failure: InjectedFailure;
  readonly subject: string | undefined;
}

const DEFAULT_NOW = Date.UTC(2026, 10, 26, 9, 0, 0);
const EVENT_ID = /^[a-v0-9]{5,1024}$/;
const DEFAULT_PAGE = 250;
const MAX_PAGE = 2500;
const MAX_FREEBUSY_CALENDARS = 50;

const refused = (status = 400) => new CalendarError("refused", status);

function failureError(failure: Exclude<InjectedFailure, "committed-then-timeout">): CalendarError {
  switch (failure) {
    case "unavailable":
      return new CalendarError("unavailable", 503);
    case "refused":
      return new CalendarError("refused", 400);
    case "not_available":
      return new CalendarError("not_available", 403);
    case "412":
      return new CalendarError("changed", 412);
  }
}

const key = (subject: string): string => {
  const k = subject.trim().toLowerCase();
  // No subject, no token: the real adapter fails at the token exchange.
  if (k === "") throw new CalendarError("not_available");
  return k;
};

const instant = (time: EventTime | undefined): number => {
  const ms = time === undefined ? Number.NaN : Date.parse(time.dateTime);
  if (Number.isNaN(ms)) throw refused();
  return ms;
};

const requireWindow = (start: EventTime, end: EventTime): void => {
  if (instant(start) >= instant(end)) throw refused();
};

export function createFakeGoogleCalendar(options: FakeGoogleCalendarOptions = {}): FakeGoogleCalendar {
  const clock = options.now ?? (() => DEFAULT_NOW);
  const accounts = new Map<string, Account>();
  const callLog: RecordedCall[] = [];
  const injections: Injection[] = [];
  const channelList: ActiveChannel[] = [];
  const freeBusyErrors = new Map<string, string>();
  let writes = 0;
  let lastUpdatedMs = 0;
  let resourceCounter = 0;

  const account = (subject: string): Account => {
    const k = key(subject);
    let a = accounts.get(k);
    if (!a) {
      a = { events: new Map(), seq: 0, epoch: 0 };
      accounts.set(k, a);
    }
    return a;
  };

  /** Stamps a write: next change number, new etag, `updated` strictly after every earlier one. */
  const stamp = (a: Account, e: Stored): void => {
    writes += 1;
    lastUpdatedMs = Math.max(clock(), lastUpdatedMs + 1);
    a.seq += 1;
    e.seq = a.seq;
    e.etag = `"fake-${writes}"`;
    e.updated = new Date(lastUpdatedMs).toISOString();
  };

  const view = (e: Stored): CalendarEvent => {
    const { seq: _seq, ...rest } = structuredClone(e);
    return rest;
  };

  const writeResult = (e: Stored): EventWriteResult => ({
    id: e.id,
    etag: e.etag,
    updated: e.updated,
    status: e.status,
    ...(e.conferenceData?.createRequest ? { conferenceData: { createRequest: structuredClone(e.conferenceData.createRequest) } } : {}),
  });

  const conferenceFor = (request: ConferenceRequest, eventId: string): ConferenceData => ({
    createRequest: { requestId: request.requestId, status: { statusCode: "success" } },
    entryPoints: [{ entryPointType: "video", uri: `https://meet.example.test/${eventId}` }],
  });

  const normaliseAttendees = (subject: string, wanted: readonly EventAttendee[], previous: readonly EventAttendee[] = []): EventAttendee[] => {
    const before = new Map(previous.map((a) => [a.email.toLowerCase(), a]));
    const self = key(subject);
    return wanted.map((a) => {
      const lower = a.email.toLowerCase();
      if (lower === self) return { ...a, organizer: true, self: true, responseStatus: "accepted" };
      // Google keeps the answer of a guest that is still invited when the list is patched.
      const status = a.responseStatus ?? before.get(lower)?.responseStatus ?? "needsAction";
      return { ...a, responseStatus: status };
    });
  };

  const tombstone = (e: Stored): void => {
    for (const k of ["summary", "description", "start", "end", "attendees", "conferenceData", "extendedProperties", "recurrence", "recurringEventId"] as const) delete e[k];
    e.status = "cancelled";
  };

  /** The live event for a write or a read; 404 never seen, 410 deleted. */
  const live = (a: Account, eventId: string): Stored => {
    const e = a.events.get(eventId);
    if (!e) throw refused(404);
    if (e.status === "cancelled") throw refused(410);
    return e;
  };

  /** Records the call, fires a matching injection, runs the call. */
  const call = async <T>(method: CalendarMethod, subject: string, detail: Partial<RecordedCall>, run: () => T): Promise<T> => {
    const k = key(subject);
    const at = injections.findIndex((i) => i.method === method && (i.subject === undefined || i.subject === k));
    const failure = at === -1 ? undefined : injections.splice(at, 1)[0]?.failure;
    callLog.push({ n: callLog.length + 1, method, subject: k, calendarId: "primary", ...detail, ...(failure ? { injected: failure } : {}) });
    if (failure !== undefined && failure !== "committed-then-timeout") throw failureError(failure);
    const result = run();
    if (failure === "committed-then-timeout") throw new CalendarError("unavailable", undefined, "timeout");
    return result;
  };

  // --- sync tokens and pages -------------------------------------------------------------------------------------

  const syncToken = (a: Account, seq: number): string => `sync.${a.epoch}.${seq}`;

  const parseSince = (a: Account, token: string): number => {
    const m = /^sync\.(\d+)\.(\d+)$/.exec(token);
    if (!m) throw refused(410);
    const since = Number(m[2]);
    if (Number(m[1]) !== a.epoch || since > a.seq) throw refused(410);
    return since;
  };

  const list = (subject: string, input: ListEventsInput): ListEventsResult => {
    const a = account(subject);
    const pageSize = input.maxResults ?? DEFAULT_PAGE;
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE) throw refused();
    let since = 0;
    let snapshot = a.seq;
    let offset = 0;
    let showDeleted = input.showDeleted === true;
    if (input.pageToken !== undefined) {
      const m = /^page\.(\d+)\.(\d+)\.(\d+)\.([01])\.(\d+)$/.exec(input.pageToken);
      if (!m || Number(m[3]) > Number(m[2]) || Number(m[2]) > a.seq) throw refused(400);
      if (Number(m[1]) !== a.epoch) throw refused(410);
      snapshot = Number(m[2]);
      since = Number(m[3]);
      showDeleted = m[4] === "1";
      offset = Number(m[5]);
    } else if (input.syncToken !== undefined) {
      // Google: with a sync token deleted items are always reported, and asking for them not to be is an error.
      if (input.showDeleted === false) throw refused(400);
      since = parseSince(a, input.syncToken);
      showDeleted = true;
    }
    const matching = [...a.events.values()]
      .filter((e) => e.seq > since && e.seq <= snapshot && (showDeleted || e.status !== "cancelled"))
      .sort((x, y) => x.seq - y.seq);
    const page = matching.slice(offset, offset + pageSize);
    const end = offset + pageSize;
    return {
      items: page.map(view),
      ...(end < matching.length
        ? { nextPageToken: `page.${a.epoch}.${snapshot}.${since}.${showDeleted ? 1 : 0}.${end}` }
        : { nextSyncToken: syncToken(a, snapshot) }),
    };
  };

  // --- free / busy -------------------------------------------------------------------------------------------------

  const busyOf = (calendarId: string, min: number, max: number): BusyInterval[] => {
    const a = accounts.get(calendarId.trim().toLowerCase());
    if (!a) return [];
    const spans: [number, number][] = [];
    for (const e of a.events.values()) {
      if (e.status === "cancelled" || !e.start || !e.end) continue;
      const s = Math.max(Date.parse(e.start.dateTime), min);
      const f = Math.min(Date.parse(e.end.dateTime), max);
      if (s < f) spans.push([s, f]);
    }
    spans.sort((x, y) => x[0] - y[0]);
    const merged: [number, number][] = [];
    for (const span of spans) {
      const last = merged[merged.length - 1];
      if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
      else merged.push([span[0], span[1]]);
    }
    return merged.map(([s, f]) => ({ start: new Date(s).toISOString(), end: new Date(f).toISOString() }));
  };

  // --- the client ----------------------------------------------------------------------------------------------

  const client: FakeGoogleCalendar = {
    get calls() {
      return callLog;
    },
    callsOf: (method) => callLog.filter((c) => c.method === method),
    inject(method, failure, subject) {
      injections.push({ method, failure, subject: subject === undefined ? undefined : key(subject) });
    },

    insertEvent: (subject, input: InsertEventInput) =>
      call("insertEvent", subject, { eventId: input.id, sendUpdates: input.sendUpdates }, () => {
        const a = account(subject);
        if (!EVENT_ID.test(input.id)) throw refused();
        requireWindow(input.start, input.end);
        if (a.events.has(input.id)) throw refused(409);
        const e: Stored = {
          seq: 0,
          id: input.id,
          etag: "",
          updated: "",
          status: "confirmed",
          summary: input.summary,
          description: input.description,
          start: structuredClone(input.start),
          end: structuredClone(input.end),
          attendees: normaliseAttendees(subject, input.attendees),
          extendedProperties: structuredClone(input.extendedProperties),
        };
        if (input.conference) e.conferenceData = conferenceFor(input.conference, input.id);
        stamp(a, e);
        a.events.set(e.id, e);
        return writeResult(e);
      }),

    getEvent: (subject, eventId) => call("getEvent", subject, { eventId }, () => view(live(account(subject), eventId))),

    patchEvent: (subject, eventId, input: PatchEventInput) =>
      call("patchEvent", subject, { eventId, sendUpdates: input.sendUpdates, ...(input.ifMatch !== undefined ? { ifMatch: input.ifMatch } : {}) }, () => {
        const a = account(subject);
        const e = live(a, eventId);
        if (input.ifMatch !== undefined && input.ifMatch !== e.etag) throw new CalendarError("changed", 412);
        const start = input.start ?? e.start;
        const end = input.end ?? e.end;
        if (start && end) requireWindow(start, end);
        if (input.summary !== undefined) e.summary = input.summary;
        if (input.description !== undefined) e.description = input.description;
        if (input.start !== undefined) e.start = structuredClone(input.start);
        if (input.end !== undefined) e.end = structuredClone(input.end);
        if (input.attendees !== undefined) e.attendees = normaliseAttendees(subject, input.attendees, e.attendees);
        if (input.conference === null) delete e.conferenceData;
        else if (input.conference !== undefined && e.conferenceData?.createRequest?.requestId !== input.conference.requestId) {
          e.conferenceData = conferenceFor(input.conference, e.id);
        }
        stamp(a, e);
        return writeResult(e);
      }),

    deleteEvent: (subject, eventId, sendUpdates) =>
      call("deleteEvent", subject, { eventId, sendUpdates }, () => {
        const a = account(subject);
        const e = live(a, eventId);
        tombstone(e);
        stamp(a, e);
      }),

    listEvents: (subject, input: ListEventsInput) =>
      call("listEvents", subject, { ...(input.syncToken !== undefined ? { syncToken: input.syncToken } : {}) }, () => list(subject, input)),

    watchEvents: (subject, input: WatchInput) =>
      call("watchEvents", subject, { channelId: input.id }, (): WatchResult => {
        if (input.id === "" || input.address === "" || !(input.ttlSeconds > 0)) throw refused();
        if (channelList.some((c) => c.id === input.id)) throw refused();
        resourceCounter += 1;
        const channel: ActiveChannel = {
          id: input.id,
          resourceId: `fake-resource-${resourceCounter}`,
          subject: key(subject),
          address: input.address,
          token: input.token,
          expiration: clock() + input.ttlSeconds * 1000,
        };
        channelList.push(channel);
        return { id: channel.id, resourceId: channel.resourceId, expiration: channel.expiration };
      }),

    stopChannel: (subject, channel) =>
      call("stopChannel", subject, { channelId: channel.id }, () => {
        const at = channelList.findIndex((c) => c.id === channel.id && c.resourceId === channel.resourceId && c.subject === key(subject));
        if (at === -1) throw refused(404);
        channelList.splice(at, 1);
      }),

    freeBusy: (subject, input: FreeBusyInput) =>
      call("freeBusy", subject, { calendars: [...input.calendars] }, (): FreeBusyResult => {
        const min = Date.parse(input.timeMin);
        const max = Date.parse(input.timeMax);
        if (Number.isNaN(min) || Number.isNaN(max) || min >= max) throw refused();
        if (input.calendars.length === 0 || input.calendars.length > MAX_FREEBUSY_CALENDARS) throw refused();
        const calendars: Record<string, { busy: BusyInterval[]; errors?: { domain: string; reason: string }[] }> = {};
        for (const id of input.calendars) {
          const reason = freeBusyErrors.get(id.trim().toLowerCase());
          calendars[id] = reason === undefined ? { busy: busyOf(id, min, max) } : { busy: [], errors: [{ domain: "global", reason }] };
        }
        return { calendars };
      }),

    eventsOf: (subject) =>
      [...account(subject).events.values()]
        .sort((x, y) => x.seq - y.seq)
        .map(view),
    eventOf(subject, eventId) {
      const e = account(subject).events.get(eventId);
      return e ? view(e) : undefined;
    },
    channels: (subject) => channelList.filter((c) => subject === undefined || c.subject === key(subject)).map((c) => ({ ...c })),

    simulateEdit(subject, eventId, change) {
      const a = account(subject);
      const e = live(a, eventId);
      if (change.summary !== undefined) e.summary = change.summary;
      if (change.start !== undefined) e.start = structuredClone(change.start);
      if (change.end !== undefined) e.end = structuredClone(change.end);
      stamp(a, e);
    },
    simulateRespond(subject, eventId, email, status) {
      const a = account(subject);
      const e = live(a, eventId);
      const lower = email.toLowerCase();
      const attendees = e.attendees ?? [];
      const at = attendees.findIndex((x) => x.email.toLowerCase() === lower);
      // A guest that was never invited is not added by an answer.
      if (at === -1) throw new Error(`fake calendar: ${email} is not an attendee of ${eventId}`);
      e.attendees = attendees.map((x, i) => (i === at ? { ...x, responseStatus: status } : x));
      stamp(a, e);
    },
    simulateDelete(subject, eventId) {
      const a = account(subject);
      const e = live(a, eventId);
      tombstone(e);
      stamp(a, e);
    },
    makeRecurring(subject, eventId, rule = "RRULE:FREQ=WEEKLY;COUNT=10") {
      const a = account(subject);
      const e = live(a, eventId);
      e.recurrence = [rule];
      stamp(a, e);
    },
    addInstance(subject, parentId, start, end) {
      const a = account(subject);
      const parent = live(a, parentId);
      if (!parent.recurrence) throw new Error(`fake calendar: ${parentId} is not recurring`);
      requireWindow(start, end);
      const id = `${parentId}_${new Date(instant(start)).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "")}`;
      if (a.events.has(id)) throw new Error(`fake calendar: instance ${id} exists`);
      const e: Stored = {
        seq: 0,
        id,
        etag: "",
        updated: "",
        status: "confirmed",
        start: structuredClone(start),
        end: structuredClone(end),
        recurringEventId: parentId,
        ...(parent.summary !== undefined ? { summary: parent.summary } : {}),
        ...(parent.attendees ? { attendees: structuredClone(parent.attendees) as EventAttendee[] } : {}),
        ...(parent.extendedProperties ? { extendedProperties: structuredClone(parent.extendedProperties) } : {}),
      };
      stamp(a, e);
      a.events.set(e.id, e);
      return view(e);
    },
    invalidateSyncTokens(subject) {
      account(subject).epoch += 1;
    },
    seedEvent(subject, event) {
      const a = account(subject);
      if (!EVENT_ID.test(event.id) || a.events.has(event.id)) throw new Error(`fake calendar: cannot seed ${event.id}`);
      requireWindow(event.start, event.end);
      const e: Stored = {
        seq: 0,
        id: event.id,
        etag: "",
        updated: "",
        status: "confirmed",
        start: structuredClone(event.start),
        end: structuredClone(event.end),
        ...(event.summary !== undefined ? { summary: event.summary } : {}),
        ...(event.attendees ? { attendees: normaliseAttendees(subject, event.attendees) } : {}),
      };
      stamp(a, e);
      a.events.set(e.id, e);
      return view(e);
    },
    failFreeBusyFor(calendarId, reason) {
      const k = calendarId.trim().toLowerCase();
      if (reason === null) freeBusyErrors.delete(k);
      else freeBusyErrors.set(k, reason);
    },
  };
  return client;
}
