import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createKit, type Kit } from "../test-support/routeKit";
import { CalendarRateLimitedError, createCalendarAccess, setCalendarAccessForTests } from "./access";
import { CalendarError, type CalendarClient } from "./calendarClient";
import { MAX_AVAILABILITY_WINDOW_MS, buildAvailability, parseAvailabilityWindow } from "./availability";
import { createFakeGoogleCalendar, type FakeGoogleCalendar } from "./fakeGoogleCalendar";
import { createCalendarRateLimits } from "./rateLimit";
import { createDailyCap } from "./dailyCap";
import { AVAILABILITY_DAILY_LOOKUPS } from "./availability";


// AC-8.4, AC-8.5, A5, D3 (specs/20261126-meeting-scheduling T30): `POST /calendar/v1/availability` through the real app, with the
// fake Google behind CalendarAccess and the directory answered by a `fetch` wrapper. Nothing here reaches Google or auth.

const kit: Kit = await createKit();
// featureSwitch pulls in the JWT middleware: it must be imported after the kit installed the auth mocks.
const { setCalendarSwitchForTests } = await import("./featureSwitch");
const { setAvailabilityCapForTests } = await import("./routes/availability.routes");

const FROM = "2026-12-01T00:00:00+01:00";
const TO = "2026-12-03T00:00:00+01:00"; // 48 h: two whole days
// The clock the bounds are judged against, so the fixed December dates below never age out.
const NOW = Date.parse("2026-12-01T10:00:00Z");
const win = (from: unknown, to: unknown, now: number = NOW) => parseAvailabilityWindow(from, to, now);
const DOMAINS = ["welld.ch", "welld.it"] as const;

// Operai user id -> address, the active roster of the fake directory.
const ROSTER: Record<string, string> = {
  anna: "anna@welld.ch",
  bruno: "Bruno@Welld.IT",
  carla: "carla@welld.ch",
  dario: "dario@welld.ch",
  ext: "someone@gmail.com",
};

let google: FakeGoogleCalendar;
let directoryCalls: { authorization: string | null }[];
let directoryMode: "ok" | "down" | "malformed";
let priorFetch: typeof fetch;

beforeEach(async () => {
  await kit.reset();
  for (const user of Object.keys(ROSTER)) kit.grant(user, "access");
  kit.grant("nobody", "access");
  google = createFakeGoogleCalendar();
  setCalendarAccessForTests(createCalendarAccess({ client: google, domains: DOMAINS }));
  setCalendarSwitchForTests(true);
  setAvailabilityCapForTests(createDailyCap({ limit: AVAILABILITY_DAILY_LOOKUPS, now: () => NOW }));
  directoryCalls = [];
  directoryMode = "ok";
  // Layered over whatever is installed now (the kit's wrapper), and put back exactly as found.
  priorFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/authz/users/directory")) {
      directoryCalls.push({ authorization: new Headers(init?.headers).get("authorization") });
      if (directoryMode === "down") return new Response("down", { status: 503 });
      if (directoryMode === "malformed") return Response.json({ users: [{ id: 5 }] });
      return Response.json({ users: Object.entries(ROSTER).map(([id, email]) => ({ id, name: `Name ${id}`, email, entity: "welld" })) });
    }
    return priorFetch(input, init);
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = priorFetch;
  setCalendarAccessForTests(null);
  setCalendarSwitchForTests(null);
});

/** A token whose JWT email is the user's roster address (the kit's default address is outside the allowed domains). */
const tokens = new Map<string, string>();
async function tokenOf(sub: string): Promise<string> {
  let t = tokens.get(sub);
  if (!t) {
    t = await kit.harness.signToken({ sub, email: ROSTER[sub] ?? `${sub}@x.test` });
    tokens.set(sub, t);
  }
  return t;
}
async function ask(body: unknown, who: string | null = "anna"): Promise<Response> {
  return kit.app.request("/calendar/v1/availability", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(who === null ? {} : { Authorization: `Bearer ${await tokenOf(who)}` }) },
    body: JSON.stringify(body),
  });
}
const json = async (res: Response) => (await res.json()) as Record<string, any>;
const q = (over: Record<string, unknown> = {}) => ({ from: FROM, to: TO, userIds: ["bruno", "carla"], ...over });

