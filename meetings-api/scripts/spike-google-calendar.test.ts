import { describe, expect, it } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CALENDAR_SCOPE_TABLE } from "../src/lib/env";
import { FREEBUSY_FIELDS, GET_FIELDS, LIST_FIELDS, TOKEN_ONLY_FIELDS, WATCH_FIELDS, WRITE_FIELDS as ADAPTER_WRITE_FIELDS } from "../src/calendar/googleCalendar";
import { takeGoogleNetworkViolations } from "../src/test-support/noGoogleNetwork";
import {
  EVENT_METHODS,
  METHODS,
  SCOPES,
  ScrubberLeak,
  TokenFailure,
  WEBHOOK_URL,
  FREEBUSY_FIELDS as SPIKE_FREEBUSY_FIELDS,
  GET_FIELDS as SPIKE_GET_FIELDS,
  LIST_FIELDS as SPIKE_LIST_FIELDS,
  TOKEN_ONLY_FIELDS as SPIKE_TOKEN_ONLY_FIELDS,
  WATCH_FIELDS as SPIKE_WATCH_FIELDS,
  WRITE_FIELDS as SPIKE_WRITE_FIELDS,
  choosePair,
  createJwtTokenSource,
  createRecorder,
  createScrubber,
  describePlan,
  errorReason,
  findLeaks,
  loadConfig,
  main,
  renderMatrix,
  renderReport,
  runSpike,
  safeDetail,
  scrubHeaderNames,
  scrubValue,
  tokenErrorCode,
  type Cell,
  type Deps,
  type MainIo,
  type Method,
  type Recorder,
  type SpikeConfig,
  type TokenSource,
} from "./spike-google-calendar";

// Offline only. The suite-wide guard (src/test-support/noGoogleNetwork.ts) stays active: nothing here passes through
// `globalThis.fetch`; the script's own `fetch` is injected (a fake Calendar API), and its token source is a fake.

// ─── Sentinels: personal data that must NEVER survive a scrub or reach an output ─────────────────────────────────────────

const EMAIL_USER = "test.user@welld.example";
const EMAIL_SECOND = "second.account@welld.example";
const EMAIL_ALICE = "alice.rossi@welld.example";
const TITLE = "Board review Q4 confidential";
const TOKEN_ACCESS = "ya29.A0ARrdaM-sentinel-access-token";
const TOKEN_SYNC = "CPDAlvWDx70DEPDAlvWDx70DGAU-sentinel";
const MEET_URL = "https://meet.google.com/abc-defg-hij";
const MEET_ID = "abc-defg-hij";
const PIN = "987654321";
const TEST_EVENT = "opspkaaaaaaaaaaaaaaaaaaaa";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const SA_EMAIL = "calendar-sa@operai-calendar-test.iam.gserviceaccount.com";
const keyJson = (clientEmail = SA_EMAIL) => JSON.stringify({ type: "service_account", project_id: "operai-calendar-test", client_email: clientEmail, private_key: privateKey });
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const KEY_B64 = b64(keyJson());

const baseEnv = (): Record<string, string | undefined> => ({
  SPIKE_CALENDAR_SA_KEY_B64: KEY_B64,
  SPIKE_TEST_USER_EMAIL: EMAIL_USER,
  SPIKE_SECOND_ACCOUNT_EMAIL: EMAIL_SECOND,
  SPIKE_TEST_USER_IS_DISPOSABLE: "yes",
});

const config = (): SpikeConfig => loadConfig(baseEnv(), []);

// ─── Scrubber ────────────────────────────────────────────────────────────────────────────────────────────────────────────

const realisticEvent = () => ({
  kind: "calendar#event",
  etag: '"3412345678901000"',
  id: TEST_EVENT,
  status: "confirmed",
  htmlLink: `https://www.google.com/calendar/event?eid=${Buffer.from(`${TEST_EVENT} ${EMAIL_USER}`).toString("base64")}`,
  created: "2026-11-27T10:00:00.000Z",
  updated: "2026-11-27T10:00:01.123Z",
  summary: TITLE,
  description: `Agenda for ${EMAIL_ALICE}`,
  location: "Via Roma 1, Lugano",
  creator: { email: EMAIL_USER, displayName: "Test User", self: true },
  organizer: { email: EMAIL_USER, displayName: "Test User", self: true },
  start: { dateTime: "2026-12-01T10:00:00Z", timeZone: "UTC" },
  end: { dateTime: "2026-12-01T10:30:00Z", timeZone: "UTC" },
  iCalUID: `${TEST_EVENT}@google.com`,
  sequence: 1,
  attendees: [
    { email: EMAIL_ALICE, displayName: "Alice Rossi", responseStatus: "accepted", optional: false },
    { email: EMAIL_SECOND, responseStatus: "needsAction", self: false },
  ],
  extendedProperties: { private: { operaiRequestId: "req-1234", operaiMeetingId: "mtg-5678" } },
  hangoutLink: MEET_URL,
  conferenceData: {
    createRequest: { requestId: "conf-req-1", conferenceSolutionKey: { type: "hangoutsMeet" }, status: { statusCode: "success" } },
    entryPoints: [
      { entryPointType: "video", uri: MEET_URL, label: "meet.google.com/abc-defg-hij" },
      { entryPointType: "phone", uri: `tel:+41-00-000-0000,,${PIN}#`, label: "+41 00 000 00 00", pin: PIN, regionCode: "CH" },
    ],
    conferenceSolution: { key: { type: "hangoutsMeet" }, name: "Google Meet", iconUri: "https://fonts.gstatic.com/meet.png" },
    conferenceId: MEET_ID,
    signature: "AGuessedSignature==",
  },
  reminders: { useDefault: true },
  eventType: "default",
});

