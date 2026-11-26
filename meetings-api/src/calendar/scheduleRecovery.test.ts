import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createCalendarKit } from "../test-support/calendarKit";

// specs/20261126-meeting-scheduling T17, AC-1.5, AC-1.6 (plan § Atomicity of create and change, step 5; ADR candidate C7): the
// `schedule_recovery` job takes back the event of a create whose meeting never came to be, and only that one. Real Postgres, the real
// runner and real handler, fake Google behind the real CalendarAccess, a fake clock. Nothing reaches Google or any other network.

const kit = await createCalendarKit();
// The calendar modules pull in the JWT middleware: they load after the kit installed the auth mocks.
const { createCalendarAccess, setCalendarAccessForTests } = await import("./access");
const { createRunner } = await import("../jobs/runner");
const { createScheduleRecovery, ORPHAN_NOT_REMOVED } = await import("../jobs/handlers/scheduleRecovery");
const { SCHEDULE_LEASE_MS, RECOVERY_DELAY_MS, googleEventIdFor } = await import("./scheduleRequests");

type Json = Record<string, any>;
const json = async (res: Response): Promise<Json> => (await res.json()) as Json;

const KEY = "6f1c9c52-5b1e-4f4e-9b7d-2f6b0f3c1a11";
const ORGANISER = "ann@x.test";
const SECRET_TITLE = "Quarterly review";

let logged: string[];
let spies: ReturnType<typeof spyOn>[];
beforeEach(async () => {
  await kit.reset();
  logged = [];
  const capture = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
  spies = [spyOn(console, "warn").mockImplementation(capture), spyOn(console, "error").mockImplementation(capture), spyOn(console, "log").mockImplementation(capture)];
});
afterEach(() => spies.forEach((s) => s.mockRestore()));

const BASE = kit.validBody();
const send = (key: string = KEY) => kit.schedule("ann", BASE, { key });
const events = () => kit.google.eventsOf(ORGANISER);
const live = () => events().filter((e) => e.status === "confirmed");
const jobs = () => kit.db.meetingJob.findMany({ where: { kind: "schedule_recovery" }, orderBy: { createdAt: "asc" } });
const callsOf = (method: Parameters<typeof kit.google.callsOf>[0]) => kit.google.callsOf(method);

/** A create whose insert landed and whose answer was lost, and whose follow-up read failed too: an event, no meeting, a pending request. */
async function orphan(key: string = KEY) {
  kit.google.inject("insertEvent", "committed-then-timeout");
  kit.google.inject("getEvent", "unavailable");
  const res = await send(key);
  expect(res.status).toBe(503);
  const request = await kit.db.scheduleRequest.findFirstOrThrow({ where: { idempotencyKey: key } });
  expect(request).toMatchObject({ state: "pending", leaseUntil: null });
  expect(await kit.db.meeting.count()).toBe(0);
  expect(live()).toHaveLength(1);
  return request;
}

/** Runs what is due at `at` through the real runner and the real handler, and waits for it. `backoffMs` keeps retries within the test. */
async function runAt(at: Date, options: { handler?: ReturnType<typeof createScheduleRecovery>; backoffMs?: number[] } = {}) {
  const handler = options.handler ?? createScheduleRecovery({ now: () => at });
  const runner = createRunner({
    db: kit.db,
    handlers: { schedule_recovery: handler },
    now: () => at,
    concurrency: 4,
    listenUrl: null,
    backoffMs: options.backoffMs ?? [0, 0, 0],
  });
  // Until nothing is running and nothing is due at `at` (a retry with no backoff is due again at once): one runner, so no claim is
  // ever raced by another.
  const due = () =>
    kit.db.meetingJob.count({ where: { kind: "schedule_recovery", OR: [{ state: "running" }, { state: "queued", runAfter: { lte: at } }] } });
  await runner.tick();
  for (let i = 0; i < 500; i++) {
    if (runner.running() === 0 && (await due()) === 0) break;
    await new Promise((r) => setTimeout(r, 10));
    if (runner.running() === 0) await runner.tick();
  }
  await runner.stop(1000);
}

const afterDelay = (extraMs = 0) => new Date(Date.now() + RECOVERY_DELAY_MS + 1_000 + extraMs);

