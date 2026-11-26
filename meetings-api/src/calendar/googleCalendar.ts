/**
 * The real Google Calendar adapter (specs/20261126-meeting-scheduling plan.md § Google client; T4).
 *
 * Implements `CalendarClient` over Calendar API v3 with domain-wide delegation. NOTHING else in meetings-api imports this
 * file but `CalendarAccess` (T7), which is also the only place a `subject` is chosen.
 *
 *   - Identity: google-auth-library `JWT({ email, key, scopes, subject })`, one client per `(subject, scope set)`, held in a
 *     500-entry LRU (the library caches the access token until shortly before it expires). A client whose token Google
 *     rejects (401) is dropped from the LRU so the next call exchanges a fresh assertion.
 *   - Scopes per call: an event method asks only for the events scope, `freeBusy` only for the free/busy scope, so a token
 *     minted for availability cannot write (the pair comes from `MEETINGS_CALENDAR_SCOPES`, validated against the plan's table).
 *   - Calendar: always `calendars/primary` of the subject. No other calendar id is ever built. (`freeBusy` and `channels.stop`
 *     are not calendar-scoped resources in Google's API: the first names the colleagues' calendars in its body, as the caller;
 *     the second names a channel.)
 *   - Time: 8 s per API request (headers and body), 10 s per token exchange. No retry here (the job runner owns retry; a
 *     hidden one would multiply it), no redirects.
 *   - Errors: a CLOSED set (`CalendarError`), never Google's text. A Google message can carry an email, a key id or an event
 *     title, so nothing from a response body or a library error reaches the thrown error (no `cause` either); only a parsed
 *     short `reason` code is read, to tell a rate limit from a refusal.
 *
 *     token exchange   unauthorized_client / access_denied / invalid_grant / invalid_scope / any other 4xx  -> not_available
 *                      408, 429, 5xx, timeout, network                                                      -> unavailable
 *     API 401                                                                                                -> not_available
 *     API 403          rateLimitExceeded, userRateLimitExceeded, quotaExceeded, calendarUsageLimitsExceeded  -> unavailable
 *                      anything else (forbidden, insufficientPermissions, accessNotConfigured, ...)          -> not_available
 *     API 412                                                                                                -> changed
 *     API 400 / 404 / 409 / 410 and any other 4xx                                                            -> refused (status kept)
 *     API 408, 429, 5xx, timeout, network, an unreadable 2xx                                                 -> unavailable
 */

import { JWT, gaxios } from "google-auth-library";
import { CALENDAR_EVENT_SCOPES, CALENDAR_FREEBUSY_SCOPES, DEFAULT_CALENDAR_SCOPES } from "../lib/env";
import type { ServiceAccountKey } from "../lib/residency";
import {
  CalendarError,
  type CalendarClient,
  type CalendarEvent,
  type ConferenceRequest,
  type EventAttendee,
  type EventTime,
  type EventWriteResult,
  type FreeBusyInput,
  type FreeBusyResult,
  type InsertEventInput,
  type ListEventsInput,
  type ListEventsResult,
  type ListWindowInput,
  type ListWindowResult,
  type PatchEventInput,
  type ResponseStatus,
  type SendUpdates,
  type WatchInput,
  type WatchResult,
  type WindowEvent,
  isValidWindow,
} from "./calendarClient";

export const CALENDAR_API_BASE = "https://www.googleapis.com/calendar/v3";
export const REQUEST_TIMEOUT_MS = 8_000;
export const TOKEN_TIMEOUT_MS = 10_000;
export const JWT_CACHE_SIZE = 500;

// ─── `fields` masks (plan § Google client, § Sync from Google) ───────────────────────────────────────────────────────

