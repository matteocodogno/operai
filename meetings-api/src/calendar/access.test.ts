import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { Hono } from "hono";
import {
  CalendarRateLimitedError,
  MAX_IN_FLIGHT_PER_SUBJECT,
  MAX_QUEUED_PER_SUBJECT,
  buildCalendarClient,
  createCalendarAccess,
  getCalendarAccess,
  isInCalendarDomain,
  setCalendarAccessForTests,
} from "./access";
import {
  CalendarError,
  type CalendarClient,
  type CalendarMethod,
  type InsertEventInput,
} from "./calendarClient";
import { createFakeGoogleCalendar } from "./fakeGoogleCalendar";
import { createCalendarRateLimits } from "./rateLimit";

const DOMAINS = ["welld.ch", "welld.it"] as const;
const ANNA = "anna@welld.ch";
const BRUNO = "bruno@welld.it";
const WINDOW = { timeMin: "2026-12-01T00:00:00Z", timeMax: "2026-12-02T00:00:00Z" };

const insertInput = (id: string): InsertEventInput => ({
  id,
  summary: "Kick-off",
  description: "d",
  start: { dateTime: "2026-12-01T09:00:00Z" },
  end: { dateTime: "2026-12-01T10:00:00Z" },
  attendees: [{ email: ANNA }, { email: BRUNO }],
  guestsCanInviteOthers: false,
  guestsCanModify: false,
  extendedProperties: { private: { operaiMeetingId: "m1" } },
  sendUpdates: "all",
});

const setup = (over: { limits?: ReturnType<typeof createCalendarRateLimits>; maxInFlight?: number; maxQueued?: number } = {}) => {
  const fake = createFakeGoogleCalendar();
  const access = createCalendarAccess({ client: fake, domains: DOMAINS, ...over });
  return { fake, access };
};

const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof CalendarError) return e.code;
    throw e;
  }
  throw new Error("expected the call to fail");
};

describe("the domain rule (AC-1.9)", () => {
  test.each([
    ["anna@welld.ch", true],
    ["  Anna.Rossi+x@WELLD.IT ", true],
    ["o'brien@welld.ch", true],
    ["anna@gmail.com", false],
    ["anna@welld.ch.evil.com", false],
    ["anna@evilwelld.ch", false],
    ["anna@sub.welld.ch", false],
    ["anna@evil.com@welld.ch", false],
    ["anna@welld.ch@evil.com", false],
    ["<anna@welld.ch>", false],
    ['"a@b"@welld.ch', false],
    ["anna welld.ch", false],
    ["anna@", false],
    ["@welld.ch", false],
    ["", false],
    ["anna@welld.ch\n", true],
    ["anna@welld.ch\nbcc:x@evil.com", false],
    ["anna@welld.ch.", false],
    ["anna@.welld.ch", false],
  ])("%j -> %p", (email, expected) => {
    expect(isInCalendarDomain(email, DOMAINS)).toBe(expected);
  });

  test("no configured domain admits nobody", () => {
    expect(isInCalendarDomain(ANNA, [])).toBe(false);
  });

  test("an email outside the domains is not_available on every method, with zero fake calls", async () => {
    const { fake, access } = setup();
    for (const subject of ["mallory@evil.com", "anna@welld.ch.evil.com", "", "not-an-email"]) {
      const s = access.forCaller({ userId: "u1", email: subject });
      expect(s.inDomain).toBe(false);
      const attempts: Record<CalendarMethod, () => Promise<unknown>> = {
        insertEvent: () => s.insertEvent(insertInput("opaaaaaaaa01")),
        getEvent: () => s.getEvent("opaaaaaaaa01"),
        patchEvent: () => s.patchEvent("opaaaaaaaa01", { sendUpdates: "all" }),
        deleteEvent: () => s.deleteEvent("opaaaaaaaa01", "all"),
        listEvents: () => s.listEvents({}),
        listWindow: () => s.listWindow(WINDOW),
        watchEvents: () => s.watchEvents({ id: "w1", address: "https://x.example/hook", token: "t", ttlSeconds: 60 }),
        stopChannel: () => s.stopChannel({ id: "w1", resourceId: "r1" }),
        freeBusy: () => s.freeBusy({ ...WINDOW, calendars: [BRUNO] }),
      };
      for (const [method, attempt] of Object.entries(attempts)) expect([subject, method, await code(attempt())]).toEqual([subject, method, "not_available"]);
    }
    expect(fake.calls).toHaveLength(0);
  });

  test("a stored organiser email outside the domains is refused too (the job path is not exempt)", async () => {
    const { fake, access } = setup();
    expect(await code(access.forOrganiser("old@former-partner.com").listEvents({}))).toBe("not_available");
    expect(fake.calls).toHaveLength(0);
  });
});