/** Every key of every object in a JSON value, at any depth. */
function deepKeys(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((v) => deepKeys(v, out));
  else if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.add(k);
      deepKeys(v, out);
    }
  }
  return out;
}

describe("the window (A5)", () => {
  it("whole days with their own offset, at most 50 hours", () => {
    expect(win(FROM, TO)).toEqual({ ok: true, timeMin: "2026-11-30T23:00:00.000Z", timeMax: "2026-12-02T23:00:00.000Z" });
    expect(win("2026-12-01T00:00:00Z", "2026-12-02T00:00:00.000Z")).toMatchObject({ ok: true });
    // The autumn DST change: 49 h between two local midnights, still a window of whole days.
    expect(win("2026-10-25T00:00:00+02:00", "2026-10-27T00:00:00+01:00", Date.parse("2026-10-20T00:00:00Z"))).toMatchObject({ ok: true });
    expect(MAX_AVAILABILITY_WINDOW_MS).toBe(50 * 3_600_000);
  });

  it.each([
    ["from", "2026-12-01T09:00:00+01:00", TO, "from", "not_whole_days"],
    ["to", FROM, "2026-12-02T23:59:59+01:00", "to", "not_whole_days"],
    ["minutes", "2026-12-01T00:30:00+01:00", TO, "from", "not_whole_days"],
    ["no offset", "2026-12-01T00:00:00", TO, "from", "invalid"],
    ["not a date", "tomorrow", TO, "from", "invalid"],
    ["30 february", "2026-02-30T00:00:00Z", TO, "from", "invalid"],
    ["offset 99:99", "2026-12-01T00:00:00+99:99", TO, "from", "invalid"],
    ["a number", 5, TO, "from", "invalid"],
    ["to before from", TO, FROM, "window", "not_after_from"],
    ["empty window", FROM, FROM, "window", "not_after_from"],
    ["three days", FROM, "2026-12-04T00:00:00+01:00", "window", "too_long"],
  ] as [string, unknown, unknown, string, string][])("%s is refused", (_name, from, to, field, code) => {
    expect(win(from, to)).toEqual({ ok: false, field, code } as never);
  });
});

