/**
 * The Google Calendar client behind an interface (specs/20261126-meeting-scheduling plan.md § Google client).
 *
 * Two implementations: the real adapter (`googleCalendar.ts`, T4) and the in-memory `FakeGoogleCalendar`
 * (`fakeGoogleCalendar.ts`, T3). Nothing else in meetings-api talks to Google: `CalendarAccess` (T7) is the only
 * caller of this interface, and it is the only place a `subject` is chosen (the verified JWT `email` for a request,
 * a stored `organiserEmail` for a job).
 *
 * Every method takes the `subject` it acts as (domain-wide delegation) and always acts on that subject's
 * `calendars/primary`. No other calendar id is ever built. The scopes of a call are the adapter's business (each
 * method asks for its own minimal set); callers never name one.
 *
 * Failures are a CLOSED set, never Google's text (a Google message can carry an email, a key id, an event title):
 *   - `not_available`: the delegation, the user or the permission is not there (token `unauthorized_client`,
 *     `access_denied`, `invalid_grant`; 401 / 403 `forbidden` / `insufficientPermissions`). Not worth retrying.
 *   - `refused`: Google will refuse the same request again (400, 404, 409, 410). `status` says which, so a caller can
 *     tell a duplicate id (409) or an already-gone event (404 / 410) from a bad request.
 *   - `changed`: the `If-Match` precondition failed (412): the event changed in Google since the stored etag.
 *   - `unavailable`: transient (403 rate limits, 429, 5xx, timeout, network). The write may or may not have landed.
 */

export const CALENDAR_ERROR_CODES = ["not_available", "refused", "changed", "unavailable"] as const;
export type CalendarErrorCode = (typeof CALENDAR_ERROR_CODES)[number];

/** A failed Google call, reduced to a closed code, an HTTP status when there was one, and nothing else. */
export class CalendarError extends Error {
  constructor(
    readonly code: CalendarErrorCode,
    /** The HTTP status Google answered, when it answered: 409 duplicate id, 410 gone (event or sync token), 412 changed. */
    readonly status?: number,
    /** Why a call with no status failed: our own timeout, or the network. Never a message. */
    readonly reason?: "timeout" | "network",
  ) {
    super(`calendar call failed: ${code}${status !== undefined ? ` (HTTP ${status})` : ""}`);
    this.name = "CalendarError";
  }

  /** `events.insert` with an id that already exists (a previous attempt landed, or the id was used and deleted). */
  get isDuplicate(): boolean {
    return this.status === 409;
  }

  /** The event, or the sync token, no longer exists (404 / 410). */
  get isGone(): boolean {
    return this.status === 404 || this.status === 410;
  }
}

/** `sendUpdates` is always explicit on a write: the scheduling code always says `all`, and the call log shows it. */
export type SendUpdates = "all" | "externalOnly" | "none";

export type ResponseStatus = "needsAction" | "accepted" | "declined" | "tentative";

export interface EventTime {
  /** An RFC 3339 instant with an offset (`Z` for UTC). */
  readonly dateTime: string;
  /** The IANA zone the event is shown in (the caller's). */
  readonly timeZone?: string;
}

export interface EventAttendee {
  readonly email: string;
  readonly displayName?: string;
  readonly responseStatus?: ResponseStatus;
  /** Set by Google on the organiser's own entry. */
  readonly organizer?: boolean;
  readonly self?: boolean;
}

export interface ConferenceRequest {
  /** `"<meetingId>-<scheduleVersion>"`: a repeated insert / patch with the same id never makes a second Meet. */
  readonly requestId: string;
  readonly type: "hangoutsMeet";
}

export interface ConferenceData {
  readonly createRequest?: { readonly requestId: string; readonly status: { readonly statusCode: "pending" | "success" | "failure" } };
  readonly entryPoints?: readonly { readonly entryPointType: "video"; readonly uri: string }[];
}

/** An event as read back (`events.get` / `events.list`). */
export interface CalendarEvent {
  readonly id: string;
  readonly etag: string;
  /** RFC 3339 instant of the last change; strictly increases with every write to the event. */
  readonly updated: string;
  readonly status: "confirmed" | "cancelled";
  readonly summary?: string;
  readonly description?: string;
  readonly start?: EventTime;
  readonly end?: EventTime;
  readonly attendees?: readonly EventAttendee[];
  readonly conferenceData?: ConferenceData;
  readonly extendedProperties?: { readonly private?: Readonly<Record<string, string>> };
  /** Set on a recurring event (RRULE lines). A meeting made from one is detached (AC-5.x, T25). */
  readonly recurrence?: readonly string[];
  /** Set on an instance of a recurring event. */
  readonly recurringEventId?: string;
}

/** The slice `insert` and `patch` give back (their `fields` mask). */
export interface EventWriteResult {
  readonly id: string;
  readonly etag: string;
  readonly updated: string;
  readonly status: "confirmed" | "cancelled";
  readonly conferenceData?: Pick<ConferenceData, "createRequest">;
}

export interface InsertEventInput {
  /** Chosen by the caller (a–v, 0–9, 5 to 1024 characters): the idempotency anchor of a create. */
  readonly id: string;
  readonly summary: string;
  readonly description: string;
  readonly start: EventTime;
  readonly end: EventTime;
  readonly attendees: readonly EventAttendee[];
  readonly guestsCanInviteOthers: false;
  readonly guestsCanModify: false;
  readonly extendedProperties: { readonly private: Readonly<Record<string, string>> };
  /** `online` only; absent for `in_person`. */
  readonly conference?: ConferenceRequest;
  readonly sendUpdates: SendUpdates;
}

