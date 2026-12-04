import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { db } from "../lib/db";
import { createMeetingReminder } from "../jobs/handlers/meetingReminder";
import { createRunner, type JobContext, type Runner } from "../jobs/runner";
import { CalendarSwitchedOffError, setCalendarSwitchForTests } from "./featureSwitch";
import { createNotifier, type DeliveryOutcome, type NotifyEvent } from "../lib/notify";
import type { ServiceTokenProvider } from "../lib/serviceToken";
import {
  NOT_RECORDED_AFTER_MS,
  enqueueReminders,
  parseReminderAttemptId,
  reminderAttemptId,
  reminderIdempotencyKey,
} from "./reminders";

// specs/20261126-meeting-scheduling T14, AC-9.1 to AC-9.4: the two reminder jobs and the handler that re-derives
// due-ness. Real Postgres (`meetings_test`), the real runner and the real notifier over a FAKE notify-api (a `fetch`
// that records and dedups by key as notify-api does); never a real service.

const START = new Date("2026-12-01T09:00:00.000Z");
const END = new Date("2026-12-01T10:00:00.000Z");
const END_DUE = new Date(END.getTime() + NOT_RECORDED_AFTER_MS);

let clock = START;
const now = () => clock;

/** notify-api's behaviour that matters here: a key scoped to the calling service, first 201, repeat 200. */
function fakeNotifyApi(script: (number | "throw")[] = []) {
  const stored = new Map<string, Record<string, unknown>>();
  const posts: Record<string, unknown>[] = [];
  const queue = [...script];
  const tokens: ServiceTokenProvider = { async getToken() { return "t"; }, invalidate() {} };
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    posts.push(body);
    const forced = queue.shift();
    if (forced === "throw") throw new Error("connect ECONNREFUSED");
    if (forced !== undefined) return new Response(null, { status: forced });
    const key = body["idempotencyKey"] as string | undefined;
    if (key !== undefined && stored.has(key)) return new Response("{}", { status: 200 });
    if (key !== undefined) stored.set(key, body);
    else stored.set(`anon${stored.size}`, body);
    return new Response("{}", { status: 201 });
  }) as typeof fetch;
  const notifier = createNotifier({ baseUrl: "http://notify.fake", tokens, fetchImpl });
  return { posts, stored, deliver: (e: NotifyEvent): Promise<DeliveryOutcome> => notifier.deliver!(e) };
}

let errSpy: ReturnType<typeof spyOn>;
beforeEach(async () => {
  setCalendarSwitchForTests(true);
  clock = START;
  errSpy = spyOn(console, "error").mockImplementation(() => {});
  await db.$executeRawUnsafe('TRUNCATE "meeting", "meeting_job" CASCADE');
});
afterEach(() => {
  setCalendarSwitchForTests(null);
  errSpy.mockRestore();
});
afterAll(async () => {
  await db.$disconnect();
});

async function seed(extra: Record<string, unknown> = {}, event: Record<string, unknown> | null = {}) {
  return db.meeting.create({
    data: {
      title: "Pricing call",
      format: "online",
      startsAt: START,
      plannedEndsAt: END,
      language: "en",
      source: "recorded",
      creatorUserId: "creator-1",
      ...extra,
      ...(event === null
        ? {}
        : {
            calendarEvent: {
              create: {
                googleEventId: `g-${Math.random().toString(36).slice(2)}`,
                organiserUserId: "creator-1",
                organiserEmail: "creator@welld.ch",
                timeZone: "Europe/Zurich",
                conference: true,
                etag: "e1",
                googleUpdatedAt: START,
                ...event,
              },
            },
          }),
    },
  });
}

/** Enqueue as the scheduling transaction does. */
const enqueue = (m: { id: string; startsAt: Date; plannedEndsAt: Date | null }) =>
  db.$transaction((tx) => enqueueReminders(tx, m));

/** Runs the due jobs through the real runner (claiming, retry bookkeeping) and waits for them to settle. */
async function runDue(deliver: (e: NotifyEvent) => Promise<DeliveryOutcome>, at: Date = clock): Promise<void> {
  clock = at;
  const runner: Runner = createRunner({
    db,
    handlers: { meeting_reminder: createMeetingReminder({ now, deliver }) },
    now,
    concurrency: 4,
    listenUrl: null,
  });
  await runner.tick();
  while (runner.running() > 0) await new Promise((r) => setTimeout(r, 5));
  await runner.stop(1000);
}