describe("the answer (AC-8.4)", () => {
  it("is one fake free/busy call made as the caller, for the users' addresses", async () => {
    google.seedEvent("bruno@welld.it", { id: "abcde001", summary: "Secret board meeting", start: { dateTime: "2026-12-01T09:00:00+01:00" }, end: { dateTime: "2026-12-01T10:00:00+01:00" }, attendees: [{ email: "x@y.z" }] });
    const asked: { timeMin: string; timeMax: string }[] = [];
    const spy: CalendarClient = { ...google, freeBusy: (subject, input) => (asked.push({ timeMin: input.timeMin, timeMax: input.timeMax }), google.freeBusy(subject, input)) };
    setCalendarAccessForTests(createCalendarAccess({ client: spy, domains: DOMAINS }));
    const res = await ask(q());
    expect(res.status).toBe(200);
    const calls = google.callsOf("freeBusy");
    expect(google.calls).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.subject).toBe("anna@welld.ch");
    expect([...(calls[0]?.calendars ?? [])].sort()).toEqual(["bruno@welld.it", "carla@welld.ch"]);
    expect(asked).toEqual([{ timeMin: "2026-11-30T23:00:00.000Z", timeMax: "2026-12-02T23:00:00.000Z" }]);
    // Never asked as a colleague.
    expect(google.calls.some((c) => c.subject !== "anna@welld.ch")).toBe(false);
    // The directory was asked with the caller's own Bearer.
    expect(directoryCalls).toHaveLength(1);
    expect(directoryCalls[0]?.authorization).toBe(`Bearer ${await tokenOf("anna")}`);
  });

  it("carries only userId, state and busy[].start/end, in the order asked (deep keys)", async () => {
    google.seedEvent("bruno@welld.it", { id: "abcde001", summary: "Secret board meeting", start: { dateTime: "2026-12-01T09:00:00+01:00" }, end: { dateTime: "2026-12-01T10:00:00+01:00" }, attendees: [{ email: "secret@y.z" }] });
    const body = await json(await ask(q({ userIds: ["carla", "bruno"] })));
    expect(body.items.map((i: any) => i.userId)).toEqual(["carla", "bruno"]);
    expect(body.items[0]).toEqual({ userId: "carla", state: "known", busy: [] });
    expect(body.items[1].state).toBe("known");
    expect(body.items[1].busy).toHaveLength(1);
    expect(new Date(body.items[1].busy[0].start).toISOString()).toBe("2026-12-01T08:00:00.000Z");
    expect(new Date(body.items[1].busy[0].end).toISOString()).toBe("2026-12-01T09:00:00.000Z");
    expect([...deepKeys(body)].sort()).toEqual(["busy", "end", "items", "start", "state", "userId"]);
    const text = JSON.stringify(body);
    for (const leak of ["Secret", "secret@y.z", "abcde001", "welld", "@"]) expect(text).not.toContain(leak);
  });

  it("drops whatever else a client answers per interval (the rows are built, not spread)", async () => {
    const leaky: CalendarClient = {
      ...google,
      freeBusy: async () => ({
        calendars: { "bruno@welld.it": { busy: [{ start: "2026-12-01T08:00:00Z", end: "2026-12-01T09:00:00Z", summary: "Therapy", location: "Clinic" } as never], secret: "x" } as never },
      }),
    };
    setCalendarAccessForTests(createCalendarAccess({ client: leaky, domains: DOMAINS }));
    const body = await json(await ask(q({ userIds: ["bruno"] })));
    expect(body).toEqual({ items: [{ userId: "bruno", state: "known", busy: [{ start: "2026-12-01T08:00:00Z", end: "2026-12-01T09:00:00Z" }] }] });
  });

  it("answers a busy interval of the caller too, and asks each distinct id once", async () => {
    google.seedEvent("anna@welld.ch", { id: "abcde002", start: { dateTime: "2026-12-02T09:00:00Z" }, end: { dateTime: "2026-12-02T10:00:00Z" } });
    const body = await json(await ask(q({ userIds: ["anna", "anna", "bruno"] })));
    expect(body.items.map((i: any) => i.userId)).toEqual(["anna", "bruno"]);
    expect(body.items[0].busy).toHaveLength(1);
    expect(google.callsOf("freeBusy")[0]?.calendars).toEqual(["anna@welld.ch", "bruno@welld.it"]);
  });
});

describe("unknown, never free (AC-8.5)", () => {
  it("a calendar with errors[] is unknown, the others are known", async () => {
    google.failFreeBusyFor("bruno@welld.it", "notFound");
    const res = await ask(q());
    expect(res.status).toBe(200);
    expect((await json(res)).items).toEqual([
      { userId: "bruno", state: "unknown" },
      { userId: "carla", state: "known", busy: [] },
    ]);
  });

  it("a user outside the domains is unknown and never sent to Google", async () => {
    const res = await ask(q({ userIds: ["ext", "carla"] }));
    expect(res.status).toBe(200);
    expect((await json(res)).items).toEqual([
      { userId: "ext", state: "unknown" },
      { userId: "carla", state: "known", busy: [] },
    ]);
    expect(google.callsOf("freeBusy")[0]?.calendars).toEqual(["carla@welld.ch"]);
  });

  it("only non-domain users: every row unknown, no Google call", async () => {
    const res = await ask(q({ userIds: ["ext"] }));
    expect(res.status).toBe(200);
    expect((await json(res)).items).toEqual([{ userId: "ext", state: "unknown" }]);
    expect(google.calls).toHaveLength(0);
  });

  it.each(["unavailable", "refused", "not_available"] as const)("a whole-call failure (%s) is every row unknown, 200", async (failure) => {
    google.inject("freeBusy", failure);
    const res = await ask(q());
    expect(res.status).toBe(200);
    expect((await json(res)).items).toEqual([
      { userId: "bruno", state: "unknown" },
      { userId: "carla", state: "unknown" },
    ]);
  });

  it("a caller outside the domains gets unknown for everyone, without a Google call", async () => {
    kit.grant("nobody", "access");
    const token = await kit.harness.signToken({ sub: "nobody", email: "nobody@gmail.com" });
    const res = await kit.app.request("/calendar/v1/availability", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(q()),
    });
    expect(res.status).toBe(200);
    expect((await json(res)).items.every((i: any) => i.state === "unknown")).toBe(true);
    expect(google.calls).toHaveLength(0);
  });

  it("malformed intervals from a client make the row unknown, not free", async () => {
    const odd: CalendarClient = {
      ...google,
      freeBusy: async () => ({ calendars: { "bruno@welld.it": { busy: [{ start: "x", end: 5 } as never] }, "carla@welld.ch": { busy: [] } } }),
    };
    setCalendarAccessForTests(createCalendarAccess({ client: odd, domains: DOMAINS }));
    expect((await json(await ask(q()))).items).toEqual([
      { userId: "bruno", state: "unknown" },
      { userId: "carla", state: "known", busy: [] },
    ]);
  });

  it("an address Google does not answer for is unknown (a missing row is never free)", async () => {
    const empty: CalendarClient = { ...google, freeBusy: async () => ({ calendars: {} }) };
    setCalendarAccessForTests(createCalendarAccess({ client: empty, domains: DOMAINS }));
    expect((await json(await ask(q()))).items.map((i: any) => i.state)).toEqual(["unknown", "unknown"]);
  });
});

