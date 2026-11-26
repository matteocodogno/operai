import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setUserStatusDepsForTests } from "../lib/userStatus";
import { createCalendarKit } from "../test-support/calendarKit";
import { fakeUsersStatusToken, startFakeUserStatus } from "../test-support/testAuth";

// AC-10.1, AC-10.2, AC-10.3, A7, PA-2 (specs/20261126-meeting-scheduling T28; plan § Reminders, deactivation): the `calendar_deactivation` pass over
// the real Postgres, with the fake Google behind the real CalendarAccess, the fake crm host, the fake activities-api and a fake of auth's
// `POST /system/users/status` on 127.0.0.1. Nothing here reaches Google or any network but 127.0.0.1.

const kit = await createCalendarKit();
// The calendar modules pull in the JWT middleware: they load after the kit installed the auth mocks.
const { runDeactivation, EVENT_LEFT_TO_GOOGLE, DeactivationIncomplete } = await import("./deactivation");
const { setCalendarSwitchForTests } = await import("./featureSwitch");
const { maintainChannels } = await import("./channels");
const { calendarDeactivation } = await import("../jobs/handlers/calendarDeactivation");
const { createRunner } = await import("../jobs/runner");
const { SINGLETON_INTERVAL_MS, RETRY_AFTER_FAILURE_MS } = await import("../jobs/singletons");
const { db } = await import("../lib/db");

const auth = startFakeUserStatus();
afterAll(async () => {
  await auth.stop();
  setUserStatusDepsForTests(null);
});

type Json = Record<string, any>;
const json = async (res: Response): Promise<Json> => (await res.json()) as Json;
const HOUR = 3_600_000;
const MINUTE = 60_000;

let logged: string[];
let spies: ReturnType<typeof spyOn>[];
beforeEach(async () => {
  await kit.reset();
  auth.reset();
  setUserStatusDepsForTests({
    baseUrl: auth.url,
    tokens: {
      async getToken() {
        return fakeUsersStatusToken();
      },
      invalidate() {},
    },
  });
  logged = [];
  const capture = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
  spies = [
    spyOn(console, "warn").mockImplementation(capture),
    spyOn(console, "error").mockImplementation(capture),
    spyOn(console, "log").mockImplementation(capture),
  ];
});
afterEach(() => {
  spies.forEach((s) => s.mockRestore());
  kit.reactivate("ann");
});

/** Forget what Google / the host were asked so far (the arrays are the fakes' own logs, readonly in their types). */
const forgetGoogle = (): void => void ((kit.google.calls as unknown[]).length = 0);
const forgetNotices = (): void => void ((kit.fake.notices as unknown[]).length = 0);

const row = (id: string) => kit.db.meeting.findUniqueOrThrow({ where: { id } });
const eventRow = (id: string) => kit.db.calendarEvent.findUniqueOrThrow({ where: { meetingId: id } });
const deletes = () => kit.google.callsOf("deleteEvent");
const eventsOf = (user = "ann") => kit.google.eventsOf(`${user}@x.test`);
const live = (user = "ann") => eventsOf(user).filter((e) => e.status === "confirmed");
const leftLines = () => logged.filter((l) => l.includes(EVENT_LEFT_TO_GOOGLE));
const sentEvents = () => kit.fake.notices.map((n) => (n.body as Json)["event"]);

/** A scheduled meeting of `sub`: online, English, tomorrow for an hour (the route makes it, the fake Google holds its event). */
const schedule = (over: Record<string, unknown> = {}, sub = "ann") => kit.scheduled(over, sub);

async function makePast(id: string): Promise<void> {
  await kit.db.meeting.update({ where: { id }, data: { startsAt: new Date(Date.now() - 3 * HOUR), plannedEndsAt: new Date(Date.now() - 2 * HOUR) } });
}

/** Everything a pass that must change nothing leaves as it was. */
async function snapshot(id: string) {
  return {
    meeting: await row(id),
    event: await eventRow(id),
    hostNotices: await kit.db.hostNotice.count(),
    taskNotices: await kit.db.taskMeetingNotice.count(),
    sent: kit.fake.notices.length,
    google: structuredClone(eventsOf()),
  };
}