describe("whom Google is asked as", () => {
  test("every method is exposed and acts as the caller's lower-cased email, on the primary calendar", async () => {
    const { fake, access } = setup();
    const s = access.forCaller({ userId: "u1", email: "  Anna@WellD.CH " });
    expect(s.email).toBe(ANNA);
    expect(s.callerId).toBe("u1");

    await s.insertEvent(insertInput("opaaaaaaaa01"));
    await s.getEvent("opaaaaaaaa01");
    await s.patchEvent("opaaaaaaaa01", { summary: "New", sendUpdates: "all" });
    await s.listEvents({});
    await s.listWindow(WINDOW);
    const watch = await s.watchEvents({ id: "chan0001", address: "https://x.example/hook", token: "tok", ttlSeconds: 3600 });
    await s.stopChannel({ id: watch.id, resourceId: watch.resourceId });
    await s.freeBusy({ ...WINDOW, calendars: [BRUNO] });
    await s.deleteEvent("opaaaaaaaa01", "all");

    const methods = new Set(fake.calls.map((c) => c.method));
    expect(methods).toEqual(
      new Set<CalendarMethod>(["insertEvent", "getEvent", "patchEvent", "listEvents", "listWindow", "watchEvents", "stopChannel", "freeBusy", "deleteEvent"]),
    );
    expect(fake.calls).toHaveLength(9);
    for (const call of fake.calls) {
      expect(call.subject).toBe(ANNA);
      expect(call.calendarId).toBe("primary");
    }
    expect(fake.callsOf("deleteEvent")[0]?.sendUpdates).toBe("all");
    expect(fake.callsOf("patchEvent")[0]?.eventId).toBe("opaaaaaaaa01");
  });

  test("the session exposes exactly the client's methods plus identity facts, and cannot be altered or pointed elsewhere", () => {
    const { access } = setup();
    const s = access.forCaller({ userId: "u1", email: ANNA });
    expect(Object.keys(s).sort()).toEqual(
      ["callerId", "deleteEvent", "email", "freeBusy", "getEvent", "inDomain", "insertEvent", "listEvents", "listWindow", "patchEvent", "stopChannel", "watchEvents"].sort(),
    );
    expect(Object.isFrozen(s)).toBe(true);
    expect(() => {
      (s as { email: string }).email = "mallory@welld.ch";
    }).toThrow();
    expect(s.email).toBe(ANNA);
  });

  test("forRequest reads the email the JWT middleware verified, from the request context", async () => {
    const { fake, access } = setup();
    const app = new Hono<{ Variables: { userId: string; email: string } }>();
    app.use("*", async (c, next) => {
      c.set("userId", "user-7");
      c.set("email", "Verified.User@welld.ch");
      await next();
    });
    app.post("/x", async (c) => {
      // A body that names someone else changes nothing: there is no way to hand the session an address.
      const body = (await c.req.json()) as { email?: string; subject?: string };
      const s = access.forRequest(c);
      await s.listEvents({});
      return c.json({ as: s.email, body: body.email });
    });
    const res = await app.request("/x", { method: "POST", body: JSON.stringify({ email: "boss@welld.ch", subject: "boss@welld.ch" }), headers: { "content-type": "application/json" } });
    expect(await res.json()).toEqual({ as: "verified.user@welld.ch", body: "boss@welld.ch" });
    expect(fake.calls.map((c) => c.subject)).toEqual(["verified.user@welld.ch"]);
  });

  test("forRequest on a context without a verified email reaches no one", async () => {
    const { fake, access } = setup();
    const app = new Hono();
    app.get("/x", async (c) => c.json({ code: await code(access.forRequest(c).listEvents({})) }));
    const res = await app.request("/x");
    expect(await res.json()).toEqual({ code: "not_available" });
    expect(fake.calls).toHaveLength(0);
  });

  test("forOrganiser acts as the stored organiser, with no rate window", async () => {
    const { fake, access } = setup();
    const s = access.forOrganiser("Org@welld.ch");
    expect(s.email).toBe("org@welld.ch");
    expect(s.callerId).toBeUndefined();
    for (let i = 0; i < 40; i++) await s.listWindow(WINDOW);
    expect(fake.callsOf("listWindow")).toHaveLength(40);
    expect(fake.calls.every((c) => c.subject === "org@welld.ch")).toBe(true);
  });

  test("availability is asked as the caller; only in-domain colleagues are items and the rest come back unknown (AC-8.5)", async () => {
    const { fake, access } = setup();
    const s = access.forCaller({ userId: "u1", email: ANNA });
    const out = await s.freeBusy({ ...WINDOW, calendars: ["Bruno@welld.it", BRUNO, "outsider@gmail.com", "primary", "anna@welld.ch.evil.com"] });

    expect(fake.callsOf("freeBusy")).toHaveLength(1);
    expect(fake.callsOf("freeBusy")[0]).toMatchObject({ subject: ANNA, calendars: [BRUNO] });
    expect(Object.keys(out.calendars).sort()).toEqual(["anna@welld.ch.evil.com", BRUNO, "outsider@gmail.com", "primary"].sort());
    expect(out.calendars[BRUNO]).toEqual({ busy: [] });
    for (const unknown of ["outsider@gmail.com", "primary", "anna@welld.ch.evil.com"]) {
      expect(out.calendars[unknown]?.busy).toEqual([]);
      expect(out.calendars[unknown]?.errors?.length).toBe(1);
    }
  });

  test("availability with no askable colleague makes no Google call", async () => {
    const { fake, access } = setup();
    const out = await access.forCaller({ userId: "u1", email: ANNA }).freeBusy({ ...WINDOW, calendars: ["outsider@gmail.com"] });
    expect(fake.calls).toHaveLength(0);
    expect(out.calendars["outsider@gmail.com"]?.errors).toBeDefined();
  });

  test("a client answering for a calendar that was not asked cannot add a row", async () => {
    const real = createFakeGoogleCalendar();
    const client: CalendarClient = {
      ...real,
      insertEvent: real.insertEvent,
      freeBusy: async () => ({ calendars: { [BRUNO]: { busy: [] }, "ceo@welld.ch": { busy: [{ start: "2026-12-01T09:00:00Z", end: "2026-12-01T10:00:00Z" }] } } }),
    };
    const access = createCalendarAccess({ client, domains: DOMAINS });
    const out = await access.forCaller({ userId: "u1", email: ANNA }).freeBusy({ ...WINDOW, calendars: [BRUNO] });
    expect(Object.keys(out.calendars)).toEqual([BRUNO]);
  });
});

