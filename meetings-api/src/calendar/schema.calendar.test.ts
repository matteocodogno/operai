import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { db } from "../lib/db";

// The scheduling schema (specs/20261126-meeting-scheduling plan.md § Data model, T2): each hand-written CHECK and
// partial index is proven by the row it rejects, named, and by a control row that differs only in the offending member
// and is accepted. Needs a migrated `meetings_test` database (`bun run db:deploy`). Never reaches Google.

beforeEach(async () => {
  // TRUNCATE (as schema.test.ts does): none of these tables has an append-only trigger.
  await db.$executeRawUnsafe(
    'TRUNCATE "meeting", "meeting_job", "host_notice", "calendar_channel", "schedule_request", "task_meeting_notice" CASCADE',
  );
});
afterAll(async () => {
  await db.$disconnect();
});

const base = {
  title: "Pricing call",
  format: "online" as const,
  startsAt: new Date("2026-12-01T09:00:00Z"),
  language: "en" as const,
  source: "text" as const,
  creatorUserId: "user-1",
};
const meeting = (extra: Record<string, unknown> = {}) => db.meeting.create({ data: { ...base, ...extra } });

/** Rejected by the named constraint (the message carries it; Prisma may wrap the driver error). */
async function rejectedBy(promise: Promise<unknown>, constraint: string) {
  let message = "";
  try {
    await promise;
  } catch (error) {
    message = String((error as Error).message) + JSON.stringify((error as { meta?: unknown }).meta ?? {});
  }
  expect(message).toContain(constraint);
}

describe("meeting scheduling CHECKs", () => {
  const cancelled = { cancelledAt: new Date("2026-11-30T10:00:00Z"), cancelledVia: "google" as const };

  it("a cancelled meeting carries when and why, and only a cancelled one does (AC-4.3)", async () => {
    await rejectedBy(meeting({ status: "cancelled" }), "meeting_cancelled_fields");
    await rejectedBy(meeting({ status: "cancelled", cancelledAt: cancelled.cancelledAt }), "meeting_cancelled_fields");
    await rejectedBy(meeting({ status: "cancelled", cancelledVia: "creator" }), "meeting_cancelled_fields");
    await rejectedBy(meeting({ status: "draft", ...cancelled }), "meeting_cancelled_fields");
    await meeting({ status: "cancelled", ...cancelled });
    await meeting({ status: "cancelled", cancelledAt: cancelled.cancelledAt, cancelledVia: "deactivation" });
    await meeting({ status: "draft" });
    // un-cancelling without clearing the fields, and cancelling without setting them, are both refused
    const m = await meeting({ status: "cancelled", ...cancelled });
    await rejectedBy(db.meeting.update({ where: { id: m.id }, data: { status: "draft" } }), "meeting_cancelled_fields");
    const d = await meeting();
    await rejectedBy(db.meeting.update({ where: { id: d.id }, data: { status: "cancelled" } }), "meeting_cancelled_fields");
  });

  it("the planned end is after the start (AC-1.4)", async () => {
    const at = base.startsAt;
    await rejectedBy(meeting({ plannedEndsAt: at }), "meeting_planned_end_after_start");
    await rejectedBy(meeting({ plannedEndsAt: new Date(at.getTime() - 60_000) }), "meeting_planned_end_after_start");
    await meeting({ plannedEndsAt: new Date(at.getTime() + 1) });
    await meeting({ plannedEndsAt: new Date(at.getTime() + 3600_000) });
    const unscheduled = await meeting({ plannedEndsAt: null });
    expect(unscheduled.scheduleVersion).toBe(0);
    expect(unscheduled.taskNoticeSeq).toBe(0);
    // moving the start past an existing end is refused too
    const m = await meeting({ plannedEndsAt: new Date(at.getTime() + 3600_000) });
    await rejectedBy(
      db.meeting.update({ where: { id: m.id }, data: { startsAt: new Date(at.getTime() + 7200_000) } }),
      "meeting_planned_end_after_start",
    );
  });

  it("an origin task id is 1..64 characters (AC-1.2)", async () => {
    await rejectedBy(meeting({ originTaskId: "" }), "meeting_origin_task_len");
    await rejectedBy(meeting({ originTaskId: "t".repeat(65) }), "meeting_origin_task_len");
    await meeting({ originTaskId: "t".repeat(64) });
    await meeting({ originTaskId: "t" });
    await meeting({ originTaskId: null });
  });
});