describe("a deleted creator's future scheduled drafts are cancelled (AC-10.1, AC-10.2)", () => {
  it("each one becomes cancelled via deactivation, its event is deleted with sendUpdates=all as the stored organiser, the version moves and no lease is left", async () => {
    const a = await schedule();
    const b = await schedule({ title: "Second call" });
    auth.setStatus("ann", "deleted");
    const stored = await eventRow(a.id);
    const before = Date.now();

    const summary = await runDeactivation();
    expect(summary).toEqual({ creators: 1, cancelled: 2, leftToGoogle: 0, retry: 0 });

    for (const id of [a.id, b.id]) {
      const meeting = await row(id);
      expect(meeting).toMatchObject({ status: "cancelled", cancelledVia: "deactivation", scheduleVersion: 1 });
      expect(meeting.cancelledAt!.getTime()).toBeGreaterThanOrEqual(before - 1000);
      expect((await eventRow(id)).writeLeaseUntil).toBeNull();
    }
    expect(deletes()).toHaveLength(2);
    expect(deletes().map((c) => c.eventId).sort()).toEqual([stored.googleEventId, (await eventRow(b.id)).googleEventId].sort());
    for (const c of deletes()) expect(c).toMatchObject({ subject: "ann@x.test", calendarId: "primary", sendUpdates: "all" });
    // nothing but the deletes was asked of Google
    expect(kit.google.calls.filter((c) => c.method !== "insertEvent" && c.method !== "deleteEvent")).toHaveLength(0);
    expect(live()).toHaveLength(0);
    expect(leftLines()).toHaveLength(0);
  });

  it("the host is told `cancelled` (until delivered, no title, no start) and the origin task's line is marked cancelled (AC-10.2, AC-6.5, AC-6.6)", async () => {
    kit.activities.setTask({ id: "t1", kind: "pre_sales", deal: { id: "d1" } });
    const view = await kit.scheduled({ originTaskId: "t1" });
    auth.setStatus("ann", "deleted");
    kit.fake.mode.notices = { status: 503 };
    try {
      await runDeactivation();
    } finally {
      kit.fake.mode.notices = {};
    }
    // the host is down: the row stays, until delivered, with its retry job
    const pending = await kit.db.hostNotice.findMany({ where: { event: "cancelled" } });
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ policy: "until_delivered", title: null, startsAt: null, meetingId: view.id });
    expect(await kit.db.meetingJob.count({ where: { kind: "deliver_host_notice", noticeId: pending[0]!.id } })).toBe(1);

    const outbox = await kit.db.taskMeetingNotice.findMany({ orderBy: { seq: "asc" } });
    expect(outbox.map((r) => [r.seq, r.event, r.cancelled])).toEqual([
      [1, "linked", false],
      [2, "cancelled", true],
    ]);
    expect(outbox[1]!.plannedStart!.toISOString()).toBe(view.schedule.plannedStart);
    expect(await kit.db.meetingJob.count({ where: { kind: "deliver_task_notice", noticeId: outbox[1]!.id } })).toBe(1);
  });

  it("a host that is up gets the `cancelled` notice once, with the meeting id, the entity and no title", async () => {
    const view = await schedule();
    auth.setStatus("ann", "deleted");
    await runDeactivation();
    expect(sentEvents()).toEqual(["linked", "cancelled"]);
    const sent = kit.fake.notices[1]!.body as Json;
    expect(sent).toMatchObject({ event: "cancelled", meeting: { id: view.id }, entity: { type: "deal", id: "d1" } });
    expect(sent["meeting"]["title"] ?? null).toBeNull();
    expect(JSON.stringify(sent)).not.toContain("Quarterly review");
    expect(await kit.db.hostNotice.count()).toBe(0);
  });

  it("a meeting with no origin task writes no task notice; one with no host writes no host notice", async () => {
    const view = await schedule();
    await kit.db.meeting.update({ where: { id: view.id }, data: { hostApp: null, hostEntityType: null, hostEntityId: null } });
    auth.setStatus("ann", "deleted");
    await runDeactivation();
    expect((await row(view.id)).status).toBe("cancelled");
    expect(await kit.db.taskMeetingNotice.count()).toBe(0);
    expect(await kit.db.hostNotice.count()).toBe(0);
  });

  it("the channel is stopped: the wake-up is asked, and the channel pass then stops the channel of an organiser with nothing left to follow", async () => {
    await schedule();
    const webhookUrl = "https://meetings-api.test.example/google/calendar/v1/notifications";
    await maintainChannels({ webhookUrl });
    expect(kit.google.channels("ann@x.test")).toHaveLength(1);
    expect(await kit.db.calendarChannel.count({ where: { state: "active" } })).toBe(1);

    await kit.db.meetingJob.deleteMany({ where: { kind: "calendar_channels" } });
    auth.setStatus("ann", "deleted");
    await runDeactivation();
    expect(await kit.db.meetingJob.count({ where: { kind: "calendar_channels" } })).toBe(1);

    await maintainChannels({ webhookUrl });
    expect(kit.google.channels("ann@x.test")).toHaveLength(0);
    expect(await kit.db.calendarChannel.count()).toBe(0);
  });

  it("the other creators are asked about but their meetings are untouched: only `deleted` acts (`active`, `unknown`)", async () => {
    const mine = await schedule({}, "ann");
    const bobs = await schedule({}, "bob");
    const carls = await schedule({}, "carl");
    auth.setStatus("ann", "deleted");
    auth.setStatus("bob", "active");
    auth.setStatus("carl", "unknown");
    const summary = await runDeactivation();
    expect(summary).toMatchObject({ creators: 3, cancelled: 1 });
    expect((await row(mine.id)).status).toBe("cancelled");
    expect((await row(bobs.id)).status).toBe("draft");
    expect((await row(carls.id)).status).toBe("draft");
    expect(deletes()).toHaveLength(1);
    expect(kit.google.eventsOf("bob@x.test").every((e) => e.status === "confirmed")).toBe(true);
  });

  it("each distinct creator is asked once, however many meetings they have, in one request of ids only", async () => {
    await schedule();
    await schedule();
    await schedule({}, "bob");
    await runDeactivation();
    expect(auth.calls).toHaveLength(1);
    expect([...auth.calls[0]!.ids!].sort()).toEqual(["ann", "bob"]);
    expect(auth.calls[0]).toMatchObject({ sub: "system:meetings-api", scope: "users.status.read" });
  });
});

