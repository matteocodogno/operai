import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CALENDAR_EVENT_SCOPES, CALENDAR_FREEBUSY_SCOPES, DEFAULT_CALENDAR_SCOPES } from "../lib/env";
import { hostOfFetchTarget, isGoogleApisHost, takeGoogleNetworkViolations } from "../test-support/noGoogleNetwork";
import { CalendarError, type InsertEventInput } from "./calendarClient";
import {
  CALENDAR_API_BASE,
  GET_FIELDS,
  JWT_CACHE_SIZE,
  LIST_FIELDS,
  Lru,
  REQUEST_TIMEOUT_MS,
  TOKEN_TIMEOUT_MS,
  WINDOW_FIELDS,
  WINDOW_PAGE_SIZE,
  WRITE_FIELDS,
  createGoogleCalendar,
  type GoogleCalendar,
} from "./googleCalendar";

// Contract tests of the real adapter against a STUBBED `fetch`. The answers are the scrubbed RECORDINGS of the owner's spike
// (T1, `test-fixtures/google-calendar/recorded/`, adopted by T60) wherever one exists; the few answers Google was not made to
// produce in the spike are hand-built fixtures, each listed as such in test-fixtures/google-calendar/README.md (a test below
// pins that list). Nothing here reaches Google: the stub answers the token exchange and every API call, and the suite-wide guard
// (src/test-support/noGoogleNetwork.ts) fails the test that tries.

const FIXTURES = join(import.meta.dir, "../../test-fixtures/google-calendar");
const RECORDED = join(FIXTURES, "recorded");
/** A hand-built fixture (README § hand-built): an answer Google was not made to produce in the spike. */
const fixture = async (name: string): Promise<unknown> => Bun.file(join(FIXTURES, `${name}.json`)).json();

interface Recording {
  readonly scope: string;
  readonly call: string;
  readonly response: { readonly status: number; readonly body: unknown };
}
/** A scrubbed recording of the spike, whole: `<scope>.<call>` as the files are named. */
const recording = async (name: string): Promise<Recording> => Bun.file(join(RECORDED, `${name}.json`)).json() as Promise<Recording>;
/** The recorded answer as the `Response` Google gave: its status and its body (`null` is a 204). `derive` edits a copy of the body. */
async function replay(name: string, derive?: (body: Record<string, unknown>) => Record<string, unknown>): Promise<Response> {
  const { response } = await recording(name);
  if (response.body === null) return new Response(null, { status: response.status });
  const body = derive ? derive(structuredClone(response.body as Record<string, unknown>)) : response.body;
  return json(body, response.status);
}
/** The Google error body of a recording with the free text it would carry in life put back (the spike's scrubber blanked it). */
const LEAK = "Alice Example <alice.rossi@example.test> asked about 'Board review Q4'";
const withLeakedText = (body: Record<string, unknown>): Record<string, unknown> => {
  const error = body["error"] as { message?: string; errors?: { message?: string }[] };
  error.message = LEAK;
  for (const entry of error.errors ?? []) entry.message = LEAK;
  return body;
};

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const key = { projectId: "operai-calendar-test", clientEmail: "calendar-sa@operai-calendar-test.iam.gserviceaccount.com", privateKey };

const ORGANISER = "organiser@example.test";
// The default pair (T60): what an adapter built with no `scopes` asks Google for.
const EVENTS_SCOPE = DEFAULT_CALENDAR_SCOPES[0]!;
const FREEBUSY_SCOPE = DEFAULT_CALENDAR_SCOPES[1]!;

interface Seen {
  readonly url: URL;
  readonly method: string;
  readonly headers: Headers;
  readonly body: string;
  readonly signal: AbortSignal | undefined | null;
  readonly redirect: RequestInit["redirect"];
}

type Answer = Response | Error | ((seen: Seen) => Response | Promise<Response>);

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A `fetch` stub: the token endpoint answers by `tokenAnswers`, every other URL by the queue `answers`. */
function stub(options: { tokenAnswers?: Answer[]; answers?: Answer[] } = {}) {
  const tokenAnswers = options.tokenAnswers ?? [];
  const answers = options.answers ?? [];
  const requests: Seen[] = [];
  const impl = (async (input: Request | string | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : null;
    const seen: Seen = {
      url: new URL(request ? request.url : String(input)),
      method: (init?.method ?? request?.method ?? "GET").toUpperCase(),
      headers: new Headers(init?.headers ?? request?.headers),
      body: init?.body !== undefined && init.body !== null ? String(init.body) : request ? await request.text() : "",
      signal: init?.signal ?? request?.signal,
      redirect: init?.redirect,
    };
    requests.push(seen);
    const isToken = seen.url.hostname === "oauth2.googleapis.com";
    const queue = isToken ? tokenAnswers : answers;
    const answer = queue.length > 1 ? queue.shift()! : (queue[0] ?? (isToken ? json({ access_token: "ya29.fixture", expires_in: 3599, token_type: "Bearer" }) : new Error("no answer scripted")));
    if (answer instanceof Error) throw answer;
    return typeof answer === "function" ? answer(seen) : answer.clone();
  }) as unknown as typeof fetch;
  return {
    impl,
    requests,
    tokens: () => requests.filter((r) => r.url.hostname === "oauth2.googleapis.com"),
    api: () => requests.filter((r) => r.url.hostname !== "oauth2.googleapis.com"),
  };
}

/** The claims of the JWT assertion a token exchange carried. */
function assertionOf(request: Seen): { iss: string; sub: string; scope: string; aud: string } {
  const assertion = new URLSearchParams(request.body).get("assertion");
  if (!assertion) throw new Error("no assertion in the token request");
  return JSON.parse(Buffer.from(assertion.split(".")[1]!, "base64url").toString("utf8")) as { iss: string; sub: string; scope: string; aud: string };
}

const make = (s: ReturnType<typeof stub>, extra: Partial<Parameters<typeof createGoogleCalendar>[0]> = {}): GoogleCalendar =>
  createGoogleCalendar({ key, fetchImpl: s.impl, now: () => Date.UTC(2026, 10, 26, 12, 0, 0), ...extra });

const insertInput = (over: Partial<InsertEventInput> = {}): InsertEventInput => ({
  id: "opdeadbeef0meeting1",
  summary: "Kick-off Example Srl",
  description: "notice\n\nhttps://operai.test.example/my-meetings/m/cmeetingfixture01",
  start: { dateTime: "2026-12-01T09:00:00Z", timeZone: "Europe/Rome" },
  end: { dateTime: "2026-12-01T10:00:00Z", timeZone: "Europe/Rome" },
  attendees: [{ email: ORGANISER }, { email: "guest@example.test", displayName: "Guest Example" }],
  guestsCanInviteOthers: false,
  guestsCanModify: false,
  extendedProperties: { private: { operaiMeetingId: "cmeetingfixture01" } },
  conference: { requestId: "cmeetingfixture01-1", type: "hangoutsMeet" },
  sendUpdates: "all",
  ...over,
});

const catchError = async (p: Promise<unknown>): Promise<CalendarError> => {
  try {
    await p;
  } catch (e) {
    return e as CalendarError;
  }
  throw new Error("expected the call to fail");
};

// ─── The fixtures themselves ─────────────────────────────────────────────────────────────────────────────────────────

describe("fixtures: recordings adopted, hand-built ones accounted for", () => {
  it("the scope pair is the one the spike chose (matrix.md), and the adopted recordings were made under it", async () => {
    const matrix = await Bun.file(join(RECORDED, "matrix.md")).text();
    const events = /^- events: (calendar\.[a-z.]+)/m.exec(matrix)?.[1];
    const freeBusy = /^- free\/busy: (calendar\.[a-z.]+)/m.exec(matrix)?.[1];
    expect([events, freeBusy]).toEqual(DEFAULT_CALENDAR_SCOPES.map((scope) => scope.replace("https://www.googleapis.com/auth/", "")));
    expect((await recording("events.events.insert")).scope).toBe(events!);
    expect((await recording("events-freebusy.freebusy.query")).scope).toBe(freeBusy!);
    // The one adopted recording of the rejected scope is the failed precondition (the matrix's FAIL cell).
    expect((await recording("events-owned.events.patch")).scope).toBe("calendar.events.owned");
    expect(matrix).toMatch(/events\.patch \| FAIL 412 failedPrecondition \| pass/);
  });

  it("every recording the test replays is of the chosen events scope, or of the one named exception", async () => {
    for (const name of ["insert", "patch", "get", "get-full", "delete", "list-page1", "list-sync-page1", "list-410", "watch", "channels.stop"]) {
      const file = name === "channels.stop" ? "events.channels.stop" : `events.events.${name}`;
      expect((await recording(file)).scope).toBe("calendar.events");
    }
  });

  it("README.md lists every hand-built fixture, and every name it lists is a file (no fixture unmarked, none stale)", async () => {
    const readme = await Bun.file(join(FIXTURES, "README.md")).text();
    const section = readme.split("## Hand-built fixtures")[1]?.split("\n## ")[0] ?? "";
    const listed = [...section.matchAll(/`([a-z0-9*-]+\.json)`/g)].map((m) => m[1]!);
    const patterns = listed.map((name) => new RegExp(`^${name.replaceAll(".", "\\.").replaceAll("*", ".*")}$`));
    const files = readdirSync(FIXTURES).filter((f) => f.endsWith(".json"));
    expect(files.filter((f) => !patterns.some((p) => p.test(f)))).toEqual([]);
    expect(listed.filter((name) => !files.some((f) => new RegExp(`^${name.replaceAll(".", "\\.").replaceAll("*", ".*")}$`).test(f)))).toEqual([]);
  });
});