describe("scrubber (T1)", () => {
  const PERSONAL = [EMAIL_USER, EMAIL_SECOND, EMAIL_ALICE, TITLE, TOKEN_ACCESS, TOKEN_SYNC, MEET_URL, MEET_ID, PIN, "Via Roma", "Alice Rossi", "Test User", "3412345678901000", "req-1234", "mtg-5678", "AGuessedSignature", "gstatic", "Agenda for"];

  it("removes every email, summary, description, name, etag, link, conference id/url/pin and request marker, and keeps the test event id", () => {
    const text = JSON.stringify(scrubValue(realisticEvent(), TEST_EVENT));
    for (const secret of PERSONAL) expect(text).not.toContain(secret);
    expect(text).toContain(TEST_EVENT);
    expect(findLeaks(text, PERSONAL)).toEqual([]);
  });

  it("keeps the shape: the same keys, arrays of the same length, numbers and booleans, status words and ISO times", () => {
    const original = realisticEvent();
    const scrubbed = scrubValue(original, TEST_EVENT) as Record<string, any>;
    const shape = (v: unknown): unknown => (Array.isArray(v) ? v.map(shape) : v !== null && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x)])) : typeof v);
    expect(shape(scrubbed)).toEqual(shape(original));
    expect(scrubbed["attendees"]).toHaveLength(2);
    expect(scrubbed["attendees"][0]).toMatchObject({ responseStatus: "accepted", optional: false });
    expect(scrubbed["attendees"][1]).toMatchObject({ responseStatus: "needsAction", self: false });
    expect(scrubbed["conferenceData"]["entryPoints"]).toHaveLength(2);
    expect(scrubbed["conferenceData"]["entryPoints"][1]["entryPointType"]).toBe("phone");
    expect(scrubbed["conferenceData"]["createRequest"]["status"]["statusCode"]).toBe("success");
    expect(scrubbed["start"]).toEqual({ dateTime: "2026-12-01T10:00:00Z", timeZone: "UTC" });
    expect(scrubbed["sequence"]).toBe(1);
    expect(scrubbed["status"]).toBe("confirmed");
    expect(scrubbed["kind"]).toBe("calendar#event");
    expect(scrubbed["summary"]).toBe("[scrubbed]");
  });

  it("maps one address to one placeholder across the document (organizer equals creator stays visible)", () => {
    const s = createScrubber();
    const out = s.scrub(realisticEvent()) as Record<string, any>;
    expect(out["creator"]["email"]).toBe(out["organizer"]["email"]);
    expect(out["creator"]["email"]).toMatch(/^person-\d+@example\.test$/);
    expect(out["attendees"][0]["email"]).not.toBe(out["attendees"][1]["email"]);
    // the placeholder is not derived from the address
    expect(JSON.stringify(out)).not.toMatch(/test\.user|welld/);
  });

  it("scrubs a test event id that is not the allowed one, and every other id", () => {
    const out = scrubValue({ id: "opspkbbbbbbbbbbbbbbbbbbbb", resourceId: "res-xyz", etag: '"1"' }, TEST_EVENT) as Record<string, string>;
    expect(out).toEqual({ id: "[scrubbed]", resourceId: "[scrubbed]", etag: "[scrubbed]" });
  });

  it("drops tokens and any key it does not know, including a field Google adds tomorrow", () => {
    const text = JSON.stringify(
      scrubValue({ nextSyncToken: TOKEN_SYNC, nextPageToken: TOKEN_SYNC, access_token: TOKEN_ACCESS, token: TOKEN_ACCESS, newField: "surprise@welld.example", other: { deep: "Quarterly numbers" } }, TEST_EVENT),
    );
    for (const s of [TOKEN_SYNC, TOKEN_ACCESS, "surprise", "Quarterly"]) expect(text).not.toContain(s);
    expect(JSON.parse(text)).toMatchObject({ nextSyncToken: "[scrubbed]", other: { deep: "[scrubbed]" } });
  });

  it("a value that does not have its key's shape is scrubbed even under an allowed key", () => {
    const out = scrubValue({ status: EMAIL_ALICE, reason: TITLE, dateTime: TITLE, responseStatus: "Alice says yes" }, TEST_EVENT) as Record<string, string>;
    expect(Object.values(out)).toEqual(["[scrubbed]", "[scrubbed]", "[scrubbed]", "[scrubbed]"]);
  });

  it("scrubs the other events of the calendar to their status, and busy intervals to their count", () => {
    const list = {
      kind: "calendar#events",
      nextSyncToken: TOKEN_SYNC,
      items: [
        { id: TEST_EVENT, status: "confirmed", summary: TITLE, attendees: [{ email: EMAIL_ALICE, responseStatus: "accepted" }] },
        { id: "someoneselses1", status: "confirmed", summary: "Dentist", start: { dateTime: "2026-12-02T09:00:00Z" }, attendees: [{ email: EMAIL_ALICE }] },
        { id: "someoneselses2", status: "cancelled" },
      ],
    };
    const out = scrubValue(list, TEST_EVENT) as Record<string, any>;
    expect(out["items"]).toHaveLength(3);
    expect(out["items"][0]["id"]).toBe(TEST_EVENT);
    expect(out["items"][1]).toEqual({ id: "[scrubbed]", status: "confirmed" });
    expect(out["items"][2]).toEqual({ id: "[scrubbed]", status: "cancelled" });
    expect(JSON.stringify(out)).not.toMatch(/Dentist|alice|2026-12-02/);

    const busy = scrubValue(
      { kind: "calendar#freeBusy", calendars: { [EMAIL_SECOND]: { busy: [{ start: "2026-12-01T09:00:00Z", end: "2026-12-01T10:00:00Z" }, { start: "2026-12-01T13:00:00Z", end: "2026-12-01T14:00:00Z" }] }, [EMAIL_ALICE]: { errors: [{ domain: "global", reason: "notFound", message: `Not found: ${EMAIL_ALICE}` }], busy: [] } } },
      TEST_EVENT,
    ) as Record<string, any>;
    const calendars = Object.entries(busy["calendars"]);
    expect(calendars.map(([k]) => k).every((k) => /^person-\d+@example\.test$/.test(k))).toBe(true);
    expect(calendars[0]![1]).toEqual({ busy: [{ start: "1970-01-01T00:00:00Z", end: "1970-01-01T00:00:00Z" }, { start: "1970-01-01T00:00:00Z", end: "1970-01-01T00:00:00Z" }] });
    expect(calendars[1]![1]).toMatchObject({ errors: [{ domain: "global", reason: "notFound", message: "[scrubbed]" }], busy: [] });
    expect(JSON.stringify(busy)).not.toMatch(/welld|2026-12-01T09/);
  });

  it("an error body keeps its codes and loses its message (which can carry an address or a title)", () => {
    const body = { error: { code: 403, message: `Not authorized for ${EMAIL_ALICE}: ${TITLE}`, errors: [{ domain: "calendar", reason: "forbiddenForServiceAccounts", message: `${EMAIL_ALICE}` }], status: "PERMISSION_DENIED" } };
    const out = scrubValue(body, TEST_EVENT) as Record<string, any>;
    expect(out["error"]).toMatchObject({ code: 403, message: "[scrubbed]", status: "PERMISSION_DENIED" });
    expect(out["error"]["errors"][0]).toEqual({ domain: "calendar", reason: "forbiddenForServiceAccounts", message: "[scrubbed]" });
    expect(scrubValue({ error: "invalid_grant", error_description: `Invalid email or User ID ${EMAIL_USER}` })).toEqual({ error: "invalid_grant", error_description: "[scrubbed]" });
  });

  it("keeps only header NAMES", () => {
    expect(scrubHeaderNames(["ETag", "Set-Cookie", "content-type", "x-weird header", "Date", "etag"])).toEqual(["content-type", "date", "etag", "set-cookie"]);
  });

  it("the recorder scrubs at record time, writes only header names, and keeps the kept id", () => {
    const rec = createRecorder([EMAIL_USER]);
    rec.allowId(TEST_EVENT);
    rec.record("events-owned.events.get", {
      scope: "calendar.events.owned",
      call: "events.get",
      method: "GET",
      path: "/calendars/primary/events/{eventId}",
      status: 200,
      headerNames: ["ETag", "authorization", "set-cookie"],
      body: realisticEvent(),
    });
    const files = rec.files();
    const text = files.get("events-owned.events.get.json")!;
    expect(JSON.parse(text)).toMatchObject({ scope: "calendar.events.owned", request: { method: "GET" }, response: { status: 200, headers: ["authorization", "etag", "set-cookie"] } });
    for (const secret of [EMAIL_USER, EMAIL_ALICE, TITLE, MEET_URL]) expect(text).not.toContain(secret);
    expect(text).toContain(TEST_EVENT);
  });

  it("the leak check refuses to hand out a file that still holds a secret or a credential shape, naming the reason and not the text", () => {
    expect(findLeaks("{}", [EMAIL_USER])).toEqual([]);
    expect(findLeaks(`{"a":"${EMAIL_USER}"}`, [EMAIL_USER])).toContain("a known secret or address is still present");
    expect(findLeaks('{"a":"someone@elsewhere.example"}', [])).toContain("an email address other than a placeholder");
    expect(findLeaks('{"a":"person-3@example.test"}', [])).toEqual([]);
    expect(findLeaks('{"a":"ya29.abcdef"}', [])).toContain("an OAuth access token shape");
    expect(findLeaks('{"a":"eyJhbGciOiJSUzI1NiJ9.x.y"}', [])).toContain("a JWT shape");
    expect(findLeaks('{"a":"-----BEGIN PRIVATE KEY-----"}', [])).toContain("a PEM block");
    expect(findLeaks('{"a":"https://meet.google.com/x"}', [])).toContain("a URL");

    const rec = createRecorder([EMAIL_USER]);
    rec.record("x", { scope: "s", call: "c", method: "GET", path: `/leaky/${EMAIL_USER}`, status: 200, headerNames: [], body: {} });
    let error: unknown;
    try {
      rec.files();
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ScrubberLeak);
    expect(String((error as Error).message)).not.toContain(EMAIL_USER);
    const rec2 = createRecorder();
    rec2.record("ok", { scope: "s", call: "c", method: "GET", path: "/p", status: 200, headerNames: [], body: {} });
    expect(() => rec2.files({ "matrix.md": `see ${MEET_URL}` })).toThrow(ScrubberLeak);
  });
});

