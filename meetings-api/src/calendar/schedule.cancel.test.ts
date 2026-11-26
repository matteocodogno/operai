import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { db as appDb } from "../lib/db";
import { KIT_DOMAIN, createCalendarKit } from "../test-support/calendarKit";

// AC-4.3, AC-4.4, AC-4.7, AC-6.5, AC-6.6, AC-9.3, A3, A8, D14 (specs/20261126-meeting-scheduling T20; plan § Atomicity of create and change →
// Cancel): `POST /meetings/{id}/cancel` and the scheduled branch of `DELETE /meetings/{id}` through the real app over the real Postgres, with
// the fake Google behind the real CalendarAccess, the fake crm host, the fake activities-api and the fake auth directory. Nothing here reaches
// Google or any network but 127.0.0.1. What it proves: the event is cancelled first with `sendUpdates=all` and 404 / 410 count as done; every
// failure leaves the meeting (and, for a delete, everything of it) as it was; no Google call is made for a past, non-draft or cancelled
// meeting; the creator acts as the caller, an erase holder as the stored organiser; the host and task notices; reminders do nothing after.

const kit = await createCalendarKit();
// The calendar modules pull in the JWT middleware: they load after the kit installed the auth mocks.
const { setCalendarSwitchForTests } = await import("./featureSwitch");
const { createCalendarAccess, setCalendarAccessForTests } = await import("./access");
const { createMeetingReminder } = await import("../jobs/handlers/meetingReminder");

type Json = Record<string, any>;
const json = async (res: Response): Promise<Json> => (await res.json()) as Json;

let logged: string[];
let spies: ReturnType<typeof spyOn>[];
beforeEach(async () => {
  await kit.reset();
  kit.grant("eraser", "erase");
  logged = [];
  const capture = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
  spies = [
    spyOn(console, "warn").mockImplementation(capture),
    spyOn(console, "error").mockImplementation(capture),
    spyOn(console, "log").mockImplementation(capture),
  ];
});
afterEach(() => spies.forEach((s) => s.mockRestore()));

const HOUR = 3_600_000;
const eventsOf = (user = "ann") => kit.google.eventsOf(`${user}@x.test`);
const live = (user = "ann") => eventsOf(user).filter((e) => e.status === "confirmed");
const deletes = () => kit.google.callsOf("deleteEvent");
const row = (id: string) => kit.db.meeting.findUniqueOrThrow({ where: { id } });
const eventRow = (id: string) => kit.db.calendarEvent.findUniqueOrThrow({ where: { meetingId: id } });
const count = (id: string) => kit.db.meeting.count({ where: { id } });
const cancel = (id: string, sub: string | null = "ann") => kit.cancel(sub, id);
const del = (id: string, sub = "ann") => kit.call(sub, "DELETE", `/meetings/${id}`);
const noGoogleWrites = () => kit.google.calls.filter((c) => c.method !== "insertEvent");

/** A scheduled meeting of `ann`'s: online, English, tomorrow for an hour, no other participant, version 0. */
const schedule = (over: Record<string, unknown> = {}) => kit.scheduled(over);

/** Moves the meeting's planned time into the past (the event in Google stays as it is). */
async function makePast(id: string): Promise<void> {
  await kit.db.meeting.update({ where: { id }, data: { startsAt: new Date(Date.now() - 3 * HOUR), plannedEndsAt: new Date(Date.now() - 2 * HOUR) } });
}

/** Everything a refused cancel must leave as it was. */
async function snapshot(id: string) {
  return {
    meeting: await row(id),
    event: await eventRow(id),
    participants: await kit.db.meetingParticipant.count({ where: { meetingId: id } }),
    reminders: await kit.db.meetingJob.count({ where: { kind: "meeting_reminder" } }),
    hostNotices: await kit.db.hostNotice.count(),
    taskNotices: await kit.db.taskMeetingNotice.count(),
    sent: kit.fake.notices.length,
    google: structuredClone(eventsOf()),
  };
}