describe("a committed-then-timeout insert with no retry (AC-1.5)", () => {
  it("leaves an event and a recovery job due 3 minutes on, naming the request", async () => {
    const request = await orphan();
    const [job] = await jobs();
    expect(await jobs()).toHaveLength(1);
    expect(job).toMatchObject({ state: "queued", attemptId: request.id, meetingId: null, maxAttempts: 3 });
    expect(job!.runAfter.getTime() - request.createdAt.getTime()).toBeGreaterThan(RECOVERY_DELAY_MS - 5_000);
    expect(job!.runAfter.getTime() - request.createdAt.getTime()).toBeLessThan(RECOVERY_DELAY_MS + 5_000);
  });

  it("is not run before it is due", async () => {
    await orphan();
    await runAt(new Date(Date.now() + RECOVERY_DELAY_MS - 30_000));
    expect(live()).toHaveLength(1);
    expect(callsOf("deleteEvent")).toHaveLength(0);
    expect((await jobs())[0]!.state).toBe("queued");
  });

  it("3 minutes later the job deletes the event with sendUpdates=all, as the organiser, and the request row", async () => {
    const request = await orphan();
    const before = kit.google.calls.length;
    await runAt(afterDelay());

    expect(live()).toHaveLength(0);
    expect(events()[0]!.status).toBe("cancelled");
    expect(await kit.db.scheduleRequest.count()).toBe(0);
    expect(await kit.db.meeting.count()).toBe(0);
    const after = kit.google.calls.slice(before);
    expect(after.map((c) => c.method)).toEqual(["getEvent", "deleteEvent"]);
    expect(after.every((c) => c.subject === ORGANISER && c.calendarId === "primary" && c.eventId === request.googleEventId)).toBe(true);
    expect(after[1]!.sendUpdates).toBe("all");
    expect((await jobs())[0]).toMatchObject({ state: "done", attempts: 1 });
    // The request's own repeat afterwards finds the id used up and is asked to start over: no second event, no meeting from the orphan.
    expect((await send()).status).toBe(422);
    expect(live()).toHaveLength(0);
  });

  it("works for an in-person meeting too (no conference in the way) and for a second request in the same run", async () => {
    await orphan();
    const other = "7f1c9c52-5b1e-4f4e-9b7d-2f6b0f3c1a22";
    kit.google.inject("insertEvent", "committed-then-timeout");
    kit.google.inject("getEvent", "unavailable");
    expect((await kit.schedule("ann", kit.validBody({ format: "in_person" }), { key: other })).status).toBe(503);
    expect(live()).toHaveLength(2);
    await runAt(afterDelay());
    expect(live()).toHaveLength(0);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
    expect(callsOf("deleteEvent").map((c) => c.eventId).sort()).toEqual([googleEventIdFor("ann", KEY), googleEventIdFor("ann", other)].sort());
  });

  it("acts as the organiser stored on the row (the person who made the request), not as anyone else", async () => {
    await orphan();
    await runAt(afterDelay());
    expect(kit.google.calls.filter((c) => c.method === "deleteEvent" || c.method === "getEvent").slice(-2).every((c) => c.subject === ORGANISER)).toBe(true);
  });
});

describe("a request whose meeting exists, or that is gone or done, costs no Google call", () => {
  it("a pending request whose meeting exists is deleted with no Google call, the event stays", async () => {
    expect((await send()).status).toBe(201);
    const request = await kit.db.scheduleRequest.findFirstOrThrow();
    // The anomaly: the meeting is there, the request still says pending (and its payload and job are back).
    await kit.db.scheduleRequest.update({ where: { id: request.id }, data: { state: "pending", leaseUntil: null, payload: { x: 1 } } });
    await kit.db.$transaction((tx) => import("../jobs/runner").then((m) => m.enqueueJob(tx, { kind: "schedule_recovery", attemptId: request.id, maxAttempts: 3, runAfter: new Date() })));
    const before = kit.google.calls.length;
    await runAt(afterDelay());
    expect(kit.google.calls).toHaveLength(before);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
    expect(await kit.db.meeting.count()).toBe(1);
    expect(live()).toHaveLength(1);
    expect((await jobs()).map((j) => j.state)).toEqual(["done"]);
  });

  it("a done request is left alone, with no Google call", async () => {
    expect((await send()).status).toBe(201);
    const request = await kit.db.scheduleRequest.findFirstOrThrow();
    await kit.db.$transaction((tx) => import("../jobs/runner").then((m) => m.enqueueJob(tx, { kind: "schedule_recovery", attemptId: request.id, maxAttempts: 3, runAfter: new Date() })));
    const before = kit.google.calls.length;
    await runAt(afterDelay());
    expect(kit.google.calls).toHaveLength(before);
    expect(await kit.db.scheduleRequest.findFirstOrThrow()).toMatchObject({ state: "done", id: request.id });
    expect(live()).toHaveLength(1);
  });

  it("a request that is gone ends the job quietly", async () => {
    const request = await orphan();
    await kit.db.scheduleRequest.delete({ where: { id: request.id } });
    const before = kit.google.calls.length;
    await runAt(afterDelay());
    expect(kit.google.calls).toHaveLength(before);
    expect(live()).toHaveLength(1);
    expect((await jobs())[0]).toMatchObject({ state: "done" });
  });

  it("a job without a request id fails at once, touching nothing", async () => {
    await kit.db.$transaction((tx) => import("../jobs/runner").then((m) => m.enqueueJob(tx, { kind: "schedule_recovery", maxAttempts: 3 })));
    await runAt(afterDelay());
    expect((await jobs())[0]).toMatchObject({ state: "failed", lastErrorCode: "bad_recovery_job" });
    expect(kit.google.calls).toHaveLength(0);
  });
});