describe("only future scheduled drafts are cancelled; every other meeting stays as it is and frozen (AC-10.2)", () => {
  it("a past draft, a non-draft scheduled meeting, an unscheduled draft and an already cancelled one: no Google call, nothing written, and creator is not even asked about", async () => {
    const past = await schedule();
    await makePast(past.id);
    const ready = await schedule();
    await kit.db.meeting.update({ where: { id: ready.id }, data: { status: "ready" } });
    const unscheduled = await kit.seedDraft({}, []);
    const cancelled = await schedule();
    expect((await kit.cancel("ann", cancelled.id)).status).toBe(200);
    // the creator's own cancel made its Google calls: only what follows counts
    forgetGoogle();
    forgetNotices();
    auth.setStatus("ann", "deleted");

    const before = await Promise.all([past.id, ready.id, unscheduled.id, cancelled.id].map((id) => kit.db.meeting.findUniqueOrThrow({ where: { id } })));
    const summary = await runDeactivation();
    expect(summary).toEqual({ creators: 0, cancelled: 0, leftToGoogle: 0, retry: 0 });
    expect(auth.calls).toHaveLength(0);
    expect(kit.google.calls).toHaveLength(0);
    expect(kit.fake.notices).toHaveLength(0);
    const after = await Promise.all([past.id, ready.id, unscheduled.id, cancelled.id].map((id) => kit.db.meeting.findUniqueOrThrow({ where: { id } })));
    expect(after).toEqual(before);
    expect(after.map((m) => m.status)).toEqual(["draft", "ready", "draft", "cancelled"]);
    expect(after[3]!.cancelledVia).toBe("creator");
  });

  it("with a future draft beside them the others are still untouched, and the deactivated creator's writes on them are 403 frozen (AC-5.11)", async () => {
    const future = await schedule();
    const past = await schedule();
    await makePast(past.id);
    const ready = await schedule();
    await kit.db.meeting.update({ where: { id: ready.id }, data: { status: "ready" } });
    forgetGoogle();
    auth.setStatus("ann", "deleted");
    const pastBefore = await snapshot(past.id);
    const readyBefore = await row(ready.id);

    expect(await runDeactivation()).toMatchObject({ cancelled: 1 });
    expect((await row(future.id)).status).toBe("cancelled");
    expect(deletes()).toHaveLength(1);
    expect(deletes()[0]!.eventId).toBe((await eventRow(future.id)).googleEventId);
    expect(await row(ready.id)).toEqual(readyBefore);
    expect((await snapshot(past.id)).meeting).toEqual(pastBefore.meeting);
    expect((await snapshot(past.id)).event).toEqual(pastBefore.event);

    // `auth` now reports the account as deactivated: a write on the meetings left over is refused as today
    kit.deactivate("ann");
    for (const id of [past.id, ready.id]) {
      const res = await kit.cancel("ann", id);
      expect([res.status, (await json(res))["code"]]).toEqual([403, "frozen"]);
    }
    const patch = await kit.call("ann", "PATCH", `/meetings/${past.id}`, { title: "x" });
    expect([patch.status, (await json(patch))["code"]]).toEqual([403, "frozen"]);
    expect((await row(past.id)).status).toBe("draft");
  });

  it("a meeting whose planned start has passed since the creator list was read is not touched", async () => {
    const view = await schedule();
    auth.setStatus("ann", "deleted");
    // the clock of the pass is after the planned start: the meeting is not in the future any more
    const summary = await runDeactivation({ now: () => new Date(Date.now() + 3 * 24 * HOUR) });
    expect(summary.cancelled).toBe(0);
    expect((await row(view.id)).status).toBe("draft");
    expect(kit.google.calls.filter((c) => c.method === "deleteEvent")).toHaveLength(0);
  });
});