const ATTENDEE_FIELDS = "attendees(email,responseStatus,self,organizer)";
/** What the sync reads of an event. `recurrence` and `recurringEventId` detect an event made recurring in Google (A9, plan amendment 2). */
const ITEM_FIELDS = `id,etag,status,updated,summary,start,end,recurrence,recurringEventId,${ATTENDEE_FIELDS}`;
/** `events.list` of an incremental sync (plan § Sync from Google). */
export const LIST_FIELDS = `items(${ITEM_FIELDS}),nextPageToken,nextSyncToken`;
/** `events.list` with no sync token: only the first token is wanted, so no event content is read (R7, plan § Channel). */
export const TOKEN_ONLY_FIELDS = "nextPageToken,nextSyncToken";
/** `events.get` (410 path, the 409 duplicate check, recovery): the item mask plus our own marker `operaiMeetingId`. */
export const GET_FIELDS = `${ITEM_FIELDS},extendedProperties(private)`;
/** `events.insert` / `events.patch`: only what the create / change needs back. */
export const WRITE_FIELDS = "id,etag,updated,status,conferenceData/createRequest/status";
/**
 * `events.list` of the Calendar page's window (plan § Amendments during implementation, 4): title, time, kind and the caller's own
 * answer only. Deliberately NOT read: `extendedProperties` (the Operai join is by event id; a personal event's private properties
 * are another app's data), `description`, `location`, `conferenceData`, and any attendee `email` (`maxAttendees=1` already keeps
 * Google to the caller's own entry; the mask keeps its address off the wire as well).
 */
export const WINDOW_FIELDS = "items(id,status,summary,start,end,eventType,attendees(self,responseStatus)),nextPageToken";
/** The window's fixed page size: not an option of the caller. */
export const WINDOW_PAGE_SIZE = 250;
export const WATCH_FIELDS = "id,resourceId,expiration";
export const FREEBUSY_FIELDS = "calendars";

// ─── Options ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface GoogleCalendarOptions {
  /** The calendar service account's key (parsed by `parseServiceAccountKey`; never logged). */
  readonly key: ServiceAccountKey;
  /** `MEETINGS_CALENDAR_SCOPES`: one events scope and one free/busy scope of the plan's table. Default: the preferred pair. */
  readonly scopes?: readonly string[];
  /** Tests pass a stub, used for the API calls AND the token exchange. Default: `globalThis.fetch`, looked up per call. */
  readonly fetchImpl?: typeof fetch;
  /** Epoch milliseconds; stamps a cancelled item Google reported without `updated`. Default: `Date.now`. */
  readonly now?: () => number;
  /** Capacity of the JWT client cache. Default 500. */
  readonly maxClients?: number;
}

export interface GoogleCalendar extends CalendarClient {
  /** Clients currently cached (one per subject and scope set). */
  cachedClients(): number;
}

// ─── The JWT client cache ────────────────────────────────────────────────────────────────────────────────────────────

/** A least-recently-used map: reading an entry makes it the newest; adding past `capacity` drops the oldest. */
export class Lru<V> {
  private readonly map = new Map<string, V>();
  constructor(private readonly capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new Error("Lru capacity must be a positive integer");
  }
  get size(): number {
    return this.map.size;
  }
  get(key: string): V | undefined {
    const value = this.map.get(key);
    if (value === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }
  set(key: string, value: V): void {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.capacity) {
      const oldest = this.map.keys().next();
      if (oldest.done) break;
      this.map.delete(oldest.value);
    }
  }
  delete(key: string): void {
    this.map.delete(key);
  }
}

/** The one events scope and the one free/busy scope this adapter will ever ask for; refuses a set that has no pair. */
function pickScopes(scopes: readonly string[]): { readonly events: string; readonly freeBusy: string } {
  const events = scopes.find((s) => (CALENDAR_EVENT_SCOPES as readonly string[]).includes(s));
  const freeBusy = scopes.find((s) => (CALENDAR_FREEBUSY_SCOPES as readonly string[]).includes(s));
  if (events === undefined || freeBusy === undefined) {
    throw new Error("calendar scopes need one events scope and one free/busy scope of the allowed table");
  }
  return { events, freeBusy };
}

// ─── Error mapping ───────────────────────────────────────────────────────────────────────────────────────────────────