// ─── events.insert ───────────────────────────────────────────────────────────────────────────────────────────────────

describe("events.insert", () => {
  it("an online meeting: sendUpdates=all, conferenceDataVersion=1, a hangoutsMeet createRequest, the plan's body and mask", async () => {
    const s = stub({ answers: [await replay("events.events.insert")] });
    const result = await make(s).insertEvent(ORGANISER, insertInput());

    const [req] = s.api();
    expect(req!.method).toBe("POST");
    expect(req!.url.origin + req!.url.pathname).toBe(`${CALENDAR_API_BASE}/calendars/primary/events`);
    expect(req!.url.searchParams.get("sendUpdates")).toBe("all");
    expect(req!.url.searchParams.get("conferenceDataVersion")).toBe("1");
    expect(req!.url.searchParams.get("fields")).toBe("id,etag,updated,status,conferenceData/createRequest/status");
    expect(req!.headers.get("authorization")).toBe("Bearer ya29.fixture");
    expect(req!.headers.get("content-type")).toBe("application/json");
    const body = JSON.parse(req!.body);
    expect(body.conferenceData).toEqual({ createRequest: { requestId: "cmeetingfixture01-1", conferenceSolutionKey: { type: "hangoutsMeet" } } });
    expect(body.id).toBe("opdeadbeef0meeting1");
    expect(body.guestsCanInviteOthers).toBe(false);
    expect(body.guestsCanModify).toBe(false);
    expect(body.extendedProperties).toEqual({ private: { operaiMeetingId: "cmeetingfixture01" } });
    expect(body.start).toEqual({ dateTime: "2026-12-01T09:00:00Z", timeZone: "Europe/Rome" });
    expect(body.attendees).toEqual([{ email: ORGANISER }, { email: "guest@example.test", displayName: "Guest Example" }]);
    // The recorded answer: Google had already made the Meet (`success`) on the insert itself (plan R12). Its etag is scrubbed.
    expect(result).toEqual({
      id: "opspkmeedh5d2hl7had22hcg3",
      etag: "[scrubbed]",
      updated: "2026-12-08T17:15:01.876Z",
      status: "confirmed",
      conferenceData: { createRequest: { requestId: "cmeetingfixture01-1", status: { statusCode: "success" } } },
    });
  });

  it("the other Meet answers Google can give on an insert (`pending`, `failure`), derived from the recording, are carried as they are", async () => {
    for (const statusCode of ["pending", "failure"] as const) {
      const s = stub({ answers: [await replay("events.events.insert", (b) => ({ ...b, conferenceData: { createRequest: { status: { statusCode } } } }))] });
      const result = await make(s).insertEvent(ORGANISER, insertInput());
      expect(result.conferenceData?.createRequest?.status?.statusCode).toBe(statusCode);
    }
  });

  it("an in-person meeting carries no conferenceData at all", async () => {
    // No Meet was asked for, so the masked answer has no `conferenceData`: the recording without it.
    const s = stub({ answers: [await replay("events.events.insert", ({ conferenceData: _meet, ...rest }) => rest)] });
    const { conference: _omitted, ...rest } = insertInput();
    const result = await make(s).insertEvent(ORGANISER, rest);
    const [req] = s.api();
    expect(req!.url.searchParams.get("sendUpdates")).toBe("all");
    expect("conferenceData" in JSON.parse(req!.body)).toBe(false);
    expect(result.conferenceData).toBeUndefined();
  });

  it("an id outside Google's alphabet, or an unknown sendUpdates, is refused before any call", async () => {
    const s = stub();
    const calendar = make(s);
    expect((await catchError(calendar.insertEvent(ORGANISER, insertInput({ id: "Has-Upper_Case" })))).code).toBe("refused");
    expect((await catchError(calendar.insertEvent(ORGANISER, insertInput({ sendUpdates: "bogus" as never })))).code).toBe("refused");
    expect(s.requests).toHaveLength(0);
  });

  it("a duplicate id is `refused` with status 409 (isDuplicate)", async () => {
    const s = stub({ answers: [json(await fixture("error-duplicate"), 409)] });
    const error = await catchError(make(s).insertEvent(ORGANISER, insertInput()));
    expect([error.code, error.status, error.isDuplicate]).toEqual(["refused", 409, true]);
  });

  it("a 2xx without the fields the create needs is `unavailable` (the insert may have landed)", async () => {
    const s = stub({ answers: [json({ kind: "calendar#event" })] });
    expect((await catchError(make(s).insertEvent(ORGANISER, insertInput()))).code).toBe("unavailable");
  });
});

// ─── events.patch / delete / get ─────────────────────────────────────────────────────────────────────────────────────