describe("the creator cancels a scheduled draft (AC-4.3, D14)", () => {
  it("200 and a `s1` ETag; the event is deleted with sendUpdates=all as the creator; the meeting is cancelled via creator and keeps its calendar row", async () => {
    const view = await schedule();
    const stored = await eventRow(view.id);
    const before = new Date();
    const res = await cancel(view.id);
    expect(res.status).toBe(200);
    expect(res.headers.get("ETag")).toBe('"s1"');
    const body = await json(res);
    expect(body).toMatchObject({ id: view.id, status: "cancelled", scheduled: true, schedule: { version: 1 }, cancelled: { via: "creator" } });
    expect(Date.parse(body["cancelled"].at)).toBeGreaterThanOrEqual(before.getTime() - 1000);
    // every `can.*` is false for a cancelled meeting, but the creator's delete (AC-4.7)
    expect(body["can"]).toMatchObject({ deleteMeeting: true, cancel: false, editSchedule: false });

    expect(deletes()).toHaveLength(1);
    expect(deletes()[0]).toMatchObject({ subject: "ann@x.test", calendarId: "primary", eventId: stored.googleEventId, sendUpdates: "all" });
    expect(kit.google.calls.filter((c) => c.method !== "insertEvent" && c.method !== "deleteEvent")).toHaveLength(0);
    expect(live()).toHaveLength(0);
    expect(eventsOf()[0]!.status).toBe("cancelled");

    const meeting = await row(view.id);
    expect(meeting).toMatchObject({ status: "cancelled", cancelledVia: "creator", scheduleVersion: 1 });
    expect(meeting.cancelledAt).not.toBeNull();
    // the row stays (a cancelled meeting is still a scheduled one), no lease is left
    expect((await eventRow(view.id)).writeLeaseUntil).toBeNull();
    expect(await kit.db.meetingParticipant.count({ where: { meetingId: view.id } })).toBe(0);
  });

  it("the host is told `cancelled` (id, event and creator only: no title, no start; AC-6.5) and the row is gone once delivered", async () => {
    const view = await schedule();
    expect((await cancel(view.id)).status).toBe(200);
    expect(kit.fake.notices.map((n) => (n.body as Json)["event"])).toEqual(["linked", "cancelled"]);
    const sent = kit.fake.notices[1]!.body as Json;
    expect(sent).toMatchObject({ seq: 2, event: "cancelled", meeting: { id: view.id }, entity: { type: "deal", id: "d1" } });
    expect(sent["meeting"]["title"] ?? null).toBeNull();
    expect(sent["meeting"]["startsAt"] ?? null).toBeNull();
    expect(JSON.stringify(sent)).not.toContain("Quarterly review");
    expect(await kit.db.hostNotice.count()).toBe(0);
  });

  it("a host that is down does not undo it: the cancelled notice stays until-delivered, with its retry job (AC-6.5)", async () => {
    const view = await schedule();
    kit.fake.mode.notices = { status: 503 };
    try {
      expect((await cancel(view.id)).status).toBe(200);
    } finally {
      kit.fake.mode.notices = {};
    }
    expect((await row(view.id)).status).toBe("cancelled");
    const pending = await kit.db.hostNotice.findMany({ where: { event: "cancelled" } });
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ policy: "until_delivered", title: null, startsAt: null });
    expect(await kit.db.meetingJob.count({ where: { kind: "deliver_host_notice", noticeId: pending[0]!.id } })).toBe(1);
  });

  it("an origin task's line is marked cancelled (T13): the outbox row has `cancelled: true`, the same planned start and the next seq, and its delivery job is queued (AC-6.6)", async () => {
    kit.activities.setTask({ id: "t1", kind: "pre_sales", deal: { id: "d1" } });
    const view = await kit.scheduled({ originTaskId: "t1" });
    expect((await cancel(view.id)).status).toBe(200);
    const outbox = await kit.db.taskMeetingNotice.findMany({ orderBy: { seq: "asc" } });
    expect(outbox.map((r) => [r.seq, r.event, r.cancelled])).toEqual([
      [1, "linked", false],
      [2, "cancelled", true],
    ]);
    expect(outbox[1]!.plannedStart!.toISOString()).toBe(view.schedule.plannedStart);
    expect(await kit.db.meetingJob.count({ where: { kind: "deliver_task_notice", noticeId: outbox[1]!.id } })).toBe(1);
  });

  it("a meeting with no origin task writes no task notice; one with no host writes no host notice", async () => {
    const view = await schedule();
    await kit.db.meeting.update({ where: { id: view.id }, data: { hostApp: null, hostEntityType: null, hostEntityId: null } });
    expect((await cancel(view.id)).status).toBe(200);
    expect(await kit.db.taskMeetingNotice.count()).toBe(0);
    expect(await kit.db.hostNotice.count()).toBe(0);
  });

  it("the channel wake-up (T24) is asked after the commit", async () => {
    const view = await schedule();
    await kit.db.meetingJob.deleteMany({ where: { kind: "calendar_channels" } });
    expect((await cancel(view.id)).status).toBe(200);
    expect(await kit.db.meetingJob.count({ where: { kind: "calendar_channels" } })).toBe(1);
  });

  it("the reminders already queued do nothing after a cancel (AC-9.3)", async () => {
    const view = await schedule();
    const jobs = await kit.db.meetingJob.findMany({ where: { kind: "meeting_reminder", meetingId: view.id } });
    expect(jobs).toHaveLength(2);
    expect((await cancel(view.id)).status).toBe(200);

    const delivered: string[] = [];
    const handler = createMeetingReminder({
      // Long after everything is due: only the cancellation can keep them silent.
      now: () => new Date(Date.parse(view.schedule.plannedStart) + 6 * HOUR),
      deliver: async (event) => {
        delivered.push(`${event.kind}:${event.idempotencyKey}`);
        return "sent";
      },
    });
    for (const job of jobs) {
      await handler({
        job: { id: job.id, kind: "meeting_reminder", meetingId: job.meetingId, summaryId: null, noticeId: null, attemptId: job.attemptId, attempts: 1, maxAttempts: 6 },
        attemptId: job.attemptId,
        attempt: 1,
        signal: new AbortController().signal,
        commit: async (fn) => appDb.$transaction(async (tx) => ({ committed: true, value: await fn(tx) }) as const),
      });
    }
    expect(delivered).toEqual([]);
  });

  it("after it, the meeting is as T9 says: every write is 409 meeting_cancelled and a second cancel is 409 already_cancelled, with no second Google call (AC-4.7)", async () => {
    const view = await schedule();
    expect((await cancel(view.id)).status).toBe(200);
    const again = await cancel(view.id);
    expect(again.status).toBe(409);
    expect((await json(again))["code"]).toBe("already_cancelled");
    expect(deletes()).toHaveLength(1);
    const patched = await kit.changeSchedule("ann", view.id, { title: "x" }, { version: 1 });
    expect(patched.status).toBe(409);
    expect((await json(patched))["code"]).toBe("not_draft");
    expect((await kit.call("ann", "PUT", `/meetings/${view.id}/agenda`, { points: [] })).status).toBe(409);
    expect((await kit.call("ann", "GET", `/meetings/${view.id}`)).status).toBe(200);
  });
});