const RATE_LIMIT_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "calendarUsageLimitsExceeded"]);

/** A short machine reason (`rateLimitExceeded`) from a Google error body, or `undefined`. Never a message. */
function reasonOf(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const error = (body as { error?: unknown }).error;
  if (typeof error !== "object" || error === null) return undefined;
  const errors = (error as { errors?: unknown }).errors;
  if (Array.isArray(errors)) {
    for (const entry of errors) {
      const reason = (entry as { reason?: unknown } | null)?.reason;
      if (typeof reason === "string" && /^[A-Za-z]{1,40}$/.test(reason)) return reason;
    }
  }
  const status = (error as { status?: unknown }).status;
  return typeof status === "string" && /^[A-Z_]{1,40}$/.test(status) ? status : undefined;
}

/** An API answer that is not 2xx, as the closed error. `reason` is the parsed short code, when the body had one. */
export function mapApiFailure(status: number, reason: string | undefined): CalendarError {
  if (status === 401) return new CalendarError("not_available", status);
  if (status === 403) {
    return reason !== undefined && RATE_LIMIT_REASONS.has(reason) ? new CalendarError("unavailable", status) : new CalendarError("not_available", status);
  }
  if (status === 412) return new CalendarError("changed", status);
  if (status === 408 || status === 429 || status >= 500) return new CalendarError("unavailable", status);
  return new CalendarError("refused", status);
}

const TIMEOUT_NAMES = new Set(["TimeoutError", "AbortError", "ETIMEDOUT", "ECONNABORTED", "ABORT_ERR"]);

/** A failure with no HTTP answer (our timeout, the network), or a token-exchange failure, as the closed error. */
function mapThrown(error: unknown): CalendarError {
  if (error instanceof CalendarError) return error;
  const e = (typeof error === "object" && error !== null ? error : {}) as {
    status?: unknown;
    code?: unknown;
    name?: unknown;
    response?: { status?: unknown; data?: unknown };
  };
  const status = typeof e.status === "number" ? e.status : typeof e.response?.status === "number" ? e.response.status : undefined;
  if (status !== undefined) {
    // The token endpoint answered. 408 / 429 / 5xx are transient; every other 4xx (`unauthorized_client`, `access_denied`,
    // `invalid_grant`, `invalid_scope`, a bad request) means this subject cannot be impersonated with these scopes.
    return status === 408 || status === 429 || status >= 500 ? new CalendarError("unavailable", status) : new CalendarError("not_available", status);
  }
  // The token endpoint may answer in the error's text/data with no HTTP status on the error object.
  const data = e.response?.data;
  const oauth = typeof data === "object" && data !== null ? (data as { error?: unknown }).error : undefined;
  if (typeof oauth === "string" && ["unauthorized_client", "access_denied", "invalid_grant", "invalid_scope"].includes(oauth)) {
    return new CalendarError("not_available");
  }
  const marker = typeof e.code === "string" ? e.code : typeof e.name === "string" ? e.name : "";
  return new CalendarError("unavailable", undefined, TIMEOUT_NAMES.has(marker) ? "timeout" : "network");
}

// ─── Response shaping: only known keys are copied, nothing Google adds leaks through ──────────────────────────────────

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

const RESPONSE_STATUSES: readonly string[] = ["needsAction", "accepted", "declined", "tentative"];

function toTime(v: unknown): EventTime | undefined {
  // An all-day event (`date`, no `dateTime`) has no instant: left out, so a sync sees "no time change" rather than a made-up one.
  if (!isRecord(v)) return undefined;
  const dateTime = str(v["dateTime"]);
  if (dateTime === undefined || Number.isNaN(Date.parse(dateTime))) return undefined;
  const timeZone = str(v["timeZone"]);
  return { dateTime, ...(timeZone !== undefined ? { timeZone } : {}) };
}