describe("participant invitation email (AC-2.5)", () => {
  const participant = (meetingId: string, extra: Record<string, unknown> = {}) =>
    db.meetingParticipant.create({ data: { meetingId, externalName: "Ada", addedBy: "user-1", ...extra } });

  it("is lower-case, has an @ after the first character and 3..254 characters", async () => {
    const m = await meeting();
    await rejectedBy(participant(m.id, { email: "Ada@Example.com" }), "meeting_participant_email_shape");
    await rejectedBy(participant(m.id, { email: "ada.example.com" }), "meeting_participant_email_shape");
    await rejectedBy(participant(m.id, { email: "@example.com" }), "meeting_participant_email_shape");
    await rejectedBy(participant(m.id, { email: "a@" }), "meeting_participant_email_shape");
    await rejectedBy(participant(m.id, { email: `${"a".repeat(250)}@b.it` }), "meeting_participant_email_shape");
    await rejectedBy(participant(m.id, { email: "" }), "meeting_participant_email_shape");
    await participant(m.id, { email: "ada@example.com" });
    await participant(m.id, { email: "a@b" });
  });

  it("the same email is not invited twice on a meeting, but may be on another; no email repeats freely", async () => {
    const m = await meeting();
    const other = await meeting();
    await participant(m.id, { email: "ada@example.com" });
    await rejectedBy(participant(m.id, { email: "ada@example.com" }), "meeting_participant_email_key");
    await participant(other.id, { email: "ada@example.com" });
    await participant(m.id, { email: "bob@example.com" });
    // an unscheduled meeting's participants have no email, and several of them are fine
    await participant(m.id);
    await participant(m.id);
    await participant(m.id, { email: null, answer: null });
  });

  it("answers default to null, move through the closed set, and nothing else is accepted", async () => {
    const m = await meeting();
    const p = await participant(m.id, { email: "ada@example.com", answer: "no_answer" });
    expect(p.answer).toBe("no_answer");
    expect(p.answeredAt).toBeNull();
    for (const answer of ["accepted", "declined", "tentative"] as const) {
      await db.meetingParticipant.update({ where: { id: p.id }, data: { answer, answeredAt: new Date() } });
    }
    await rejectedBy(db.$executeRawUnsafe(`UPDATE "meeting_participant" SET answer = 'maybe' WHERE id = '${p.id}'`), "InviteAnswer");
    expect((await participant(m.id)).answer).toBeNull();
  });
});

describe("calendar channels (AC-5.1)", () => {
  const channel = (id: string, organiserUserId: string, state: "active" | "stopping") =>
    db.calendarChannel.create({
      data: {
        id, organiserUserId, organiserEmail: `${organiserUserId}@welld.io`, resourceId: `res-${id}`, tokenHash: "h".repeat(64),
        expiresAt: new Date("2026-12-08T00:00:00Z"), state,
      },
    });

  it("at most one active channel per organiser; a stopping one may coexist", async () => {
    await channel("c1", "user-1", "active");
    await rejectedBy(channel("c2", "user-1", "active"), "calendar_channel_active_key");
    await channel("c3", "user-1", "stopping");
    await channel("c4", "user-1", "stopping");
    await channel("c5", "user-2", "active");
    // a replaced channel: the old goes `stopping`, then the new one may be active
    await db.calendarChannel.update({ where: { id: "c1" }, data: { state: "stopping" } });
    await channel("c6", "user-1", "active");
  });
});

describe("meeting jobs (AC-5.8)", () => {
  const job = (kind: string, extra: Record<string, unknown> = {}) =>
    db.meetingJob.create({ data: { kind: kind as never, maxAttempts: 3, ...extra } });

  it("at most one queued calendar_sync per channel; running and finished ones do not block the next", async () => {
    await job("calendar_sync", { channelId: "c1" });
    await rejectedBy(job("calendar_sync", { channelId: "c1" }), "meeting_job_sync_queued_key");
    await job("calendar_sync", { channelId: "c2" });
    await job("calendar_sync", { channelId: "c1", state: "running" });
    await job("calendar_sync", { channelId: "c1", state: "done" });
    await job("calendar_sync", { channelId: "c1", state: "done" });
    // once the queued one is claimed, the next may queue
    await db.meetingJob.updateMany({ where: { channelId: "c1", state: "queued" }, data: { state: "running" } });
    await job("calendar_sync", { channelId: "c1" });
  });

  it("at most one live job of a singleton kind (queued or running)", async () => {
    for (const kind of ["calendar_reconcile", "calendar_channels", "calendar_deactivation"]) {
      await job(kind);
      await rejectedBy(job(kind), "meeting_job_singleton_key");
      await rejectedBy(job(kind, { state: "running" }), "meeting_job_singleton_key");
      // a finished one does not count
      await job(kind, { state: "done" });
      await job(kind, { state: "failed" });
    }
    await db.meetingJob.updateMany({ where: { kind: "calendar_reconcile" }, data: { state: "done" } });
    await job("calendar_reconcile");
  });

  it("other new kinds are not singletons", async () => {
    const m = await meeting();
    for (const kind of ["meeting_reminder", "deliver_task_notice", "schedule_recovery"]) {
      await job(kind, { meetingId: m.id });
      await job(kind, { meetingId: m.id });
    }
    expect(await db.meetingJob.count()).toBe(6);
  });
});