describe("validation (A5)", () => {
  it.each([
    ["51 hours", { from: "2026-12-01T00:00:00Z", to: "2026-12-03T03:00:00Z" }],
    ["three days", { to: "2026-12-04T00:00:00+01:00" }],
    ["not on day boundaries (from)", { from: "2026-12-01T09:00:00+01:00" }],
    ["not on day boundaries (to)", { to: "2026-12-02T12:00:00+01:00" }],
    ["no offset", { from: "2026-12-01T00:00:00" }],
    ["to before from", { from: TO, to: FROM }],
    ["no users", { userIds: [] }],
    ["32 users", { userIds: Array.from({ length: 32 }, (_, i) => `u${i}`) }],
    ["an empty id", { userIds: [""] }],
    ["an id that is not text", { userIds: [5] }],
    ["from missing", { from: undefined }],
    ["userIds missing", { userIds: undefined }],
  ])("%s -> 422, and neither the directory nor Google is asked", async (_name, over) => {
    const res = await ask(q(over));
    expect(res.status).toBe(422);
    expect(directoryCalls).toHaveLength(0);
    expect(google.calls).toHaveLength(0);
  });

  it("the window error names its field", async () => {
    const body = await json(await ask(q({ from: "2026-12-01T09:00:00+01:00" })));
    expect(body["field"]).toBe("from");
    expect(body["code"]).toBe("validation");
  });

  it("31 users are accepted", async () => {
    const res = await ask(q({ userIds: Array.from({ length: 31 }, () => "bruno").map((_, i) => (i === 0 ? "bruno" : "carla")) }));
    expect(res.status).toBe(200);
  });

  it("an id the active directory does not list is 422 on that id, nothing is asked of Google", async () => {
    const res = await ask(q({ userIds: ["bruno", "gone"] }));
    expect(res.status).toBe(422);
    expect((await json(res))["field"]).toBe("userIds.1");
    expect(google.calls).toHaveLength(0);
  });
});

describe("the directory (fail closed)", () => {
  it.each(["down", "malformed"] as const)("%s -> 503 identity_unavailable, no Google call", async (mode) => {
    directoryMode = mode;
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const res = await ask(q());
    warn.mockRestore();
    expect(res.status).toBe(503);
    expect((await json(res))["code"]).toBe("identity_unavailable");
    expect(google.calls).toHaveLength(0);
  });
});