describe("when Google cannot cancel the event, nothing changes (A3)", () => {
  for (const [failure, status, code] of [
    ["unavailable", 503, "calendar_unavailable"],
    ["refused", 502, "calendar_refused"],
    ["not_available", 502, "calendar_refused"],
  ] as const) {
    it(`${failure}: ${status} ${code}; the meeting is still a draft with its version, event row and notices untouched, and the lease is released; a retry then cancels it`, async () => {
      const view = await schedule();
      const before = await snapshot(view.id);
      kit.google.inject("deleteEvent", failure);
      const res = await cancel(view.id);
      expect({ status: res.status, code: (await json(res))["code"] }).toEqual({ status, code });
      expect(deletes()).toHaveLength(1);
      expect(await snapshot(view.id)).toEqual(before);
      expect((await row(view.id)).status).toBe("draft");
      expect(live()).toHaveLength(1);

      // the injection fired once: the creator tries again and it works
      expect((await cancel(view.id)).status).toBe(200);
      expect(deletes()).toHaveLength(2);
      expect((await row(view.id)).status).toBe("cancelled");
      expect(live()).toHaveLength(0);
    });
  }

  it("a delete that landed and then timed out (committed-then-timeout): 503 and the meeting is still a draft; the retry finds the event gone (410) and finishes", async () => {
    const view = await schedule();
    kit.google.inject("deleteEvent", "committed-then-timeout");
    const res = await cancel(view.id);
    expect(res.status).toBe(503);
    expect(live()).toHaveLength(0);
    expect((await row(view.id)).status).toBe("draft");
    expect((await eventRow(view.id)).writeLeaseUntil).toBeNull();
    expect((await cancel(view.id)).status).toBe(200);
    expect(await row(view.id)).toMatchObject({ status: "cancelled", cancelledVia: "creator" });
    expect(kit.fake.notices.map((n) => (n.body as Json)["event"])).toEqual(["linked", "cancelled"]);
  });

  it("an event already gone in Google (404 / 410) is success: the meeting is cancelled, via creator", async () => {
    const view = await schedule();
    const stored = await eventRow(view.id);
    kit.google.simulateDelete("ann@x.test", stored.googleEventId);
    expect((await cancel(view.id)).status).toBe(200);
    expect((await row(view.id)).status).toBe("cancelled");
    // and one Google never heard of
    const second = await schedule({ title: "Second" });
    const secondRow = await eventRow(second.id);
    await kit.db.calendarEvent.update({ where: { meetingId: second.id }, data: { googleEventId: "opneverexisted" } });
    expect(secondRow.googleEventId).not.toBe("opneverexisted");
    expect((await cancel(second.id)).status).toBe(200);
    expect((await row(second.id)).status).toBe("cancelled");
  });

  it("the Google failure leaves no trace in the logs: no id, no address, no title", async () => {
    const view = await schedule();
    kit.google.inject("deleteEvent", "refused");
    await cancel(view.id);
    // The app's own access log line carries the request path (the id the caller sent); only what the cancel itself logs is judged.
    const text = logged.filter((line) => !/^(POST|GET|PATCH|PUT|DELETE) \//.test(line)).join("\n");
    for (const secret of [view.id, "ann@x.test", "Quarterly review", (await eventRow(view.id)).googleEventId]) expect(text).not.toContain(secret);
  });

  it("the database failing after Google cancelled leaves a draft and no lease: 503, and the retry (404 / 410 = done) cancels it", async () => {
    const view = await schedule();
    await kit.db.$executeRawUnsafe(`
      CREATE FUNCTION t20_refuse_cancel() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 't20 injected'; END; $$ LANGUAGE plpgsql;
      CREATE TRIGGER t20_refuse_cancel BEFORE UPDATE ON "meeting" FOR EACH ROW WHEN (NEW."status" = 'cancelled') EXECUTE FUNCTION t20_refuse_cancel();`);
    try {
      const res = await cancel(view.id);
      expect(res.status).toBe(503);
      expect((await json(res))["code"]).toBe("calendar_unavailable");
    } finally {
      await kit.db.$executeRawUnsafe(`DROP TRIGGER t20_refuse_cancel ON "meeting"; DROP FUNCTION t20_refuse_cancel();`);
    }
    expect(live()).toHaveLength(0);
    expect(await row(view.id)).toMatchObject({ status: "draft", scheduleVersion: 0, cancelledAt: null, cancelledVia: null });
    expect((await eventRow(view.id)).writeLeaseUntil).toBeNull();
    expect(kit.fake.notices.map((n) => (n.body as Json)["event"])).toEqual(["linked"]);
    expect(await kit.db.hostNotice.count({ where: { event: "cancelled" } })).toBe(0);
    expect(await kit.db.taskMeetingNotice.count()).toBe(0);

    expect((await cancel(view.id)).status).toBe(200);
    expect((await row(view.id)).status).toBe("cancelled");
  });
});

describe("what it refuses, with no Google call (AC-4.3, AC-4.5, AC-4.7)", () => {
  it("a participant cannot cancel (403 creator_only); a stranger gets the identical 404; no token is 401", async () => {
    const view = await schedule({ participants: [{ kind: "user", userId: "bob" }] });
    const before = await snapshot(view.id);
    const callsBefore = kit.google.calls.length;
    const participant = await cancel(view.id, "bob");
    expect(participant.status).toBe(403);
    expect((await json(participant))["code"]).toBe("creator_only");
    const stranger = await cancel(view.id, "dora");
    expect(stranger.status).toBe(404);
    expect((await cancel(view.id, null)).status).toBe(401);
    expect((await cancel("00000000-0000-4000-8000-000000000000")).status).toBe(404);
    expect(kit.google.calls.length).toBe(callsBefore);
    expect(await snapshot(view.id)).toEqual(before);
  });

  it("the calendar switched off: 404, before authentication, and nothing is touched", async () => {
    const view = await schedule();
    setCalendarSwitchForTests(false);
    try {
      expect((await cancel(view.id)).status).toBe(404);
      expect((await cancel(view.id, null)).status).toBe(404);
    } finally {
      setCalendarSwitchForTests(true);
    }
    expect(deletes()).toHaveLength(0);
    expect((await row(view.id)).status).toBe("draft");
  });

  it("a meeting that is not scheduled: 409 not_scheduled", async () => {
    const draft = await kit.seedDraft();
    const res = await cancel(draft.id);
    expect(res.status).toBe(409);
    expect((await json(res))["code"]).toBe("not_scheduled");
    expect(noGoogleWrites()).toHaveLength(0);
    expect((await row(draft.id)).status).toBe("draft");
  });

  it("a meeting that has left draft: 409 not_draft, the event is left as it is (AC-4.6)", async () => {
    const view = await schedule();
    await kit.db.meeting.update({ where: { id: view.id }, data: { status: "ready" } });
    const res = await cancel(view.id);
    expect(res.status).toBe(409);
    expect((await json(res))["code"]).toBe("not_draft");
    expect(deletes()).toHaveLength(0);
    expect(live()).toHaveLength(1);
    expect((await row(view.id)).status).toBe("ready");
  });

  it("a cancelled meeting: 409 already_cancelled", async () => {
    const view = await schedule();
    expect((await cancel(view.id)).status).toBe(200);
    expect((await json(await cancel(view.id)))["code"]).toBe("already_cancelled");
  });

  it("a creator whose account is deactivated: 403 frozen, nothing is cancelled", async () => {
    const view = await schedule();
    kit.deactivate("ann");
    const res = await cancel(view.id);
    expect(res.status).toBe(403);
    expect((await json(res))["code"]).toBe("frozen");
    expect(deletes()).toHaveLength(0);
    expect((await row(view.id)).status).toBe("draft");
  });

  it("an organiser address that is no longer the caller's: 502 calendar_refused with ZERO Google calls (a 404 from another calendar would read as gone)", async () => {
    const view = await schedule();
    await kit.db.calendarEvent.update({ where: { meetingId: view.id }, data: { organiserEmail: "someone.else@x.test" } });
    const callsBefore = kit.google.calls.length;
    const res = await cancel(view.id);
    expect(res.status).toBe(502);
    expect((await json(res))["code"]).toBe("calendar_refused");
    expect(kit.google.calls.length).toBe(callsBefore);
    expect((await row(view.id)).status).toBe("draft");
    expect(live()).toHaveLength(1);
  });

  it("a caller outside the allowed domains: 502 and no Google call", async () => {
    const view = await schedule();
    setCalendarAccessForTests(createCalendarAccess({ client: kit.google, domains: ["elsewhere.test"] }));
    const callsBefore = kit.google.calls.length;
    const res = await cancel(view.id);
    expect(res.status).toBe(502);
    expect(kit.google.calls.length).toBe(callsBefore);
    expect((await row(view.id)).status).toBe("draft");
  });
});

describe("a planned end that has passed is cancelled in Operai alone (AC-4.4: the event is left as it is)", () => {
  it("200 cancelled, ZERO Google calls, the event still live, the notices written", async () => {
    kit.activities.setTask({ id: "t1", kind: "pre_sales", deal: { id: "d1" } });
    const view = await kit.scheduled({ originTaskId: "t1" });
    await makePast(view.id);
    const callsBefore = kit.google.calls.length;
    const res = await cancel(view.id);
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ status: "cancelled", cancelled: { via: "creator" } });
    expect(kit.google.calls.length).toBe(callsBefore);
    expect(live()).toHaveLength(1);
    expect(kit.fake.notices.map((n) => (n.body as Json)["event"])).toEqual(["linked", "cancelled"]);
    expect((await kit.db.taskMeetingNotice.findMany({ orderBy: { seq: "asc" } })).map((r) => r.event)).toEqual(["linked", "cancelled"]);
  });

  it("a meeting in progress (started, its end ahead) still goes to Google", async () => {
    const view = await schedule();
    await kit.db.meeting.update({ where: { id: view.id }, data: { startsAt: new Date(Date.now() - HOUR), plannedEndsAt: new Date(Date.now() + HOUR) } });
    expect((await cancel(view.id)).status).toBe(200);
    expect(deletes()).toHaveLength(1);
  });
});