describe("events.patch, delete, get", () => {
  it("patch sends only the keys present, If-Match, sendUpdates=all, and the same mask as insert", async () => {
    const s = stub({ answers: [await replay("events.events.patch")] });
    const result = await make(s).patchEvent(ORGANISER, "opdeadbeef0meeting1", { summary: "New title", ifMatch: '"3501000000000000"', sendUpdates: "all" });
    const [req] = s.api();
    expect(req!.method).toBe("PATCH");
    expect(req!.url.pathname).toBe("/calendar/v3/calendars/primary/events/opdeadbeef0meeting1");
    expect(req!.headers.get("if-match")).toBe('"3501000000000000"');
    expect(req!.url.searchParams.get("sendUpdates")).toBe("all");
    expect(req!.url.searchParams.get("fields")).toBe(WRITE_FIELDS);
    expect(JSON.parse(req!.body)).toEqual({ summary: "New title" });
    expect(result).toEqual({ id: "opspkmeedh5d2hl7had22hcg3", etag: "[scrubbed]", updated: "2026-12-08T17:15:03.120Z", status: "confirmed" });
  });

  it("patch with no ifMatch sends no If-Match; a conference request adds a Meet; null removes it", async () => {
    const s = stub({ answers: [await replay("events.events.patch")] });
    const calendar = make(s);
    await calendar.patchEvent(ORGANISER, "opdeadbeef0meeting1", { conference: { requestId: "cmeetingfixture01-2", type: "hangoutsMeet" }, sendUpdates: "all" });
    await calendar.patchEvent(ORGANISER, "opdeadbeef0meeting1", { conference: null, attendees: [{ email: ORGANISER }], sendUpdates: "all" });
    const [add, remove] = s.api();
    expect(add!.headers.has("if-match")).toBe(false);
    expect(JSON.parse(add!.body)).toEqual({ conferenceData: { createRequest: { requestId: "cmeetingfixture01-2", conferenceSolutionKey: { type: "hangoutsMeet" } } } });
    expect(JSON.parse(remove!.body)).toEqual({ conferenceData: null, attendees: [{ email: ORGANISER }] });
  });

  it("a failed If-Match precondition (412) is `changed`: the answer Google really gave (recorded under the rejected `.owned` scope)", async () => {
    // events-owned.events.patch: the spike's conditional patch with the etag it had just read, refused with `failedPrecondition`.
    const recorded = await recording("events-owned.events.patch");
    expect(recorded.response.status).toBe(412);
    const s = stub({ answers: [await replay("events-owned.events.patch")] });
    const error = await catchError(make(s).patchEvent(ORGANISER, "opdeadbeef0meeting1", { summary: "x", ifMatch: '"old"', sendUpdates: "all" }));
    expect([error.code, error.status]).toEqual(["changed", 412]);
    expect(s.api()).toHaveLength(1);
  });

  it("delete sends sendUpdates and treats 404 / 410 as `refused` with that status (isGone)", async () => {
    const s = stub({ answers: [await replay("events.events.delete"), json(await fixture("error-not-found"), 404), json(await fixture("error-gone"), 410)] });
    const calendar = make(s);
    await calendar.deleteEvent(ORGANISER, "opdeadbeef0meeting1", "all");
    const missing = await catchError(calendar.deleteEvent(ORGANISER, "opdeadbeef0meeting1", "all"));
    const gone = await catchError(calendar.deleteEvent(ORGANISER, "opdeadbeef0meeting1", "all"));
    expect([missing.code, missing.isGone, gone.code, gone.isGone]).toEqual(["refused", true, "refused", true]);
    const [first] = s.api();
    expect(first!.method).toBe("DELETE");
    expect(first!.url.searchParams.get("sendUpdates")).toBe("all");
    expect(first!.url.pathname).toBe("/calendar/v3/calendars/primary/events/opdeadbeef0meeting1");
  });

  it("get asks for the item mask (recurrence and recurringEventId included) plus our private properties", async () => {
    const s = stub({ answers: [await replay("events.events.get")] });
    const event = await make(s).getEvent(ORGANISER, "opdeadbeef0meeting1");
    const [req] = s.api();
    expect(req!.url.searchParams.get("fields")).toBe(GET_FIELDS);
    const fields = req!.url.searchParams.get("fields")!;
    expect(fields).toContain("recurrence");
    expect(fields).toContain("recurringEventId");
    expect(fields).toBe(
      "id,etag,status,updated,summary,start,end,recurrence,recurringEventId,attendees(email,responseStatus,self,organizer),extendedProperties(private)",
    );
    // The recorded masked get: no attendees (the spike's event had none) and no recurrence; summary and the private ids are scrubbed.
    expect(event).toEqual({
      id: "opspkmeedh5d2hl7had22hcg3",
      etag: "[scrubbed]",
      updated: "2026-12-08T17:15:01.876Z",
      status: "confirmed",
      summary: "[scrubbed]",
      start: { dateTime: "2026-12-10T19:00:00+01:00", timeZone: "UTC" },
      end: { dateTime: "2026-12-10T19:30:00+01:00", timeZone: "UTC" },
      extendedProperties: { private: { operaiRequestId: "[scrubbed]", operaiMeetingId: "[scrubbed]" } },
    });
  });

  it("an unmasked get (the recorded full resource: Meet entry points, creator, links, reminders) copies only the known keys", async () => {
    const s = stub({ answers: [await replay("events.events.get-full")] });
    const event = await make(s).getEvent(ORGANISER, "opdeadbeef0meeting1");
    expect(Object.keys(event).sort()).toEqual(["end", "etag", "extendedProperties", "id", "start", "status", "summary", "updated"]);
    expect(JSON.stringify(event)).not.toContain("entryPoints");
    expect(JSON.stringify(event)).not.toContain("person-1@example.test");
  });

  it("an event id is percent-encoded into the path: it can never add a segment, a query or another calendar", async () => {
    const s = stub({ answers: [await replay("events.events.get")] });
    await make(s).getEvent(ORGANISER, "x/../../calendars/other@example.test/events/y?z=1");
    const [req] = s.api();
    expect(req!.url.pathname.startsWith("/calendar/v3/calendars/primary/events/")).toBe(true);
    expect(req!.url.pathname.split("/").length).toBe(7);
    expect(req!.url.searchParams.has("z")).toBe(false);
  });

  it("an empty event id is refused before any call", async () => {
    const s = stub();
    expect((await catchError(make(s).getEvent(ORGANISER, ""))).code).toBe("refused");
    expect(s.requests).toHaveLength(0);
  });
});

// ─── events.list ─────────────────────────────────────────────────────────────────────────────────────────────────────

describe("events.list", () => {
  it("an incremental sync asks for the plan's mask (recurrence and recurringEventId included), showDeleted and 250; the recorded answer is read", async () => {
    const s = stub({ answers: [await replay("events.events.list-sync-page1")] });
    const result = await make(s).listEvents(ORGANISER, { syncToken: "SYNC-TOKEN-1", showDeleted: true });
    const [req] = s.api();
    expect(req!.method).toBe("GET");
    expect(req!.url.pathname).toBe("/calendar/v3/calendars/primary/events");
    expect(req!.url.searchParams.get("syncToken")).toBe("SYNC-TOKEN-1");
    expect(req!.url.searchParams.get("showDeleted")).toBe("true");
    expect(req!.url.searchParams.get("maxResults")).toBe("250");
    expect(req!.url.searchParams.has("pageToken")).toBe(false);
    const fields = req!.url.searchParams.get("fields")!;
    expect(fields).toBe(LIST_FIELDS);
    expect(fields).toBe(
      "items(id,etag,status,updated,summary,start,end,recurrence,recurringEventId,attendees(email,responseStatus,self,organizer)),nextPageToken,nextSyncToken",
    );
    expect(fields).toContain("recurrence");
    expect(fields).toContain("recurringEventId");
    // The recorded page: one changed event of ours (the spike's), the next sync token (scrubbed), no further page.
    expect(result.nextSyncToken).toBe("[scrubbed]");
    expect(result.nextPageToken).toBeUndefined();
    expect(result.items).toEqual([
      {
        id: "opspkmeedh5d2hl7had22hcg3",
        etag: "[scrubbed]",
        updated: "2026-12-08T17:15:03.120Z",
        status: "confirmed",
        summary: "[scrubbed]",
        start: { dateTime: "2026-12-10T19:00:00+01:00", timeZone: "UTC" },
        end: { dateTime: "2026-12-10T19:30:00+01:00", timeZone: "UTC" },
      },
    ]);
  });

  it("maps the shapes the sync must survive: changed, recurring master, instance, id-only deletion, all-day", async () => {
    const s = stub({ answers: [json(await fixture("events-list-sync"))] });
    const { items } = await make(s).listEvents(ORGANISER, { syncToken: "t", showDeleted: true });
    const byId = new Map(items.map((e) => [e.id, e]));
    expect(items).toHaveLength(5);

    const changed = byId.get("opdeadbeef0meeting1")!;
    expect(changed.summary).toBe("Kick-off Example Srl (moved)");
    expect(changed.start?.dateTime).toBe("2026-12-02T10:00:00+01:00");
    // An answer outside the four known ones is dropped, the attendee kept.
    expect(changed.attendees).toEqual([{ email: "guest@example.test", responseStatus: "accepted" }, { email: "extra@example.test" }]);

    expect(byId.get("opdeadbeef0recurring")!.recurrence).toEqual(["RRULE:FREQ=WEEKLY"]);
    const instance = byId.get("opdeadbeef0recurring_20261210T100000Z")!;
    expect(instance.recurringEventId).toBe("opdeadbeef0recurring");
    // Google's `tentative` is a live event.
    expect(instance.status).toBe("confirmed");

    // A deleted item carries only id and status: `updated` is the moment it was read (12:00 UTC on the stubbed clock), so
    // the deletion is never ordered before a stored `updated` and dropped as stale.
    expect(byId.get("opdeadbeef0cancelled1")).toEqual({ id: "opdeadbeef0cancelled1", etag: "", updated: "2026-11-26T12:00:00.000Z", status: "cancelled" });

    // An all-day event has no instant: no start, no end.
    const allDay = byId.get("opdeadbeef0allday")!;
    expect(allDay.start).toBeUndefined();
    expect(allDay.end).toBeUndefined();
  });

  it("no sync token: only the token is asked for (no event content is read), and pages are followed by pageToken", async () => {
    // The first page is hand-built (the spike's one event never filled a page); the last is the recorded token-only answer.
    const s = stub({ answers: [json(await fixture("events-list-first-page")), await replay("events.events.list-page1")] });
    const calendar = make(s);
    const first = await calendar.listEvents(ORGANISER, { showDeleted: false, maxResults: 2500 });
    const last = await calendar.listEvents(ORGANISER, { pageToken: first.nextPageToken! });
    const [a, b] = s.api();
    expect(a!.url.searchParams.get("fields")).toBe("nextPageToken,nextSyncToken");
    expect(a!.url.searchParams.get("maxResults")).toBe("2500");
    expect(a!.url.searchParams.get("showDeleted")).toBe("false");
    expect(b!.url.searchParams.get("pageToken")).toBe("PAGE-TOKEN-2");
    expect([first.items, first.nextPageToken, last.items, last.nextPageToken, last.nextSyncToken]).toEqual([[], "PAGE-TOKEN-2", [], undefined, "[scrubbed]"]);
  });

  it("an invalidated sync token (410 fullSyncRequired, as recorded) is `refused` with status 410 (isGone)", async () => {
    const s = stub({ answers: [await replay("events.events.list-410")] });
    const error = await catchError(make(s).listEvents(ORGANISER, { syncToken: "old" }));
    expect([error.code, error.status, error.isGone]).toEqual(["refused", 410, true]);
  });

  it("a page size outside 1 to 2500 is refused before any call", async () => {
    const s = stub();
    for (const maxResults of [0, 2501, 1.5]) expect((await catchError(make(s).listEvents(ORGANISER, { maxResults }))).code).toBe("refused");
    expect(s.requests).toHaveLength(0);
  });

  it("a non-JSON or non-object 2xx is `unavailable`; an active item without etag / updated is a broken answer", async () => {
    const s = stub({ answers: [new Response("<html>", { status: 200 }), json([]), json({ items: [{ id: "opdeadbeef0meeting1", status: "confirmed" }] })] });
    const calendar = make(s);
    for (let i = 0; i < 3; i += 1) expect((await catchError(calendar.listEvents(ORGANISER, { syncToken: "t" }))).code).toBe("unavailable");
  });
});