// ─── Matrix ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

const allCells = (override: (m: Method, scope: string) => Partial<Cell> | undefined = () => undefined): Cell[] => {
  const cells: Cell[] = [];
  for (const spec of SCOPES) {
    for (const method of METHODS) {
      const inGroup = spec.group === "events" ? (EVENT_METHODS as readonly string[]).includes(method) : method === "freebusy.query";
      const base: Cell = { method, scope: spec.short, outcome: inGroup ? "pass" : "n/a", detail: "" };
      cells.push({ ...base, ...(override(method, spec.short) ?? {}) });
    }
  }
  return cells;
};

describe("matrix (T1)", () => {
  it("renders one row per method and one column per candidate scope, with pass, FAIL <code>, skipped and -", () => {
    const md = renderMatrix(
      allCells((m, s) => {
        if (m === "events.watch" && s === "events-owned") return { outcome: "fail", detail: "403 insufficientPermissions" };
        if (m === "channels.stop" && s === "events-owned") return { outcome: "skipped", detail: "no channel" };
        return undefined;
      }),
    );
    const lines = md.split("\n");
    expect(lines[0]).toBe("| method | calendar.events.owned | calendar.events | calendar.events.freebusy | calendar.freebusy |");
    expect(lines[1]).toBe("|---|---|---|---|---|");
    expect(lines).toHaveLength(2 + METHODS.length);
    expect(lines.find((l) => l.startsWith("| events.watch "))).toBe("| events.watch | FAIL 403 insufficientPermissions | pass | - | - |");
    expect(lines.find((l) => l.startsWith("| channels.stop "))).toBe("| channels.stop | skipped (no channel) | pass | - | - |");
    expect(lines.find((l) => l.startsWith("| freebusy.query "))).toBe("| freebusy.query | - | - | pass | pass |");
    expect(lines.find((l) => l.startsWith("| events.list(410) "))).toBe("| events.list(410) | pass | pass | - | - |");
  });

  it("chooses the preferred scope of a group when it passes everything, else the fallback, else none", () => {
    expect(choosePair(allCells())).toEqual({ events: SCOPES[0]!, freebusy: SCOPES[2]! });
    const eventsFallback = choosePair(allCells((m, s) => (s === "events-owned" && m === "events.watch" ? { outcome: "fail", detail: "403" } : undefined)));
    expect(eventsFallback.events?.short).toBe("events");
    expect(eventsFallback.freebusy?.short).toBe("events-freebusy");
    const fbFallback = choosePair(allCells((m, s) => (s === "events-freebusy" ? { outcome: "fail", detail: "403" } : undefined)));
    expect(fbFallback.freebusy?.short).toBe("freebusy");
    const none = choosePair(allCells((m, s) => (SCOPES.find((x) => x.short === s)?.group === "events" && m === "events.insert" ? { outcome: "fail", detail: "400" } : undefined)));
    expect(none.events).toBeNull();
  });

  it("the report names the pair, notes and what a cleanup could not remove (the event id, never an address)", () => {
    const text = renderReport({
      cells: allCells(),
      notes: ["calendar.events.owned: Meet createRequest status on insert: pending (R12)"],
      cleanup: [
        { scope: "events", eventLeft: TEST_EVENT, channelLeft: true },
        { scope: "events-owned", eventLeft: null, channelLeft: false },
      ],
    });
    expect(text).toContain("events: calendar.events.owned (preferred)");
    expect(text).toContain("free/busy: calendar.events.freebusy (preferred)");
    expect(text).toContain(`NOT REMOVED (events): event id ${TEST_EVENT}`);
    expect(text).toContain("NOT STOPPED (events)");
    expect(text).toContain("Meet createRequest");
    expect(renderReport({ cells: allCells(), notes: [], cleanup: [] })).toContain("every test event deleted and every channel stopped");
  });

  it("a detail keeps only short machine characters", () => {
    expect(safeDetail(`403 insufficientPermissions for ${EMAIL_ALICE}`)).not.toContain("@");
    expect(safeDetail("a".repeat(200)).length).toBe(60);
  });
});

// ─── Environment validation and refusals ─────────────────────────────────────────────────────────────────────────────────