describe("the per-caller windows", () => {
  test("availability: the 21st call in a minute throws retryAfter and makes no Google call", async () => {
    let t = 1_000_000;
    const limits = createCalendarRateLimits(() => t);
    const { fake, access } = setup({ limits });
    const s = access.forCaller({ userId: "u1", email: ANNA });
    for (let i = 0; i < 20; i++) await s.freeBusy({ ...WINDOW, calendars: [BRUNO] });
    expect(fake.callsOf("freeBusy")).toHaveLength(20);

    const err = await s.freeBusy({ ...WINDOW, calendars: [BRUNO] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CalendarRateLimitedError);
    expect((err as CalendarRateLimitedError).kind).toBe("availability");
    expect((err as CalendarRateLimitedError).retryAfter).toBe(60);
    expect((err as CalendarRateLimitedError).status).toBe(429);
    expect(fake.callsOf("freeBusy")).toHaveLength(20);

    // another caller has their own budget; the window reopens
    await access.forCaller({ userId: "u2", email: BRUNO }).freeBusy({ ...WINDOW, calendars: [ANNA] });
    t += 60_001;
    await s.freeBusy({ ...WINDOW, calendars: [BRUNO] });
  });

  test("events: the 31st page read in a minute throws retryAfter, and availability is a separate budget", async () => {
    const { fake, access } = setup({ limits: createCalendarRateLimits(() => 5_000_000) });
    const s = access.forCaller({ userId: "u1", email: ANNA });
    for (let i = 0; i < 30; i++) await s.listWindow(WINDOW);
    const err = await s.listWindow(WINDOW).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CalendarRateLimitedError);
    expect((err as CalendarRateLimitedError).kind).toBe("events");
    expect(fake.callsOf("listWindow")).toHaveLength(30);
    await s.freeBusy({ ...WINDOW, calendars: [BRUNO] });
  });

  test("the window is spent only for a caller who got past the domain rule", async () => {
    const { access } = setup({ limits: createCalendarRateLimits(() => 1) });
    const out = access.forCaller({ userId: "u1", email: "x@evil.com" });
    for (let i = 0; i < 40; i++) expect(await code(out.listWindow(WINDOW))).toBe("not_available");
  });
});

