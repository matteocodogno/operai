import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { db } from "../lib/db";
import type { ServiceTokenProvider } from "../lib/serviceToken";
import { createRunner, type Runner } from "../jobs/runner";
import { deliverTaskNotice } from "../jobs/handlers/deliverTaskNotice";
import { handlers } from "../jobs/handlers";
import { fakeServiceToken, startFakeActivities } from "../test-support/fakeActivities";
import { setCalendarSwitchForTests } from "./featureSwitch";
import {
  TASK_NOTICE_MAX_ATTEMPTS,
  attemptTaskNoticeDelivery,
  recordTaskNotice,
  setTaskNoticeDepsForTests,
  taskNoticeRetryDelayMs,
  wireOf,
  type TaskNoticeInput,
} from "./taskNotices";

// AC-1.2, AC-6.6, AC-6.7, AC-10.2 (specs/20261126-meeting-scheduling T13): the origin-task outbox and its `deliver_task_notice`
// handler, against the fake activities-api and the real Postgres. The job-kind registry is T8's and is not edited here.

const fake = startFakeActivities();
const TITLE = "Quarterly roadmap with the customer";

interface Tokens extends ServiceTokenProvider {
  readonly gets: number;
  readonly invalidated: string[];
}
function tokens(scope = "task-meetings.write"): Tokens {
  const state = { gets: 0, invalidated: [] as string[] };
  return {
    async getToken() {
      state.gets += 1;
      return fakeServiceToken({ scope });
    },
    invalidate(token) {
      state.invalidated.push(token);
    },
    get gets() {
      return state.gets;
    },
    get invalidated() {
      return state.invalidated;
    },
  };
}

const runners: Runner[] = [];
let logs: ReturnType<typeof spyOn>[];
beforeEach(async () => {
  fake.reset();
  fake.setTask({ id: "task-1" });
  fake.setTask({ id: "task-2" });
  setCalendarSwitchForTests(true);
  setTaskNoticeDepsForTests({ baseUrl: fake.url, tokens: tokens() });
  await db.$executeRawUnsafe('TRUNCATE "meeting_job", "meeting", "task_meeting_notice" CASCADE');
  logs = [spyOn(console, "warn").mockImplementation(() => {}), spyOn(console, "error").mockImplementation(() => {}), spyOn(console, "log").mockImplementation(() => {})];
});
afterEach(async () => {
  logs.forEach((s) => s.mockRestore());
  await Promise.all(runners.splice(0).map((r) => r.stop(1_000)));
  setCalendarSwitchForTests(null);
});
afterAll(async () => {
  setTaskNoticeDepsForTests(null);
  await fake.stop();
});

const START = new Date("2026-12-03T09:00:00.000Z");
const MOVED = new Date("2026-12-04T14:30:00.000Z");

const seed = (over: Record<string, unknown> = {}) =>
  db.meeting.create({
    data: {
      title: TITLE,
      format: "online",
      startsAt: START,
      language: "en",
      source: "recorded",
      creatorUserId: "creator",
      originTaskId: "task-1",
      ...over,
    } as never,
  });

const record = (meetingId: string, input: TaskNoticeInput) => db.$transaction((tx) => recordTaskNotice(tx, meetingId, input));
const rows = () => db.taskMeetingNotice.findMany({ orderBy: [{ meetingId: "asc" }, { seq: "asc" }] });
const until = async (fn: () => Promise<boolean>, ms = 3_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("condition not reached in time");
};