describe("a creator whose Google account can no longer be acted on (A7, PA-2)", () => {
  for (const failure of ["not_available", "refused"] as const) {
    it(`${failure}: still cancelled, no retry, the event is left to Google, one administrator line with the meeting id only, and the notices go`, async () => {
      kit.activities.setTask({ id: "t1", kind: "pre_sales", deal: { id: "d1" } });
      const view = await kit.scheduled({ originTaskId: "t1" });
      const stored = await eventRow(view.id);
      auth.setStatus("ann", "deleted");
      kit.google.inject("deleteEvent", failure, "ann@x.test");

      const summary = await runDeactivation();
      expect(summary).toEqual({ creators: 1, cancelled: 1, leftToGoogle: 1, retry: 0 });
      expect(await row(view.id)).toMatchObject({ status: "cancelled", cancelledVia: "deactivation", scheduleVersion: 1 });
      expect((await eventRow(view.id)).writeLeaseUntil).toBeNull();
      // exactly one delete, never repeated; the event is still there in Google (left to it)
      expect(deletes()).toHaveLength(1);
      expect(deletes()[0]!.injected).toBe(failure);
      expect(live()).toHaveLength(1);

      expect(leftLines()).toEqual([`${EVENT_LEFT_TO_GOOGLE} meeting=${view.id}`]);
      expect(sentEvents()).toEqual(["linked", "cancelled"]);
      expect((await kit.db.taskMeetingNotice.findMany({ orderBy: { seq: "asc" } })).map((r) => r.event)).toEqual(["linked", "cancelled"]);

      // the next run has nothing to do: not asked, not retried, the line is not written twice
      const again = await runDeactivation();
      expect(again).toMatchObject({ creators: 0, cancelled: 0 });
      expect(deletes()).toHaveLength(1);
      expect(leftLines()).toHaveLength(1);
      expect(stored.googleEventId).toBeTruthy();
    });
  }

  it("the line carries no address, title or creator, and nothing else in the logs does either", async () => {
    const view = await schedule({ title: "Confidential renewal" });
    auth.setStatus("ann", "deleted");
    kit.google.inject("deleteEvent", "not_available");
    await runDeactivation();
    const text = logged.join("\n");
    expect(leftLines()[0]!.replace(view.id, "<id>")).toBe(`${EVENT_LEFT_TO_GOOGLE} meeting=<id>`);
    for (const secret of ["ann@x.test", "x.test", "Confidential renewal", fakeUsersStatusToken(), (await eventRow(view.id)).googleEventId]) {
      expect(text).not.toContain(secret);
    }
  });

  it("an organiser address outside the allowed domain: no Google call at all, cancelled anyway, event left to Google", async () => {
    const view = await schedule();
    await kit.db.calendarEvent.update({ where: { meetingId: view.id }, data: { organiserEmail: "ann@elsewhere.example" } });
    forgetGoogle();
    auth.setStatus("ann", "deleted");
    expect(await runDeactivation()).toMatchObject({ cancelled: 1, leftToGoogle: 1, retry: 0 });
    expect(kit.google.calls).toHaveLength(0);
    expect((await row(view.id)).status).toBe("cancelled");
    expect(leftLines()).toHaveLength(1);
  });

  it("an event that is already gone in Google (404 / 410) counts as done: cancelled, no administrator line", async () => {
    const view = await schedule();
    // the guests' event was deleted by hand: the fake answers gone to a second delete
    await kit.google.deleteEvent("ann@x.test", (await eventRow(view.id)).googleEventId, "none");
    auth.setStatus("ann", "deleted");
    expect(await runDeactivation()).toMatchObject({ cancelled: 1, leftToGoogle: 0, retry: 0 });
    expect((await row(view.id)).cancelledVia).toBe("deactivation");
    expect(leftLines()).toHaveLength(0);
  });
});

