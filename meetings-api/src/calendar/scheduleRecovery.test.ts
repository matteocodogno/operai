import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createCalendarKit } from "../test-support/calendarKit";

// specs/20261126-meeting-scheduling T17, AC-1.5, AC-1.6 (plan § Atomicity of create and change, step 5; ADR candidate C7): the
// `schedule_recovery` job takes back the event of a create whose meeting never came to be, and only that one. Real Postgres, the real
// runner and real handler, fake Google behind the real CalendarAccess, a fake clock. Nothing reaches Google or any other network.

const kit = await createCalendarKit();
// The calendar modules pull in the JWT middleware: they load after the kit installed the auth mocks.
const { createCalendarAccess, setCalendarAccessForTests } = await import("./access");
const { createRunner } = await import("../jobs/runner");
const { createScheduleRecovery, ORPHAN_NOT_REMOVED, orphanNotRemovedLine } = await import("../jobs/handlers/scheduleRecovery");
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

  it("the orphan carries this request's id and the meeting's id (what recovery decides on)", async () => {
    const request = await orphan();
    expect(live()[0]!.extendedProperties?.private).toEqual({ operaiMeetingId: request.meetingId, operaiRequestId: request.id });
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

  /** The request of a create whose insert never landed and whose read failed (pending, no event), ready for somebody else's event to appear. */
  async function pendingWithNoEvent() {
    kit.google.inject("insertEvent", "unavailable");
    kit.google.inject("getEvent", "unavailable");
    expect((await send()).status).toBe(503);
    expect(live()).toHaveLength(0);
    return kit.db.scheduleRequest.findFirstOrThrow();
  }
  const foreignEvent = (id: string, privateProps: Record<string, string>) =>
    kit.google.insertEvent(ORGANISER, {
      id,
      summary: "an event that is not this request's",
      description: "",
      start: { dateTime: new Date(Date.now() + 86_400_000).toISOString() },
      end: { dateTime: new Date(Date.now() + 90_000_000).toISOString() },
      attendees: [{ email: ORGANISER, responseStatus: "accepted" }],
      guestsCanInviteOthers: false,
      guestsCanModify: false,
      extendedProperties: { private: privateProps },
      sendUpdates: "none",
    });

  it("an event of that id that carries ANOTHER request's id is NEVER deleted (the key is burnt, the request goes)", async () => {
    const request = await pendingWithNoEvent();
    await foreignEvent(request.googleEventId, { operaiMeetingId: request.meetingId, operaiRequestId: crypto.randomUUID() });
    expect(live()).toHaveLength(1);
    await runAt(afterDelay());
    expect(callsOf("deleteEvent")).toHaveLength(0);
    expect(live()).toHaveLength(1);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
    expect((await jobs())[0]).toMatchObject({ state: "done" });
  });

  it("an event carrying this request's meeting id but NOT its request id is NEVER deleted: nothing is decided from the meeting id", async () => {
    const request = await pendingWithNoEvent();
    await foreignEvent(request.googleEventId, { operaiMeetingId: request.meetingId });
    await runAt(afterDelay());
    expect(callsOf("deleteEvent")).toHaveLength(0);
    expect(live()).toHaveLength(1);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
  });

  it("changing the request's stored meeting id changes nothing: the event with this request's id is still the one taken back", async () => {
    const request = await orphan();
    await kit.db.scheduleRequest.update({ where: { id: request.id }, data: { meetingId: "cthisisnotthemeetingid0000" } });
    await runAt(afterDelay());
    expect(callsOf("deleteEvent")).toHaveLength(1);
    expect(live()).toHaveLength(0);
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

    expect(logged.filter((l) => l === orphanNotRemovedLine(request.id))).toHaveLength(1);
    expect(orphanNotRemovedLine(request.id)).toBe(`[calendar] orphan event NOT removed request=${request.id}`);
    expect(ORPHAN_NOT_REMOVED).toBe("[calendar] orphan event NOT removed");
    const text = logged.join("\n").replace(`request=${request.id}`, "");
    for (const secret of [ORGANISER, "x.test", SECRET_TITLE, request.googleEventId, request.meetingId, request.id, request.creatorUserId, request.idempotencyKey]) {
      expect(text).not.toContain(secret);
    }
  });

  it("a failing delete retries the same way; the third failure logs the closed line", async () => {
    const request = await orphan();
    logged.length = 0;
    for (let i = 0; i < 3; i++) kit.google.inject("deleteEvent", "unavailable");
    const at = afterDelay();
    await runAt(at);
    expect(callsOf("deleteEvent")).toHaveLength(3);
    expect((await jobs())[0]).toMatchObject({ state: "failed", attempts: 3 });
    expect(live()).toHaveLength(1);
    expect(await kit.db.scheduleRequest.findFirstOrThrow()).toMatchObject({ state: "pending", leaseUntil: null });
    expect(logged.filter((l) => l === orphanNotRemovedLine(request.id))).toHaveLength(1);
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
    const request = await orphan();
    logged.length = 0;
    kit.google.inject("getEvent", "not_available");
    await runAt(afterDelay());
    expect((await jobs())[0]).toMatchObject({ state: "failed", attempts: 1, lastErrorCode: "calendar_not_available" });
    expect(logged.filter((l) => l === orphanNotRemovedLine(request.id))).toHaveLength(1);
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

// ─── Add to calendar (T69, plan amendment 5) ─────────────────────────────────────────────────────────────────────────

describe("an Add to calendar that left an event and no calendar_event row (AC-7.1, AC-1.5)", () => {
  const FORM = kit.formBody();
  const KEY2 = "7f1c9c52-5b1e-4f4e-9b7d-2f6b0f3c1a33";
  const add = (meetingId: string, key: string = KEY, body: unknown = FORM) => kit.addToCalendar("ann", meetingId, body, { key });

  /** A real database fault inside the commit transaction: the `calendar_event` insert raises. */
  async function breakCalendarEvent() {
    await kit.db.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION t69_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected for T69'; END $$`);
    await kit.db.$executeRawUnsafe('CREATE TRIGGER t69_fail_trg BEFORE INSERT ON "calendar_event" FOR EACH ROW EXECUTE FUNCTION t69_fail()');
  }
  const repair = async () => {
    await kit.db.$executeRawUnsafe('DROP TRIGGER IF EXISTS t69_fail_trg ON "calendar_event"');
    await kit.db.$executeRawUnsafe("DROP FUNCTION IF EXISTS t69_fail()");
  };
  afterEach(repair);

  /** The insert landed (committed, then timed out), the commit transaction failed on a database fault, and taking the event back failed too. */
  async function commitFailedOrphan(meetingId: string, key: string = KEY) {
    await breakCalendarEvent();
    kit.google.inject("insertEvent", "committed-then-timeout");
    kit.google.inject("deleteEvent", "unavailable");
    const res = await add(meetingId, key);
    expect(res.status).toBe(503);
    expect((await json(res)).code).toBe("calendar_unavailable");
    await repair();
    return kit.db.scheduleRequest.findFirstOrThrow({ where: { idempotencyKey: key } });
  }

  it("the orphan: an event, no calendar_event row, a pending request that stores the REAL meeting id and a recovery job", async () => {
    const draft = await kit.seedDraft();
    const request = await commitFailedOrphan(draft.id);
    expect(request).toMatchObject({ state: "pending", leaseUntil: null, meetingId: draft.id });
    expect(live()).toHaveLength(1);
    expect(live()[0]!.id).toBe(request.googleEventId);
    expect(live()[0]!.extendedProperties?.private).toEqual({ operaiMeetingId: draft.id, operaiRequestId: request.id });
    expect(await kit.db.calendarEvent.count()).toBe(0);
    expect(await jobs()).toHaveLength(1);
  });

  it("3 minutes later the job deletes it with sendUpdates=all, as the organiser, and the request row; the meeting stays an unscheduled draft", async () => {
    const draft = await kit.seedDraft();
    const request = await commitFailedOrphan(draft.id);
    const before = kit.google.calls.length;
    await runAt(afterDelay());

    expect(live()).toHaveLength(0);
    expect(events()[0]!.status).toBe("cancelled");
    expect(await kit.db.scheduleRequest.count()).toBe(0);
    const after = kit.google.calls.slice(before);
    expect(after.map((c) => c.method)).toEqual(["getEvent", "deleteEvent"]);
    expect(after.every((c) => c.subject === ORGANISER && c.eventId === request.googleEventId)).toBe(true);
    expect(after[1]!.sendUpdates).toBe("all");
    expect((await jobs())[0]).toMatchObject({ state: "done", attempts: 1 });
    expect(await kit.db.calendarEvent.count()).toBe(0);
    const meeting = await kit.db.meeting.findUniqueOrThrow({ where: { id: draft.id }, include: { calendarEvent: true } });
    expect(meeting).toMatchObject({ status: "draft", title: draft.title, calendarEvent: null });
    expect(await kit.db.meeting.count()).toBe(1);
  });

  it("the same when the insert's answer and the read were both lost (the event is found only by the job)", async () => {
    const draft = await kit.seedDraft();
    kit.google.inject("insertEvent", "committed-then-timeout");
    kit.google.inject("getEvent", "unavailable");
    expect((await add(draft.id)).status).toBe(503);
    expect(live()).toHaveLength(1);
    expect(await kit.db.calendarEvent.count()).toBe(0);
    await runAt(afterDelay());
    expect(live()).toHaveLength(0);
    expect(callsOf("deleteEvent")).toHaveLength(1);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
    expect((await kit.db.meeting.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe("draft");
  });

  it("a meeting that already has its real event (another event id) keeps it untouched; the second key's orphan is removed", async () => {
    const draft = await kit.seedDraft();
    // Key 2 inserts, and while it is in Google another key (KEY) adds the same draft and commits first; key 2's transaction then refuses
    // (already_scheduled) and its own delete fails, so its event is left to the job.
    let once = true;
    const wrapped = {
      ...kit.google,
      insertEvent: async (subject: string, input: Parameters<typeof kit.google.insertEvent>[1]) => {
        const written = await kit.google.insertEvent(subject, input);
        if (once) {
          once = false;
          const first = await add(draft.id, KEY);
          expect(first.status).toBe(201);
          kit.google.inject("deleteEvent", "unavailable");
        }
        return written;
      },
    };
    setCalendarAccessForTests(createCalendarAccess({ client: wrapped, domains: ["x.test"] }));
    const second = await add(draft.id, KEY2);
    expect(second.status).toBe(409);
    expect((await json(second)).code).toBe("already_scheduled");

    const real = await kit.db.calendarEvent.findUniqueOrThrow({ where: { meetingId: draft.id } });
    expect(real.googleEventId).toBe(googleEventIdFor("ann", KEY));
    expect(live().map((e) => e.id).sort()).toEqual([googleEventIdFor("ann", KEY), googleEventIdFor("ann", KEY2)].sort());
    const pending = await kit.db.scheduleRequest.findFirstOrThrow({ where: { state: "pending" } });
    expect(pending.idempotencyKey).toBe(KEY2);

    const before = kit.google.calls.length;
    await runAt(afterDelay());
    const after = kit.google.calls.slice(before);
    // Only the second key's event is read and deleted; the committed one is never looked at.
    expect(after.map((c) => [c.method, c.eventId])).toEqual([
      ["getEvent", googleEventIdFor("ann", KEY2)],
      ["deleteEvent", googleEventIdFor("ann", KEY2)],
    ]);
    expect(live().map((e) => e.id)).toEqual([googleEventIdFor("ann", KEY)]);
    expect(await kit.db.calendarEvent.findUniqueOrThrow({ where: { meetingId: draft.id } })).toEqual(real);
    expect(await kit.db.scheduleRequest.findMany({ select: { idempotencyKey: true, state: true } })).toEqual([{ idempotencyKey: KEY, state: "done" }]);
    expect((await json(await add(draft.id, KEY))).id).toBe(draft.id); // the winner's key still answers
  });

  it("a committed Add to calendar (its calendar_event exists) is settled with ZERO Google calls and its event stays", async () => {
    const draft = await kit.seedDraft();
    expect((await add(draft.id)).status).toBe(201);
    const request = await kit.db.scheduleRequest.findFirstOrThrow();
    // The anomaly: the request still says pending although it committed.
    await kit.db.scheduleRequest.update({ where: { id: request.id }, data: { state: "pending", leaseUntil: null, payload: { x: 1 } } });
    await kit.db.$transaction((tx) => import("../jobs/runner").then((m) => m.enqueueJob(tx, { kind: "schedule_recovery", attemptId: request.id, maxAttempts: 3, runAfter: new Date() })));
    const before = kit.google.calls.length;
    await runAt(afterDelay());
    expect(kit.google.calls).toHaveLength(before);
    expect(live()).toHaveLength(1);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
    expect(await kit.db.calendarEvent.count({ where: { meetingId: draft.id } })).toBe(1);
  });

  it("a request is NOT committed just because its meeting exists: a draft with no calendar_event of this id is an orphan's draft", async () => {
    const draft = await kit.seedDraft();
    const request = await commitFailedOrphan(draft.id);
    // The meeting named by the request exists (it always does for an Add to calendar); that alone must not settle the request.
    expect(await kit.db.meeting.count({ where: { id: request.meetingId } })).toBe(1);
    await runAt(afterDelay());
    expect(callsOf("deleteEvent").filter((c) => c.injected === undefined)).toHaveLength(1);
    expect(live()).toHaveLength(0);
  });

  it("a foreign event at the request's id (no operaiRequestId, or another request's) is never deleted and the request row goes", async () => {
    for (const props of [{}, { operaiMeetingId: "anything" }, { operaiRequestId: crypto.randomUUID() }]) {
      await kit.reset();
      const draft = await kit.seedDraft();
      kit.google.inject("insertEvent", "unavailable");
      kit.google.inject("getEvent", "unavailable");
      expect((await add(draft.id)).status).toBe(503);
      const request = await kit.db.scheduleRequest.findFirstOrThrow();
      await kit.google.insertEvent(ORGANISER, {
        id: request.googleEventId,
        summary: "somebody's own",
        description: "",
        start: { dateTime: new Date(Date.now() + 86_400_000).toISOString() },
        end: { dateTime: new Date(Date.now() + 90_000_000).toISOString() },
        attendees: [{ email: ORGANISER, responseStatus: "accepted" }],
        guestsCanInviteOthers: false,
        guestsCanModify: false,
        extendedProperties: { private: props },
        sendUpdates: "none",
      });
      await runAt(afterDelay());
      expect(callsOf("deleteEvent")).toHaveLength(0);
      expect(live()).toHaveLength(1);
      expect(await kit.db.scheduleRequest.count()).toBe(0);
      expect(await kit.db.calendarEvent.count()).toBe(0);
    }
  });

  it("the user's own retry of the failed Add to calendar (same key, before the job) adopts its event: one event, committed", async () => {
    const draft = await kit.seedDraft();
    const request = await commitFailedOrphan(draft.id);
    const retry = await add(draft.id);
    expect(retry.status).toBe(201);
    expect(live()).toHaveLength(1);
    expect(await kit.db.calendarEvent.findUniqueOrThrow({ where: { meetingId: draft.id } })).toMatchObject({ googleEventId: request.googleEventId });
    // The job that is still queued is dropped by the commit; if it ran it would find the request done.
    expect(await jobs()).toHaveLength(0);
  });
});