function toAttendees(v: unknown): EventAttendee[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: EventAttendee[] = [];
  for (const raw of v) {
    if (!isRecord(raw)) continue;
    const email = str(raw["email"]);
    if (email === undefined) continue;
    const displayName = str(raw["displayName"]);
    const responseStatus = str(raw["responseStatus"]);
    out.push({
      email,
      ...(displayName !== undefined ? { displayName } : {}),
      ...(responseStatus !== undefined && RESPONSE_STATUSES.includes(responseStatus) ? { responseStatus: responseStatus as ResponseStatus } : {}),
      ...(raw["organizer"] === true ? { organizer: true } : {}),
      ...(raw["self"] === true ? { self: true } : {}),
    });
  }
  return out;
}

function toPrivateProperties(v: unknown): Record<string, string> | undefined {
  if (!isRecord(v) || !isRecord(v["private"])) return undefined;
  const out: Record<string, string> = {};
  for (const [k, value] of Object.entries(v["private"])) if (typeof value === "string") out[k] = value;
  return out;
}

/**
 * An `events` resource as a `CalendarEvent`. A deleted item may come without `etag` and `updated` (Google guarantees only the
 * id): its `updated` is the moment it was read, so a deletion is never ordered before what is stored and is never dropped as
 * stale. Any other item without them is a broken answer.
 */
function toEvent(raw: unknown, now: () => number): CalendarEvent {
  if (!isRecord(raw)) throw new CalendarError("unavailable");
  const id = str(raw["id"]);
  const rawStatus = str(raw["status"]);
  if (id === undefined) throw new CalendarError("unavailable");
  const cancelled = rawStatus === "cancelled";
  let etag = str(raw["etag"]);
  let updated = str(raw["updated"]);
  if (updated === undefined || Number.isNaN(Date.parse(updated))) {
    if (!cancelled) throw new CalendarError("unavailable");
    updated = new Date(now()).toISOString();
  }
  if (etag === undefined) {
    if (!cancelled) throw new CalendarError("unavailable");
    etag = "";
  }
  const summary = str(raw["summary"]);
  const start = toTime(raw["start"]);
  const end = toTime(raw["end"]);
  const attendees = toAttendees(raw["attendees"]);
  const privateProps = toPrivateProperties(raw["extendedProperties"]);
  const recurrence = Array.isArray(raw["recurrence"]) ? raw["recurrence"].filter((r): r is string => typeof r === "string") : undefined;
  const recurringEventId = str(raw["recurringEventId"]);
  return {
    id,
    etag,
    updated,
    // Google's `tentative` is still a live event.
    status: cancelled ? "cancelled" : "confirmed",
    ...(summary !== undefined ? { summary } : {}),
    ...(start !== undefined ? { start } : {}),
    ...(end !== undefined ? { end } : {}),
    ...(attendees !== undefined ? { attendees } : {}),
    ...(privateProps !== undefined ? { extendedProperties: { private: privateProps } } : {}),
    ...(recurrence !== undefined && recurrence.length > 0 ? { recurrence } : {}),
    ...(recurringEventId !== undefined ? { recurringEventId } : {}),
  };
}

const ALL_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A window item's `start` / `end`: an instant (`dateTime`) or a day (`date`); `undefined` when it is neither. */
function toWindowTime(v: unknown): { dateTime?: string; date?: string } | undefined {
  if (!isRecord(v)) return undefined;
  const dateTime = str(v["dateTime"]);
  if (dateTime !== undefined && !Number.isNaN(Date.parse(dateTime))) return { dateTime };
  const date = str(v["date"]);
  if (date !== undefined && ALL_DAY.test(date) && !Number.isNaN(Date.parse(`${date}T00:00:00Z`))) return { date };
  return undefined;
}

/**
 * One item of a window answer as a `WindowEvent`: only the known keys are copied. `selfResponse` comes from the `self: true`
 * attendee entry; every other attendee datum (an address, a name) is dropped, and so is anything the mask did not ask for but a
 * response might carry. Returns `null` for an item that must not be listed (a cancelled one, which `showDeleted=false` should not
 * deliver); an item without an id or a time is a broken answer.
 */