describe("a transient failure is left for the next run (A3)", () => {
  it("Google unavailable: the meeting stays `draft` with no lease and no notice, the pass reports retry, and the next run cancels it", async () => {
    const view = await schedule();
    auth.setStatus("ann", "deleted");
    forgetNotices();
    kit.google.inject("deleteEvent", "unavailable", "ann@x.test");

    expect(await runDeactivation()).toEqual({ creators: 1, cancelled: 0, leftToGoogle: 0, retry: 1 });
    expect(await row(view.id)).toMatchObject({ status: "draft", cancelledVia: null, scheduleVersion: 0 });
    expect((await eventRow(view.id)).writeLeaseUntil).toBeNull();
    expect(await kit.db.taskMeetingNotice.count()).toBe(0);
    expect(kit.fake.notices).toHaveLength(0);
    expect(live()).toHaveLength(1);

    expect(await runDeactivation()).toEqual({ creators: 1, cancelled: 1, leftToGoogle: 0, retry: 0 });
    expect(await row(view.id)).toMatchObject({ status: "cancelled", cancelledVia: "deactivation" });
    expect(deletes()).toHaveLength(2);
    expect(live()).toHaveLength(0);
  });

  it("one meeting failing does not stop the others of the pass", async () => {
    const a = await schedule();
    const b = await schedule({ title: "Second call" });
    auth.setStatus("ann", "deleted");
    kit.google.inject("deleteEvent", "unavailable", "ann@x.test");
    const summary = await runDeactivation();
    expect(summary).toMatchObject({ cancelled: 1, retry: 1 });
    expect([(await row(a.id)).status, (await row(b.id)).status].sort()).toEqual(["cancelled", "draft"]);
  });

  it("the delete landed but the answer was lost: the next run finds it gone and cancels, with no administrator line", async () => {
    const view = await schedule();
    auth.setStatus("ann", "deleted");
    kit.google.inject("deleteEvent", "committed-then-timeout", "ann@x.test");
    expect(await runDeactivation()).toMatchObject({ cancelled: 0, retry: 1 });
    expect((await row(view.id)).status).toBe("draft");
    expect(live()).toHaveLength(0);
    expect(await runDeactivation()).toMatchObject({ cancelled: 1, leftToGoogle: 0, retry: 0 });
    expect((await row(view.id)).cancelledVia).toBe("deactivation");
    expect(leftLines()).toHaveLength(0);
  });

  it("a write in flight (a live lease) is not raced: no Google call, left for the next run; once the lease has expired it is cancelled", async () => {
    const view = await schedule();
    auth.setStatus("ann", "deleted");
    await kit.db.calendarEvent.update({ where: { meetingId: view.id }, data: { writeLeaseUntil: new Date(Date.now() + 25_000) } });
    forgetGoogle();
    expect(await runDeactivation()).toMatchObject({ cancelled: 0, retry: 1 });
    expect(kit.google.calls).toHaveLength(0);
    expect((await row(view.id)).status).toBe("draft");

    await kit.db.calendarEvent.update({ where: { meetingId: view.id }, data: { writeLeaseUntil: new Date(Date.now() - 1_000) } });
    expect(await runDeactivation()).toMatchObject({ cancelled: 1, retry: 0 });
    expect((await row(view.id)).status).toBe("cancelled");
  });

  it("two passes at once cancel a meeting once: one Google delete, one host notice, one task notice", async () => {
    kit.activities.setTask({ id: "t1", kind: "pre_sales", deal: { id: "d1" } });
    const view = await kit.scheduled({ originTaskId: "t1" });
    auth.setStatus("ann", "deleted");
    const [x, y] = await Promise.all([runDeactivation(), runDeactivation()]);
    expect(x.cancelled + y.cancelled).toBe(1);
    expect(deletes()).toHaveLength(1);
    expect(sentEvents().filter((e) => e === "cancelled")).toHaveLength(1);
    expect((await kit.db.taskMeetingNotice.findMany()).filter((r) => r.event === "cancelled")).toHaveLength(1);
    expect(await row(view.id)).toMatchObject({ status: "cancelled", scheduleVersion: 1 });
  });

  it("a creator that cancelled it meanwhile (the creator's own cancel wins the lease): nothing is cancelled twice", async () => {
    const view = await schedule();
    expect((await kit.cancel("ann", view.id)).status).toBe(200);
    auth.setStatus("ann", "deleted");
    forgetGoogle();
    expect(await runDeactivation()).toMatchObject({ creators: 0 });
    expect(kit.google.calls).toHaveLength(0);
    expect((await row(view.id)).cancelledVia).toBe("creator");
  });
});