const jobs = () => db.meetingJob.findMany({ where: { kind: "meeting_reminder" }, orderBy: { runAfter: "asc" } });

describe("enqueueReminders (AC-9.1, AC-9.2)", () => {
  it("writes two one-shot jobs: at the planned start and at the planned end + 15 minutes", async () => {
    const m = await seed();
    const ids = await enqueue(m);
    expect(ids).toHaveLength(2);
    const [start, end] = await jobs();
    expect(start).toMatchObject({ meetingId: m.id, state: "queued", attemptId: `start:${START.toISOString()}` });
    expect(start!.runAfter).toEqual(START);
    expect(end).toMatchObject({ meetingId: m.id, state: "queued", attemptId: `end:${START.toISOString()}` });
    expect(end!.runAfter).toEqual(END_DUE);
    expect(END_DUE.getTime() - END.getTime()).toBe(15 * 60_000);
  });

  it("is refused while the calendar switch is off, and writes nothing", async () => {
    const m = await seed();
    setCalendarSwitchForTests(false);
    await expect(enqueue(m)).rejects.toBeInstanceOf(CalendarSwitchedOffError);
    expect(await jobs()).toHaveLength(0);
  });

  it("a meeting without a planned end gets none (it is not scheduled)", async () => {
    const m = await seed({ plannedEndsAt: null }, null);
    expect(await enqueue(m)).toEqual([]);
    expect(await jobs()).toHaveLength(0);
  });

  it("rolls back with the transaction that called it", async () => {
    const m = await seed();
    await expect(
      db.$transaction(async (tx) => {
        await enqueueReminders(tx, m);
        throw new Error("the creating transaction failed");
      }),
    ).rejects.toThrow();
    expect(await jobs()).toHaveLength(0);
  });

  it("the attempt token and the key round-trip and are inside notify-api's key alphabet (≤ 200)", () => {
    const token = reminderAttemptId("end", START);
    expect(parseReminderAttemptId(token)).toEqual({ part: "end", plannedStart: START });
    expect(parseReminderAttemptId("middle:2026-12-01T09:00:00.000Z")).toBeNull();
    expect(parseReminderAttemptId("start:not-a-date")).toBeNull();
    expect(parseReminderAttemptId(null)).toBeNull();
    const key = reminderIdempotencyKey("cm1x2y3", "meeting_not_recorded", START);
    expect(key).toBe(`meeting-reminder:cm1x2y3:meeting_not_recorded:${START.getTime()}`);
    expect(key).toMatch(/^[A-Za-z0-9._:-]{1,200}$/);
  });
});