describe("what the event may be (a wrong recovery deletes a real invitation)", () => {
  it("an event that never landed (404): nothing to delete, the request goes", async () => {
    // The insert failed for good in transit and the get said 404: the request stays pending for the recovery job.
    kit.google.inject("insertEvent", "unavailable");
    kit.google.inject("getEvent", "unavailable");
    expect((await send()).status).toBe(503);
    expect(live()).toHaveLength(0);
    expect(await kit.db.scheduleRequest.count()).toBe(1);
    await runAt(afterDelay());
    expect(callsOf("deleteEvent")).toHaveLength(0);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
    expect((await jobs())[0]).toMatchObject({ state: "done", attempts: 1 });
  });

  it("an event already deleted in Google (410): nothing to delete, the request goes", async () => {
    const request = await orphan();
    kit.google.simulateDelete(ORGANISER, request.googleEventId);
    await runAt(afterDelay());
    expect(callsOf("deleteEvent")).toHaveLength(0);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
  });

  it("an event of that id that is not this request's (another meeting id) is NEVER deleted", async () => {
    const request = await orphan();
    await kit.db.scheduleRequest.update({ where: { id: request.id }, data: { meetingId: "cthisisnotthemeetingid0000" } });
    await runAt(afterDelay());
    expect(callsOf("deleteEvent")).toHaveLength(0);
    expect(live()).toHaveLength(1);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
  });

  it("an event with no Operai marker at all (somebody's own, under the same id) is NEVER deleted", async () => {
    kit.google.inject("insertEvent", "unavailable");
    kit.google.inject("getEvent", "unavailable");
    expect((await send()).status).toBe(503);
    const request = await kit.db.scheduleRequest.findFirstOrThrow();
    const start = { dateTime: new Date(Date.now() + 86_400_000).toISOString() };
    const end = { dateTime: new Date(Date.now() + 90_000_000).toISOString() };
    kit.google.seedEvent(ORGANISER, { id: request.googleEventId, summary: "a person's own meeting", start, end });
    expect(live()).toHaveLength(1);
    await runAt(afterDelay());
    expect(callsOf("deleteEvent")).toHaveLength(0);
    expect(live()).toHaveLength(1);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
  });
});