/** A client whose calls hold until released, to watch the semaphore from outside. */
function gatedClient() {
  const waiters: (() => void)[] = [];
  let inFlight = 0;
  let peak = 0;
  const bySubject = new Map<string, number>();
  const client = {
    async listEvents(subject: string) {
      inFlight++;
      peak = Math.max(peak, inFlight);
      bySubject.set(subject, (bySubject.get(subject) ?? 0) + 1);
      await new Promise<void>((resolve) => waiters.push(resolve));
      inFlight--;
      return { items: [] };
    },
  } as unknown as CalendarClient;
  return {
    client,
    releaseOne: () => waiters.shift()?.(),
    releaseAll: () => {
      while (waiters.length) waiters.shift()?.();
    },
    get started() {
      return [...bySubject.values()].reduce((a, b) => a + b, 0);
    },
    get peak() {
      return peak;
    },
    started_for: (subject: string) => bySubject.get(subject) ?? 0,
  };
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

describe("the per-subject semaphore", () => {
  test("five calls run, the sixth waits until one finishes", async () => {
    expect(MAX_IN_FLIGHT_PER_SUBJECT).toBe(5);
    const g = gatedClient();
    const access = createCalendarAccess({ client: g.client, domains: DOMAINS });
    const s = access.forOrganiser(ANNA);

    const calls = Array.from({ length: 6 }, () => s.listEvents({}));
    await tick();
    expect(g.started).toBe(5);
    expect(g.peak).toBe(5);

    g.releaseOne();
    await tick();
    expect(g.started).toBe(6);
    expect(g.peak).toBe(5);

    g.releaseAll();
    await tick();
    g.releaseAll();
    await Promise.all(calls);
    expect(g.peak).toBe(5);
  });

  test("another subject is not held up by a busy one", async () => {
    const g = gatedClient();
    const access = createCalendarAccess({ client: g.client, domains: DOMAINS });
    const busy = Array.from({ length: 7 }, () => access.forOrganiser(ANNA).listEvents({}));
    const other = access.forOrganiser(BRUNO).listEvents({});
    await tick();
    expect(g.started_for(ANNA)).toBe(5);
    expect(g.started_for(BRUNO)).toBe(1);
    g.releaseAll();
    await tick();
    g.releaseAll();
    await Promise.all([...busy, other]);
  });

  test("a failed call frees its slot", async () => {
    const fake = createFakeGoogleCalendar();
    const access = createCalendarAccess({ client: fake, domains: DOMAINS, maxInFlight: 1 });
    const s = access.forOrganiser(ANNA);
    fake.inject("listEvents", "unavailable");
    expect(await code(s.listEvents({}))).toBe("unavailable");
    await s.listEvents({});
    expect(fake.callsOf("listEvents")).toHaveLength(2);
  });

  test("an idle subject leaves no entry behind", async () => {
    const { access } = setup();
    for (let i = 0; i < 20; i++) await access.forOrganiser(`user${i}@welld.ch`).listEvents({});
    expect(access.trackedSubjects()).toBe(0);
  });

  test("a queue past its bound fails unavailable at once instead of growing", async () => {
    expect(MAX_QUEUED_PER_SUBJECT).toBe(50);
    const g = gatedClient();
    const access = createCalendarAccess({ client: g.client, domains: DOMAINS, maxInFlight: 1, maxQueued: 2 });
    const s = access.forOrganiser(ANNA);
    const held = [s.listEvents({}), s.listEvents({}), s.listEvents({})];
    await tick();
    expect(await code(s.listEvents({}))).toBe("unavailable");
    expect(g.started).toBe(1);
    g.releaseAll();
    await tick();
    g.releaseAll();
    await tick();
    g.releaseAll();
    await Promise.all(held);
    expect(access.trackedSubjects()).toBe(0);
  });
});

describe("closed errors", () => {
  test("a closed CalendarError passes through unchanged", async () => {
    const { fake, access } = setup();
    fake.inject("getEvent", "refused");
    const e = await access.forOrganiser(ANNA).getEvent("nope").catch((x: unknown) => x);
    expect(e).toBeInstanceOf(CalendarError);
    expect((e as CalendarError).code).toBe("refused");
  });

  test("anything else a client throws becomes unavailable, carries no text, and logs only the class", async () => {
    const lines: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
    try {
      const client = {
        async getEvent() {
          throw new Error("Google said: anna@welld.ch has no access to event 'Salary review'");
        },
      } as unknown as CalendarClient;
      const access = createCalendarAccess({ client, domains: DOMAINS });
      const e = (await access.forOrganiser(ANNA).getEvent("x").catch((x: unknown) => x)) as CalendarError;
      expect(e).toBeInstanceOf(CalendarError);
      expect(e.code).toBe("unavailable");
      expect(e.message).not.toContain("Salary");
      expect(e.cause).toBeUndefined();
    } finally {
      console.error = original;
    }
    expect(lines.join("\n")).toContain("class=Error");
    expect(lines.join("\n")).not.toContain("Salary");
    expect(lines.join("\n")).not.toContain("anna@");
  });
});

describe("the provider", () => {
  const generated = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const encodedAccount = Buffer.from(
    JSON.stringify({
      type: "service_account",
      project_id: "test-project",
      private_key_id: "kid1",
      private_key: generated.privateKey,
      client_email: "calendar-sa@test-project.iam.gserviceaccount.com",
      client_id: "1",
      token_uri: "https://oauth2.googleapis.com/token",
    }),
  ).toString("base64");

  test("fake gives the in-memory client; production refuses it", () => {
    const client = buildCalendarClient({ provider: "fake", scopes: [], nodeEnv: "test" });
    expect(typeof (client as { simulateEdit?: unknown }).simulateEdit).toBe("function");
    expect(() => buildCalendarClient({ provider: "fake", scopes: [], nodeEnv: "production" })).toThrow(/refused in production/);
  });

  test("real with a valid secret gives the Google adapter (nothing is called to build it)", () => {
    const client = buildCalendarClient({ provider: "real", serviceAccount: encodedAccount, scopes: ["https://www.googleapis.com/auth/calendar.events.owned", "https://www.googleapis.com/auth/calendar.events.freebusy"], nodeEnv: "production" });
    expect(typeof (client as { cachedClients?: unknown }).cachedClients).toBe("function");
  });

  test.each([
    ["no secret", undefined],
    ["a secret that is not base64", "***not base64***"],
    ["a secret that is not a service account", Buffer.from(JSON.stringify({ type: "authorized_user" })).toString("base64")],
  ])("real with %s reaches no one: not_available, no network", async (_label, secret) => {
    const warned: string[] = [];
    const [w, e] = [console.warn, console.error];
    console.warn = (...a: unknown[]) => void warned.push(a.map(String).join(" "));
    console.error = (...a: unknown[]) => void warned.push(a.map(String).join(" "));
    try {
      const client = buildCalendarClient({ provider: "real", serviceAccount: secret, scopes: [], nodeEnv: "production" });
      const access = createCalendarAccess({ client, domains: DOMAINS });
      expect(await code(access.forCaller({ userId: "u1", email: ANNA }).insertEvent(insertInput("opaaaaaaaa01")))).toBe("not_available");
      expect(await code(access.forOrganiser(ANNA).listWindow(WINDOW))).toBe("not_available");
    } finally {
      [console.warn, console.error] = [w, e];
    }
    expect(warned.join("\n")).toContain("MEETINGS_CALENDAR_SA_KEY");
    if (secret) expect(warned.join("\n")).not.toContain(secret);
  });

  test("the process's access is built once from the environment (fake in tests) and can be replaced", async () => {
    setCalendarAccessForTests(null);
    const first = getCalendarAccess();
    expect(getCalendarAccess()).toBe(first);
    // MEETINGS_CALENDAR_DOMAINS comes from the test environment
    await first.forOrganiser(ANNA).listEvents({});
    expect(await code(first.forOrganiser("x@evil.com").listEvents({}))).toBe("not_available");
    const replacement = createCalendarAccess({ client: createFakeGoogleCalendar(), domains: DOMAINS });
    setCalendarAccessForTests(replacement);
    expect(getCalendarAccess()).toBe(replacement);
    setCalendarAccessForTests(null);
  });
});