describe("the meeting_reminder handler: a reminder that is due (AC-9.1, AC-9.2)", () => {
  it("at the planned start the creator gets meeting_starting with the link and the key", async () => {
    const m = await seed();
    await enqueue(m);
    const api = fakeNotifyApi();
    await runDue(api.deliver, START);
    expect(api.posts).toHaveLength(1);
    expect(api.posts[0]).toMatchObject({
      recipientId: "creator-1",
      originApp: "meetings",
      severity: "info",
      title: "Pricing call starts now — start the recording",
      body: "Open the meeting to start recording.",
      link: { href: `/my-meetings/m/${m.id}` },
      it: { title: "Pricing call inizia ora — avvia la registrazione", body: "Apri la riunione per avviare la registrazione." },
      idempotencyKey: `meeting-reminder:${m.id}:meeting_starting:${START.getTime()}`,
    });
    const [start, end] = await jobs();
    expect(start!.state).toBe("done");
    expect(end!.state).toBe("queued"); // not yet due
    const event = await db.calendarEvent.findUniqueOrThrow({ where: { meetingId: m.id } });
    expect(event.reminderStartFor).toEqual(START);
    expect(event.reminderEndFor).toBeNull();
  });

  it("nothing is sent before the planned start", async () => {
    await enqueue(await seed());
    const api = fakeNotifyApi();
    await runDue(api.deliver, new Date(START.getTime() - 1));
    expect(api.posts).toHaveLength(0);
    expect((await jobs()).map((j) => j.state)).toEqual(["queued", "queued"]);
  });

  it("still draft at planned end + 15 min → meeting_not_recorded, not before", async () => {
    const m = await seed();
    await enqueue(m);
    const api = fakeNotifyApi();
    await runDue(api.deliver, START); // the start reminder
    await runDue(api.deliver, new Date(END_DUE.getTime() - 1));
    expect(api.posts.map((p) => (p["title"] as string).includes("starts now"))).toEqual([true]);
    await runDue(api.deliver, END_DUE);
    expect(api.posts).toHaveLength(2);
    expect(api.posts[1]).toMatchObject({
      recipientId: "creator-1",
      severity: "warning",
      title: "Pricing call was not recorded — upload a file or type the notes",
      body: "Nothing was captured. Open the meeting to upload a file or type the notes.",
      link: { href: `/my-meetings/m/${m.id}` },
      idempotencyKey: `meeting-reminder:${m.id}:meeting_not_recorded:${START.getTime()}`,
    });
    expect((await jobs()).map((j) => j.state)).toEqual(["done", "done"]);
    expect((await db.calendarEvent.findUniqueOrThrow({ where: { meetingId: m.id } })).reminderEndFor).toEqual(START);
  });

  it("a long title is clipped inside the sentence on the wire", async () => {
    const m = await seed({ title: "L".repeat(200) });
    await enqueue(m);
    const api = fakeNotifyApi();
    await runDue(api.deliver, START);
    const title = api.posts[0]!["title"] as string;
    expect(title.length).toBeLessThanOrEqual(200);
    expect(title.endsWith(" starts now — start the recording")).toBe(true);
  });

  it("a reminder that fell due while the service was down is sent when it comes back", async () => {
    await enqueue(await seed());
    const api = fakeNotifyApi();
    await runDue(api.deliver, new Date(END.getTime() + 5 * 60_000)); // 65 min late, end reminder not yet due
    expect(api.posts).toHaveLength(1);
    expect(String(api.posts[0]!["title"])).toContain("starts now");
  });
});

describe("the meeting_reminder handler: nothing is sent (AC-9.3)", () => {
  const settle = async (m: { id: string; startsAt: Date; plannedEndsAt: Date | null }, at: Date = END_DUE) => {
    await enqueue(m);
    const api = fakeNotifyApi();
    await runDue(api.deliver, at);
    expect(api.posts).toHaveLength(0);
    // the jobs are done, not failed and not waiting: a no-op is a success
    expect((await jobs()).map((j) => j.state)).toEqual(["done", "done"]);
    return api;
  };

  it("a recorded meeting (recording, processing, ready, failed)", async () => {
    for (const status of ["recording", "processing", "ready", "failed"] as const) {
      await db.$executeRawUnsafe('TRUNCATE "meeting", "meeting_job" CASCADE');
      await settle(await seed({ status }));
    }
  });

  it("a cancelled meeting, at either reminder", async () => {
    const m = await seed({ status: "cancelled", cancelledAt: new Date("2026-11-30T10:00:00Z"), cancelledVia: "creator" });
    await settle(m);
  });

  it("a deleted meeting (its jobs go with it: and a job that outlives it still sends nothing)", async () => {
    const m = await seed();
    await enqueue(m);
    // a job row whose meeting is gone cannot exist (FK cascade), so prove the handler by invoking it directly
    const [start] = await jobs();
    await db.meeting.delete({ where: { id: m.id } });
    expect(await jobs()).toHaveLength(0);
    const api = fakeNotifyApi();
    const handler = createMeetingReminder({ now, deliver: api.deliver });
    await handler(ctxFor({ ...start!, id: "j", meetingId: m.id }));
    expect(api.posts).toHaveLength(0);
  });

  it("a meeting that is not scheduled (no calendar event)", async () => {
    await settle(await seed({}, null));
  });

  it("a planned start moved since the job was enqueued: the old job is a no-op", async () => {
    const m = await seed();
    await enqueue(m);
    const moved = new Date(START.getTime() + 2 * 3600_000);
    await db.meeting.update({ where: { id: m.id }, data: { startsAt: moved, plannedEndsAt: new Date(moved.getTime() + 3600_000) } });
    const api = fakeNotifyApi();
    await runDue(api.deliver, new Date(START.getTime() + 24 * 3600_000));
    expect(api.posts).toHaveLength(0);
    expect((await jobs()).map((j) => j.state)).toEqual(["done", "done"]);
  });

  it("a meeting rescheduled before a reminder is due is reminded at its NEW time (AC-9.3)", async () => {
    const m = await seed();
    await enqueue(m);
    const moved = new Date(START.getTime() + 2 * 3600_000);
    const movedEnd = new Date(moved.getTime() + 3600_000);
    await db.meeting.update({ where: { id: m.id }, data: { startsAt: moved, plannedEndsAt: movedEnd } });
    await enqueue({ id: m.id, startsAt: moved, plannedEndsAt: movedEnd });
    const api = fakeNotifyApi();
    await runDue(api.deliver, START); // old start: nothing yet due
    await runDue(api.deliver, moved); // the old start-job is due too, but superseded; the new one fires
    expect(api.posts).toHaveLength(1);
    expect(api.posts[0]!["idempotencyKey"]).toBe(`meeting-reminder:${m.id}:meeting_starting:${moved.getTime()}`);
    const sent = await db.calendarEvent.findUniqueOrThrow({ where: { meetingId: m.id } });
    expect(sent.reminderStartFor).toEqual(moved);
  });

  it("an end moved later leaves the old end job early: it sends nothing, the new one sends on time", async () => {
    const m = await seed();
    await enqueue(m);
    const newEnd = new Date(END.getTime() + 3600_000);
    await db.meeting.update({ where: { id: m.id }, data: { plannedEndsAt: newEnd } });
    await enqueue({ id: m.id, startsAt: START, plannedEndsAt: newEnd });
    const api = fakeNotifyApi();
    await runDue(api.deliver, END_DUE); // old end job due, current end is not: no send
    expect(api.posts.filter((p) => String(p["title"]).includes("not recorded"))).toHaveLength(0);
    await runDue(api.deliver, new Date(newEnd.getTime() + NOT_RECORDED_AFTER_MS));
    expect(api.posts.filter((p) => String(p["title"]).includes("not recorded"))).toHaveLength(1);
  });
});