describe("environment (T1)", () => {
  const refusal = (env: Record<string, string | undefined>, argv: readonly string[] = []): string => {
    try {
      loadConfig(env, argv);
    } catch (e) {
      expect((e as Error).name).toBe("SpikeRefusal");
      return (e as Error).message;
    }
    throw new Error("expected a refusal");
  };
  const NEVER_ECHOED = [KEY_B64, privateKey, EMAIL_USER, EMAIL_SECOND, SA_EMAIL, "bogus-value"];
  const expectClean = (message: string) => {
    for (const v of NEVER_ECHOED) expect(message).not.toContain(v);
  };

  it("accepts a complete environment and normalises the addresses", () => {
    const c = loadConfig({ ...baseEnv(), SPIKE_TEST_USER_EMAIL: `  ${EMAIL_USER.toUpperCase()} ` }, []);
    expect(c.testUser).toBe(EMAIL_USER);
    expect(c.secondAccount).toBe(EMAIL_SECOND);
    expect(c.key.clientEmail).toBe(SA_EMAIL);
    expect(c.dryRun).toBe(false);
  });

  it("refuses any command-line argument (a key there reaches ps and the shell history) without echoing it", () => {
    const m = refusal(baseEnv(), [KEY_B64]);
    expect(m).toContain("no arguments");
    expectClean(m);
    expect(refusal(baseEnv(), ["--key", "bogus-value"])).toContain("no arguments");
  });

  it("refuses NODE_ENV=production in any case, and a Railway environment", () => {
    expect(refusal({ ...baseEnv(), NODE_ENV: "production" })).toContain("production");
    expect(refusal({ ...baseEnv(), NODE_ENV: " Production " })).toContain("production");
    expect(loadConfig({ ...baseEnv(), NODE_ENV: "development" }, []).testUser).toBe(EMAIL_USER);
    expect(refusal({ ...baseEnv(), RAILWAY_ENVIRONMENT: "production" })).toContain("Railway");
    expect(refusal({ ...baseEnv(), RAILWAY_SERVICE_ID: "svc" })).toContain("Railway");
  });

  it("names each missing or malformed variable, never its value", () => {
    for (const name of ["SPIKE_CALENDAR_SA_KEY_B64", "SPIKE_TEST_USER_EMAIL", "SPIKE_SECOND_ACCOUNT_EMAIL"]) {
      const m = refusal({ ...baseEnv(), [name]: undefined });
      expect(m).toContain(name);
      const blank = refusal({ ...baseEnv(), [name]: "   " });
      expect(blank).toContain(name);
    }
    expect(refusal({ ...baseEnv(), SPIKE_CALENDAR_SA_KEY_B64: "bogus-value" })).toContain("SPIKE_CALENDAR_SA_KEY_B64");
    expectClean(refusal({ ...baseEnv(), SPIKE_CALENDAR_SA_KEY_B64: "bogus-value" }));
    expectClean(refusal({ ...baseEnv(), SPIKE_CALENDAR_SA_KEY_B64: b64(JSON.stringify({ type: "authorized_user" })) }));
    expectClean(refusal({ ...baseEnv(), SPIKE_TEST_USER_EMAIL: "bogus-value" }));
    expect(refusal({ ...baseEnv(), SPIKE_TEST_USER_EMAIL: "bogus-value" })).toContain("SPIKE_TEST_USER_EMAIL");
    expect(refusal({ ...baseEnv(), SPIKE_CALENDAR_SA_KEY_B64: b64(keyJson("someone@welld.example")) })).toContain("client_email");
    expect(refusal({ ...baseEnv(), SPIKE_DRY_RUN: "bogus-value" })).toContain("SPIKE_DRY_RUN");
  });

  it("refuses the same account twice, and the service account as a subject", () => {
    expect(refusal({ ...baseEnv(), SPIKE_SECOND_ACCOUNT_EMAIL: EMAIL_USER.toUpperCase() })).toContain("must differ");
    expect(refusal({ ...baseEnv(), SPIKE_SECOND_ACCOUNT_EMAIL: SA_EMAIL })).toContain("service account itself");
  });

  it("refuses a key that is the AI service account's (named by email, or present as MEETINGS_GCP_SERVICE_ACCOUNT_KEY)", () => {
    const byEmail = refusal({ ...baseEnv(), SPIKE_AI_SERVICE_ACCOUNT_EMAIL: SA_EMAIL.toUpperCase() });
    expect(byEmail).toContain("AI service account");
    expectClean(byEmail);
    expect(refusal({ ...baseEnv(), MEETINGS_GCP_SERVICE_ACCOUNT_KEY: KEY_B64 })).toContain("AI service account");
    // another encoding of the same account (different project id) is still the same client_email
    const sameEmail = b64(JSON.stringify({ type: "service_account", project_id: "another-project", client_email: SA_EMAIL, private_key: privateKey }));
    expect(refusal({ ...baseEnv(), MEETINGS_GCP_SERVICE_ACCOUNT_KEY: sameEmail })).toContain("AI service account");
    // a DIFFERENT AI account is fine
    const other = b64(keyJson("vertex-sa@operai-ai-test.iam.gserviceaccount.com"));
    expect(loadConfig({ ...baseEnv(), MEETINGS_GCP_SERVICE_ACCOUNT_KEY: other, SPIKE_AI_SERVICE_ACCOUNT_EMAIL: "vertex-sa@operai-ai-test.iam.gserviceaccount.com" }, []).testUser).toBe(EMAIL_USER);
  });

  it("requires the explicit test-user confirmation for a real run, not for a dry run", () => {
    expect(refusal({ ...baseEnv(), SPIKE_TEST_USER_IS_DISPOSABLE: undefined })).toContain("SPIKE_TEST_USER_IS_DISPOSABLE");
    expect(refusal({ ...baseEnv(), SPIKE_TEST_USER_IS_DISPOSABLE: "true" })).toContain("SPIKE_TEST_USER_IS_DISPOSABLE");
    const dry = loadConfig({ ...baseEnv(), SPIKE_TEST_USER_IS_DISPOSABLE: undefined, SPIKE_DRY_RUN: "1" }, []);
    expect(dry.dryRun).toBe(true);
  });
});

// ─── A fake Calendar API and a fake token source ─────────────────────────────────────────────────────────────────────────

interface Req {
  readonly method: string;
  readonly path: string;
  readonly url: URL;
  readonly scope: string;
  readonly body: any;
  readonly headers: Headers;
}
type Hook = (req: Req, apply: () => Response) => Response | Error | undefined | Promise<Response | Error | undefined>;

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "x-personal-header": EMAIL_ALICE, ...headers } });

const forbidden = (): Response =>
  json({ error: { code: 403, message: `Insufficient Permission for ${EMAIL_USER}`, errors: [{ domain: "global", reason: "insufficientPermissions", message: `Insufficient Permission for ${EMAIL_USER}` }] } }, 403);

class FakeCalendarApi {
  readonly events = new Map<string, { etag: number; summary: string; changed: boolean }>();
  readonly channels = new Map<string, string>();
  readonly requests: Req[] = [];
  readonly sawAuthorization = new Set<string>();
  hook: Hook = () => undefined;
  pages = 1;
  watchRefused = false;
  /** Google rewrites the event just after the insert (the Meet attaching): its etag moves on before the spike reads it. */
  bumpAfterInsert = false;
  private counter = 0;

  readonly fetch = (async (input: URL | string | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
    if (url.hostname !== "www.googleapis.com" || !url.pathname.startsWith("/calendar/v3")) throw new Error("fake API got a foreign URL");
    const headers = new Headers(init?.headers);
    const auth = headers.get("authorization") ?? "";
    this.sawAuthorization.add(auth);
    const req: Req = {
      method: init?.method ?? "GET",
      path: url.pathname.slice("/calendar/v3".length),
      url,
      scope: auth.replace(/^Bearer tok:/, ""),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      headers,
    };
    this.requests.push(req);
    const outcome = await this.hook(req, () => this.apply(req));
    if (outcome instanceof Error) throw outcome;
    return outcome ?? this.apply(req);
  }) as typeof fetch;