describe("the rate limit", () => {
  it("past 20 a minute is 429 with Retry-After, and Google is not called again", async () => {
    let now = Date.parse("2026-12-01T10:00:00Z");
    setCalendarAccessForTests(createCalendarAccess({ client: google, domains: DOMAINS, limits: createCalendarRateLimits(() => now) }));
    for (let i = 0; i < 20; i++) {
      expect((await ask(q())).status).toBe(200);
      now += 1000;
    }
    expect(google.callsOf("freeBusy")).toHaveLength(20);
    const res = await ask(q());
    expect(res.status).toBe(429);
    const retry = Number(res.headers.get("Retry-After"));
    expect(Number.isInteger(retry)).toBe(true);
    expect(retry).toBeGreaterThanOrEqual(1);
    expect(retry).toBeLessThanOrEqual(60);
    expect((await json(res))["code"]).toBe("rate_limited");
    expect(google.callsOf("freeBusy")).toHaveLength(20);
    // Another caller has a window of their own.
    expect((await ask(q(), "carla")).status).toBe(200);
    // A minute after the first call, the caller may ask again.
    now += 60_000;
    expect((await ask(q())).status).toBe(200);
  });

  it("counts a request that had nothing to ask Google as well", async () => {
    let now = 0;
    setCalendarAccessForTests(createCalendarAccess({ client: google, domains: DOMAINS, limits: createCalendarRateLimits(() => now) }));
    for (let i = 0; i < 20; i++) expect((await ask(q({ userIds: ["ext"] }))).status).toBe(200);
    expect((await ask(q({ userIds: ["ext"] }))).status).toBe(429);
    expect(google.calls).toHaveLength(0);
  });
});

describe("the guard stack", () => {
  it("is 404 while the calendar is off, before authentication", async () => {
    setCalendarSwitchForTests(false);
    expect((await ask(q(), null)).status).toBe(404);
    expect((await ask(q())).status).toBe(404);
  });
  it("is 401 without a token and 403 without meetings:access", async () => {
    expect((await ask(q(), null)).status).toBe(401);
    kit.grant("anna");
    const res = await ask(q());
    expect(res.status).toBe(403);
    expect((await json(res))["code"]).toBe("meetings_access_required");
    expect(directoryCalls).toHaveLength(0);
  });
});

describe("buildAvailability", () => {
  it("lets a rate-limit error through and turns the closed failures into unknown", async () => {
    const limited: any = { freeBusy: async () => { throw new CalendarRateLimitedError("availability", 7); } };
    await expect(buildAvailability(limited, new Map([["a", "a@welld.ch"]]), { timeMin: "x", timeMax: "y" })).rejects.toBeInstanceOf(CalendarRateLimitedError);
    const down: any = { freeBusy: async () => { throw new CalendarError("unavailable"); } };
    expect(await buildAvailability(down, new Map([["a", "a@welld.ch"]]), { timeMin: "x", timeMax: "y" })).toEqual([{ userId: "a", state: "unknown" }]);
  });
});

const DAY = 86_400_000;
const midnightOf = (ms: number) => `${new Date(ms).toISOString().slice(0, 10)}T00:00:00Z`;

describe("window bounds (F6)", () => {
  const now = NOW;

  it("from 25 h ago is 422 naming from, 23 h ago passes the bound", () => {
    const old = win("2026-11-30T00:00:00Z", "2026-12-01T00:00:00Z", now); // 34 h before now
    expect(old).toEqual({ ok: false, field: "from", code: "too_early" });
    expect(win("2026-12-01T00:00:00+13:00", "2026-12-02T00:00:00+13:00", now).ok).toBe(true); // from = 2026-11-30T11:00Z, 23 h before now
  });

  it("the 24 h edge and the 366 day edge are inclusive", () => {
    const from = "2026-11-30T00:00:00Z";
    expect(win(from, "2026-12-01T00:00:00Z", Date.parse("2026-12-01T00:00:00Z")).ok).toBe(true);
    expect(win(from, "2026-12-01T00:00:00Z", Date.parse("2026-12-01T00:00:01Z"))).toEqual({ ok: false, field: "from", code: "too_early" });
    const to = "2027-12-02T00:00:00Z"; // exactly 366 days after the 2026-12-01T00:00Z now
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    expect(win("2027-12-01T00:00:00Z", to, t0).ok).toBe(true);
    expect(win("2027-12-01T00:00:00Z", to, t0 - 1)).toEqual({ ok: false, field: "to", code: "too_late" });
  });

  it("over HTTP: from yesterday-and-a-bit and to beyond 366 days are 422, a window 11 months ahead is 200", async () => {
    const t = NOW;
    const tooOld = await ask(q({ from: midnightOf(t - 3 * DAY), to: midnightOf(t - 2 * DAY) }));
    expect(tooOld.status).toBe(422);
    expect((await json(tooOld))["errors"]?.[0]?.field ?? (await json(tooOld))["field"]).toBe("from");
    const far = t + 368 * DAY;
    const tooFar = await ask(q({ from: midnightOf(far), to: midnightOf(far + DAY) }));
    expect(tooFar.status).toBe(422);
    const body = await json(tooFar);
    expect(body["field"]).toBe("to");
    expect(google.calls).toHaveLength(0);
    const ahead = t + 335 * DAY;
    const ok = await ask(q({ from: midnightOf(ahead), to: midnightOf(ahead + DAY) }));
    expect(ok.status).toBe(200);
  });
});

