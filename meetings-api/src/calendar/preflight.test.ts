import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createKit, type Kit } from "../test-support/routeKit";

// AC-1.9, AC-3.2 (specs/20261126-meeting-scheduling T21): `GET /calendar/v1/preflight` says whether the caller's own Google calendar can
// be used (`available` | `unavailable`) and carries the recording notice in both languages, from T6's constants. A failed check is a 503
// `calendar_unavailable`, never a guess. A real answer is cached 5 minutes per caller (a repeat makes no Google call); a 503 is never cached.

const kit: Kit = await createKit();
// after createKit: the guards must be imported under the auth mocks (test-support/testAuth.ts)
const { setCalendarSwitchForTests } = await import("./featureSwitch");
const { createCalendarAccess, setCalendarAccessForTests } = await import("./access");
const { createFakeGoogleCalendar } = await import("./fakeGoogleCalendar");
const { CalendarError } = await import("./calendarClient");
const { RECORDING_NOTICE_EN, RECORDING_NOTICE_IT } = await import("./recordingNotice");
const { PREFLIGHT_TTL_MS, preflightCacheSize, resetPreflightForTests } = await import("./routes/preflight.routes");
const { app } = await import("../index");

let fake = createFakeGoogleCalendar();
let now = 1_000_000;
let logs: ReturnType<typeof spyOn>[];

beforeAll(() => setCalendarSwitchForTests(true));
afterAll(() => {
  setCalendarSwitchForTests(null);
  setCalendarAccessForTests(null);
  resetPreflightForTests(null);
});
beforeEach(async () => {
  setCalendarSwitchForTests(true);
  await kit.reset();
  fake = createFakeGoogleCalendar();
  setCalendarAccessForTests(createCalendarAccess({ client: fake, domains: ["x.test"] }));
  now = 1_000_000;
  resetPreflightForTests(() => now);
  for (const u of ["ann", "bob", "carl"]) kit.grant(u, "access");
  logs = [spyOn(console, "warn").mockImplementation(() => {}), spyOn(console, "error").mockImplementation(() => {}), spyOn(console, "log").mockImplementation(() => {})];
});
afterEach(() => logs.forEach((s) => s.mockRestore()));

const preflight = (who: string | null) => kit.call(who, "GET", "/calendar/v1/preflight");
const body = async (res: Response) => (await res.json()) as { calendar: string; recordingNotice: { en: string; it: string }; code?: string };

describe("the answer (AC-1.9, AC-3.2)", () => {
  it("an in-domain caller whose calendar answers is `available`, with the notice of T6 in both languages", async () => {
    const res = await preflight("ann");
    expect(res.status).toBe(200);
    expect(await body(res)).toEqual({
      calendar: "available",
      recordingNotice: { en: RECORDING_NOTICE_EN, it: RECORDING_NOTICE_IT },
    });
    // The notice is the owner's wording, byte for byte (T6's constants), not a copy of it.
    expect(RECORDING_NOTICE_EN).toBe("This meeting may be recorded and transcribed by WellD for note-taking.");
    expect(RECORDING_NOTICE_IT).toBe("Questo incontro potrà essere registrato e trascritto da WellD per la presa di note.");
  });

  it("the check is one content-free read of the caller's OWN primary calendar, as the verified JWT email", async () => {
    await preflight("ann");
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]).toMatchObject({ method: "listEvents", subject: "ann@x.test", calendarId: "primary" });
    expect(fake.calls[0]!.syncToken).toBeUndefined();
  });

  it("an address outside the domains is `unavailable` and Google is not called at all", async () => {
    const token = await kit.harness.signToken({ sub: "ann", email: "ann@elsewhere.example" });
    const res = await app.request("/calendar/v1/preflight", { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);
    const answer = await body(res);
    expect(answer.calendar).toBe("unavailable");
    expect(answer.recordingNotice.en).toBe(RECORDING_NOTICE_EN);
    expect(fake.calls).toHaveLength(0);
  });

  it("a look-alike or sub-domain is outside too", async () => {
    for (const email of ["ann@sub.x.test", "ann@x.test.evil.example", "ann@notx.test"]) {
      resetPreflightForTests(() => now);
      const token = await kit.harness.signToken({ sub: "ann", email });
      const res = await app.request("/calendar/v1/preflight", { headers: { Authorization: `Bearer ${token}` } });
      expect((await body(res)).calendar, email).toBe("unavailable");
    }
    expect(fake.calls).toHaveLength(0);
  });

  it("a token Google refuses (`not_available`: unauthorized_client, invalid_grant, a suspended user) is `unavailable`, a normal 200", async () => {
    fake.inject("listEvents", "not_available");
    const res = await preflight("ann");
    expect(res.status).toBe(200);
    expect((await body(res)).calendar).toBe("unavailable");
    expect(fake.calls).toHaveLength(1);
  });
});