  private apply(req: Req): Response {
    const isFreeBusyScope = /freebusy$/.test(req.scope);
    const isFreeBusyPath = req.path === "/freeBusy";
    if (isFreeBusyScope !== isFreeBusyPath) return forbidden();
    const m = req.method;
    const idMatch = req.path.match(/^\/calendars\/primary\/events\/([^/]+)$/);
    if (isFreeBusyPath && m === "POST") {
      const id = req.body.items[0].id;
      return json({ kind: "calendar#freeBusy", calendars: { [id]: { busy: [{ start: "2026-11-29T09:00:00Z", end: "2026-11-29T10:00:00Z" }] } } });
    }
    if (req.path === "/calendars/primary/events" && m === "POST") {
      const id = req.body.id as string;
      if (this.events.has(id)) return json({ error: { code: 409, errors: [{ domain: "global", reason: "duplicate" }] } }, 409);
      this.events.set(id, { etag: 1, summary: req.body.summary, changed: true });
      const inserted = `"1"`;
      if (this.bumpAfterInsert) this.events.get(id)!.etag += 1;
      return json({ id, etag: inserted, updated: "2026-11-27T10:00:00.000Z", status: "confirmed", conferenceData: { createRequest: { status: { statusCode: "pending" } } } }, 200);
    }
    if (req.path === "/calendars/primary/events" && m === "GET") {
      const sync = req.url.searchParams.get("syncToken");
      if (sync === "spike-invalid-sync-token") return json({ error: { code: 410, message: `Sync token invalid for ${EMAIL_USER}`, errors: [{ domain: "global", reason: "fullSyncRequired", message: "x" }] } }, 410);
      if (sync !== null) {
        const items = [...this.events.entries()].filter(([, e]) => e.changed).map(([id, e]) => ({ id, status: "confirmed", summary: e.summary, etag: `"${e.etag}"`, updated: "2026-11-27T10:00:01.000Z", attendees: [{ email: EMAIL_ALICE, responseStatus: "accepted" }] }));
        return json({ items, nextSyncToken: TOKEN_SYNC });
      }
      if (this.pages === 2 && !req.url.searchParams.has("pageToken")) return json({ nextPageToken: "page-token-1" });
      for (const e of this.events.values()) e.changed = false;
      return json({ nextSyncToken: TOKEN_SYNC });
    }
    if (idMatch && m === "GET") {
      const e = this.events.get(decodeURIComponent(idMatch[1]!));
      if (!e) return json({ error: { code: 404, errors: [{ domain: "global", reason: "notFound" }] } }, 404);
      return json({ ...realisticEvent(), id: decodeURIComponent(idMatch[1]!), etag: `"${e.etag}"` });
    }
    if (idMatch && m === "PATCH") {
      const e = this.events.get(decodeURIComponent(idMatch[1]!));
      if (!e) return json({ error: { code: 404, errors: [{ domain: "global", reason: "notFound" }] } }, 404);
      const ifMatch = req.headers.get("if-match");
      if (ifMatch !== null && ifMatch !== `"${e.etag}"`) return json({ error: { code: 412, errors: [{ domain: "global", reason: "failedPrecondition" }] } }, 412);
      e.etag += 1;
      e.changed = true;
      return json({ id: decodeURIComponent(idMatch[1]!), etag: `"${e.etag}"`, updated: "2026-11-27T10:00:02.000Z", status: "confirmed" });
    }
    if (idMatch && m === "DELETE") {
      const id = decodeURIComponent(idMatch[1]!);
      if (!this.events.delete(id)) return json({ error: { code: 410, errors: [{ domain: "global", reason: "deleted" }] } }, 410);
      return new Response(null, { status: 204 });
    }
    if (req.path === "/calendars/primary/events/watch" && m === "POST") {
      if (this.watchRefused) {
        return json({ error: { code: 401, message: `Unauthorized WebHook callback channel: ${WEBHOOK_URL}`, errors: [{ domain: "push", reason: "webhookUrlUnauthorized", message: `Unauthorized WebHook callback channel: ${WEBHOOK_URL}` }] } }, 401);
      }
      this.counter += 1;
      const resourceId = `resource-${this.counter}`;
      this.channels.set(req.body.id, resourceId);
      return json({ kind: "api#channel", id: req.body.id, resourceId, resourceUri: `https://www.googleapis.com/calendar/v3/calendars/${EMAIL_USER}/events`, expiration: "1795600000000" });
    }
    if (req.path === "/channels/stop" && m === "POST") {
      if (this.channels.get(req.body.id) !== req.body.resourceId) return json({ error: { code: 404, errors: [{ domain: "global", reason: "notFound" }] } }, 404);
      this.channels.delete(req.body.id);
      return new Response(null, { status: 204 });
    }
    return json({ error: { code: 404, errors: [{ domain: "global", reason: "notFound" }] } }, 404);
  }
}

class FakeTokens implements TokenSource {
  readonly minted: { scope: string; subject: string }[] = [];
  failing = new Map<string, string>();
  async mint(scope: string, subject: string): Promise<string> {
    this.minted.push({ scope, subject });
    const code = this.failing.get(scope);
    if (code !== undefined) throw new TokenFailure(code);
    return `tok:${scope}`;
  }
}

interface Harness {
  readonly api: FakeCalendarApi;
  readonly tokens: FakeTokens;
  readonly log: string[];
  recorder: Recorder;
  readonly deps: Deps;
  abort: boolean;
  readonly slept: number[];
}

function harness(recorder: Recorder = createRecorder([EMAIL_USER, EMAIL_SECOND, SA_EMAIL])): Harness {
  const api = new FakeCalendarApi();
  const tokens = new FakeTokens();
  const log: string[] = [];
  const slept: number[] = [];
  let ids = 0;
  const h: Harness = {
    api,
    tokens,
    log,
    recorder,
    slept,
    abort: false,
    deps: {
      fetch: api.fetch,
      tokens,
      recorder,
      now: () => Date.parse("2026-11-27T10:00:00Z"),
      sleep: async (ms) => void slept.push(ms),
      log: (line) => void log.push(line),
      isAborted: () => h.abort,
      newEventId: () => `opspk${String((ids += 1)).padStart(20, "a")}`.slice(0, 25),
      newUuid: () => `00000000-0000-4000-8000-${String((ids += 1)).padStart(12, "0")}`,
      newSecret: () => "channel-token-sentinel-0123456789abcdef",
      settleMs: 10_000,
    },
  };
  return h;
}

const cell = (cells: readonly Cell[], method: Method, scope: string): Cell => {
  const found = cells.find((c) => c.method === method && c.scope === scope);
  if (!found) throw new Error(`no cell ${method}/${scope}`);
  return found;
};