// ─── events.list of a window (the Calendar page) ─────────────────────────────────────────────────────────────────────

describe("events.list of a window (listWindow)", () => {
  const WINDOW = { timeMin: "2026-12-01T00:00:00+01:00", timeMax: "2026-12-08T00:00:00+01:00" };

  it("the request: calendars/primary/events, exactly the fixed parameters plus the window, and the WINDOW_FIELDS mask", async () => {
    const s = stub({ answers: [json(await fixture("list-window-first-page"))] });
    await make(s).listWindow(ORGANISER, WINDOW);
    const [req] = s.api();
    expect(s.api()).toHaveLength(1);
    expect(req!.method).toBe("GET");
    expect(req!.url.origin + req!.url.pathname).toBe(`${CALENDAR_API_BASE}/calendars/primary/events`);
    expect(req!.body).toBe("");
    // exactly these parameters: no syncToken, no pageToken on the first page, nothing a caller could have added
    expect([...req!.url.searchParams.keys()].sort()).toEqual(["fields", "maxAttendees", "maxResults", "orderBy", "showDeleted", "singleEvents", "timeMax", "timeMin"]);
    expect(Object.fromEntries(req!.url.searchParams)).toEqual({
      timeMin: "2026-12-01T00:00:00+01:00",
      timeMax: "2026-12-08T00:00:00+01:00",
      singleEvents: "true",
      orderBy: "startTime",
      showDeleted: "false",
      maxAttendees: "1",
      maxResults: "250",
      fields: "items(id,status,summary,start,end,eventType,attendees(self,responseStatus)),nextPageToken",
    });
    // a `+` of an offset travels as %2B, never as a space
    expect(req!.url.search).toContain("timeMin=2026-12-01T00%3A00%3A00%2B01%3A00");
    expect(WINDOW_PAGE_SIZE).toBe(250);
    expect(req!.headers.get("authorization")).toBe("Bearer ya29.fixture");
    expect(req!.redirect).toBe("error");
  });

  it("WINDOW_FIELDS is the plan's mask: no extendedProperties, description, location, conferenceData or attendee email; the sync masks are untouched", () => {
    expect(WINDOW_FIELDS).toBe("items(id,status,summary,start,end,eventType,attendees(self,responseStatus)),nextPageToken");
    for (const never of ["extendedProperties", "description", "location", "conferenceData", "email", "displayName", "organizer", "recurrence", "etag", "updated"]) {
      expect(WINDOW_FIELDS).not.toContain(never);
    }
    expect(WINDOW_FIELDS).not.toBe(LIST_FIELDS);
    expect(LIST_FIELDS).toBe(
      "items(id,etag,status,updated,summary,start,end,recurrence,recurringEventId,attendees(email,responseStatus,self,organizer)),nextPageToken,nextSyncToken",
    );
  });

  it("the page token is sent as pageToken with the same fixed parameters; pages are followed until none is left", async () => {
    const s = stub({ answers: [json(await fixture("list-window-first-page")), json(await fixture("list-window-last-page"))] });
    const calendar = make(s);
    const first = await calendar.listWindow(ORGANISER, WINDOW);
    expect(first.nextPageToken).toBe("WINDOW-PAGE-TOKEN-2");
    const last = await calendar.listWindow(ORGANISER, { ...WINDOW, pageToken: first.nextPageToken! });
    const [a, b] = s.api();
    expect(a!.url.searchParams.has("pageToken")).toBe(false);
    expect(b!.url.searchParams.get("pageToken")).toBe("WINDOW-PAGE-TOKEN-2");
    expect([...b!.url.searchParams.keys()].sort()).toEqual(["fields", "maxAttendees", "maxResults", "orderBy", "pageToken", "showDeleted", "singleEvents", "timeMax", "timeMin"]);
    expect(b!.url.searchParams.get("fields")).toBe(WINDOW_FIELDS);
    expect(last.nextPageToken).toBeUndefined();
    expect(last.items.map((e) => e.id)).toEqual(["opdeadbeef0focus1"]);
  });

  it("delegation: the token's sub is the subject (lower-cased), its scope is the events scope only, once per subject", async () => {
    const s = stub({ answers: [json(await fixture("list-window-last-page"))] });
    const calendar = make(s);
    await calendar.listWindow("  Organiser@Example.TEST ", WINDOW);
    await calendar.listWindow(ORGANISER, WINDOW);
    const claims = assertionOf(s.tokens()[0]!);
    expect(claims.sub).toBe(ORGANISER);
    expect(claims.iss).toBe(key.clientEmail);
    expect(claims.scope).toBe(EVENTS_SCOPE);
    expect(claims.scope.split(" ")).toHaveLength(1);
    expect(s.tokens()).toHaveLength(1);
    for (const req of s.api()) {
      expect(req.url.pathname).toBe("/calendar/v3/calendars/primary/events");
      expect(decodeURIComponent(req.url.href)).not.toContain(`calendars/${ORGANISER}`);
    }
  });

  it("the fallback events scope is used (never the free/busy scope); no usable subject sends nothing", async () => {
    const s = stub({ answers: [json(await fixture("list-window-last-page"))] });
    await make(s, { scopes: [CALENDAR_EVENT_SCOPES[1], CALENDAR_FREEBUSY_SCOPES[1]] }).listWindow(ORGANISER, WINDOW);
    expect(s.tokens().map((t) => assertionOf(t).scope)).toEqual([CALENDAR_EVENT_SCOPES[1]]);

    const none = stub();
    for (const subject of ["", "   ", "not-an-email"]) expect((await catchError(make(none).listWindow(subject, WINDOW))).code).toBe("not_available");
    expect(none.requests).toHaveLength(0);
  });

  it("maps every item: title and time, status, kind and the caller's own answer; an all-day item is `date`", async () => {
    const s = stub({ answers: [json(await fixture("list-window-first-page"))] });
    const { items, nextPageToken } = await make(s).listWindow(ORGANISER, WINDOW);
    expect(nextPageToken).toBe("WINDOW-PAGE-TOKEN-2");
    expect(items).toEqual([
      {
        id: "opdeadbeef0meeting1",
        status: "confirmed",
        summary: "Kick-off Example Srl",
        start: { dateTime: "2026-12-01T09:00:00+01:00" },
        end: { dateTime: "2026-12-01T10:00:00+01:00" },
        eventType: "default",
        selfResponse: "accepted",
      },
      {
        id: "opdeadbeef0weekly_20261201T101500Z",
        status: "tentative",
        summary: "Weekly sync",
        start: { dateTime: "2026-12-01T10:15:00Z" },
        end: { dateTime: "2026-12-01T10:45:00Z" },
        eventType: "default",
        selfResponse: "needsAction",
      },
      {
        id: "opdeadbeef0declined1",
        status: "confirmed",
        summary: "Board review Q4",
        start: { dateTime: "2026-12-01T14:00:00+01:00" },
        end: { dateTime: "2026-12-01T15:00:00+01:00" },
        eventType: "default",
        selfResponse: "declined",
      },
      {
        id: "opdeadbeef0allday1",
        status: "confirmed",
        start: { date: "2026-12-02" },
        end: { date: "2026-12-03" },
        eventType: "outOfOffice",
        selfResponse: "accepted",
      },
      { id: "opdeadbeef0workloc1", status: "confirmed", summary: "Home", start: { date: "2026-12-02" }, end: { date: "2026-12-03" }, eventType: "workingLocation" },
    ]);
    // an all-day item has `date` and no `dateTime`; a timed one the opposite
    expect(items[3]!.start).not.toHaveProperty("dateTime");
    expect(items[0]!.start).not.toHaveProperty("date");
    // no summary key at all when Google gave none
    expect(items[3]).not.toHaveProperty("summary");
    expect(items[4]).not.toHaveProperty("selfResponse");
  });

  it("selfResponse is the `self: true` entry's; `declined` is kept; the other attendee data, addresses and names, are dropped", async () => {
    const s = stub({ answers: [json(await fixture("list-window-first-page"))] });
    const { items } = await make(s).listWindow(ORGANISER, WINDOW);
    // item 1 has a declined GUEST and an accepted self: the guest's answer is not the caller's
    expect(items[0]!.selfResponse).toBe("accepted");
    // item 3 has an accepted other attendee and a declined self
    expect(items[2]!.selfResponse).toBe("declined");
    const everything = JSON.stringify(items);
    for (const leaked of [
      "attendees",
      "organizer@example.test",
      "guest@example.test",
      "alice.rossi@example.test",
      "Organiser Example",
      "Guest Example",
      "Agenda text",
      "Via Esempio",
      "operaiMeetingId",
      "secret-of-another-app",
      "extendedProperties",
      "meet.example.test",
      "conferenceData",
      "description",
      "location",
      "timeZone",
    ]) {
      expect(everything).not.toContain(leaked);
    }
    // only these keys, ever
    for (const item of items) expect(Object.keys(item).every((k) => ["id", "status", "summary", "start", "end", "eventType", "selfResponse"].includes(k))).toBe(true);
  });

  it("an answer with no items, a cancelled stray, a free-text eventType and an unknown self answer", async () => {
    const s = stub({
      answers: [
        json(await fixture("list-window-empty")),
        json({ kind: "calendar#events" }),
        json({
          items: [
            { id: "opdeadbeef0cancelled1", status: "cancelled" },
            { id: "opdeadbeef0freetext1", status: "confirmed", start: { dateTime: "2026-12-01T09:00:00Z" }, end: { dateTime: "2026-12-01T10:00:00Z" }, eventType: "Alice's private lunch", attendees: [{ self: true, responseStatus: "bogus" }] },
          ],
        }),
      ],
    });
    const calendar = make(s);
    expect(await calendar.listWindow(ORGANISER, WINDOW)).toEqual({ items: [] });
    expect(await calendar.listWindow(ORGANISER, WINDOW)).toEqual({ items: [] });
    // the cancelled stray is not listed; the free-text kind and the unknown answer are dropped, the event kept
    expect(await calendar.listWindow(ORGANISER, WINDOW)).toEqual({
      items: [{ id: "opdeadbeef0freetext1", status: "confirmed", start: { dateTime: "2026-12-01T09:00:00Z" }, end: { dateTime: "2026-12-01T10:00:00Z" } }],
    });
  });

  it("a bad window or page token never reaches Google (refused 400, no token request, no API call)", async () => {
    const s = stub();
    const calendar = make(s);
    const bad = [
      { timeMin: "2026-12-01T00:00:00", timeMax: "2026-12-02T00:00:00Z" }, // no offset
      { timeMin: "2026-12-01", timeMax: "2026-12-02T00:00:00Z" },
      { timeMin: "2026-12-02T00:00:00Z", timeMax: "2026-12-01T00:00:00Z" }, // reversed
      { timeMin: "2026-12-01T00:00:00Z", timeMax: "2026-12-01T00:00:00Z" }, // empty
      { timeMin: "not a date", timeMax: "2026-12-01T00:00:00Z" },
      { timeMin: "2026-13-45T00:00:00Z", timeMax: "2026-14-01T00:00:00Z" },
      { timeMin: "", timeMax: "" },
      { timeMin: "2026-12-01T00:00:00Z", timeMax: "2026-12-02T00:00:00Z", pageToken: "" },
    ];
    for (const input of bad) {
      const error = await catchError(calendar.listWindow(ORGANISER, input));
      expect([error.code, error.status]).toEqual(["refused", 400]);
    }
    expect(s.requests).toHaveLength(0);
  });

  it("a non-object 2xx, an unreadable body, an item with no id or no time is `unavailable` (a broken answer, not an empty page)", async () => {
    const s = stub({
      answers: [
        new Response("<html>", { status: 200 }),
        json([]),
        json({ items: [{ status: "confirmed", start: { dateTime: "2026-12-01T09:00:00Z" }, end: { dateTime: "2026-12-01T10:00:00Z" } }] }),
        json({ items: [{ id: "opdeadbeef0notime1", status: "confirmed" }] }),
        json({ items: [{ id: "opdeadbeef0badtime1", status: "confirmed", start: { dateTime: "yesterday" }, end: { date: "2026-12-32" } }] }),
        json({ items: ["not an object"] }),
      ],
    });
    const calendar = make(s);
    for (let i = 0; i < 6; i += 1) expect((await catchError(calendar.listWindow(ORGANISER, WINDOW))).code).toBe("unavailable");
  });

  it("an API request has the 8 s deadline", async () => {
    const original = AbortSignal.timeout.bind(AbortSignal);
    const asked: number[] = [];
    AbortSignal.timeout = (ms: number) => {
      asked.push(ms);
      return original(ms >= 1000 ? 25 : ms);
    };
    try {
      const hang: Answer = (seen) => new Promise<Response>((_resolve, reject) => seen.signal?.addEventListener("abort", () => reject(seen.signal!.reason)));
      const error = await catchError(make(stub({ answers: [hang] })).listWindow(ORGANISER, WINDOW));
      expect([error.code, error.status, error.reason]).toEqual(["unavailable", undefined, "timeout"]);
      expect(asked).toContain(REQUEST_TIMEOUT_MS);
    } finally {
      AbortSignal.timeout = original;
    }
  });
});