describe("the write lease and concurrent writers (the sync and a change skip a leased meeting)", () => {
  it("a change in flight (a live lease): 503, nothing changed, ZERO Google calls", async () => {
    const view = await schedule();
    const lease = new Date(Date.now() + 20_000);
    await kit.db.calendarEvent.update({ where: { meetingId: view.id }, data: { writeLeaseUntil: lease } });
    const callsBefore = kit.google.calls.length;
    const res = await cancel(view.id);
    expect(res.status).toBe(503);
    expect(kit.google.calls.length).toBe(callsBefore);
    expect((await row(view.id)).status).toBe("draft");
    // the other writer's lease is left alone
    expect((await eventRow(view.id)).writeLeaseUntil!.getTime()).toBe(lease.getTime());
  });

  it("an expired lease does not hold it up", async () => {
    const view = await schedule();
    await kit.db.calendarEvent.update({ where: { meetingId: view.id }, data: { writeLeaseUntil: new Date(Date.now() - 1000) } });
    expect((await cancel(view.id)).status).toBe(200);
  });

  it("two cancels at once: one 200, the other 409 already_cancelled or 503, and Google hears of it once", async () => {
    const view = await schedule();
    const [a, b] = await Promise.all([cancel(view.id), cancel(view.id)]);
    const statuses = [a.status, b.status].sort();
    expect(statuses[0]).toBe(200);
    expect([409, 503]).toContain(statuses[1]!);
    const other = a.status === 200 ? b : a;
    if (other.status === 409) expect((await json(other))["code"]).toBe("already_cancelled");
    expect(deletes()).toHaveLength(1);
    expect((await row(view.id)).status).toBe("cancelled");
    expect(await kit.db.hostNotice.count({ where: { event: "cancelled" } })).toBeLessThanOrEqual(1);
    expect(kit.fake.notices.filter((n) => (n.body as Json)["event"] === "cancelled")).toHaveLength(1);
  });

  it("a cancel and a change at once never leave a changed event on a cancelled meeting's behalf: whichever wins, the end state is consistent", async () => {
    const view = await schedule();
    const start = new Date(Date.now() + 48 * HOUR).toISOString();
    const [c, p] = await Promise.all([
      cancel(view.id),
      kit.changeSchedule("ann", view.id, { plannedStart: start, plannedEnd: new Date(Date.parse(start) + HOUR).toISOString() }),
    ]);
    const meeting = await row(view.id);
    if (c.status === 200) {
      // cancelled: the event is gone, and the change (if it got in first) was only ever applied to an event that was then deleted
      expect(meeting.status).toBe("cancelled");
      expect(live()).toHaveLength(0);
    } else {
      // the change got the lease first: the cancel was refused and nothing was deleted
      expect(c.status).toBe(503);
      expect(p.status).toBe(200);
      expect(meeting.status).toBe("draft");
      expect(live()).toHaveLength(1);
      expect(deletes()).toHaveLength(0);
    }
  });

  it("the lease taken over while Google was asked: the event is gone, the meeting is not cancelled here (503 try again), and the other writer's lease is left alone; the retry finishes", async () => {
    const view = await schedule();
    const client = {
      ...kit.google,
      deleteEvent: async (subject: string, eventId: string, sendUpdates: "all" | "externalOnly" | "none") => {
        await kit.db.calendarEvent.update({ where: { meetingId: view.id }, data: { writeLeaseUntil: new Date(Date.now() + 60_000) } });
        return kit.google.deleteEvent(subject, eventId, sendUpdates);
      },
    };
    setCalendarAccessForTests(createCalendarAccess({ client, domains: [KIT_DOMAIN] }));
    const res = await cancel(view.id);
    expect(res.status).toBe(503);
    expect(live()).toHaveLength(0);
    expect((await row(view.id)).status).toBe("draft");
    expect((await eventRow(view.id)).writeLeaseUntil).not.toBeNull();
    expect(await kit.db.hostNotice.count({ where: { event: "cancelled" } })).toBe(0);

    await kit.db.calendarEvent.update({ where: { meetingId: view.id }, data: { writeLeaseUntil: null } });
    setCalendarAccessForTests(createCalendarAccess({ client: kit.google, domains: [KIT_DOMAIN] }));
    expect((await cancel(view.id)).status).toBe(200);
    expect((await row(view.id)).status).toBe("cancelled");
  });

  it("the meeting left draft while Google was asked (a recording started): 409 not_draft, nothing is written, the event is gone", async () => {
    const view = await schedule();
    const client = {
      ...kit.google,
      deleteEvent: async (subject: string, eventId: string, sendUpdates: "all" | "externalOnly" | "none") => {
        await kit.db.meeting.update({ where: { id: view.id }, data: { status: "recording" } });
        return kit.google.deleteEvent(subject, eventId, sendUpdates);
      },
    };
    setCalendarAccessForTests(createCalendarAccess({ client, domains: [KIT_DOMAIN] }));
    const res = await cancel(view.id);
    expect(res.status).toBe(409);
    expect((await json(res))["code"]).toBe("not_draft");
    expect(await row(view.id)).toMatchObject({ status: "recording", cancelledAt: null, cancelledVia: null });
    expect(await kit.db.hostNotice.count({ where: { event: "cancelled" } })).toBe(0);
    expect((await eventRow(view.id)).writeLeaseUntil).toBeNull();
  });
});