describe("at most once per planned time (AC-9.4)", () => {
  it("the same job run twice sends one key (the second answer is a repeat)", async () => {
    const m = await seed();
    await enqueue(m);
    const api = fakeNotifyApi();
    const handler = createMeetingReminder({ now, deliver: api.deliver });
    const [start] = await jobs();
    const ctx = ctxFor(start!);
    await handler(ctx);
    await handler(ctx);
    expect(api.stored.size).toBe(1);
  });

  it("two workers on the same job at once send one key even before the record is written", async () => {
    const m = await seed();
    await enqueue(m);
    const api = fakeNotifyApi();
    const handler = createMeetingReminder({ now, deliver: api.deliver });
    const [start] = await jobs();
    await Promise.all([handler(ctxFor(start!)), handler(ctxFor(start!))]);
    expect(api.posts).toHaveLength(2); // both asked: this is the race the key exists for
    expect(api.stored.size).toBe(1); // ...and notify-api stored one
    expect([...api.stored.keys()]).toEqual([`meeting-reminder:${m.id}:meeting_starting:${START.getTime()}`]);
  });

  it("a re-enqueue for an unchanged planned time (twin jobs) still sends once", async () => {
    const m = await seed();
    await enqueue(m);
    await enqueue(m);
    expect(await jobs()).toHaveLength(4);
    const api = fakeNotifyApi();
    await runDue(api.deliver, START);
    expect(api.stored.size).toBe(1);
    expect(new Set(api.posts.map((p) => p["idempotencyKey"])).size).toBe(1);
  });

  it("a retry after the notification landed but the answer was lost sends the same key and is not duplicated", async () => {
    const m = await seed();
    await enqueue(m);
    // The first POST lands (stored) but the caller sees a 500; the retry is the repeat (200).
    const stored = new Set<string>();
    let first = true;
    const deliver = async (e: NotifyEvent): Promise<DeliveryOutcome> => {
      stored.add(e.idempotencyKey!);
      if (first) {
        first = false;
        return "retry";
      }
      return "sent";
    };
    await runDue(deliver, START);
    let [start] = await jobs();
    expect(start!.state).toBe("queued");
    expect(start!.attempts).toBe(1);
    expect(start!.lastErrorCode).toBe("notify_unavailable");
    await runDue(deliver, new Date(start!.runAfter.getTime() + 1));
    [start] = await jobs();
    expect(start!.state).toBe("done");
    expect(stored.size).toBe(1);
  });

  it("the same planned start reminded again after the record is written sends nothing", async () => {
    const m = await seed({}, { reminderStartFor: START });
    await enqueue(m);
    const api = fakeNotifyApi();
    await runDue(api.deliver, START);
    expect(api.posts).toHaveLength(0);
  });
});