// ─── events.watch, channels.stop ─────────────────────────────────────────────────────────────────────────────────────

describe("watch and stop", () => {
  it("watch posts a web_hook channel with the token and ttl as a string; expiration comes back as a number", async () => {
    const s = stub({ answers: [await replay("events.events.watch")] });
    const result = await make(s).watchEvents(ORGANISER, {
      id: "4f2a9c1e-0d57-4a55-9b1d-6f6f2a5c0b11",
      address: "https://meetings-api.test.example/google/calendar/v1/notifications",
      token: "channel-token",
      ttlSeconds: 604800,
    });
    const [req] = s.api();
    expect(req!.method).toBe("POST");
    expect(req!.url.pathname).toBe("/calendar/v3/calendars/primary/events/watch");
    expect(JSON.parse(req!.body)).toEqual({
      id: "4f2a9c1e-0d57-4a55-9b1d-6f6f2a5c0b11",
      type: "web_hook",
      address: "https://meetings-api.test.example/google/calendar/v1/notifications",
      token: "channel-token",
      params: { ttl: "604800" },
    });
    // The recorded answer: id and resourceId scrubbed, `expiration` a string of epoch milliseconds.
    expect(result).toEqual({ id: "[scrubbed]", resourceId: "[scrubbed]", expiration: 1796750703000 });
  });

  it("a watch answer without a usable resourceId or expiration is `unavailable`", async () => {
    const s = stub({ answers: [json({ id: "x", resourceId: "r", expiration: "soon" }), json({ id: "x", expiration: "1795600000000" })] });
    const calendar = make(s);
    const input = { id: "x", address: "https://h.test.example/n", token: "t", ttlSeconds: 60 };
    expect((await catchError(calendar.watchEvents(ORGANISER, input))).code).toBe("unavailable");
    expect((await catchError(calendar.watchEvents(ORGANISER, input))).code).toBe("unavailable");
  });

  it("stopChannel posts the channel id and resource id to channels/stop; an unknown channel (404) is `refused` and gone", async () => {
    const s = stub({ answers: [await replay("events.channels.stop"), json(await fixture("error-not-found"), 404)] });
    const calendar = make(s);
    await calendar.stopChannel(ORGANISER, { id: "chan-1", resourceId: "res-1" });
    const error = await catchError(calendar.stopChannel(ORGANISER, { id: "chan-1", resourceId: "res-1" }));
    const [req] = s.api();
    expect(req!.method).toBe("POST");
    expect(req!.url.pathname).toBe("/calendar/v3/channels/stop");
    expect(JSON.parse(req!.body)).toEqual({ id: "chan-1", resourceId: "res-1" });
    expect([error.code, error.isGone]).toEqual(["refused", true]);
  });
});

// ─── freebusy.query ──────────────────────────────────────────────────────────────────────────────────────────────────