// ─── Delete ──────────────────────────────────────────────────────────────────────────────────────────────────────────

describe("the creator deletes a scheduled draft whose planned end is ahead: the event is cancelled first (AC-4.4, D14)", () => {
  it("204; events.delete(sendUpdates=all) as the creator; the meeting and its calendar row are gone; `deleted` notices to the host and the task", async () => {
    kit.activities.setTask({ id: "t1", kind: "pre_sales", deal: { id: "d1" } });
    const view = await kit.scheduled({ originTaskId: "t1", participants: [{ kind: "user", userId: "bob" }] });
    const stored = await eventRow(view.id);
    const res = await del(view.id);
    expect(res.status).toBe(204);

    expect(deletes()).toHaveLength(1);
    expect(deletes()[0]).toMatchObject({ subject: "ann@x.test", eventId: stored.googleEventId, sendUpdates: "all" });
    expect(live()).toHaveLength(0);
    expect(await count(view.id)).toBe(0);
    expect(await kit.db.calendarEvent.count({ where: { meetingId: view.id } })).toBe(0);
    expect(await kit.db.meetingParticipant.count({ where: { meetingId: view.id } })).toBe(0);
    expect(await kit.db.meetingDeletion.findMany()).toMatchObject([{ meetingId: view.id, deletedByUserId: "ann", via: "creator" }]);

    expect(kit.fake.notices.map((n) => (n.body as Json)["event"])).toEqual(["linked", "deleted"]);
    const outbox = await kit.db.taskMeetingNotice.findMany({ orderBy: { seq: "asc" } });
    expect(outbox.map((r) => [r.seq, r.event, r.plannedStart === null])).toEqual([
      [1, "linked", false],
      [2, "deleted", true],
    ]);
    // the task notice's job outlives the meeting
    expect(await kit.db.meetingJob.count({ where: { kind: "deliver_task_notice", noticeId: outbox[1]!.id } })).toBe(1);
  });

  it("the event goes BEFORE anything of the meeting: when Google is asked the meeting and its storage are all still there", async () => {
    const view = await schedule();
    kit.storage.put(`meetings/${view.id}/audio.ogg`, 1);
    const seen: { meetings: number; keys: string[] }[] = [];
    const client = {
      ...kit.google,
      deleteEvent: async (subject: string, eventId: string, sendUpdates: "all" | "externalOnly" | "none") => {
        seen.push({ meetings: await count(view.id), keys: kit.storage.keys() });
        return kit.google.deleteEvent(subject, eventId, sendUpdates);
      },
    };
    setCalendarAccessForTests(createCalendarAccess({ client, domains: [KIT_DOMAIN] }));
    expect((await del(view.id)).status).toBe(204);
    expect(seen).toEqual([{ meetings: 1, keys: [`meetings/${view.id}/audio.ogg`] }]);
    expect(kit.storage.keys()).toEqual([]);
  });

  for (const [failure, status, code] of [
    ["unavailable", 503, "calendar_unavailable"],
    ["refused", 502, "calendar_refused"],
    ["not_available", 502, "calendar_refused"],
  ] as const) {
    it(`${failure}: ${status} ${code}; NOTHING is deleted (rows, storage, host and task notices all as they were); the retry deletes it`, async () => {
      kit.activities.setTask({ id: "t1", kind: "pre_sales", deal: { id: "d1" } });
      const view = await kit.scheduled({ originTaskId: "t1" });
      kit.storage.put(`meetings/${view.id}/audio.ogg`, 1);
      const before = await snapshot(view.id);
      kit.google.inject("deleteEvent", failure);
      const res = await del(view.id);
      expect({ status: res.status, code: (await json(res))["code"] }).toEqual({ status, code });
      expect(await snapshot(view.id)).toEqual(before);
      expect(await count(view.id)).toBe(1);
      expect(kit.storage.keys()).toEqual([`meetings/${view.id}/audio.ogg`]);
      expect(await kit.db.meetingDeletion.count()).toBe(0);
      expect(live()).toHaveLength(1);

      expect((await del(view.id)).status).toBe(204);
      expect(await count(view.id)).toBe(0);
      expect(live()).toHaveLength(0);
    });
  }

  it("a delete that landed and timed out: 503, the meeting is still there; the retry (410 = done) deletes it", async () => {
    const view = await schedule();
    kit.google.inject("deleteEvent", "committed-then-timeout");
    expect((await del(view.id)).status).toBe(503);
    expect(await count(view.id)).toBe(1);
    expect((await eventRow(view.id)).writeLeaseUntil).toBeNull();
    expect((await del(view.id)).status).toBe(204);
    expect(await count(view.id)).toBe(0);
  });

  it("an event already gone (404 / 410) is success", async () => {
    const view = await schedule();
    kit.google.simulateDelete("ann@x.test", (await eventRow(view.id)).googleEventId);
    expect((await del(view.id)).status).toBe(204);
    expect(await count(view.id)).toBe(0);
  });

  it("storage failing after Google cancelled deletes nothing (503 storage_unavailable) and gives the lease back; the meeting is then deletable again", async () => {
    const view = await schedule();
    kit.storage.failWith(new Error("bucket down"));
    try {
      const res = await del(view.id);
      expect(res.status).toBe(503);
      expect((await json(res))["code"]).toBe("storage_unavailable");
    } finally {
      kit.storage.failWith(null);
    }
    expect(await count(view.id)).toBe(1);
    expect((await eventRow(view.id)).writeLeaseUntil).toBeNull();
    expect(live()).toHaveLength(0);
    // the creator deletes again: its event is gone already (410 = done), and the delete finishes
    expect((await del(view.id)).status).toBe(204);
    expect(await count(view.id)).toBe(0);
  });

  it("a change in flight (a live lease): 503 and nothing happens, Google is not called", async () => {
    const view = await schedule();
    await kit.db.calendarEvent.update({ where: { meetingId: view.id }, data: { writeLeaseUntil: new Date(Date.now() + 20_000) } });
    const callsBefore = kit.google.calls.length;
    expect((await del(view.id)).status).toBe(503);
    expect(kit.google.calls.length).toBe(callsBefore);
    expect(await count(view.id)).toBe(1);
  });

  it("an organiser address that is no longer the caller's: 502, ZERO Google calls, nothing deleted", async () => {
    const view = await schedule();
    await kit.db.calendarEvent.update({ where: { meetingId: view.id }, data: { organiserEmail: "someone.else@x.test" } });
    const callsBefore = kit.google.calls.length;
    expect((await del(view.id)).status).toBe(502);
    expect(kit.google.calls.length).toBe(callsBefore);
    expect(await count(view.id)).toBe(1);
  });

  it("with the calendar switched off a meeting that still has a future event is NOT deleted (503, no Google call): it would orphan its invitation", async () => {
    const view = await schedule();
    setCalendarSwitchForTests(false);
    try {
      const res = await del(view.id);
      expect(res.status).toBe(503);
      expect((await json(res))["code"]).toBe("calendar_unavailable");
    } finally {
      setCalendarSwitchForTests(true);
    }
    expect(deletes()).toHaveLength(0);
    expect(await count(view.id)).toBe(1);
  });

  it("the channel wake-up (T24) is asked after a scheduled meeting is deleted", async () => {
    const view = await schedule();
    await kit.db.meetingJob.deleteMany({ where: { kind: "calendar_channels" } });
    expect((await del(view.id)).status).toBe(204);
    expect(await kit.db.meetingJob.count({ where: { kind: "calendar_channels" } })).toBe(1);
  });
});