function toWindowEvent(raw: unknown): WindowEvent | null {
  if (!isRecord(raw)) throw new CalendarError("unavailable");
  const id = str(raw["id"]);
  if (id === undefined) throw new CalendarError("unavailable");
  const rawStatus = str(raw["status"]);
  if (rawStatus === "cancelled") return null;
  const start = toWindowTime(raw["start"]);
  const end = toWindowTime(raw["end"]);
  if (start === undefined || end === undefined) throw new CalendarError("unavailable");
  const summary = str(raw["summary"]);
  const eventType = str(raw["eventType"]);
  let selfResponse: ResponseStatus | undefined;
  if (Array.isArray(raw["attendees"])) {
    const self = raw["attendees"].find((a) => isRecord(a) && a["self"] === true);
    const answer = isRecord(self) ? str(self["responseStatus"]) : undefined;
    if (answer !== undefined && RESPONSE_STATUSES.includes(answer)) selfResponse = answer as ResponseStatus;
  }
  return {
    id,
    // Google's `tentative` is kept (the page may show it); anything else live is `confirmed`.
    status: rawStatus === "tentative" ? "tentative" : "confirmed",
    ...(summary !== undefined ? { summary } : {}),
    start,
    end,
    // A short machine name (`outOfOffice`), never free text.
    ...(eventType !== undefined && /^[A-Za-z]{1,40}$/.test(eventType) ? { eventType } : {}),
    ...(selfResponse !== undefined ? { selfResponse } : {}),
  };
}

function toWriteResult(raw: unknown, conference: ConferenceRequest | null | undefined): EventWriteResult {
  if (!isRecord(raw)) throw new CalendarError("unavailable");
  const id = str(raw["id"]);
  const etag = str(raw["etag"]);
  const updated = str(raw["updated"]);
  if (id === undefined || etag === undefined || updated === undefined) throw new CalendarError("unavailable");
  const statusCode = isRecord(raw["conferenceData"]) && isRecord(raw["conferenceData"]["createRequest"]) && isRecord(raw["conferenceData"]["createRequest"]["status"])
    ? raw["conferenceData"]["createRequest"]["status"]["statusCode"]
    : undefined;
  const code = statusCode === "pending" || statusCode === "success" || statusCode === "failure" ? statusCode : undefined;
  return {
    id,
    etag,
    updated,
    status: raw["status"] === "cancelled" ? "cancelled" : "confirmed",
    // The mask returns only `createRequest.status`; the request id is the one we sent.
    ...(code !== undefined && conference ? { conferenceData: { createRequest: { requestId: conference.requestId, status: { statusCode: code } } } } : {}),
  };
}

// ─── Request bodies ──────────────────────────────────────────────────────────────────────────────────────────────────

const conferenceBody = (c: ConferenceRequest) => ({
  createRequest: { requestId: c.requestId, conferenceSolutionKey: { type: c.type } },
});

const attendeeBody = (a: EventAttendee) => ({
  email: a.email,
  ...(a.displayName !== undefined ? { displayName: a.displayName } : {}),
  ...(a.responseStatus !== undefined ? { responseStatus: a.responseStatus } : {}),
  ...(a.organizer !== undefined ? { organizer: a.organizer } : {}),
  ...(a.self !== undefined ? { self: a.self } : {}),
});

const timeBody = (t: EventTime) => ({ dateTime: t.dateTime, ...(t.timeZone !== undefined ? { timeZone: t.timeZone } : {}) });

const EVENT_ID = /^[a-v0-9]{5,1024}$/;
const SUBJECT = /^[^\s@]+@[^\s@]+$/;
const SEND_UPDATES: readonly SendUpdates[] = ["all", "externalOnly", "none"];

// ─── The adapter ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** `fetch`, looked up per call so a test (or Bun) can replace `globalThis.fetch`. */
const lateFetch = ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args)) as typeof fetch;

type Scope = "events" | "freeBusy";