describe("the daily budget (F6)", () => {
  const start = Date.parse("2026-12-01T10:00:00Z");
  const ids31 = Object.keys(ROSTER).concat(Array.from({ length: 26 }, (_, i) => `p${i}`)).slice(0, 31);

  function clocked(): { now: () => number; set: (ms: number) => void } {
    let now = start;
    setAvailabilityCapForTests(createDailyCap({ limit: AVAILABILITY_DAILY_LOOKUPS, now: () => now }));
    // Never the per-minute window: this test is about the day.
    let limiterNow = 0;
    setCalendarAccessForTests(createCalendarAccess({ client: google, domains: DOMAINS, limits: createCalendarRateLimits(() => (limiterNow += 61_000)) }));
    return { now: () => now, set: (ms) => (now = ms) };
  }
  // Unknown ids are 422, so 31 ids need 31 active users: the roster is widened for these calls.
  async function widen(): Promise<void> {
    for (let i = 0; i < 26; i++) ROSTER[`p${i}`] = `p${i}@welld.ch`;
  }

  it("32 calls of 31 people pass, the 33rd is 429 availability_daily_limit with the seconds to UTC midnight and no Google call", async () => {
    await widen();
    const clock = clocked();
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    for (let i = 0; i < 32; i++) expect((await ask(q({ userIds: ids31 }))).status).toBe(200);
    const calls = google.callsOf("freeBusy").length;
    clock.set(Date.parse("2026-12-01T22:00:00Z"));
    const res = await ask(q({ userIds: ids31 }));
    expect(res.status).toBe(429);
    const body = await json(res);
    expect(body["code"]).toBe("availability_daily_limit");
    expect(Number(res.headers.get("Retry-After"))).toBe(body["retryAfterSeconds"]);
    expect(body["retryAfterSeconds"]).toBe(7_200);
    expect(google.callsOf("freeBusy")).toHaveLength(calls);
    const lines = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("daily cap"));
    expect(lines).toEqual(["[calendar] availability daily cap reached user=anna count=992"]);
    // a second refusal the same day writes no second line
    await ask(q({ userIds: ids31 }));
    expect(warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("daily cap"))).toHaveLength(1);
    warn.mockRestore();
    for (let i = 0; i < 26; i++) delete ROSTER[`p${i}`];
  });

  it("is per caller, and a request refused by validation costs nothing", async () => {
    const clock = clocked();
    expect(clock.now()).toBe(start);
    await ask(q({ from: "tomorrow" }));
    const cap = createDailyCap({ limit: 2, now: () => start });
    setAvailabilityCapForTests(cap);
    expect((await ask(q({ userIds: ["bruno", "carla"] }))).status).toBe(200);
    expect((await ask(q({ userIds: ["bruno"] }))).status).toBe(429);
    expect((await ask(q({ userIds: ["bruno"] }), "carla")).status).toBe(200);
    expect(cap.used("anna")).toBe(2);
  });

  it("resets at UTC midnight", async () => {
    let now = Date.parse("2026-12-01T23:59:00Z");
    const cap = createDailyCap({ limit: 2, now: () => now });
    setAvailabilityCapForTests(cap);
    expect((await ask(q({ from: "2026-12-02T00:00:00Z", to: "2026-12-03T00:00:00Z", userIds: ["bruno", "carla"] }))).status).toBe(200);
    const day2 = q({ from: "2026-12-02T00:00:00Z", to: "2026-12-03T00:00:00Z" });
    const res = await ask(day2);
    expect(res.status).toBe(429);
    expect((await json(res))["retryAfterSeconds"]).toBe(60);
    now = Date.parse("2026-12-02T00:00:00Z");
    expect((await ask(day2)).status).toBe(200);
  });
});