describe("the run against a fake Calendar API (T1)", () => {
  it("a clean run fills every cell of the four scopes, mints one token per exact scope as the test user, and leaves nothing behind", async () => {
    const h = harness();
    const report = await runSpike(h.deps, config());
    expect(renderMatrix(report.cells)).not.toContain("FAIL");
    for (const c of report.cells.filter((x) => x.outcome !== "n/a")) expect(c.outcome).toBe("pass");
    expect(report.cells).toHaveLength(SCOPES.length * METHODS.length);
    expect(choosePair(report.cells)).toEqual({ events: SCOPES[0]!, freebusy: SCOPES[2]! });
    // exactly one token per scope, each for exactly that scope and subject
    expect(h.tokens.minted).toEqual(SCOPES.map((s) => ({ scope: s.scope, subject: EMAIL_USER })));
    expect(CALENDAR_SCOPE_TABLE.slice().sort()).toEqual(SCOPES.map((s) => s.scope).sort());
    expect(h.api.events.size).toBe(0);
    expect(h.api.channels.size).toBe(0);
    expect(report.cleanup.every((c) => c.eventLeft === null && !c.channelLeft)).toBe(true);
    // the plan's methods were sent as the plan builds them
    const insert = h.api.requests.find((r) => r.method === "POST" && r.path === "/calendars/primary/events")!;
    expect(insert.url.searchParams.get("sendUpdates")).toBe("none");
    expect(insert.url.searchParams.get("conferenceDataVersion")).toBe("1");
    expect(insert.url.searchParams.get("fields")).toBe(ADAPTER_WRITE_FIELDS);
    expect(insert.body.conferenceData.createRequest.conferenceSolutionKey.type).toBe("hangoutsMeet");
    expect(insert.body.attendees).toBeUndefined();
    expect(insert.body.transparency).toBe("transparent");
    const watch = h.api.requests.find((r) => r.path === "/calendars/primary/events/watch")!;
    expect(watch.body).toMatchObject({ type: "web_hook", address: WEBHOOK_URL });
    expect(h.api.requests.filter((r) => r.method !== "GET").every((r) => r.path === "/freeBusy" || r.url.searchParams.get("sendUpdates") === "none" || r.path.startsWith("/channels") || r.path.endsWith("/watch"))).toBe(true);
    expect(h.api.requests.some((r) => r.url.searchParams.get("syncToken") === "spike-invalid-sync-token")).toBe(true);
    expect(h.slept).toEqual([10_000, 10_000]);
    // the patch carries If-Match from the insert's etag
    expect(h.api.requests.find((r) => r.method === "PATCH")!.headers.get("if-match")).toBe('"1"');
  });

  it("patches with the etag the get read, so Google rewriting the event after the insert is a note, not a scope failure", async () => {
    const h = harness();
    h.api.bumpAfterInsert = true;
    const report = await runSpike(h.deps, config());
    expect(cell(report.cells, "events.patch", "events-owned").outcome).toBe("pass");
    expect(h.api.requests.find((r) => r.method === "PATCH")!.headers.get("if-match")).toBe('"2"');
    expect(report.notes).toContain("calendar.events.owned: etag changed between insert and get: yes");
  });

  it("walks a multi-page first sync until it finds the sync token", async () => {
    const h = harness();
    h.api.pages = 2;
    const report = await runSpike(h.deps, config());
    expect(cell(report.cells, "events.list", "events-owned").outcome).toBe("pass");
    expect(h.api.requests.some((r) => r.url.searchParams.get("pageToken") === "page-token-1")).toBe(true);
  });

  it("a forced 410 passes only on 410; any other answer fails with the status", async () => {
    const h = harness();
    h.api.hook = (req) => (req.url.searchParams.get("syncToken") === "spike-invalid-sync-token" ? json({ error: { code: 400, errors: [{ domain: "global", reason: "badRequest" }] } }, 400) : undefined);
    const report = await runSpike(h.deps, config());
    expect(cell(report.cells, "events.list(410)", "events-owned")).toMatchObject({ outcome: "fail", detail: "expected 410 got 400" });
  });

  it("a scope that lacks a method fails ONLY that cell with a short code, and the other scope's column is unaffected (R1)", async () => {
    const h = harness();
    h.api.hook = (req) => (req.scope.endsWith("calendar.events.owned") && req.path === "/channels/stop" ? forbidden() : undefined);
    const report = await runSpike(h.deps, config());
    expect(cell(report.cells, "channels.stop", "events-owned")).toMatchObject({ outcome: "fail", detail: "403 insufficientPermissions" });
    expect(cell(report.cells, "channels.stop", "events")).toMatchObject({ outcome: "pass" });
    expect(choosePair(report.cells).events?.short).toBe("events");
    // the channel the owned scope could not stop was stopped by cleanup, through the broader scope
    expect(h.api.channels.size).toBe(0);
    expect(report.cleanup.find((c) => c.scope === "events-owned")).toEqual({ scope: "events-owned", eventLeft: null, channelLeft: false });
    expect(h.tokens.minted.filter((m) => m.scope.endsWith("calendar.events")).length).toBeGreaterThanOrEqual(2);
  });

  it("a token Google refuses fails every cell of that scope with the OAuth code, and mints no further call for it", async () => {
    const h = harness();
    h.tokens.failing.set(SCOPES[0]!.scope, "invalid_scope");
    const report = await runSpike(h.deps, config());
    for (const m of EVENT_METHODS) expect(cell(report.cells, m, "events-owned")).toMatchObject({ outcome: "fail", detail: "token invalid_scope" });
    expect(h.api.requests.some((r) => r.scope.endsWith("calendar.events.owned"))).toBe(false);
    expect(cell(report.cells, "events.insert", "events").outcome).toBe("pass");
  });

  it("freebusy: pass needs the second account's calendar in the answer without a per-calendar error", async () => {
    const h = harness();
    h.api.hook = (req) => (req.path === "/freeBusy" && req.scope.endsWith("calendar.freebusy") ? json({ calendars: { [EMAIL_SECOND]: { errors: [{ domain: "global", reason: "notFound" }], busy: [] } } }) : undefined);
    const report = await runSpike(h.deps, config());
    expect(cell(report.cells, "freebusy.query", "events-freebusy").outcome).toBe("pass");
    expect(cell(report.cells, "freebusy.query", "freebusy")).toMatchObject({ outcome: "fail", detail: "calendar notFound" });
    const sent = h.api.requests.find((r) => r.path === "/freeBusy")!;
    expect(sent.body.items).toEqual([{ id: EMAIL_SECOND }]);
    expect(sent.url.searchParams.get("fields")).toBe(FREEBUSY_FIELDS);
  });

  it("a webhook host Google refuses is reported as R2 with the push reason, and nothing is left registered", async () => {
    const h = harness();
    h.api.watchRefused = true;
    const report = await runSpike(h.deps, config());
    expect(cell(report.cells, "events.watch", "events-owned")).toMatchObject({ outcome: "fail", detail: "401 push.webhookUrlUnauthorized" });
    expect(cell(report.cells, "channels.stop", "events-owned")).toMatchObject({ outcome: "skipped", detail: "no channel" });
    expect(report.notes.join("\n")).toContain("webhookUrlUnauthorized");
    expect(h.api.events.size).toBe(0);
  });

  it("CLEANUP ON FAILURE: an insert whose answer was lost after Google committed it is still deleted, by the id the spike chose", async () => {
    const h = harness();
    h.api.hook = (req, apply) => {
      if (req.method === "POST" && req.path === "/calendars/primary/events" && req.scope.endsWith("calendar.events.owned")) {
        apply();
        return new TypeError("socket closed");
      }
      return undefined;
    };
    const report = await runSpike(h.deps, config());
    expect(cell(report.cells, "events.insert", "events-owned")).toMatchObject({ outcome: "fail", detail: "network" });
    expect(cell(report.cells, "events.get", "events-owned").outcome).toBe("skipped");
    expect(cell(report.cells, "events.patch", "events-owned").outcome).toBe("skipped");
    expect(h.api.events.size).toBe(0);
    expect(report.cleanup.find((c) => c.scope === "events-owned")).toEqual({ scope: "events-owned", eventLeft: null, channelLeft: false });
  });

  it("CLEANUP ON FAILURE: a delete the scope may not do is retried with the broader events scope, and a total failure is reported by event id", async () => {
    const h = harness();
    h.api.hook = (req) => (req.method === "DELETE" && req.scope.endsWith("calendar.events.owned") ? forbidden() : undefined);
    const report = await runSpike(h.deps, config());
    expect(cell(report.cells, "events.delete", "events-owned")).toMatchObject({ outcome: "fail", detail: "403 insufficientPermissions" });
    expect(h.api.events.size).toBe(0);
    expect(report.cleanup.find((c) => c.scope === "events-owned")!.eventLeft).toBeNull();

    const stuck = harness();
    stuck.api.hook = (req) => (req.method === "DELETE" || req.path === "/channels/stop" ? json({ error: { code: 500, errors: [{ domain: "global", reason: "backendError" }] } }, 500) : undefined);
    const bad = await runSpike(stuck.deps, config());
    const left = bad.cleanup.filter((c) => c.eventLeft !== null);
    expect(left.map((c) => c.scope)).toEqual(["events-owned", "events"]);
    expect(left[0]!.eventLeft).toMatch(/^opspk/);
    expect(bad.cleanup.every((c) => c.channelLeft)).toBe(true);
    const text = renderReport(bad);
    expect(text).toContain(`NOT REMOVED (events-owned): event id ${left[0]!.eventLeft}`);
    expect(text).not.toContain("@");
  });

  it("CLEANUP ON FAILURE: an abort (Ctrl-C) between steps skips the rest and still deletes the event and stops the channel", async () => {
    const h = harness();
    h.api.hook = (req, apply) => {
      if (req.path === "/calendars/primary/events/watch" && req.scope.endsWith("calendar.events.owned")) {
        const response = apply();
        h.abort = true;
        return response;
      }
      return undefined;
    };
    const report = await runSpike(h.deps, config());
    expect(cell(report.cells, "events.watch", "events-owned").outcome).toBe("pass");
    expect(cell(report.cells, "channels.stop", "events-owned")).toMatchObject({ outcome: "skipped", detail: "aborted" });
    expect(cell(report.cells, "events.delete", "events-owned")).toMatchObject({ outcome: "skipped", detail: "aborted" });
    expect(cell(report.cells, "events.insert", "events")).toMatchObject({ outcome: "skipped", detail: "aborted" });
    expect(cell(report.cells, "freebusy.query", "freebusy")).toMatchObject({ outcome: "skipped", detail: "aborted" });
    expect(h.api.events.size).toBe(0);
    expect(h.api.channels.size).toBe(0);
    expect(report.cleanup.find((c) => c.scope === "events-owned")).toEqual({ scope: "events-owned", eventLeft: null, channelLeft: false });
  });

  it("CLEANUP ON FAILURE: an exception inside a step is a failed cell, not a crash, and cleanup runs", async () => {
    const recorder = createRecorder([EMAIL_USER]);
    const h = harness({
      ...recorder,
      record(name, entry) {
        if (entry.call === "events.patch") throw new RangeError("recorder broke");
        recorder.record(name, entry);
      },
    });
    const report = await runSpike(h.deps, config());
    expect(cell(report.cells, "events.patch", "events-owned")).toMatchObject({ outcome: "fail", detail: "exception RangeError" });
    expect(cell(report.cells, "events.delete", "events-owned").outcome).toBe("pass");
    expect(h.api.events.size).toBe(0);
  });

  it("a timeout or network failure is a short code, never the error text", async () => {
    const h = harness();
    h.api.hook = (req) => (req.path === "/calendars/primary/events/watch" ? new Error(`ECONNRESET talking to ${EMAIL_USER}`) : undefined);
    const report = await runSpike(h.deps, config());
    expect(cell(report.cells, "events.watch", "events-owned")).toMatchObject({ outcome: "fail", detail: "network" });
    expect(JSON.stringify(report)).not.toContain(EMAIL_USER);
  });

  it("nothing personal or secret reaches the progress log, the report or the recordings", async () => {
    const h = harness();
    await runSpike(h.deps, config());
    const files = h.recorder.files();
    const everything = [h.log.join("\n"), ...files.values()].join("\n");
    for (const s of [EMAIL_USER, EMAIL_SECOND, EMAIL_ALICE, TITLE, TOKEN_SYNC, "tok:", "channel-token-sentinel", MEET_URL, MEET_ID, PIN, SA_EMAIL, "BEGIN PRIVATE"]) expect(everything).not.toContain(s);
    expect(findLeaks(everything, [EMAIL_USER, EMAIL_SECOND, SA_EMAIL, "tok:", TOKEN_SYNC])).toEqual([]);
    expect([...files.keys()]).toContain("events-owned.events.insert.json");
    expect([...files.keys()]).toContain("freebusy.freebusy.query.json");
    // headers are recorded by name only
    const insert = JSON.parse(files.get("events-owned.events.insert.json")!);
    expect(insert.response.headers).toContain("x-personal-header");
    expect(JSON.stringify(insert)).not.toContain("welld.example");
    expect(insert.response.body.id).toMatch(/^opspk/);
    const get = JSON.parse(files.get("events-owned.events.get.json")!);
    expect(get.response.body.attendees[0]).toEqual({ email: expect.stringMatching(/^person-\d+@example\.test$/), displayName: "[scrubbed]", responseStatus: "accepted", optional: false });
  });

  it("the field masks the spike sends are the adapter's", () => {
    // the spike cannot import the adapter (it pulls in env.ts); this test keeps its copies from drifting
    expect({ SPIKE_WRITE_FIELDS, SPIKE_TOKEN_ONLY_FIELDS, SPIKE_LIST_FIELDS, SPIKE_GET_FIELDS, SPIKE_WATCH_FIELDS, SPIKE_FREEBUSY_FIELDS }).toEqual({
      SPIKE_WRITE_FIELDS: ADAPTER_WRITE_FIELDS,
      SPIKE_TOKEN_ONLY_FIELDS: TOKEN_ONLY_FIELDS,
      SPIKE_LIST_FIELDS: LIST_FIELDS,
      SPIKE_GET_FIELDS: GET_FIELDS,
      SPIKE_WATCH_FIELDS: WATCH_FIELDS,
      SPIKE_FREEBUSY_FIELDS: FREEBUSY_FIELDS,
    });
  });
});