describe("the check itself failed: 503 `calendar_unavailable`", () => {
  it.each(["unavailable", "refused", "committed-then-timeout"] as const)("a Google or token-endpoint failure `%s`", async (failure) => {
    fake.inject("listEvents", failure);
    const res = await preflight("ann");
    expect(res.status).toBe(503);
    expect(await body(res)).toMatchObject({ status: 503, code: "calendar_unavailable" });
  });

  it("a client bug that carries an address or Google's text never reaches the answer", async () => {
    const leaky = createFakeGoogleCalendar();
    leaky.listEvents = async () => {
      throw new Error("boom for ann@x.test: invalid_grant secret-token-123");
    };
    setCalendarAccessForTests(createCalendarAccess({ client: leaky, domains: ["x.test"] }));
    const res = await preflight("ann");
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(text).toContain("calendar_unavailable");
    expect(text).not.toContain("ann@x.test");
    expect(text).not.toContain("secret-token-123");
  });

  it("a failure is never remembered: the next call asks again and may be `available`", async () => {
    fake.inject("listEvents", "unavailable");
    expect((await preflight("ann")).status).toBe(503);
    expect(preflightCacheSize()).toBe(0);
    const again = await preflight("ann");
    expect(again.status).toBe(200);
    expect((await body(again)).calendar).toBe("available");
    expect(fake.calls).toHaveLength(2);
  });

  it("a Google failure is not a CalendarError by accident: the closed codes `changed` also fail the check", async () => {
    const odd = createFakeGoogleCalendar();
    odd.listEvents = async () => {
      throw new CalendarError("changed", 412);
    };
    setCalendarAccessForTests(createCalendarAccess({ client: odd, domains: ["x.test"] }));
    expect((await preflight("ann")).status).toBe(503);
  });
});