describe("task meeting notices (AC-6.6)", () => {
  const notice = (event: string, plannedStart: Date | null, extra: Record<string, unknown> = {}) =>
    db.taskMeetingNotice.create({ data: { meetingId: "m1", taskId: "t1", seq: 1, event, plannedStart, ...extra } });

  it("a deleted notice has no planned start, every other has one", async () => {
    const at = new Date("2026-12-01T09:00:00Z");
    await rejectedBy(notice("deleted", at), "task_meeting_notice_event");
    await rejectedBy(notice("linked", null), "task_meeting_notice_event");
    await rejectedBy(notice("changed", null), "task_meeting_notice_event");
    await rejectedBy(notice("cancelled", null), "task_meeting_notice_event");
    await notice("deleted", null);
    await notice("linked", at);
    await notice("changed", at);
    await notice("cancelled", at, { cancelled: true });
  });

  it("the event is closed", async () => {
    await rejectedBy(notice("unlinked", new Date()), "task_meeting_notice_event");
    await rejectedBy(notice("", null), "task_meeting_notice_event");
  });

  it("has no foreign key to the meeting: it outlives a deletion", async () => {
    const m = await meeting();
    await db.taskMeetingNotice.create({ data: { meetingId: m.id, taskId: "t1", seq: 1, event: "linked", plannedStart: base.startsAt } });
    await db.meeting.delete({ where: { id: m.id } });
    expect(await db.taskMeetingNotice.count({ where: { meetingId: m.id } })).toBe(1);
  });
});

describe("calendar_event, schedule_request, host notices", () => {
  const eventData = (meetingId: string, googleEventId: string) => ({
    meetingId, googleEventId, organiserUserId: "user-1", organiserEmail: "user-1@welld.io", timeZone: "Europe/Rome",
    conference: true, etag: '"1"', googleUpdatedAt: new Date("2026-11-26T10:00:00Z"),
  });

  it("detachedAt is nullable and defaults to null (T83)", async () => {
    const m = await meeting();
    expect((await db.calendarEvent.create({ data: eventData(m.id, "gd") })).detachedAt).toBeNull();
    const at = new Date("2026-11-26T11:00:00Z");
    expect((await db.calendarEvent.update({ where: { meetingId: m.id }, data: { detachedAt: at } })).detachedAt).toEqual(at);
  });

  it("one event per meeting, one meeting per Google event, deleted with the meeting; the meeting reads as scheduled", async () => {
    const m = await meeting();
    const other = await meeting();
    await db.calendarEvent.create({ data: eventData(m.id, "g1") });
    await rejectedBy(db.calendarEvent.create({ data: eventData(m.id, "g2") }), "calendar_event_pkey");
    await rejectedBy(db.calendarEvent.create({ data: eventData(other.id, "g1") }), "calendar_event_googleEventId_key");
    const read = await db.meeting.findUniqueOrThrow({ where: { id: m.id }, include: { calendarEvent: true } });
    expect(read.calendarEvent?.googleEventId).toBe("g1");
    await db.meeting.delete({ where: { id: m.id } });
    expect(await db.calendarEvent.count()).toBe(0);
  });

  it("a creator's Idempotency-Key is used once; another creator may reuse it", async () => {
    const req = (creatorUserId: string, idempotencyKey: string) =>
      db.scheduleRequest.create({
        data: {
          creatorUserId, idempotencyKey, requestHash: "x".repeat(64), meetingId: "m1", googleEventId: "g1",
          organiserEmail: "user-1@welld.io", state: "pending",
        },
      });
    await req("user-1", "k1");
    await rejectedBy(req("user-1", "k1"), "schedule_request_creatorUserId_idempotencyKey_key");
    await req("user-2", "k1");
    await req("user-1", "k2");
  });

  it("a host notice says whether the meeting is a scheduled one (false by default) and may be a cancelled one without title or start", async () => {
    const m = await meeting();
    const data = { hostApp: "crm", entityType: "deal", entityId: "d1", meetingId: m.id, creatorUserId: "user-1", policy: "until_delivered" as const };
    const plain = await db.hostNotice.create({ data: { ...data, seq: 1, event: "linked" } });
    expect(plain.scheduled).toBe(false);
    const cancelledNotice = await db.hostNotice.create({ data: { ...data, seq: 2, event: "cancelled", scheduled: true } });
    expect(cancelledNotice.event).toBe("cancelled");
    expect(cancelledNotice.title).toBeNull();
    expect(cancelledNotice.startsAt).toBeNull();
  });
});