// ─── main(): exit codes, output, refusals ────────────────────────────────────────────────────────────────────────────────

function mainIo(h: Harness | null, over: Partial<MainIo> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const written: Map<string, string>[] = [];
  const io: MainIo = {
    out: (t) => void out.push(t),
    err: (t) => void err.push(t),
    writeFiles: async (files) => void written.push(files),
    ...(h ? { deps: (_c, recorder, isAborted) => ({ ...h.deps, recorder: (h.recorder = recorder, recorder), isAborted }) } : {}),
    ...over,
  };
  return { io, out, err, written };
}

describe("main (T1)", () => {
  it("--dry-run via SPIKE_DRY_RUN prints the plan, sends nothing, mints nothing", async () => {
    const h = harness();
    const { io, out, err } = mainIo(h);
    const code = await main([], { ...baseEnv(), SPIKE_DRY_RUN: "1", SPIKE_TEST_USER_IS_DISPOSABLE: undefined }, io);
    expect(code).toBe(0);
    expect(out.join("")).toContain("NO token minted and NO request sent");
    expect(out.join("")).toContain(WEBHOOK_URL);
    expect(h.api.requests).toHaveLength(0);
    expect(h.tokens.minted).toHaveLength(0);
    expect(describePlan()).toContain("calendar.events.owned");
    for (const s of [EMAIL_USER, EMAIL_SECOND, KEY_B64, SA_EMAIL]) expect(out.join("") + err.join("")).not.toContain(s);
  });

  it("a refusal exits 1 with the variable's name and never the value, and does nothing", async () => {
    const h = harness();
    const { io, out, err } = mainIo(h);
    expect(await main([], { ...baseEnv(), NODE_ENV: "production" }, io)).toBe(1);
    expect(await main([KEY_B64], baseEnv(), io)).toBe(1);
    expect(await main([], { ...baseEnv(), MEETINGS_GCP_SERVICE_ACCOUNT_KEY: KEY_B64 }, io)).toBe(1);
    expect(err.join("")).toContain("REFUSED");
    for (const s of [EMAIL_USER, KEY_B64, SA_EMAIL]) expect(out.join("") + err.join("")).not.toContain(s);
    expect(h.api.requests).toHaveLength(0);
  });

  it("a clean run prints the matrix to stdout, writes the scrubbed files plus matrix.md, and exits 0", async () => {
    const h = harness();
    const { io, out, err, written } = mainIo(h);
    const code = await main([], baseEnv(), io);
    expect(code).toBe(0);
    expect(out.join("")).toContain("| events.insert | pass | pass | - | - |");
    expect(out.join("")).toContain("## Suggested scope pair");
    expect(written).toHaveLength(1);
    expect([...written[0]!.keys()]).toContain("matrix.md");
    expect(written[0]!.get("matrix.md")).toContain("calendar.events.owned");
    for (const s of [EMAIL_USER, EMAIL_SECOND, KEY_B64, SA_EMAIL, "tok:", TOKEN_SYNC]) expect(out.join("") + err.join("") + [...written[0]!.values()].join("")).not.toContain(s);
  });

  it("failures in the matrix are the finding: exit 2, files written", async () => {
    const h = harness();
    h.api.hook = (req) => (req.path === "/channels/stop" && req.scope.endsWith("calendar.events.owned") ? forbidden() : undefined);
    const { io, out, written } = mainIo(h);
    expect(await main([], baseEnv(), io)).toBe(2);
    expect(out.join("")).toContain("FAIL 403 insufficientPermissions");
    expect(written).toHaveLength(1);
  });

  it("something it could not remove: exit 3 and the event id (not an address) on stdout", async () => {
    const h = harness();
    h.api.hook = (req) => (req.method === "DELETE" ? json({ error: { code: 500, errors: [{ domain: "global", reason: "backendError" }] } }, 500) : undefined);
    const { io, out } = mainIo(h);
    expect(await main([], baseEnv(), io)).toBe(3);
    expect(out.join("")).toMatch(/NOT REMOVED \(events-owned\): event id opspk/);
    expect(out.join("")).not.toContain(EMAIL_USER);
  });

  it("a recording that fails the leak check is NOT written (exit 1), and the matrix still reached stdout", async () => {
    const h = harness();
    const { io, out, err, written } = mainIo(h, {
      deps: (_c, recorder, isAborted) => ({
        ...h.deps,
        isAborted,
        recorder: { ...recorder, record: (name, entry) => recorder.record(name, { ...entry, path: `/oops/${EMAIL_USER}` }) },
      }),
    });
    expect(await main([], baseEnv(), io)).toBe(1);
    expect(written).toHaveLength(0);
    expect(err.join("")).toContain("NOT WRITTEN");
    expect(err.join("")).not.toContain(EMAIL_USER);
    expect(out.join("")).toContain("| events.insert |");
  });
});