describe("freebusy.query", () => {
  it("asks for the colleague's calendar in the body as the caller, with the free/busy scope only; the recorded answer is read", async () => {
    // events-freebusy.freebusy.query: the answer under `calendar.events.freebusy`, the chosen free/busy scope.
    expect((await recording("events-freebusy.freebusy.query")).scope).toBe("calendar.events.freebusy");
    const s = stub({ answers: [await replay("events-freebusy.freebusy.query")] });
    const result = await make(s).freeBusy(ORGANISER, {
      timeMin: "2026-12-01T00:00:00Z",
      timeMax: "2026-12-02T00:00:00Z",
      calendars: ["person-2@example.test"],
    });
    const [req] = s.api();
    expect(req!.method).toBe("POST");
    expect(req!.url.pathname).toBe("/calendar/v3/freeBusy");
    expect(JSON.parse(req!.body)).toEqual({
      timeMin: "2026-12-01T00:00:00Z",
      timeMax: "2026-12-02T00:00:00Z",
      items: [{ id: "person-2@example.test" }],
    });
    expect(assertionOf(s.tokens()[0]!)).toMatchObject({ sub: ORGANISER, scope: FREEBUSY_SCOPE });
    // Five busy intervals, as recorded (the spike's scrubber zeroed their times); no `errors` key when Google sent none.
    const busy = { start: "1970-01-01T00:00:00Z", end: "1970-01-01T00:00:00Z" };
    expect(result).toEqual({ calendars: { "person-2@example.test": { busy: [busy, busy, busy, busy, busy] } } });
  });

  it("per-calendar errors keep only short machine codes (hand-built: the spike asked for no calendar Google could not read)", async () => {
    const s = stub({ answers: [json(await fixture("freebusy-errors"))] });
    const result = await make(s).freeBusy(ORGANISER, {
      timeMin: "2026-12-01T00:00:00Z",
      timeMax: "2026-12-02T00:00:00Z",
      calendars: ["colleague@example.test", "missing@example.test", "odd@example.test"],
    });
    expect(result.calendars["colleague@example.test"]).toEqual({
      busy: [
        { start: "2026-12-01T09:00:00Z", end: "2026-12-01T10:00:00Z" },
        { start: "2026-12-01T13:00:00Z", end: "2026-12-01T14:30:00Z" },
      ],
    });
    // Per-calendar errors keep only short machine codes: Google's free text never comes through.
    expect(result.calendars["missing@example.test"]).toEqual({ busy: [], errors: [{ domain: "global", reason: "notFound" }] });
    expect(result.calendars["odd@example.test"]).toEqual({ busy: [], errors: [{ domain: "global", reason: "unknown" }] });
    expect(JSON.stringify(result)).not.toContain("Cannot read calendar");
  });

  it("no calendar, or more than 50, is refused before any call", async () => {
    const s = stub();
    const calendar = make(s);
    const window = { timeMin: "2026-12-01T00:00:00Z", timeMax: "2026-12-02T00:00:00Z" };
    expect((await catchError(calendar.freeBusy(ORGANISER, { ...window, calendars: [] }))).code).toBe("refused");
    expect((await catchError(calendar.freeBusy(ORGANISER, { ...window, calendars: Array.from({ length: 51 }, (_, i) => `u${i}@example.test`) }))).code).toBe("refused");
    expect(s.requests).toHaveLength(0);
  });
});

// ─── Identity, scopes, calendar ids ──────────────────────────────────────────────────────────────────────────────────

describe("delegation: subject, scopes, calendar", () => {
  it("the assertion's sub is the subject passed (lower-cased), iss is the service account, and scope is only that call's set", async () => {
    const s = stub({ answers: [await replay("events.events.get")] });
    await make(s).getEvent("  Organiser@Example.TEST ", "opdeadbeef0meeting1");
    const [token] = s.tokens();
    expect(token!.url.href).toBe("https://oauth2.googleapis.com/token");
    const claims = assertionOf(token!);
    expect(claims.sub).toBe(ORGANISER);
    expect(claims.iss).toBe(key.clientEmail);
    expect(claims.scope).toBe(EVENTS_SCOPE);
    expect(claims.scope.split(" ")).toHaveLength(1);
  });

  it("every method asks for exactly one scope: events methods the events scope, freebusy the free/busy scope", async () => {
    const s = stub({
      answers: [
        await replay("events.events.insert"),
        await replay("events.events.get"),
        await replay("events.events.patch"),
        await replay("events.events.delete"),
        await replay("events.events.list-sync-page1"),
        await replay("events.events.watch"),
        await replay("events.channels.stop"),
        await replay("events-freebusy.freebusy.query"),
      ],
    });
    const calendar = make(s);
    await calendar.insertEvent(ORGANISER, insertInput());
    await calendar.getEvent(ORGANISER, "opdeadbeef0meeting1");
    await calendar.patchEvent(ORGANISER, "opdeadbeef0meeting1", { summary: "t", sendUpdates: "all" });
    await calendar.deleteEvent(ORGANISER, "opdeadbeef0meeting1", "all");
    await calendar.listEvents(ORGANISER, { syncToken: "t" });
    await calendar.watchEvents(ORGANISER, { id: "c", address: "https://h.test.example/n", token: "t", ttlSeconds: 60 });
    await calendar.stopChannel(ORGANISER, { id: "c", resourceId: "r" });
    await calendar.freeBusy(ORGANISER, { timeMin: "2026-12-01T00:00:00Z", timeMax: "2026-12-02T00:00:00Z", calendars: ["colleague@example.test"] });

    const scopes = s.tokens().map((t) => assertionOf(t).scope);
    // One exchange per (subject, scope): events (shared by seven calls) and free/busy.
    expect(scopes).toEqual([EVENTS_SCOPE, FREEBUSY_SCOPE]);
    expect(s.api()).toHaveLength(8);
  });

  it("every events path is calendars/primary/…; no email or other calendar id is ever put in a path", async () => {
    const s = stub({
      answers: [
        await replay("events.events.insert"),
        await replay("events.events.get"),
        await replay("events.events.patch"),
        await replay("events.events.delete"),
        await replay("events.events.list-sync-page1"),
        await replay("events.events.watch"),
      ],
    });
    const calendar = make(s);
    await calendar.insertEvent(ORGANISER, insertInput());
    await calendar.getEvent(ORGANISER, "opdeadbeef0meeting1");
    await calendar.patchEvent(ORGANISER, "opdeadbeef0meeting1", { summary: "t", sendUpdates: "all" });
    await calendar.deleteEvent(ORGANISER, "opdeadbeef0meeting1", "all");
    await calendar.listEvents(ORGANISER, { syncToken: "t" });
    await calendar.watchEvents(ORGANISER, { id: "c", address: "https://h.test.example/n", token: "t", ttlSeconds: 60 });
    for (const req of s.api()) {
      expect(req.url.origin).toBe("https://www.googleapis.com");
      expect(req.url.pathname.startsWith("/calendar/v3/calendars/primary/events")).toBe(true);
      expect(req.url.pathname).not.toContain("@");
      expect(decodeURIComponent(req.url.href)).not.toContain(`calendars/${ORGANISER}`);
    }
  });

  it("a token is exchanged once per (subject, scope) and reused; another subject is another client", async () => {
    const s = stub({ answers: [await replay("events.events.get")] });
    const calendar = make(s);
    await calendar.getEvent(ORGANISER, "opdeadbeef0meeting1");
    await calendar.getEvent(ORGANISER, "opdeadbeef0meeting1");
    expect(s.tokens()).toHaveLength(1);
    await calendar.getEvent("other@example.test", "opdeadbeef0meeting1");
    expect(s.tokens()).toHaveLength(2);
    expect(assertionOf(s.tokens()[1]!).sub).toBe("other@example.test");
    expect(calendar.cachedClients()).toBe(2);
  });

  it("the client cache is a 500-entry LRU: the least recently used client is dropped first", async () => {
    expect(JWT_CACHE_SIZE).toBe(500);
    const lru = new Lru<number>(3);
    for (const [k, v] of [["a", 1], ["b", 2], ["c", 3]] as const) lru.set(k, v);
    expect(lru.get("a")).toBe(1); // a is now the newest
    lru.set("d", 4); // b is the oldest and goes
    expect([lru.get("a"), lru.get("b"), lru.get("c"), lru.get("d"), lru.size]).toEqual([1, undefined, 3, 4, 3]);
    expect(() => new Lru(0)).toThrow();

    // Through the adapter: three subjects through a cache of two re-exchange the evicted one.
    const s = stub({ answers: [await replay("events.events.get")] });
    const calendar = make(s, { maxClients: 2 });
    for (const who of ["a@example.test", "b@example.test", "c@example.test", "a@example.test"]) await calendar.getEvent(who, "opdeadbeef0meeting1");
    expect(calendar.cachedClients()).toBe(2);
    expect(s.tokens()).toHaveLength(4);
  });

  it("a 401 from the API drops the cached client, so the next call exchanges a fresh assertion", async () => {
    const s = stub({ answers: [json(await fixture("error-unauthorized"), 401), await replay("events.events.get")] });
    const calendar = make(s);
    expect((await catchError(calendar.getEvent(ORGANISER, "opdeadbeef0meeting1"))).code).toBe("not_available");
    await calendar.getEvent(ORGANISER, "opdeadbeef0meeting1");
    expect(s.tokens()).toHaveLength(2);
  });

  it("no usable subject: `not_available` and nothing is sent, not even a token request", async () => {
    const s = stub();
    const calendar = make(s);
    for (const subject of ["", "   ", "not-an-email", "a b@example.test"]) {
      expect((await catchError(calendar.getEvent(subject, "opdeadbeef0meeting1"))).code).toBe("not_available");
    }
    expect(s.requests).toHaveLength(0);
  });

  it("the default pair is the spike's: `calendar.events` and `calendar.events.freebusy`, and the rejected `.owned` is never asked for unless configured", () => {
    expect(DEFAULT_CALENDAR_SCOPES).toEqual(["https://www.googleapis.com/auth/calendar.events", "https://www.googleapis.com/auth/calendar.events.freebusy"]);
    expect(EVENTS_SCOPE).not.toBe(CALENDAR_EVENT_SCOPES[0]);
  });

  it("a configured (non-default) pair is honoured, one scope per call; a set without an events and a free/busy scope is refused at construction", async () => {
    const s = stub({ answers: [await replay("events.events.get"), await replay("events-freebusy.freebusy.query")] });
    const calendar = make(s, { scopes: [CALENDAR_EVENT_SCOPES[0], CALENDAR_FREEBUSY_SCOPES[1]] });
    await calendar.getEvent(ORGANISER, "opdeadbeef0meeting1");
    await calendar.freeBusy(ORGANISER, { timeMin: "2026-12-01T00:00:00Z", timeMax: "2026-12-02T00:00:00Z", calendars: ["person-2@example.test"] });
    expect(s.tokens().map((t) => assertionOf(t).scope)).toEqual([CALENDAR_EVENT_SCOPES[0], CALENDAR_FREEBUSY_SCOPES[1]]);
    expect(() => createGoogleCalendar({ key, scopes: [CALENDAR_EVENT_SCOPES[0]] })).toThrow();
    expect(() => createGoogleCalendar({ key, scopes: [] })).toThrow();
  });
});