describe("the lease (a resumed request may be about to commit)", () => {
  it("while another request holds a live lease the job deletes nothing, asks to be run again after it, and keeps the row", async () => {
    const request = await orphan();
    const lease = new Date(Date.now() + RECOVERY_DELAY_MS + SCHEDULE_LEASE_MS);
    await kit.db.scheduleRequest.update({ where: { id: request.id }, data: { leaseUntil: lease } });
    const before = kit.google.calls.length;
    const at = afterDelay();
    await runAt(at);

    expect(kit.google.calls).toHaveLength(before);
    expect(live()).toHaveLength(1);
    expect(await kit.db.scheduleRequest.findFirstOrThrow()).toMatchObject({ state: "pending", leaseUntil: lease });
    const all = await jobs();
    expect(all).toHaveLength(2);
    expect(all[0]).toMatchObject({ state: "done", attempts: 1 });
    expect(all[1]).toMatchObject({ state: "queued", attemptId: request.id, attempts: 0 });
    expect(all[1]!.runAfter.getTime()).toBe(lease.getTime() + 1_000);

    // Once the lease has lapsed the new job removes the event.
    await runAt(new Date(lease.getTime() + 5_000));
    expect(live()).toHaveLength(0);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
  });

  it("a waiting job of the resumed claim is enough: no second one is queued", async () => {
    const request = await orphan();
    const lease = new Date(Date.now() + RECOVERY_DELAY_MS + SCHEDULE_LEASE_MS);
    await kit.db.scheduleRequest.update({ where: { id: request.id }, data: { leaseUntil: lease } });
    await kit.db.$transaction((tx) => import("../jobs/runner").then((m) => m.enqueueJob(tx, { kind: "schedule_recovery", attemptId: request.id, maxAttempts: 3, runAfter: new Date(lease.getTime() + 120_000) })));
    await runAt(afterDelay());
    expect((await jobs()).map((j) => j.state).sort()).toEqual(["done", "queued"]);
  });

  it("a request that takes the claim between the read and the delete keeps its event: no delete call", async () => {
    const request = await orphan();
    // After `events.get` answers, another request resumes the claim (its lease replaces the job's).
    const stolen = new Date(Date.now() + 10 * 60_000);
    const wrapped = {
      ...kit.google,
      getEvent: async (subject: string, id: string) => {
        const event = await kit.google.getEvent(subject, id);
        await kit.db.scheduleRequest.update({ where: { id: request.id }, data: { leaseUntil: stolen } });
        return event;
      },
    };
    setCalendarAccessForTests(createCalendarAccess({ client: wrapped, domains: ["x.test"] }));
    await runAt(afterDelay());
    expect(callsOf("deleteEvent")).toHaveLength(0);
    expect(live()).toHaveLength(1);
    // The row is the new owner's, untouched.
    expect(await kit.db.scheduleRequest.findFirstOrThrow()).toMatchObject({ state: "pending", leaseUntil: stolen });
  });

  it("a request that finishes (done) while the job waits is not touched: the job is a no-op", async () => {
    const request = await orphan();
    // The resumed request commits: the meeting and the done row exist.
    const retry = await send();
    expect(retry.status).toBe(201);
    expect(await kit.db.scheduleRequest.findUniqueOrThrow({ where: { id: request.id } })).toMatchObject({ state: "done" });
    expect(await jobs()).toHaveLength(0); // the commit dropped the waiting job
    const before = kit.google.calls.length;
    await kit.db.$transaction((tx) => import("../jobs/runner").then((m) => m.enqueueJob(tx, { kind: "schedule_recovery", attemptId: request.id, maxAttempts: 3, runAfter: new Date() })));
    await runAt(afterDelay());
    expect(kit.google.calls).toHaveLength(before);
    expect(live()).toHaveLength(1);
    expect(await kit.db.meeting.count()).toBe(1);
  });

  it("the job takes the lease before it asks Google, so a request that arrives meanwhile is told it is in progress", async () => {
    const request = await orphan();
    let during: unknown = null;
    const wrapped = {
      ...kit.google,
      getEvent: async (subject: string, id: string) => {
        const row = await kit.db.scheduleRequest.findUniqueOrThrow({ where: { id: request.id } });
        const res = await send();
        during = { leaseUntil: row.leaseUntil, status: res.status, code: (await json(res)).code };
        return kit.google.getEvent(subject, id);
      },
    };
    setCalendarAccessForTests(createCalendarAccess({ client: wrapped, domains: ["x.test"] }));
    await runAt(afterDelay());
    expect(during).toMatchObject({ status: 409, code: "schedule_in_progress" });
    expect((during as { leaseUntil: Date }).leaseUntil).not.toBeNull();
    expect(live()).toHaveLength(0);
  });

  it("the job gives the lease back when Google fails, so the user's own retry may resume the request", async () => {
    await orphan();
    kit.google.inject("getEvent", "unavailable");
    await runAt(afterDelay(), { backoffMs: [3_600_000] });
    expect((await jobs())[0]).toMatchObject({ state: "queued", attempts: 1, lastErrorCode: "calendar_unavailable" });
    expect(await kit.db.scheduleRequest.findFirstOrThrow()).toMatchObject({ state: "pending", leaseUntil: null });
  });
});