// ─── The real token source, with a stubbed token endpoint ────────────────────────────────────────────────────────────────

describe("real token source (stubbed endpoint)", () => {
  const key = { projectId: "operai-calendar-test", clientEmail: SA_EMAIL, privateKey };

  it("sends a JWT assertion for exactly the one scope and the subject, and returns the token", async () => {
    const seen: { url: string; body: string }[] = [];
    const stub = (async (input: URL | string | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      seen.push({ url, body: typeof init?.body === "string" ? init.body : init?.body instanceof URLSearchParams ? init.body.toString() : input instanceof Request ? await input.text() : "" });
      return new Response(JSON.stringify({ access_token: TOKEN_ACCESS, expires_in: 3599, token_type: "Bearer" }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const token = await createJwtTokenSource(key, stub).mint(SCOPES[0]!.scope, EMAIL_USER);
    expect(token).toBe(TOKEN_ACCESS);
    expect(seen).toHaveLength(1);
    expect(new URL(seen[0]!.url).hostname).toBe("oauth2.googleapis.com");
    const assertion = new URLSearchParams(seen[0]!.body).get("assertion")!;
    const claims = JSON.parse(Buffer.from(assertion.split(".")[1]!, "base64url").toString("utf8"));
    expect(claims).toMatchObject({ iss: SA_EMAIL, sub: EMAIL_USER, scope: SCOPES[0]!.scope });
  });

  it("a refusal becomes the OAuth error code only (no description, no subject)", async () => {
    const stub = (async () => new Response(JSON.stringify({ error: "unauthorized_client", error_description: `Client is unauthorized for ${EMAIL_USER}` }), { status: 401, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
    let failure: unknown;
    try {
      await createJwtTokenSource(key, stub).mint(SCOPES[1]!.scope, EMAIL_USER);
    } catch (e) {
      failure = e;
    }
    expect(failure).toBeInstanceOf(TokenFailure);
    expect((failure as TokenFailure).code).toBe("unauthorized_client");
    expect(String((failure as Error).message)).not.toContain(EMAIL_USER);
    expect(tokenErrorCode({ response: { status: 503, data: "<html>" } })).toBe("http_503");
    expect(tokenErrorCode(new Error("boom"))).toBe("network");
    expect(errorReason({ error: { errors: [{ domain: "push", reason: "webhookUrlUnauthorized" }] } })).toBe("push.webhookUrlUnauthorized");
    expect(errorReason({ error: { errors: [{ domain: "global", reason: "rateLimitExceeded" }] } })).toBe("rateLimitExceeded");
    expect(errorReason({ error: { status: "PERMISSION_DENIED" } })).toBe("PERMISSION_DENIED");
    expect(errorReason({ error: { errors: [{ reason: `has ${EMAIL_USER}` }] } })).toBeUndefined();
  });
});

// ─── Guards ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

describe("the script's own guarantees", () => {
  const source = readFileSync(join(import.meta.dir, "spike-google-calendar.ts"), "utf8");

  it("the suite's Google network guard is still active (a real fetch to googleapis.com is blocked and counted)", async () => {
    await expect(globalThis.fetch("https://www.googleapis.com/calendar/v3/users/me/calendarList")).rejects.toThrow("blocked by the test suite");
    expect(takeGoogleNetworkViolations()).toEqual(["www.googleapis.com"]);
  });

  it("reads no key from a file or argv, prints nothing with console, and touches process.env only at the entry point", () => {
    expect(source).not.toMatch(/readFile|readFileSync|createReadStream|Bun\.file|GOOGLE_APPLICATION_CREDENTIALS|keyFile|keyFilename/);
    expect(source).not.toMatch(/console\.(log|error|warn|info|debug)/);
    expect(source.match(/process\.argv/g)).toHaveLength(1);
    expect(source.match(/process\.env/g)).toHaveLength(1);
    expect(source).toMatch(/import\.meta\.main/);
  });

  it("imports nothing that validates the service environment (env.ts, the database)", () => {
    const imports = [...source.matchAll(/^import .* from "([^"]+)";?$/gm)].map((m) => m[1]);
    expect(imports.sort()).toEqual(["../src/lib/residency", "google-auth-library", "node:crypto", "node:fs/promises", "node:path"].sort());
  });

  it("asks for the four candidate scopes and no other, equal to the plan's table in env.ts", () => {
    expect(SCOPES.map((s) => s.scope).sort()).toEqual([...CALENDAR_SCOPE_TABLE].sort());
    expect(SCOPES.filter((s) => s.preferred).map((s) => s.short)).toEqual(["events-owned", "events-freebusy"]);
  });
});