// ─── Errors ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const PII = ["alice.rossi@example.test", "Board review Q4", "Alice Example", "bob.verdi@example.test", "Cannot read calendar"];

function expectNoGoogleText(error: unknown): void {
  const e = error as CalendarError;
  const everything = [e.message, String(e), e.stack ?? "", JSON.stringify(e), JSON.stringify(Object.getOwnPropertyNames(e).map((k) => String((e as unknown as Record<string, unknown>)[k])))].join("\n");
  for (const text of PII) expect(everything).not.toContain(text);
  expect(e).toBeInstanceOf(CalendarError);
  expect(e.cause).toBeUndefined();
  expect(e.message).toMatch(/^calendar call failed: (not_available|refused|changed|unavailable)( \(HTTP \d{3}\))?$/);
}

describe("error table", () => {
  /**
   * The answer of a row: `recorded:<file>` is a recording of the spike (its own status; its free text put back by `withLeakedText`,
   * so the "no Google text" check still has something to catch); any other name is a hand-built fixture at the row's status.
   */
  const answerOf = async (name: string, status: number): Promise<Response> => {
    if (!name.startsWith("recorded:")) return json(await fixture(name), status);
    const file = name.slice("recorded:".length);
    expect((await recording(file)).response.status).toBe(status);
    return replay(file, withLeakedText);
  };

  const apiRows: readonly [string, number, string, number][] = [
    // [fixture, HTTP status, closed code, status kept]
    ["error-unauthorized", 401, "not_available", 401],
    ["error-forbidden", 403, "not_available", 403],
    ["error-insufficient-permissions", 403, "not_available", 403],
    ["error-rate-limit-exceeded", 403, "unavailable", 403],
    ["error-user-rate-limit-exceeded", 403, "unavailable", 403],
    ["error-quota-exceeded", 403, "unavailable", 403],
    ["error-too-many-requests", 429, "unavailable", 429],
    ["error-backend", 500, "unavailable", 500],
    ["error-service-unavailable", 503, "unavailable", 503],
    ["error-bad-request", 400, "refused", 400],
    ["error-not-found", 404, "refused", 404],
    ["error-duplicate", 409, "refused", 409],
    ["error-gone", 410, "refused", 410],
    // Recorded: the 410 of an invalidated sync token (`fullSyncRequired`) and the 412 of a failed precondition (`failedPrecondition`).
    ["recorded:events.events.list-410", 410, "refused", 410],
    ["recorded:events-owned.events.patch", 412, "changed", 412],
  ];

  for (const [name, status, code, kept] of apiRows) {
    it(`${status} ${name} -> ${code}, no Google text`, async () => {
      const s = stub({ answers: [await answerOf(name, status)] });
      const error = await catchError(make(s).getEvent(ORGANISER, "opdeadbeef0meeting1"));
      expect([error.code as string, error.status]).toEqual([code, kept]);
      expectNoGoogleText(error);
      // No library retry, no hidden second attempt.
      expect(s.api()).toHaveLength(1);
    });
  }

  for (const [name, status, code, kept] of apiRows) {
    it(`listWindow: ${status} ${name} -> ${code}, no Google text`, async () => {
      const s = stub({ answers: [await answerOf(name, status)] });
      const error = await catchError(make(s).listWindow(ORGANISER, { timeMin: "2026-12-01T00:00:00Z", timeMax: "2026-12-08T00:00:00Z" }));
      expect([error.code as string, error.status]).toEqual([code, kept]);
      expectNoGoogleText(error);
      expect(s.api()).toHaveLength(1);
    });
  }

  it("listWindow: an error body that is not JSON maps by status alone", async () => {
    const s = stub({ answers: [new Response("<html>alice.rossi@example.test</html>", { status: 502 }), new Response("", { status: 403 }), new Response("nope", { status: 404 })] });
    const calendar = make(s);
    const codes: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const error = await catchError(calendar.listWindow(ORGANISER, { timeMin: "2026-12-01T00:00:00Z", timeMax: "2026-12-08T00:00:00Z" }));
      expectNoGoogleText(error);
      codes.push(error.code);
    }
    expect(codes).toEqual(["unavailable", "not_available", "refused"]);
  });

  it("listWindow: 412 and 409 cannot come from a read, but map like the rest (changed / refused), and a network failure is `unavailable`", async () => {
    const s = stub({ answers: [await replay("events-owned.events.patch", withLeakedText), json(await fixture("error-duplicate"), 409), new Error("connect ECONNREFUSED alice.rossi@example.test")] });
    const calendar = make(s);
    const window = { timeMin: "2026-12-01T00:00:00Z", timeMax: "2026-12-08T00:00:00Z" };
    expect((await catchError(calendar.listWindow(ORGANISER, window))).code).toBe("changed");
    expect((await catchError(calendar.listWindow(ORGANISER, window))).code).toBe("refused");
    const network = await catchError(calendar.listWindow(ORGANISER, window));
    expect([network.code, network.status, network.reason]).toEqual(["unavailable", undefined, "network"]);
    expectNoGoogleText(network);
  });

  it("an error body that is not JSON (HTML, empty) maps by status alone", async () => {
    const s = stub({ answers: [new Response("<html>alice.rossi@example.test</html>", { status: 502 }), new Response("", { status: 403 }), new Response("nope", { status: 404 })] });
    const calendar = make(s);
    const codes: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const error = await catchError(calendar.getEvent(ORGANISER, "opdeadbeef0meeting1"));
      expectNoGoogleText(error);
      codes.push(error.code);
    }
    expect(codes).toEqual(["unavailable", "not_available", "refused"]);
  });

  const tokenRows: readonly [string, number, string][] = [
    ["token-error-unauthorized-client", 401, "not_available"],
    ["token-error-unauthorized-client", 400, "not_available"],
    ["token-error-access-denied", 400, "not_available"],
    ["token-error-invalid-grant", 400, "not_available"],
    ["token-error-invalid-scope", 400, "not_available"],
    ["token-error-invalid-grant", 503, "unavailable"],
    ["token-error-invalid-grant", 429, "unavailable"],
  ];

  for (const [name, status, code] of tokenRows) {
    it(`token exchange ${status} ${name} -> ${code}, no Google text, no API call`, async () => {
      const s = stub({ tokenAnswers: [json(await fixture(name), status)] });
      const error = await catchError(make(s).getEvent(ORGANISER, "opdeadbeef0meeting1"));
      expect(error.code as string).toBe(code);
      expectNoGoogleText(error);
      expect(s.api()).toHaveLength(0);
      // The library does not retry the exchange either.
      expect(s.tokens()).toHaveLength(1);
    });
  }

  for (const [name, status, code] of tokenRows) {
    it(`listWindow: token exchange ${status} ${name} -> ${code}, no Google text, no API call`, async () => {
      const s = stub({ tokenAnswers: [json(await fixture(name), status)] });
      const error = await catchError(make(s).listWindow(ORGANISER, { timeMin: "2026-12-01T00:00:00Z", timeMax: "2026-12-08T00:00:00Z" }));
      expect(error.code as string).toBe(code);
      expectNoGoogleText(error);
      expect(s.api()).toHaveLength(0);
      expect(s.tokens()).toHaveLength(1);
    });
  }

  it("a token answer with no access token is `unavailable`", async () => {
    const s = stub({ tokenAnswers: [json({ token_type: "Bearer" })] });
    expect((await catchError(make(s).getEvent(ORGANISER, "opdeadbeef0meeting1"))).code).toBe("unavailable");
  });

  it("a network failure on the token exchange or the API is `unavailable` with reason network, and carries no error text", async () => {
    const boom = new Error("connect ECONNREFUSED 10.1.2.3:443 alice.rossi@example.test");
    const tokenDown = stub({ tokenAnswers: [boom] });
    const apiDown = stub({ answers: [boom] });
    for (const s of [tokenDown, apiDown]) {
      const error = await catchError(make(s).getEvent(ORGANISER, "opdeadbeef0meeting1"));
      expect([error.code, error.status, error.reason]).toEqual(["unavailable", undefined, "network"]);
      expectNoGoogleText(error);
    }
  });

  it("a failed write that may have landed is `unavailable` (the caller re-reads), never `refused`", async () => {
    const s = stub({ answers: [new Error("socket hang up")] });
    expect((await catchError(make(s).insertEvent(ORGANISER, insertInput()))).code).toBe("unavailable");
  });
});