describe("a holder of meeting:erase deletes the same way, as the stored organiser (A8)", () => {
  it("someone else's future scheduled draft: the event is cancelled FIRST as the ORGANISER (not the erase holder), then the meeting goes (via erase)", async () => {
    const view = await schedule();
    expect((await del(view.id, "eraser")).status).toBe(204);
    expect(deletes()).toHaveLength(1);
    expect(deletes()[0]).toMatchObject({ subject: "ann@x.test", sendUpdates: "all" });
    expect(deletes()[0]!.subject).not.toContain("eraser");
    expect(live()).toHaveLength(0);
    expect(await count(view.id)).toBe(0);
    expect(await kit.db.meetingDeletion.findMany()).toMatchObject([{ meetingId: view.id, deletedByUserId: "eraser", via: "erase" }]);
    expect(kit.fake.notices.map((n) => (n.body as Json)["event"])).toEqual(["linked", "deleted"]);
  });

  for (const [failure, status, code] of [
    ["unavailable", 503, "calendar_unavailable"],
    ["refused", 502, "calendar_refused"],
  ] as const) {
    it(`${failure}: ${status} ${code} and nothing is deleted`, async () => {
      const view = await schedule();
      kit.storage.put(`meetings/${view.id}/audio.ogg`, 1);
      const before = await snapshot(view.id);
      kit.google.inject("deleteEvent", failure);
      const res = await del(view.id, "eraser");
      expect({ status: res.status, code: (await json(res))["code"] }).toEqual({ status, code });
      expect(await snapshot(view.id)).toEqual(before);
      expect(kit.storage.keys()).toEqual([`meetings/${view.id}/audio.ogg`]);
      expect(await kit.db.meetingDeletion.count()).toBe(0);
    });
  }

  it("the creator's own account deactivated, the erase holder deletes: still the organiser's event, still first", async () => {
    const view = await schedule();
    kit.deactivate("ann");
    expect((await del(view.id, "eraser")).status).toBe(204);
    expect(deletes()).toHaveLength(1);
    expect(deletes()[0]!.subject).toBe("ann@x.test");
    expect(live()).toHaveLength(0);
  });

  it("a participant who is not an erase holder is told creator_only and Google is not called", async () => {
    const view = await schedule({ participants: [{ kind: "user", userId: "bob" }] });
    const res = await del(view.id, "bob");
    expect(res.status).toBe(403);
    expect(deletes()).toHaveLength(0);
    expect(await count(view.id)).toBe(1);
  });
});