describe("notify-api failures", () => {
  it("an outage is retried with a growing delay, the meeting untouched, then fails after the last attempt", async () => {
    const m = await seed();
    await enqueue(m);
    const api = fakeNotifyApi(Array(20).fill(503));
    let at = START;
    const delays: number[] = [];
    for (let i = 0; i < 6; i++) {
      await runDue(api.deliver, at);
      const [start] = await jobs();
      if (start!.state === "failed") break;
      delays.push(start!.runAfter.getTime() - at.getTime());
      at = new Date(start!.runAfter.getTime() + 1);
    }
    const [start] = await jobs();
    expect(start).toMatchObject({ state: "failed", attempts: 6, lastErrorCode: "notify_unavailable" });
    expect(delays.length).toBe(5);
    expect(delays).toEqual([...delays].sort((a, b) => a - b));
    expect(delays[0]).toBe(30_000);
    const event = await db.calendarEvent.findUniqueOrThrow({ where: { meetingId: m.id } });
    expect(event.reminderStartFor).toBeNull();
    expect((await db.meeting.findUniqueOrThrow({ where: { id: m.id } })).status).toBe("draft");
  });

  it("an outage that ends mid-way delivers the reminder once", async () => {
    await enqueue(await seed());
    const api = fakeNotifyApi([503, "throw"]);
    await runDue(api.deliver, START);
    await runDue(api.deliver, new Date(START.getTime() + 60_000));
    await runDue(api.deliver, new Date(START.getTime() + 10 * 60_000));
    expect(api.stored.size).toBe(1);
    expect((await jobs())[0]!.state).toBe("done");
  });

  it("a refusal repeating cannot fix fails at once, with a closed code and no title in the log", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      await enqueue(await seed({ title: "CANARY-TITLE" }));
      const api = fakeNotifyApi([400]);
      await runDue(api.deliver, START);
      const [start] = await jobs();
      expect(start).toMatchObject({ state: "failed", attempts: 1, lastErrorCode: "notify_refused" });
      expect(warn.mock.calls.flat().join("\n")).not.toContain("CANARY-TITLE");
      expect(errSpy.mock.calls.flat().join("\n")).not.toContain("CANARY-TITLE");
    } finally {
      warn.mockRestore();
    }
  });

  it("a job that carries no valid token fails permanently instead of guessing", async () => {
    const m = await seed();
    const job = await db.meetingJob.create({
      data: { kind: "meeting_reminder", meetingId: m.id, attemptId: "middle:garbage", maxAttempts: 6, runAfter: START },
    });
    const api = fakeNotifyApi();
    await runDue(api.deliver, START);
    expect((await db.meetingJob.findUniqueOrThrow({ where: { id: job.id } })).lastErrorCode).toBe("bad_reminder_job");
    expect(api.posts).toHaveLength(0);
  });
});

describe("the wired handler", () => {
  it("is the real handler, not the T8 stub", async () => {
    const { handlers } = await import("../jobs/handlers");
    const { meetingReminder } = await import("../jobs/handlers/meetingReminder");
    expect(handlers.meeting_reminder).toBe(meetingReminder);
  });
});

/** A hand-made claim for calling the handler directly (the runner makes the real ones). */
function ctxFor(job: { id: string; meetingId: string | null; attemptId: string | null }): JobContext {
  return {
    job: { id: job.id, kind: "meeting_reminder", meetingId: job.meetingId, summaryId: null, noticeId: null, attemptId: job.attemptId, attempts: 1, maxAttempts: 6 },
    attemptId: job.attemptId,
    attempt: 1,
    signal: new AbortController().signal,
    commit: async (fn) => db.$transaction(async (tx) => ({ committed: true, value: await fn(tx) }) as const),
  };
}