// ─── Timeouts, redirects ─────────────────────────────────────────────────────────────────────────────────────────────

describe("timeouts", () => {
  const original = AbortSignal.timeout.bind(AbortSignal);
  const asked: number[] = [];
  beforeEach(() => {
    asked.length = 0;
    // Records the deadline asked for and shortens the long ones, so the test needs milliseconds, not 8 seconds.
    AbortSignal.timeout = (ms: number) => {
      asked.push(ms);
      return original(ms >= 1000 ? 25 : ms);
    };
  });
  afterEach(() => {
    AbortSignal.timeout = original;
  });

  const hang = (): Answer => (seen) => new Promise<Response>((_resolve, reject) => seen.signal?.addEventListener("abort", () => reject(seen.signal!.reason)));

  it("an API request has an 8 s deadline; a call that outlives it is `unavailable` with reason timeout", async () => {
    expect(REQUEST_TIMEOUT_MS).toBe(8_000);
    const s = stub({ answers: [hang()] });
    const error = await catchError(make(s).insertEvent(ORGANISER, insertInput()));
    expect([error.code, error.status, error.reason]).toEqual(["unavailable", undefined, "timeout"]);
    expect(asked).toContain(8_000);
  });

  it("a response body that stalls past the deadline is `unavailable` with reason timeout", async () => {
    const stalled: Answer = (seen) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          seen.signal?.addEventListener("abort", () => controller.error(seen.signal!.reason));
        },
      });
      return new Response(body, { status: 200 });
    };
    const s = stub({ answers: [stalled] });
    const error = await catchError(make(s).getEvent(ORGANISER, "opdeadbeef0meeting1"));
    expect([error.code, error.reason]).toEqual(["unavailable", "timeout"]);
  });

  it("the token exchange has a 10 s deadline", async () => {
    expect(TOKEN_TIMEOUT_MS).toBe(10_000);
    const s = stub({ tokenAnswers: [json({ access_token: "t", expires_in: 3599 })], answers: [await replay("events.events.get")] });
    await make(s).getEvent(ORGANISER, "opdeadbeef0meeting1");
    expect(asked).toContain(10_000);
  });

  it("requests follow no redirect", async () => {
    const s = stub({ answers: [await replay("events.events.get")] });
    await make(s).getEvent(ORGANISER, "opdeadbeef0meeting1");
    expect(s.api()[0]!.redirect).toBe("error");
  });
});

// ─── The default fetch is looked up per call ─────────────────────────────────────────────────────────────────────────

describe("default fetch", () => {
  const savedFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = savedFetch;
  });

  it("with no fetchImpl the adapter uses whatever globalThis.fetch is at call time", async () => {
    const s = stub({ answers: [await replay("events.events.get")] });
    globalThis.fetch = s.impl;
    const event = await createGoogleCalendar({ key }).getEvent(ORGANISER, "opdeadbeef0meeting1");
    expect(event.id).toBe("opspkmeedh5d2hl7had22hcg3");
    expect(s.tokens()).toHaveLength(1);
  });

  it("with the suite guard in place, a call that would reach Google never leaves the process and FAILS the test (see the self-test below)", async () => {
    const calendar = createGoogleCalendar({ key });
    const error = await catchError(calendar.getEvent(ORGANISER, "opdeadbeef0meeting1"));
    // The adapter reports the blocked network as `unavailable`: a test could swallow that, which is why the guard also fails the test.
    expect(error.code).toBe("unavailable");
    expect(takeGoogleNetworkViolations()).toEqual(["oauth2.googleapis.com"]);
  });
});

// ─── The suite-wide guard ────────────────────────────────────────────────────────────────────────────────────────────

describe("no test reaches googleapis.com (src/test-support/noGoogleNetwork.ts)", () => {
  it("recognises googleapis.com and its subdomains, in any form of URL, and nothing else", () => {
    for (const host of ["googleapis.com", "www.googleapis.com", "oauth2.googleapis.com", "europe-west1-aiplatform.googleapis.com", "WWW.GoogleAPIs.com", "oauth2.googleapis.com."]) {
      expect(isGoogleApisHost(host)).toBe(true);
    }
    for (const host of ["localhost", "googleapis.com.evil.test", "notgoogleapis.com", "example.test", "google.com"]) expect(isGoogleApisHost(host)).toBe(false);
    expect(hostOfFetchTarget("https://www.googleapis.com/calendar/v3")).toBe("www.googleapis.com");
    expect(hostOfFetchTarget(new URL("https://oauth2.googleapis.com/token"))).toBe("oauth2.googleapis.com");
    expect(hostOfFetchTarget(new Request("https://www.googleapis.com/x"))).toBe("www.googleapis.com");
    expect(hostOfFetchTarget("/relative")).toBeNull();
    expect(hostOfFetchTarget(42)).toBeNull();
  });

  it("globalThis.fetch rejects a googleapis.com URL without sending it, names only the host, and records the violation", async () => {
    const targets: (string | URL | Request)[] = ["https://www.googleapis.com/calendar/v3/calendars/primary/events?secret=1", new URL("https://oauth2.googleapis.com/token"), new Request("https://storage.googleapis.com/b/o")];
    for (const target of targets) {
      const error = (await globalThis.fetch(target).catch((e: unknown) => e)) as Error;
      expect(error).toBeInstanceOf(TypeError);
      expect(error.message).toContain("googleapis.com");
      expect(error.message).not.toContain("secret");
    }
    expect(takeGoogleNetworkViolations()).toEqual(["www.googleapis.com", "oauth2.googleapis.com", "storage.googleapis.com"]);
  });

  it("another host is not touched by the guard (the stub of a test answers it)", async () => {
    const server = Bun.serve({ port: 0, fetch: () => new Response("ok") });
    try {
      expect(await (await globalThis.fetch(`http://127.0.0.1:${server.port}/`)).text()).toBe("ok");
    } finally {
      await server.stop(true);
    }
    expect(takeGoogleNetworkViolations()).toEqual([]);
  });

  it("a test that reaches Google FAILS, even when it swallows the rejection (a child `bun test` under the same bunfig.toml)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "no-google-"));
    try {
      const offender = join(dir, "offender.test.ts");
      writeFileSync(
        offender,
        [
          'import { it } from "bun:test";',
          'it("swallows the blocked call", async () => { try { await fetch("https://oauth2.googleapis.com/token"); } catch {} });',
          'it("an innocent test after it", () => {});',
        ].join("\n"),
      );
      const run = Bun.spawnSync([process.execPath, "test", offender], { cwd: join(import.meta.dir, "../.."), stdout: "pipe", stderr: "pipe", env: { ...process.env } });
      const output = `${run.stdout.toString()}\n${run.stderr.toString()}`;
      expect(run.exitCode).not.toBe(0);
      expect(output).toContain("(fail) swallows the blocked call");
      expect(output).toContain("test reached Google: fetch to oauth2.googleapis.com");
      // Only the offender fails: the next test starts clean.
      expect(output).not.toContain("(fail) an innocent test after it");
      expect(output).toMatch(/1 pass\s*\n\s*1 fail/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