describe("the outbox", () => {
  it("writes linked / changed / cancelled / deleted with increasing seq per meeting, each with its delivery job", async () => {
    const m = await seed();
    const ids = [
      await record(m.id, { event: "linked", plannedStart: START }),
      await record(m.id, { event: "changed", plannedStart: MOVED }),
      await record(m.id, { event: "cancelled", plannedStart: MOVED }),
      await record(m.id, { event: "deleted" }),
    ];
    expect(ids.every((id) => typeof id === "string")).toBe(true);

    expect((await rows()).map((r) => [r.seq, r.event, r.plannedStart?.toISOString() ?? null, r.cancelled, r.taskId])).toEqual([
      [1, "linked", START.toISOString(), false, "task-1"],
      [2, "changed", MOVED.toISOString(), false, "task-1"],
      [3, "cancelled", MOVED.toISOString(), true, "task-1"],
      [4, "deleted", null, false, "task-1"],
    ]);
    expect(await db.meeting.findUniqueOrThrow({ where: { id: m.id } })).toMatchObject({ taskNoticeSeq: 4, hostNoticeSeq: 0 });

    const jobs = await db.meetingJob.findMany({ orderBy: { createdAt: "asc" } });
    expect(jobs.map((j) => j.noticeId)).toEqual(ids as string[]);
    for (const job of jobs) {
      // names the notice, never the meeting (a foreign key would take it along with the meeting); until delivered
      expect(job).toMatchObject({ kind: "deliver_task_notice", meetingId: null, state: "queued", maxAttempts: TASK_NOTICE_MAX_ATTEMPTS });
    }
  });

  it("numbers each meeting on its own", async () => {
    const a = await seed();
    const b = await seed({ originTaskId: "task-2" });
    await record(a.id, { event: "linked", plannedStart: START });
    await record(b.id, { event: "linked", plannedStart: START });
    await record(a.id, { event: "changed", plannedStart: MOVED });
    const seqs = (id: string) => rows().then((all) => all.filter((r) => r.meetingId === id).map((r) => [r.seq, r.taskId]));
    expect(await seqs(a.id)).toEqual([[1, "task-1"], [2, "task-1"]]);
    expect(await seqs(b.id)).toEqual([[1, "task-2"]]);
  });

  it("a meeting with no origin task, and one that is not there, write nothing and spend no seq", async () => {
    const plain = await seed({ originTaskId: null });
    expect(await record(plain.id, { event: "linked", plannedStart: START })).toBeNull();
    expect(await record("no-such-meeting", { event: "deleted" })).toBeNull();
    expect(await db.taskMeetingNotice.count()).toBe(0);
    expect(await db.meetingJob.count()).toBe(0);
    expect((await db.meeting.findUniqueOrThrow({ where: { id: plain.id } })).taskNoticeSeq).toBe(0);
  });

  it("is part of the change's transaction: a rollback leaves no row, no job and no spent seq", async () => {
    const m = await seed();
    await expect(
      db.$transaction(async (tx) => {
        await recordTaskNotice(tx, m.id, { event: "linked", plannedStart: START });
        throw new Error("the change failed");
      }),
    ).rejects.toThrow("the change failed");
    expect(await db.taskMeetingNotice.count()).toBe(0);
    expect(await db.meetingJob.count()).toBe(0);
    expect((await db.meeting.findUniqueOrThrow({ where: { id: m.id } })).taskNoticeSeq).toBe(0);
  });

  it("the deleted notice and its job outlive the meeting's deletion", async () => {
    const m = await seed();
    await db.$transaction(async (tx) => {
      await recordTaskNotice(tx, m.id, { event: "deleted" });
      await tx.meeting.delete({ where: { id: m.id } });
    });
    expect(await db.meeting.count()).toBe(0);
    expect(await rows()).toMatchObject([{ meetingId: m.id, seq: 1, event: "deleted", plannedStart: null }]);
    expect(await db.meetingJob.count({ where: { kind: "deliver_task_notice" } })).toBe(1);
  });

  it("carries no title, ever", async () => {
    const m = await seed();
    await record(m.id, { event: "linked", plannedStart: START });
    expect(JSON.stringify(await rows())).not.toContain(TITLE);
    expect(Object.keys((await rows())[0]!).sort()).toEqual(
      ["attempts", "cancelled", "createdAt", "event", "id", "lastErrorCode", "meetingId", "plannedStart", "seq", "taskId"].sort(),
    );
  });

  it("with the calendar switched off nothing is recorded (T8: a job of this kind is never enqueued)", async () => {
    const m = await seed();
    setCalendarSwitchForTests(false);
    await expect(record(m.id, { event: "linked", plannedStart: START })).rejects.toThrow("calendar is switched off");
    expect(await db.taskMeetingNotice.count()).toBe(0);
    expect((await db.meeting.findUniqueOrThrow({ where: { id: m.id } })).taskNoticeSeq).toBe(0);
  });

  it("the T8 job-kind registry runs this handler for deliver_task_notice", () => {
    expect(handlers.deliver_task_notice).toBe(deliverTaskNotice);
  });
});