describe("auth cannot answer: nothing changes (AC-10.1, R10)", () => {
  for (const mode of ["down", "rate_limited", "malformed", "bad_status"] as const) {
    it(`auth ${mode}: no meeting, notice or event changes; the pass reports retry`, async () => {
      const view = await schedule();
      auth.mode = mode;
      forgetGoogle();
      const before = await snapshot(view.id);
      expect(await runDeactivation()).toEqual({ creators: 1, cancelled: 0, leftToGoogle: 0, retry: 1 });
      expect(await snapshot(view.id)).toEqual(before);
      expect(kit.google.calls).toHaveLength(0);
    });
  }

  it("no service credential configured: the same, with no request to auth", async () => {
    const view = await schedule();
    setUserStatusDepsForTests({ baseUrl: auth.url, tokens: null });
    expect(await runDeactivation()).toMatchObject({ cancelled: 0, retry: 1 });
    expect(auth.calls).toHaveLength(0);
    expect((await row(view.id)).status).toBe("draft");
  });

  it("a partial answer is acted on for what it said, and the rest is left for the next run", async () => {
    const a = await schedule({}, "ann");
    const b = await schedule({}, "bob");
    const summary = await runDeactivation({
      statuses: async () => ({ statuses: new Map([["ann", "deleted" as const]]), complete: false, failure: "unavailable" as const }),
    });
    expect(summary).toMatchObject({ cancelled: 1, retry: 1 });
    expect((await row(a.id)).status).toBe("cancelled");
    expect((await row(b.id)).status).toBe("draft");
  });

  it("with the calendar switched off the pass does nothing and asks nobody", async () => {
    const view = await schedule();
    auth.setStatus("ann", "deleted");
    setCalendarSwitchForTests(false);
    try {
      expect(await runDeactivation()).toEqual({ creators: 0, cancelled: 0, leftToGoogle: 0, retry: 0 });
    } finally {
      setCalendarSwitchForTests(true);
    }
    expect(auth.calls).toHaveLength(0);
    expect((await row(view.id)).status).toBe("draft");
  });
});