describe("cached 5 minutes per caller", () => {
  it("a second call inside the window makes no Google call, for `available` and for `unavailable`", async () => {
    await preflight("ann");
    await preflight("ann");
    await preflight("ann");
    expect(fake.calls).toHaveLength(1);

    fake.inject("listEvents", "not_available");
    expect((await body(await preflight("bob"))).calendar).toBe("unavailable");
    expect((await body(await preflight("bob"))).calendar).toBe("unavailable");
    expect(fake.calls).toHaveLength(2);
  });

  it("the cached answer still carries the notice", async () => {
    await preflight("ann");
    const second = await body(await preflight("ann"));
    expect(second.recordingNotice).toEqual({ en: RECORDING_NOTICE_EN, it: RECORDING_NOTICE_IT });
  });

  it("each caller has their own entry: one caller's answer is never another's", async () => {
    fake.inject("listEvents", "not_available", "ann@x.test");
    expect((await body(await preflight("ann"))).calendar).toBe("unavailable");
    expect((await body(await preflight("bob"))).calendar).toBe("available");
    expect((await body(await preflight("ann"))).calendar).toBe("unavailable");
    expect((await body(await preflight("bob"))).calendar).toBe("available");
    expect(fake.calls).toHaveLength(2);
    expect(preflightCacheSize()).toBe(2);
  });

  it("after 5 minutes the caller is asked again", async () => {
    await preflight("ann");
    now += PREFLIGHT_TTL_MS - 1;
    await preflight("ann");
    expect(fake.calls).toHaveLength(1);
    now += 1;
    await preflight("ann");
    expect(fake.calls).toHaveLength(2);
    expect(PREFLIGHT_TTL_MS).toBe(300_000);
  });

  it("a delegation granted since is seen once the window has passed", async () => {
    fake.inject("listEvents", "not_available");
    expect((await body(await preflight("ann"))).calendar).toBe("unavailable");
    now += PREFLIGHT_TTL_MS;
    expect((await body(await preflight("ann"))).calendar).toBe("available");
  });

  /** A client whose `listEvents` is held open until `release`, so requests really overlap. */
  function held(outcome: "ok" | "fail") {
    const client = createFakeGoogleCalendar();
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    client.listEvents = async () => {
      calls += 1;
      await gate;
      if (outcome === "fail") throw new CalendarError("unavailable", 503);
      return { items: [] };
    };
    setCalendarAccessForTests(createCalendarAccess({ client, domains: ["x.test"] }));
    return { calls: () => calls, release };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

  it("callers asking at the same moment share one check", async () => {
    const gate = held("ok");
    const pending = [preflight("ann"), preflight("ann"), preflight("ann"), preflight("ann")];
    await settle(); // every request is past its guards and waiting on the one check
    expect(gate.calls()).toBe(1);
    gate.release();
    expect((await Promise.all(pending)).map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(gate.calls()).toBe(1);
  });

  it("concurrent callers sharing a failed check all get the 503, and the next one asks again", async () => {
    const gate = held("fail");
    const pending = [preflight("ann"), preflight("ann")];
    await settle();
    gate.release();
    expect((await Promise.all(pending)).map((r) => r.status)).toEqual([503, 503]);
    expect(gate.calls()).toBe(1);
    expect(preflightCacheSize()).toBe(0);
    // The held client keeps failing; a healthy one answers the next ask, so the failure was not remembered.
    setCalendarAccessForTests(createCalendarAccess({ client: fake, domains: ["x.test"] }));
    expect((await preflight("ann")).status).toBe(200);
  });

  it("two different callers at the same moment are two checks", async () => {
    const gate = held("ok");
    const pending = [preflight("ann"), preflight("bob")];
    await settle();
    expect(gate.calls()).toBe(2);
    gate.release();
    expect((await Promise.all(pending)).map((r) => r.status)).toEqual([200, 200]);
  });

  it("the preflight does not use the availability or calendar-page rate budget", async () => {
    // 25 distinct windows would exhaust the 20/min availability budget if the check were a free/busy call.
    for (let i = 0; i < 25; i++) {
      now += PREFLIGHT_TTL_MS;
      expect((await preflight("ann")).status).toBe(200);
    }
  });
});

describe("the guards", () => {
  it("401 without a token, 403 `meetings_access_required` without the capability", async () => {
    expect((await preflight(null)).status).toBe(401);
    kit.grant("nora");
    const denied = await preflight("nora");
    expect(denied.status).toBe(403);
    expect(await body(denied)).toMatchObject({ code: "meetings_access_required" });
    expect(fake.calls).toHaveLength(0);
  });

  it("with the switch off it is the 404 of a path that does not exist, and Google is not reached", async () => {
    setCalendarSwitchForTests(false);
    expect((await preflight("ann")).status).toBe(404);
    expect(fake.calls).toHaveLength(0);
  });

  it("the answer is not stored by a browser or a proxy", async () => {
    expect((await preflight("ann")).headers.get("cache-control")).toBe("private, no-store");
  });
});