describe("the request", () => {
  const row = (over: Record<string, unknown>) =>
    ({ id: "n1", meetingId: "m1", taskId: "task-1", seq: 3, event: "linked", plannedStart: START, cancelled: false, attempts: 0, lastErrorCode: null, createdAt: new Date(), ...over }) as never;

  it("linked / changed → PUT with exactly { seq, taskId, plannedStart, cancelled }", () => {
    const wire = wireOf(row({}));
    expect(wire.method).toBe("PUT");
    expect(wire.path).toBe("/system/v1/task-meetings/m1");
    expect(JSON.parse(wire.body!)).toEqual({ seq: 3, taskId: "task-1", plannedStart: START.toISOString(), cancelled: false });
    expect(Object.keys(JSON.parse(wire.body!))).toEqual(["seq", "taskId", "plannedStart", "cancelled"]);
  });

  it("cancelled → the same PUT with cancelled true; deleted → DELETE ?seq=n, digits only, no body", () => {
    expect(JSON.parse(wireOf(row({ event: "cancelled", cancelled: true })).body!)).toMatchObject({ cancelled: true, plannedStart: START.toISOString() });
    expect(wireOf(row({ event: "deleted", plannedStart: null, seq: 12 }))).toEqual({ method: "DELETE", path: "/system/v1/task-meetings/m1?seq=12", body: null });
  });

  it("the meeting id is one path segment", () => {
    expect(wireOf(row({ meetingId: "../x?y" })).path).toBe("/system/v1/task-meetings/..%2Fx%3Fy");
  });

  it("the retry schedule is 1 m, 5 m, 30 m, 2 h, then every 6 h", () => {
    expect([1, 2, 3, 4, 5, 6, 400].map(taskNoticeRetryDelayMs)).toEqual([60_000, 300_000, 1_800_000, 7_200_000, 21_600_000, 21_600_000, 21_600_000]);
  });
});

/** Runs the real runner with the registry's handler for this kind, on a clock the test moves. */
function startRunner(clock: { t: number }): Runner {
  const runner = createRunner({ db, handlers: { deliver_task_notice: deliverTaskNotice }, listenUrl: null, idlePollMs: 60_000, now: () => new Date(clock.t) });
  runners.push(runner);
  return runner;
}
const job = () => db.meetingJob.findFirstOrThrow({ where: { kind: "deliver_task_notice" } });
const settled = async (state: string) => until(async () => (await job()).state === state);