describe("no Google call for a meeting whose event is not to be touched (AC-4.4)", () => {
  it("a planned end that has passed: 204, the event is left as it is", async () => {
    kit.activities.setTask({ id: "t1", kind: "pre_sales", deal: { id: "d1" } });
    const view = await kit.scheduled({ originTaskId: "t1" });
    await makePast(view.id);
    const callsBefore = kit.google.calls.length;
    expect((await del(view.id)).status).toBe(204);
    expect(kit.google.calls.length).toBe(callsBefore);
    expect(live()).toHaveLength(1);
    expect(await count(view.id)).toBe(0);
    // the task's line still goes
    expect((await kit.db.taskMeetingNotice.findMany({ orderBy: { seq: "asc" } })).map((r) => r.event)).toEqual(["linked", "deleted"]);
    // and for an erase holder
    const second = await schedule({ title: "Second" });
    await makePast(second.id);
    const callsAfter = kit.google.calls.length;
    expect((await del(second.id, "eraser")).status).toBe(204);
    expect(kit.google.calls.length).toBe(callsAfter);
  });

  it("a meeting no longer in draft: 204, no Google call, the event is left as it is", async () => {
    const view = await schedule();
    await kit.db.meeting.update({ where: { id: view.id }, data: { status: "ready" } });
    const callsBefore = kit.google.calls.length;
    expect((await del(view.id)).status).toBe(204);
    expect(kit.google.calls.length).toBe(callsBefore);
    expect(live()).toHaveLength(1);
    const second = await schedule({ title: "Second" });
    await kit.db.meeting.update({ where: { id: second.id }, data: { status: "recording" } });
    expect((await del(second.id, "eraser")).status).toBe(204);
    expect(deletes()).toHaveLength(0);
  });

  it("a cancelled meeting: 204, no Google call (its event is already gone), and the task's line is taken down", async () => {
    kit.activities.setTask({ id: "t1", kind: "pre_sales", deal: { id: "d1" } });
    const view = await kit.scheduled({ originTaskId: "t1" });
    expect((await cancel(view.id)).status).toBe(200);
    expect(deletes()).toHaveLength(1);
    expect((await del(view.id)).status).toBe(204);
    expect(deletes()).toHaveLength(1);
    expect(await count(view.id)).toBe(0);
    expect((await kit.db.taskMeetingNotice.findMany({ orderBy: { seq: "asc" } })).map((r) => [r.seq, r.event])).toEqual([
      [1, "linked"],
      [2, "cancelled"],
      [3, "deleted"],
    ]);
    expect(kit.fake.notices.map((n) => (n.body as Json)["event"])).toEqual(["linked", "cancelled", "deleted"]);
  });

  it("an unscheduled meeting: 204, no Google call", async () => {
    const draft = await kit.seedDraft();
    const callsBefore = kit.google.calls.length;
    expect((await del(draft.id)).status).toBe(204);
    expect(kit.google.calls.length).toBe(callsBefore);
    expect(await count(draft.id)).toBe(0);
  });

  it("a past scheduled meeting with the calendar switched off still deletes (no Google, no task outbox write)", async () => {
    kit.activities.setTask({ id: "t1", kind: "pre_sales", deal: { id: "d1" } });
    const view = await kit.scheduled({ originTaskId: "t1" });
    await makePast(view.id);
    setCalendarSwitchForTests(false);
    const callsBefore = kit.google.calls.length;
    try {
      expect((await del(view.id)).status).toBe(204);
    } finally {
      setCalendarSwitchForTests(true);
    }
    expect(kit.google.calls.length).toBe(callsBefore);
    expect(await count(view.id)).toBe(0);
    expect((await kit.db.taskMeetingNotice.findMany()).map((r) => r.event)).toEqual(["linked"]);
  });
});