describe("reactivation never un-cancels (AC-10.3)", () => {
  it("auth says `active` again: the cancelled meetings stay cancelled, nothing is asked of Google, and a new meeting of theirs is theirs", async () => {
    const view = await schedule();
    auth.setStatus("ann", "deleted");
    await runDeactivation();
    const cancelledAt = (await row(view.id)).cancelledAt;
    forgetGoogle();
    forgetNotices();

    auth.setStatus("ann", "active");
    const fresh = await schedule({ title: "After coming back" });
    forgetGoogle();
    forgetNotices();
    expect(await runDeactivation()).toMatchObject({ creators: 1, cancelled: 0, retry: 0 });
    expect(await row(view.id)).toMatchObject({ status: "cancelled", cancelledVia: "deactivation", cancelledAt });
    expect((await row(fresh.id)).status).toBe("draft");
    expect(kit.google.calls.filter((c) => c.method === "deleteEvent")).toHaveLength(0);
    expect(kit.fake.notices).toHaveLength(0);
    // and it is still terminal for the creator
    const res = await kit.cancel("ann", view.id);
    expect([res.status, (await json(res))["code"]]).toEqual([409, "already_cancelled"]);
    expect((await kit.call("ann", "PATCH", `/meetings/${view.id}/schedule`, kit.formBody(), { "If-Match": '"s1"' })).status).toBeGreaterThanOrEqual(400);
    expect((await row(view.id)).status).toBe("cancelled");
  });
});

describe("the singleton: cadence and the closed outcome", () => {
  it("runs at least every 20 minutes (AC-10.1's hour keeps two retries) and retries a failed pass sooner", () => {
    expect(SINGLETON_INTERVAL_MS.calendar_deactivation).toBeLessThanOrEqual(20 * MINUTE);
    expect(RETRY_AFTER_FAILURE_MS).toBeLessThan(SINGLETON_INTERVAL_MS.calendar_deactivation);
  });

  async function runJob(): Promise<Awaited<ReturnType<typeof db.meetingJob.findFirstOrThrow>>> {
    await db.$executeRawUnsafe('TRUNCATE "meeting_job" CASCADE');
    const job = await db.meetingJob.create({ data: { kind: "calendar_deactivation", maxAttempts: 3 } });
    const runner = createRunner({ db, handlers: { calendar_deactivation: calendarDeactivation }, listenUrl: null, idlePollMs: 60_000 });
    try {
      await runner.tick();
      for (let i = 0; i < 200 && (runner.running() > 0 || (await db.meetingJob.findUniqueOrThrow({ where: { id: job.id } })).state === "running"); i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      await new Promise((r) => setTimeout(r, 30));
    } finally {
      await runner.stop(1_000);
    }
    return db.meetingJob.findUniqueOrThrow({ where: { id: job.id } });
  }

  it("a clean pass puts the same job back 20 minutes on; the job really cancels", async () => {
    const view = await schedule();
    auth.setStatus("ann", "deleted");
    const at = Date.now();
    const job = await runJob();
    expect(job).toMatchObject({ state: "queued", kind: "calendar_deactivation", lastErrorCode: null });
    expect(job.runAfter.getTime() - at).toBeGreaterThan(SINGLETON_INTERVAL_MS.calendar_deactivation - 10_000);
    expect(job.runAfter.getTime() - at).toBeLessThanOrEqual(SINGLETON_INTERVAL_MS.calendar_deactivation + 10_000);
    expect((await row(view.id)).cancelledVia).toBe("deactivation");
  });

  it("an incomplete pass (auth down) puts it back in 5 minutes with the closed code DeactivationIncomplete", async () => {
    await schedule();
    auth.mode = "down";
    const at = Date.now();
    const job = await runJob();
    expect(job).toMatchObject({ state: "queued", lastErrorCode: "DeactivationIncomplete" });
    expect(job.runAfter.getTime() - at).toBeLessThanOrEqual(RETRY_AFTER_FAILURE_MS + 10_000);
    expect(job.runAfter.getTime() - at).toBeGreaterThan(RETRY_AFTER_FAILURE_MS - 10_000);
    expect(new DeactivationIncomplete().name).toBe("DeactivationIncomplete");
  });
});

describe("the source", () => {
  const code = readFileSync(join(import.meta.dir, "deactivation.ts"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

  it("asks Google only as the stored organiser, in the exact form the static rule reads, and never as a request", () => {
    expect(code).toContain("getCalendarAccess().forOrganiser(event.organiserEmail)");
    expect(code).not.toMatch(/forRequest|forCaller/);
  });

  it("every status change takes the meeting's lock first and is the one transaction", () => {
    expect(code.indexOf("lockMeeting(tx, meetingId)")).toBeGreaterThan(-1);
    expect(code.indexOf("lockMeeting(tx, meetingId)")).toBeLessThan(code.indexOf('status: "cancelled"'));
    expect(code).toContain('cancelledVia: "deactivation"');
  });
});