describe("Google fails (AC-1.5)", () => {
  it("transient errors retry 3 times, then log the closed line once, with no email, title or id; the event and the request stay", async () => {
    const request = await orphan();
    logged.length = 0;
    for (let i = 0; i < 3; i++) kit.google.inject("getEvent", "unavailable");
    const at = afterDelay();
    await runAt(at);

    const [job] = await jobs();
    expect(job).toMatchObject({ state: "failed", attempts: 3, lastErrorCode: "calendar_unavailable" });
    expect(callsOf("getEvent").filter((c) => c.injected === "unavailable")).toHaveLength(4); // the create's own, then the 3 attempts
    expect(callsOf("deleteEvent")).toHaveLength(0);
    expect(live()).toHaveLength(1);
    expect(await kit.db.scheduleRequest.findFirstOrThrow()).toMatchObject({ id: request.id, state: "pending", leaseUntil: null });

    expect(logged.filter((l) => l === ORPHAN_NOT_REMOVED)).toHaveLength(1);
    expect(ORPHAN_NOT_REMOVED).toBe("[calendar] orphan event NOT removed");
    const text = logged.join("\n");
    for (const secret of [ORGANISER, "x.test", SECRET_TITLE, request.googleEventId, request.meetingId, request.id, request.creatorUserId, request.idempotencyKey]) {
      expect(text).not.toContain(secret);
    }
  });

  it("a failing delete retries the same way; the third failure logs the closed line", async () => {
    await orphan();
    logged.length = 0;
    for (let i = 0; i < 3; i++) kit.google.inject("deleteEvent", "unavailable");
    const at = afterDelay();
    await runAt(at);
    expect(callsOf("deleteEvent")).toHaveLength(3);
    expect((await jobs())[0]).toMatchObject({ state: "failed", attempts: 3 });
    expect(live()).toHaveLength(1);
    expect(await kit.db.scheduleRequest.findFirstOrThrow()).toMatchObject({ state: "pending", leaseUntil: null });
    expect(logged.filter((l) => l === ORPHAN_NOT_REMOVED)).toHaveLength(1);
  });

  it("a transient error that clears on the second try deletes the event and logs no closed line", async () => {
    await orphan();
    logged.length = 0;
    kit.google.inject("deleteEvent", "unavailable");
    const at = afterDelay();
    await runAt(at);
    expect(callsOf("deleteEvent")).toHaveLength(2);
    expect(live()).toHaveLength(0);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
    expect((await jobs())[0]).toMatchObject({ state: "done", attempts: 2 });
    expect(logged.filter((l) => l.includes("orphan"))).toHaveLength(0);
  });

  it("a delete that lands but times out is finished by the next attempt (the event is already gone)", async () => {
    await orphan();
    kit.google.inject("deleteEvent", "committed-then-timeout");
    const at = afterDelay();
    await runAt(at);
    expect(live()).toHaveLength(0);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
    expect((await jobs())[0]).toMatchObject({ state: "done" });
  });

  it("an account that is not available (or a refusal) cannot be mended by retrying: it fails at once and logs the line", async () => {
    await orphan();
    logged.length = 0;
    kit.google.inject("getEvent", "not_available");
    await runAt(afterDelay());
    expect((await jobs())[0]).toMatchObject({ state: "failed", attempts: 1, lastErrorCode: "calendar_not_available" });
    expect(logged.filter((l) => l === ORPHAN_NOT_REMOVED)).toHaveLength(1);
    expect(live()).toHaveLength(1);
    expect(await kit.db.scheduleRequest.findFirstOrThrow()).toMatchObject({ state: "pending", leaseUntil: null });
  });

  it("the event it could not remove is still adopted by the user's own retry", async () => {
    const request = await orphan();
    kit.google.inject("getEvent", "not_available");
    await runAt(afterDelay());
    expect(live()).toHaveLength(1);
    const retry = await send();
    expect(retry.status).toBe(201);
    expect((await json(retry)).id).toBe(request.meetingId);
    expect(live()).toHaveLength(1);
  });
});

describe("the job's own plumbing", () => {
  it("MEETINGS_CALENDAR switched off after the claim does not stop the recovery from running (it only enqueues nothing)", async () => {
    await orphan();
    const { setCalendarSwitchForTests } = await import("./featureSwitch");
    setCalendarSwitchForTests(false);
    try {
      await runAt(afterDelay());
    } finally {
      setCalendarSwitchForTests(true);
    }
    expect(live()).toHaveLength(0);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
  });

  it("the lease it takes is the request lease length, fresh from the job's own clock", async () => {
    const request = await orphan();
    const at = afterDelay();
    let seen: Date | null = null;
    const wrapped = {
      ...kit.google,
      getEvent: async (subject: string, id: string) => {
        seen = (await kit.db.scheduleRequest.findUniqueOrThrow({ where: { id: request.id } })).leaseUntil;
        return kit.google.getEvent(subject, id);
      },
    };
    setCalendarAccessForTests(createCalendarAccess({ client: wrapped, domains: ["x.test"] }));
    await runAt(at);
    expect(seen).not.toBeNull();
    expect((seen as unknown as Date).getTime()).toBe(at.getTime() + SCHEDULE_LEASE_MS);
  });
});