interface RequestSpec {
  readonly method: "GET" | "POST" | "PATCH" | "DELETE";
  /** Relative to the API base, starting with `/`. */
  readonly path: string;
  readonly query?: Readonly<Record<string, string | undefined>>;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  readonly scope: Scope;
}

export function createGoogleCalendar(options: GoogleCalendarOptions): GoogleCalendar {
  const scopes = pickScopes(options.scopes ?? DEFAULT_CALENDAR_SCOPES);
  const fetchImpl = options.fetchImpl ?? lateFetch;
  const now = options.now ?? Date.now;
  const clients = new Lru<JWT>(options.maxClients ?? JWT_CACHE_SIZE);

  const transporter = () =>
    new gaxios.Gaxios({
      timeout: TOKEN_TIMEOUT_MS,
      // The job runner owns retry (ADR 20261104-durable-job-runner-work-queued-state-derived).
      retry: false,
      retryConfig: { retry: 0 },
      fetchImplementation: fetchImpl,
    });

  /** The JWT client of `(subject, one scope)`. Callers pass a normalised, validated subject. */
  const clientFor = (subject: string, scope: string): { readonly jwt: JWT; readonly cacheKey: string } => {
    const cacheKey = `${subject}\u0000${scope}`;
    let jwt = clients.get(cacheKey);
    if (!jwt) {
      jwt = new JWT({ email: options.key.clientEmail, key: options.key.privateKey, scopes: [scope], subject, transporter: transporter() });
      clients.set(cacheKey, jwt);
    }
    return { jwt, cacheKey };
  };

  /** One API call as `subject`: token, request, closed errors. Returns the parsed JSON body (`undefined` on 204). */
  async function call(subjectIn: string, spec: RequestSpec): Promise<unknown> {
    const subject = subjectIn.trim().toLowerCase();
    // No (or no usable) subject, no token: nothing to impersonate, and nothing is sent.
    if (!SUBJECT.test(subject)) throw new CalendarError("not_available");
    const { jwt, cacheKey } = clientFor(subject, spec.scope === "events" ? scopes.events : scopes.freeBusy);

    let token: string | null | undefined;
    try {
      token = (await jwt.getAccessToken()).token;
    } catch (error) {
      clients.delete(cacheKey);
      throw mapThrown(error);
    }
    // An answer with no token is a broken exchange, not a refusal.
    if (!token) throw new CalendarError("unavailable");

    const url = new URL(`${CALENDAR_API_BASE}${spec.path}`);
    for (const [k, v] of Object.entries(spec.query ?? {})) if (v !== undefined) url.searchParams.set(k, v);

    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: spec.method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          ...(spec.body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...spec.headers,
        },
        ...(spec.body !== undefined ? { body: JSON.stringify(spec.body) } : {}),
        signal: timeout,
        redirect: "error",
      });
    } catch {
      throw new CalendarError("unavailable", undefined, timeout.aborted ? "timeout" : "network");
    }

    try {
      if (!response.ok) {
        let reason: string | undefined;
        try {
          reason = reasonOf(await response.json());
        } catch {
          // An unreadable error body: the status alone decides.
        }
        // The token was refused: the cached client may hold a revoked one; the next call exchanges again.
        if (response.status === 401) clients.delete(cacheKey);
        throw mapApiFailure(response.status, reason);
      }
      if (response.status === 204) return undefined;
      const text = await response.text();
      if (text === "") return undefined;
      return JSON.parse(text) as unknown;
    } catch (error) {
      if (error instanceof CalendarError) throw error;
      // The body stalled past the deadline, or was not JSON: the call may have landed; transient.
      throw new CalendarError("unavailable", undefined, timeout.aborted ? "timeout" : "network");
    } finally {
      await response.body?.cancel().catch(() => {});
    }
  }

  const eventPath = (eventId: string): string => {
    if (eventId === "") throw new CalendarError("refused", 400);
    return `/calendars/primary/events/${encodeURIComponent(eventId)}`;
  };
  const sendUpdatesOf = (value: SendUpdates): SendUpdates => {
    if (!SEND_UPDATES.includes(value)) throw new CalendarError("refused", 400);
    return value;
  };

  return {
    cachedClients: () => clients.size,

    async insertEvent(subject, input: InsertEventInput) {
      if (!EVENT_ID.test(input.id)) throw new CalendarError("refused", 400);
      const raw = await call(subject, {
        method: "POST",
        path: "/calendars/primary/events",
        query: { sendUpdates: sendUpdatesOf(input.sendUpdates), conferenceDataVersion: "1", fields: WRITE_FIELDS },
        scope: "events",
        body: {
          id: input.id,
          summary: input.summary,
          description: input.description,
          start: timeBody(input.start),
          end: timeBody(input.end),
          attendees: input.attendees.map(attendeeBody),
          guestsCanInviteOthers: input.guestsCanInviteOthers,
          guestsCanModify: input.guestsCanModify,
          extendedProperties: { private: { ...input.extendedProperties.private } },
          // `online` only: an in-person event has no `conferenceData` key at all.
          ...(input.conference ? { conferenceData: conferenceBody(input.conference) } : {}),
        },
      });
      return toWriteResult(raw, input.conference);
    },

    async getEvent(subject, eventId) {
      const raw = await call(subject, { method: "GET", path: eventPath(eventId), query: { fields: GET_FIELDS }, scope: "events" });
      return toEvent(raw, now);
    },

    async patchEvent(subject, eventId, input: PatchEventInput) {
      const body: Record<string, unknown> = {};
      if (input.summary !== undefined) body["summary"] = input.summary;
      if (input.description !== undefined) body["description"] = input.description;
      if (input.start !== undefined) body["start"] = timeBody(input.start);
      if (input.end !== undefined) body["end"] = timeBody(input.end);
      if (input.attendees !== undefined) body["attendees"] = input.attendees.map(attendeeBody);
      // A request adds a Meet; `null` removes the conference data.
      if (input.conference !== undefined) body["conferenceData"] = input.conference === null ? null : conferenceBody(input.conference);
      const raw = await call(subject, {
        method: "PATCH",
        path: eventPath(eventId),
        query: { sendUpdates: sendUpdatesOf(input.sendUpdates), conferenceDataVersion: "1", fields: WRITE_FIELDS },
        headers: input.ifMatch !== undefined ? { "If-Match": input.ifMatch } : {},
        scope: "events",
        body,
      });
      return toWriteResult(raw, input.conference);
    },

    async deleteEvent(subject, eventId, sendUpdates) {
      await call(subject, { method: "DELETE", path: eventPath(eventId), query: { sendUpdates: sendUpdatesOf(sendUpdates) }, scope: "events" });
    },

    async listEvents(subject, input: ListEventsInput): Promise<ListEventsResult> {
      const maxResults = input.maxResults ?? 250;
      if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > 2500) throw new CalendarError("refused", 400);
      const raw = await call(subject, {
        method: "GET",
        path: "/calendars/primary/events",
        query: {
          maxResults: String(maxResults),
          syncToken: input.syncToken,
          pageToken: input.pageToken,
          showDeleted: input.showDeleted === undefined ? undefined : String(input.showDeleted),
          // No sync token yet: this walk only wants the first token, and reads no event content (R7).
          fields: input.syncToken === undefined ? TOKEN_ONLY_FIELDS : LIST_FIELDS,
        },
        scope: "events",
      });
      if (!isRecord(raw)) throw new CalendarError("unavailable");
      const items = Array.isArray(raw["items"]) ? raw["items"].map((item) => toEvent(item, now)) : [];
      const nextPageToken = str(raw["nextPageToken"]);
      const nextSyncToken = str(raw["nextSyncToken"]);
      return { items, ...(nextPageToken !== undefined ? { nextPageToken } : {}), ...(nextSyncToken !== undefined ? { nextSyncToken } : {}) };
    },

    async listWindow(subject, input: ListWindowInput): Promise<ListWindowResult> {
      // A bad window or token never reaches Google (the route has checked the window; this is the second line).
      if (!isValidWindow(input) || input.pageToken === "") throw new CalendarError("refused", 400);
      const raw = await call(subject, {
        method: "GET",
        path: "/calendars/primary/events",
        query: {
          timeMin: input.timeMin,
          timeMax: input.timeMax,
          // Fixed here, not by the caller: instances of recurring events, in start order, live only, the caller's own attendee entry only.
          singleEvents: "true",
          orderBy: "startTime",
          showDeleted: "false",
          maxAttendees: "1",
          maxResults: String(WINDOW_PAGE_SIZE),
          pageToken: input.pageToken,
          fields: WINDOW_FIELDS,
        },
        scope: "events",
      });
      if (!isRecord(raw)) throw new CalendarError("unavailable");
      const items: WindowEvent[] = [];
      if (Array.isArray(raw["items"])) {
        for (const item of raw["items"]) {
          const mapped = toWindowEvent(item);
          if (mapped !== null) items.push(mapped);
        }
      }
      const nextPageToken = str(raw["nextPageToken"]);
      return { items, ...(nextPageToken !== undefined ? { nextPageToken } : {}) };
    },

    async watchEvents(subject, input: WatchInput): Promise<WatchResult> {
      const raw = await call(subject, {
        method: "POST",
        path: "/calendars/primary/events/watch",
        query: { fields: WATCH_FIELDS },
        scope: "events",
        body: { id: input.id, type: "web_hook", address: input.address, token: input.token, params: { ttl: String(input.ttlSeconds) } },
      });
      if (!isRecord(raw)) throw new CalendarError("unavailable");
      const id = str(raw["id"]);
      const resourceId = str(raw["resourceId"]);
      // Google answers `expiration` as a string of epoch milliseconds.
      const expiration = Number(raw["expiration"]);
      if (id === undefined || resourceId === undefined || !Number.isFinite(expiration) || expiration <= 0) throw new CalendarError("unavailable");
      return { id, resourceId, expiration };
    },

    async stopChannel(subject, channel) {
      await call(subject, { method: "POST", path: "/channels/stop", scope: "events", body: { id: channel.id, resourceId: channel.resourceId } });
    },

    async freeBusy(subject, input: FreeBusyInput): Promise<FreeBusyResult> {
      if (input.calendars.length < 1 || input.calendars.length > 50) throw new CalendarError("refused", 400);
      const raw = await call(subject, {
        method: "POST",
        path: "/freeBusy",
        query: { fields: FREEBUSY_FIELDS },
        scope: "freeBusy",
        body: { timeMin: input.timeMin, timeMax: input.timeMax, items: input.calendars.map((id) => ({ id })) },
      });
      if (!isRecord(raw) || !isRecord(raw["calendars"])) throw new CalendarError("unavailable");
      const calendars: Record<string, { busy: { start: string; end: string }[]; errors?: { domain: string; reason: string }[] }> = {};
      for (const [id, value] of Object.entries(raw["calendars"])) {
        if (!isRecord(value)) continue;
        const busy: { start: string; end: string }[] = [];
        if (Array.isArray(value["busy"])) {
          for (const b of value["busy"]) {
            if (isRecord(b) && str(b["start"]) !== undefined && str(b["end"]) !== undefined) busy.push({ start: b["start"] as string, end: b["end"] as string });
          }
        }
        const errors: { domain: string; reason: string }[] = [];
        if (Array.isArray(value["errors"])) {
          for (const e of value["errors"]) {
            if (!isRecord(e)) continue;
            // Short machine codes only (`notFound`, `internalError`), never a message.
            const domain = str(e["domain"]);
            const reason = str(e["reason"]);
            errors.push({
              domain: domain !== undefined && /^[A-Za-z]{1,40}$/.test(domain) ? domain : "global",
              reason: reason !== undefined && /^[A-Za-z]{1,40}$/.test(reason) ? reason : "unknown",
            });
          }
        }
        calendars[id] = errors.length > 0 ? { busy, errors } : { busy };
      }
      return { calendars };
    },
  };
}