describe("the deliver_task_notice job", () => {
  it("sends the line as the service, with the scope, and removes the row and settles the job", async () => {
    const m = await seed();
    await record(m.id, { event: "linked", plannedStart: START });
    const clock = { t: Date.now() + 1_000 };
    await startRunner(clock).tick();
    await settled("done");

    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]).toMatchObject({
      method: "PUT",
      path: `/system/v1/task-meetings/${m.id}`,
      sub: "system:meetings-api",
      scope: "task-meetings.write",
      body: { seq: 1, taskId: "task-1", plannedStart: START.toISOString(), cancelled: false },
      status: 200,
      applied: true,
    });
    expect(fake.calls[0]!.authorization).toMatch(/^Bearer /);
    expect(Object.keys(fake.calls[0]!.body!).sort()).toEqual(["cancelled", "plannedStart", "seq", "taskId"]);
    expect(fake.lines().get(m.id)).toEqual({ taskId: "task-1", plannedStart: START.toISOString(), cancelled: false, seq: 1 });
    expect(await db.taskMeetingNotice.count()).toBe(0);
  });

  it("the whole life of a line: linked, moved, cancelled, deleted; never a title on the wire", async () => {
    const m = await seed();
    const ids: (string | null)[] = [];
    for (const input of [
      { event: "linked", plannedStart: START },
      { event: "changed", plannedStart: MOVED },
      { event: "cancelled", plannedStart: MOVED },
    ] as const) {
      ids.push(await record(m.id, input));
      await attemptTaskNoticeDelivery((await db.taskMeetingNotice.findUniqueOrThrow({ where: { id: ids.at(-1)! } })));
    }
    expect(fake.lines().get(m.id)).toEqual({ taskId: "task-1", plannedStart: MOVED.toISOString(), cancelled: true, seq: 3 });

    await db.$transaction(async (tx) => {
      await recordTaskNotice(tx, m.id, { event: "deleted" });
      await tx.meeting.delete({ where: { id: m.id } });
    });
    const clock = { t: Date.now() + 1_000 };
    await db.meetingJob.deleteMany({ where: { noticeId: { in: ids as string[] } } });
    await startRunner(clock).tick();
    await settled("done");

    expect(fake.calls.map((c) => [c.method, c.path.split("/").pop()!.replace(/^[^?]*/, ""), c.applied])).toEqual([
      ["PUT", "", true],
      ["PUT", "", true],
      ["PUT", "", true],
      ["DELETE", "?seq=4", true],
    ]);
    expect(fake.calls.at(-1)).toMatchObject({ body: null, querySeq: "4", scope: "task-meetings.write", sub: "system:meetings-api" });
    expect(fake.lines().size).toBe(0);
    expect(fake.tombstones().has(m.id)).toBe(true);
    expect(JSON.stringify(fake.calls)).not.toContain(TITLE);
    expect(await db.taskMeetingNotice.count()).toBe(0);
  });

  it("a lower or equal seq is applied:false and settles; a late PUT cannot resurrect a deleted line", async () => {
    const m = await seed();
    const linked = (await record(m.id, { event: "linked", plannedStart: START }))!;
    const changed = (await record(m.id, { event: "changed", plannedStart: MOVED }))!;
    const deleted = (await record(m.id, { event: "deleted" }))!;
    const get = (id: string) => db.taskMeetingNotice.findUniqueOrThrow({ where: { id } });

    // out of order: the delete first, then the two older PUTs
    expect(await attemptTaskNoticeDelivery(await get(deleted))).toEqual({ state: "delivered", applied: true });
    expect(await attemptTaskNoticeDelivery(await get(changed))).toEqual({ state: "delivered", applied: false });
    expect(await attemptTaskNoticeDelivery(await get(linked))).toEqual({ state: "delivered", applied: false });
    expect(fake.lines().size).toBe(0);
    expect(await db.taskMeetingNotice.count()).toBe(0);
  });

  it("a duplicate delivery (a re-claimed lease) is harmless", async () => {
    const m = await seed();
    const id = (await record(m.id, { event: "linked", plannedStart: START }))!;
    const stale = await db.taskMeetingNotice.findUniqueOrThrow({ where: { id } });
    expect(await attemptTaskNoticeDelivery(stale)).toEqual({ state: "delivered", applied: true });
    expect(await attemptTaskNoticeDelivery(stale)).toEqual({ state: "delivered", applied: false });
    expect(fake.lines().get(m.id)?.seq).toBe(1);
  });

  it("a 200 { applied:false } (the task is gone) settles the row and the job: nothing is retried", async () => {
    const m = await seed({ originTaskId: "gone-task" });
    await record(m.id, { event: "linked", plannedStart: START });
    const clock = { t: Date.now() + 1_000 };
    await startRunner(clock).tick();
    await settled("done");
    expect(fake.calls).toMatchObject([{ status: 200, applied: false }]);
    expect(await db.taskMeetingNotice.count()).toBe(0);
  });

  it("the line's task is the first PUT's: the outbox never changes it", async () => {
    const m = await seed();
    await record(m.id, { event: "linked", plannedStart: START });
    const [first] = await rows();
    await attemptTaskNoticeDelivery(first!);
    expect(fake.lines().get(m.id)?.taskId).toBe("task-1");
    const second = (await record(m.id, { event: "changed", plannedStart: MOVED }))!;
    await attemptTaskNoticeDelivery(await db.taskMeetingNotice.findUniqueOrThrow({ where: { id: second } }));
    expect(fake.calls.map((c) => c.body?.["taskId"])).toEqual(["task-1", "task-1"]);
  });

  it("retries a 5xx without limit, on the schedule, far past the creator's attempt budget, then delivers", async () => {
    const m = await seed();
    await record(m.id, { event: "linked", plannedStart: START });
    fake.mode.line = { status: 503 };
    const clock = { t: Date.now() + 1_000 };
    const runner = startRunner(clock);

    const delays = [60_000, 300_000, 1_800_000, 7_200_000, 21_600_000, 21_600_000, 21_600_000, 21_600_000];
    for (const [i, delay] of delays.entries()) {
      await runner.tick();
      await until(async () => {
        const j = await job();
        return j.state === "queued" && j.attempts === i + 1;
      });
      const j = await job();
      expect(j.runAfter.getTime()).toBe(clock.t + delay);
      expect(j.lastErrorCode).toBe("unavailable");
      // too early: nothing is due
      await runner.tick();
      expect(fake.calls).toHaveLength(i + 1);
      clock.t += delay + 1;
    }
    expect(delays.length).toBeGreaterThan(3); // past the default budget of 3 attempts
    expect(await db.taskMeetingNotice.findFirstOrThrow()).toMatchObject({ attempts: 8, lastErrorCode: "unavailable" });

    fake.mode.line = {};
    await runner.tick();
    await settled("done");
    expect(await db.taskMeetingNotice.count()).toBe(0);
    expect(fake.lines().get(m.id)).toMatchObject({ seq: 1 });
  });

  it.each([
    ["a missing scope (403)", async () => { setTaskNoticeDepsForTests({ baseUrl: fake.url, tokens: tokens("notifications.push") }); }, "rejected"],
    ["a route not deployed yet (404)", async () => { fake.mode.line = { status: 404 }; }, "rejected"],
    ["rate limiting (429)", async () => { fake.mode.line = { status: 429 }; }, "rejected"],
    ["a body that breaks the contract", async () => { fake.mode.line = { malformed: true }; }, "malformed"],
    ["a timeout", async () => { fake.mode.line = { delayMs: 300 }; setTaskNoticeDepsForTests({ baseUrl: fake.url, tokens: tokens(), timeoutMs: 40 }); }, "timeout"],
    ["a redirect (never followed)", async () => { fake.mode.line = { redirect: true }; }, "unavailable"],
    ["no service credential", async () => { setTaskNoticeDepsForTests({ baseUrl: fake.url, tokens: null }); }, "no_credential"],
    ["no ACTIVITIES_API_URL", async () => { setTaskNoticeDepsForTests({ baseUrl: "", tokens: tokens() }); }, "not_configured"],
  ])("%s stays queued for retry and keeps the row", async (_name, arrange, code) => {
    const m = await seed();
    await record(m.id, { event: "linked", plannedStart: START });
    await arrange();
    const clock = { t: Date.now() + 1_000 };
    await startRunner(clock).tick();
    await until(async () => (await job()).attempts === 1 && (await job()).state === "queued");
    expect(await db.taskMeetingNotice.findFirstOrThrow()).toMatchObject({ attempts: 1, lastErrorCode: code });
    expect((await job()).lastErrorCode).toBe(code);
    expect(fake.lines().size).toBe(0);
  });

  it("a 422 (the body is refused for good) fails the job at once and leaves the row for an operator", async () => {
    const m = await seed();
    await record(m.id, { event: "linked", plannedStart: START });
    fake.mode.line = { status: 422 };
    await startRunner({ t: Date.now() + 1_000 }).tick();
    await settled("failed");
    expect(await job()).toMatchObject({ attempts: 1, lastErrorCode: "rejected" });
    expect(await db.taskMeetingNotice.findFirstOrThrow()).toMatchObject({ attempts: 1, lastErrorCode: "rejected" });
  });

  it("a 401 gets one fresh token; a second 401 is a retryable failure", async () => {
    const m = await seed();
    await record(m.id, { event: "linked", plannedStart: START });
    const provider = tokens();
    setTaskNoticeDepsForTests({ baseUrl: fake.url, tokens: provider });
    fake.mode.line = { status: 401 };
    const result = await attemptTaskNoticeDelivery((await rows())[0]!);
    expect(result).toEqual({ state: "failed", permanent: false, code: "unauthorized" });
    expect(provider.gets).toBe(2);
    expect(provider.invalidated).toHaveLength(1);
    expect(fake.calls).toHaveLength(2);
  });

  it("a row that is gone (delivered by an earlier claim) and a job without a notice are no-ops", async () => {
    const m = await seed();
    const id = (await record(m.id, { event: "linked", plannedStart: START }))!;
    await db.taskMeetingNotice.delete({ where: { id } });
    const ctx = (noticeId: string | null) => ({ job: { id: "j", kind: "deliver_task_notice", meetingId: null, summaryId: null, noticeId, attemptId: null, attempts: 1, maxAttempts: 9 }, attemptId: null, attempt: 1, signal: new AbortController().signal, commit: async () => ({ committed: false }) }) as never;
    await deliverTaskNotice(ctx(id));
    await deliverTaskNotice(ctx(null));
    expect(fake.calls).toHaveLength(0);
  });

  it("logs the event and a closed code, never an id, a date, the title or a token", async () => {
    const m = await seed();
    await record(m.id, { event: "linked", plannedStart: START });
    fake.mode.line = { status: 500 };
    const token = fakeServiceToken();
    await attemptTaskNoticeDelivery((await rows())[0]!);
    const logged = logs.flatMap((s) => s.mock.calls).flat().join(" ");
    expect(logged).toContain("notice NOT delivered");
    expect(logged).toContain("event=linked code=unavailable");
    for (const secret of [m.id, "task-1", TITLE, START.toISOString(), token]) expect(logged).not.toContain(secret);
  });
});