/** A patch: only the keys present are changed (an array, `attendees` above all, is replaced as a whole). */
export interface PatchEventInput {
  readonly summary?: string;
  readonly description?: string;
  readonly start?: EventTime;
  readonly end?: EventTime;
  readonly attendees?: readonly EventAttendee[];
  /** A request adds a Meet; `null` removes the conference data (format changed to `in_person`). */
  readonly conference?: ConferenceRequest | null;
  /** The stored etag; a mismatch is `changed` (412) and nothing is written. */
  readonly ifMatch?: string;
  readonly sendUpdates: SendUpdates;
}

export interface ListEventsInput {
  /** A token from an earlier list: only what changed since is returned, cancelled items included. An invalid one is 410. */
  readonly syncToken?: string;
  readonly pageToken?: string;
  /** Include cancelled items. With a `syncToken` they are always included and `false` is refused (as Google does). */
  readonly showDeleted?: boolean;
  /** 1 to 2500; default 250. */
  readonly maxResults?: number;
}

export interface ListEventsResult {
  readonly items: readonly CalendarEvent[];
  readonly nextPageToken?: string;
  /** Only on the last page. Save it only after every page has been applied. */
  readonly nextSyncToken?: string;
}

/**
 * The window read of the Calendar page (plan § Amendments during implementation, 4). `listEvents` is the sync's read only; this
 * is the page's, so the sync's masks and the window's masks are never mixed. Everything but the window and the page token is
 * fixed by the adapter (`singleEvents=true`, `orderBy=startTime`, `showDeleted=false`, `maxAttendees=1`, `maxResults=250`) and is
 * not an option of the caller.
 */
export interface ListWindowInput {
  /** RFC 3339 instant with an offset; the route has already checked `timeMax - timeMin <= 8 days`. Events ending after it are included. */
  readonly timeMin: string;
  /** RFC 3339 instant with an offset. Events starting before it are included. */
  readonly timeMax: string;
  /** The `nextPageToken` of the previous page, with the same window. */
  readonly pageToken?: string;
}

/** One event (or one instance of a recurring event) of the window: title and time only, nothing else of the event. */
export interface WindowEvent {
  readonly id: string;
  /** Cancelled instances are not returned (`showDeleted=false`). */
  readonly status: "confirmed" | "tentative";
  /** Absent when Google gives none (shown as the UI's "(no title)"). */
  readonly summary?: string;
  /** `date` (and no `dateTime`) is an all-day event; `end.date` is exclusive. */
  readonly start: { readonly dateTime?: string; readonly date?: string };
  readonly end: { readonly dateTime?: string; readonly date?: string };
  /** `default`, `outOfOffice`, `focusTime`, `workingLocation`, ... as Google names it. */
  readonly eventType?: string;
  /** The caller's own attendee entry (`self: true`), if the event has one; `declined` is kept. No other attendee data survives. */
  readonly selfResponse?: ResponseStatus;
}

export interface ListWindowResult {
  readonly items: readonly WindowEvent[];
  readonly nextPageToken?: string;
}

const RFC3339_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/** True for an RFC 3339 instant WITH an offset (Google refuses one without) that is a real date. */
export function isRfc3339Instant(value: string): boolean {
  return RFC3339_WITH_OFFSET.test(value) && !Number.isNaN(Date.parse(value));
}

/** True for a usable window: both ends are RFC 3339 instants with an offset and `timeMin` is before `timeMax`. */
export function isValidWindow(input: Pick<ListWindowInput, "timeMin" | "timeMax">): boolean {
  return isRfc3339Instant(input.timeMin) && isRfc3339Instant(input.timeMax) && Date.parse(input.timeMin) < Date.parse(input.timeMax);
}

export interface WatchInput {
  /** A random UUID chosen by the caller. */
  readonly id: string;
  readonly address: string;
  /** Echoed by Google in `X-Goog-Channel-Token`. */
  readonly token: string;
  readonly ttlSeconds: number;
}

export interface WatchResult {
  readonly id: string;
  readonly resourceId: string;
  /** Epoch milliseconds. */
  readonly expiration: number;
}

export interface FreeBusyInput {
  readonly timeMin: string;
  readonly timeMax: string;
  /** Calendar ids of the colleagues to read: their primary calendar is their email. */
  readonly calendars: readonly string[];
}

export interface BusyInterval {
  readonly start: string;
  readonly end: string;
}

export interface FreeBusyResult {
  readonly calendars: Readonly<Record<string, { readonly busy: readonly BusyInterval[]; readonly errors?: readonly { readonly domain: string; readonly reason: string }[] }>>;
}

export interface CalendarClient {
  insertEvent(subject: string, input: InsertEventInput): Promise<EventWriteResult>;
  getEvent(subject: string, eventId: string): Promise<CalendarEvent>;
  patchEvent(subject: string, eventId: string, input: PatchEventInput): Promise<EventWriteResult>;
  /** 404 / 410 (already gone) are `refused` with that status: the caller treats them as success (plan § Cancel). */
  deleteEvent(subject: string, eventId: string, sendUpdates: SendUpdates): Promise<void>;
  listEvents(subject: string, input: ListEventsInput): Promise<ListEventsResult>;
  /** The Calendar page's read: the instances of `calendars/primary` inside the window, ordered by start (T65). */
  listWindow(subject: string, input: ListWindowInput): Promise<ListWindowResult>;
  watchEvents(subject: string, input: WatchInput): Promise<WatchResult>;
  stopChannel(subject: string, channel: { readonly id: string; readonly resourceId: string }): Promise<void>;
  freeBusy(subject: string, input: FreeBusyInput): Promise<FreeBusyResult>;
}

/** The method names of `CalendarClient`, for failure injection and call logs. */
export type CalendarMethod = "insertEvent" | "getEvent" | "patchEvent" | "deleteEvent" | "listEvents" | "listWindow" | "watchEvents" | "stopChannel" | "freeBusy";
