/**
 * The calendar feature switch (specs/20261126-meeting-scheduling T8; AC-1.8, AC-5.8, AC-8.1, plan § Architecture):
 * with `MEETINGS_CALENDAR=off` (the default) every calendar route is a 404 that looks like any unknown path, before
 * authentication, and no job of the seven new kinds is enqueued. The `on` side of the guards is pinned in src/matrix.test.ts.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { createKit } from "../test-support/routeKit";

const kit = await createKit();
const { env } = await import("../lib/env");
const { enqueueJob } = await import("../jobs/runner");
const { CALENDAR_JOB_KINDS, CalendarSwitchedOffError, assertJobKindEnabled, calendarEnabled, setCalendarSwitchForTests } = await import("./featureSwitch");

const NEW_KINDS = [
  "schedule_recovery", "calendar_sync", "calendar_reconcile", "calendar_channels", "calendar_deactivation", "meeting_reminder", "deliver_task_notice",
] as const;
const OLD_KINDS = ["prepare_audio", "transcribe", "summarize", "deliver_host_notice"] as const;

/** Every calendar route of the plan, as a concrete request. */
const ROUTES: readonly (readonly [method: string, path: string, body?: unknown])[] = [
  ["GET", "/calendar/v1/preflight"],
  ["POST", "/meetings/schedule", { title: "x" }],
  ["POST", "/meetings/m1/schedule", { title: "x" }],
  ["PATCH", "/meetings/m1/schedule", { title: "x" }],
  ["POST", "/meetings/m1/cancel"],
  ["GET", "/meetings/m1/schedule-state"],
  ["POST", "/meetings/lookup", { ids: ["m1"] }],
  ["GET", "/hosts/crm/deal/d1/invitee-candidates"],
  ["GET", "/calendar/v1/events?from=2099-01-01T00:00:00Z&to=2099-01-02T00:00:00Z"],
  ["POST", "/calendar/v1/availability", { from: "2099-01-01T00:00:00Z", to: "2099-01-01T12:00:00Z", userIds: ["u1"] }],
  ["POST", "/google/calendar/v1/notifications"],
];

beforeAll(() => setCalendarSwitchForTests(null));
afterAll(() => setCalendarSwitchForTests(null));
beforeEach(async () => {
  setCalendarSwitchForTests(null);
  await kit.reset();
});

describe("the default", () => {
  it("the test environment starts with the switch off, and so does an environment that sets nothing", () => {
    expect(env.MEETINGS_CALENDAR).toBe("off");
    expect(calendarEnabled()).toBe(false);
  });

  it("the override flips it and null restores the environment", () => {
    setCalendarSwitchForTests(true);
    expect(calendarEnabled()).toBe(true);
    setCalendarSwitchForTests(null);
    expect(calendarEnabled()).toBe(false);
  });
});

describe("switch off: every calendar route is a 404", () => {
  it.each(ROUTES.map(([method, path, body]) => [`${method} ${path.split("?")[0]}`, method, path, body] as const))("%s", async (_name, method, path, body) => {
    // As a signed-in user holding the grant, as one without it, and with no token at all: the answer is the same, and it comes before authentication.
    kit.grant("u-access", "access");
    for (const caller of ["u-access", "u-nothing", null]) {
      const res = await kit.call(caller, method, path, body);
      expect(res.status, `${caller}`).toBe(404);
    }
  });

  it("the answer is the one of a path that does not exist, to the byte (instance and detail follow the request)", async () => {
    kit.grant("u-access", "access");
    const switchedOff = await kit.call("u-access", "GET", "/calendar/v1/preflight");
    const unknown = await kit.call("u-access", "GET", "/calendar/v1/no-such-thing");
    expect(switchedOff.status).toBe(unknown.status);
    expect(switchedOff.headers.get("content-type")).toBe(unknown.headers.get("content-type"));
    const swap = (text: string, path: string) => text.replaceAll(path, "PATH");
    expect(swap(await switchedOff.text(), "/calendar/v1/preflight")).toBe(swap(await unknown.text(), "/calendar/v1/no-such-thing"));
  });

  it("an oversize webhook body is a 404 too, not a 413: the switch comes first", async () => {
    const res = await kit.app.request("/google/calendar/v1/notifications", { method: "POST", body: "x".repeat(4096) });
    expect(res.status).toBe(404);
  });

  it("the routes that existed before are untouched", async () => {
    kit.grant("u-access", "access");
    expect((await kit.call("u-access", "GET", "/meetings")).status).toBe(200);
    expect((await kit.call(null, "GET", "/health")).status).toBe(200);
  });
});

describe("switch off: no job of the new kinds", () => {
  // DRIFT (reported by T8): `enqueueJob` lives in src/jobs/runner.ts, which is not in T8's touch list. The one-line hook is
  // `assertJobKindEnabled(input.kind);` as the first statement of `enqueueJob` (import from ../calendar/featureSwitch). Until it
  // lands these are `.failing`: when the hook is added they start "unexpectedly passing" and the owner of the hook flips them to `it.each`.
  it.failing.each(NEW_KINDS)("enqueueJob refuses %s and leaves no row", async (kind) => {
    await expect(kit.db.$transaction((tx) => enqueueJob(tx, { kind }))).rejects.toBeInstanceOf(CalendarSwitchedOffError);
    expect(await kit.db.meetingJob.count({ where: { kind } })).toBe(0);
  });

  it.each(OLD_KINDS)("enqueueJob still takes %s", async (kind) => {
    await kit.db.$transaction((tx) => enqueueJob(tx, { kind }));
    expect(await kit.db.meetingJob.count({ where: { kind } })).toBe(1);
    await kit.db.$executeRawUnsafe('TRUNCATE "meeting_job" CASCADE');
  });

  it.each(NEW_KINDS)("with the switch on enqueueJob takes %s", async (kind) => {
    setCalendarSwitchForTests(true);
    await kit.db.$transaction((tx) => enqueueJob(tx, { kind }));
    expect(await kit.db.meetingJob.count({ where: { kind } })).toBe(1);
    await kit.db.$executeRawUnsafe('TRUNCATE "meeting_job" CASCADE');
  });
});

describe("the job-kind guard", () => {
  it("names exactly the seven scheduling kinds", () => {
    expect([...CALENDAR_JOB_KINDS].sort()).toEqual([...NEW_KINDS].sort());
  });

  it.each(NEW_KINDS)("assertJobKindEnabled(%s) throws while off, passes while on", (kind) => {
    expect(() => assertJobKindEnabled(kind)).toThrow(CalendarSwitchedOffError);
    setCalendarSwitchForTests(true);
    expect(() => assertJobKindEnabled(kind)).not.toThrow();
  });

  it.each(OLD_KINDS)("assertJobKindEnabled(%s) always passes", (kind) => {
    expect(() => assertJobKindEnabled(kind)).not.toThrow();
  });

  it("every kind of the enum is classified: the four old ones or the seven new ones", async () => {
    const rows = await kit.db.$queryRaw<{ v: string }[]>`SELECT unnest(enum_range(NULL::"JobKind"))::text AS v`;
    expect(rows.map((r) => r.v).sort()).toEqual([...OLD_KINDS, ...NEW_KINDS].sort());
  });
});
