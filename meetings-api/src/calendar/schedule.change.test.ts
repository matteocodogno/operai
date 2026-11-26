import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { env } from "../lib/env";
import { db as appDb } from "../lib/db";
import { createCalendarKit } from "../test-support/calendarKit";
import { describe as describeEvent, recordingNotice } from "./recordingNotice";

// AC-4.1, AC-4.2, AC-4.5, AC-4.6, AC-5.5, AC-1.7, AC-3.1, AC-9.3, A9 (specs/20261126-meeting-scheduling T19; plan § Atomicity of create and
// change → Change): `PATCH /meetings/{id}/schedule` through the real app over the real Postgres, with the fake Google behind the real
// CalendarAccess, the fake crm host, the fake activities-api and the fake auth directory. Nothing here reaches Google or any network but
// 127.0.0.1. The rules it shares with create are proved for create in schedule.create.test.ts; this file proves that the SAME validator
// judges the stored meeting merged with the body, and what only a change has: If-Match, the write lease, Google's etag, the merge of what
// is not changed, the guests set again, the notices and the reminders of a moved time, and that every failure leaves everything as it was.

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
const at = (hoursFromNow: number) => new Date(Date.now() + hoursFromNow * HOUR).toISOString();
const eventsOf = (user = "ann") => kit.google.eventsOf(`${user}@x.test`);
const live = (user = "ann") => eventsOf(user).filter((e) => e.status === "confirmed");
const theEvent = () => live()[0]!;
const patches = () => kit.google.callsOf("patchEvent");
const row = (id: string) => kit.db.meeting.findUniqueOrThrow({ where: { id } });
const eventRow = (id: string) => kit.db.calendarEvent.findUniqueOrThrow({ where: { meetingId: id } });
const participantsOf = (id: string) => kit.db.meetingParticipant.findMany({ where: { meetingId: id }, orderBy: { createdAt: "asc" } });
const reminderJobs = (id: string) => kit.db.meetingJob.findMany({ where: { kind: "meeting_reminder", meetingId: id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });

/** A scheduled meeting of `ann`'s: online, English, tomorrow for an hour, no other participant, version 0. */
const schedule = () => kit.scheduled();
const patch = (id: string, body: unknown, options?: Parameters<typeof kit.changeSchedule>[3]) => kit.changeSchedule("ann", id, body, options);

/** Everything a refused change must leave as it was. */
async function snapshot(id: string) {
  return {
    meeting: await row(id),
    event: await eventRow(id),
    participants: await participantsOf(id),
    reminders: await kit.db.meetingJob.count({ where: { kind: "meeting_reminder" } }),
    hostNotices: await kit.db.hostNotice.count(),
    taskNotices: await kit.db.taskMeetingNotice.count(),
    sent: kit.fake.notices.length,
    google: structuredClone(theEvent()),
  };
}

describe("title, time, format and participants change the event the same way (AC-4.1)", () => {
  it("a new title: 200 and a `s1` ETag; one patch with sendUpdates=all and the stored etag; the host is told `changed` with the new title", async () => {
    const view = await schedule();
    const stored = await eventRow(view.id);
    const before = structuredClone(theEvent());
    const res = await patch(view.id, { title: "  Renamed review " });
    expect(res.status).toBe(200);
    expect(res.headers.get("ETag")).toBe('"s1"');
    const after = await json(res);
    expect(after).toMatchObject({ id: view.id, title: "Renamed review", status: "draft", scheduled: true, schedule: { version: 1 } });

    expect(patches()).toHaveLength(1);
    expect(patches()[0]).toMatchObject({ subject: "ann@x.test", calendarId: "primary", sendUpdates: "all", ifMatch: stored.etag, eventId: stored.googleEventId });
    expect(kit.google.calls.filter((c) => c.method !== "insertEvent" && c.method !== "patchEvent")).toHaveLength(0);
    const event = theEvent();
    expect(event.summary).toBe("Renamed review");
    // Only what changed is sent for the time: the same instants, and the guests' responses are not asked to be given again.
    expect(event.start).toEqual(before.start);
    expect(event.end).toEqual(before.end);

    const meeting = await row(view.id);
    expect(meeting).toMatchObject({ title: "Renamed review", scheduleVersion: 1, status: "draft" });
    const now = await eventRow(view.id);
    expect(now.etag).toBe(event.etag);
    expect(now.etag).not.toBe(stored.etag);
    expect(now.googleUpdatedAt.toISOString()).toBe(new Date(event.updated).toISOString());
    expect(now.writeLeaseUntil).toBeNull();

    // The host: `linked` at the create, `changed` now, with `scheduled: true`, delivered; the row is gone.
    expect(kit.fake.notices.map((n) => (n.body as Json)["event"])).toEqual(["linked", "changed"]);
    expect(kit.fake.notices[1]!.body).toMatchObject({ seq: 2, meeting: { id: view.id, title: "Renamed review", startsAt: view.schedule.plannedStart, scheduled: true }, entity: { type: "deal", id: "d1" } });
    expect(await kit.db.hostNotice.count()).toBe(0);
    // No origin task: no task notice. The time did not move: the same two reminders.
    expect(await kit.db.taskMeetingNotice.count()).toBe(0);
    expect(await reminderJobs(view.id)).toHaveLength(2);
    // The channel wake-up (T24) is asked again; the singleton makes it one job.
    expect(await kit.db.meetingJob.count({ where: { kind: "calendar_channels" } })).toBe(1);
  });

  it("a new time: the event, the meeting and the version move; a `changed` notice with the new start; both reminders are enqueued again", async () => {
    const view = await schedule();
    const start = at(48);
    const end = new Date(Date.parse(start) + 90 * 60_000).toISOString();
    const res = await patch(view.id, { plannedStart: start, plannedEnd: end });
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ schedule: { version: 1, plannedStart: start, plannedEnd: end, timeZone: "Europe/Rome" } });

    const call = patches()[0]!;
    expect(call.sendUpdates).toBe("all");
    expect(theEvent().start).toEqual({ dateTime: start, timeZone: "Europe/Rome" });
    expect(theEvent().end).toEqual({ dateTime: end, timeZone: "Europe/Rome" });
    // The title was not asked to change.
    expect(theEvent().summary).toBe("Quarterly review");

    const meeting = await row(view.id);
    expect(meeting.startsAt.toISOString()).toBe(start);
    expect(meeting.plannedEndsAt!.toISOString()).toBe(end);
    expect(meeting.scheduleVersion).toBe(1);

    expect(kit.fake.notices[1]!.body).toMatchObject({ event: "changed", meeting: { title: "Quarterly review", startsAt: start, scheduled: true } });
    const jobs = await reminderJobs(view.id);
    expect(jobs.map((j) => j.attemptId)).toEqual([
      `start:${view.schedule.plannedStart}`,
      `end:${view.schedule.plannedStart}`,
      `start:${start}`,
      `end:${start}`,
    ]);
    expect(jobs.slice(2).map((j) => j.runAfter.toISOString())).toEqual([start, new Date(Date.parse(end) + 15 * 60_000).toISOString()]);
  });

  it("the old reminders of a moved start do nothing; the new ones send once (AC-9.3)", async () => {
    const view = await schedule();
    const oldStart = new Date(view.schedule.plannedStart);
    const start = at(72);
    expect((await patch(view.id, { plannedStart: start, plannedEnd: new Date(Date.parse(start) + HOUR).toISOString() })).status).toBe(200);
    const jobs = await reminderJobs(view.id);
    expect(jobs).toHaveLength(4);

    const delivered: string[] = [];
    const handler = createMeetingReminder({
      // Long after everything is due: only the planned time in the job's token can tell the old ones from the new.
      now: () => new Date(Date.parse(start) + 6 * HOUR),
      deliver: async (event) => {
        delivered.push(`${event.kind}:${event.idempotencyKey}`);
        return "sent";
      },
    });
    const run = (job: (typeof jobs)[number]) =>
      handler({
        job: { id: job.id, kind: "meeting_reminder", meetingId: job.meetingId, summaryId: null, noticeId: null, attemptId: job.attemptId, attempts: 1, maxAttempts: 6 },
        attemptId: job.attemptId,
        attempt: 1,
        signal: new AbortController().signal,
        commit: async (fn) => appDb.$transaction(async (tx) => ({ committed: true, value: await fn(tx) }) as const),
      });

    for (const job of jobs.slice(0, 2)) await run(job);
    expect(delivered).toEqual([]);
    for (const job of jobs.slice(2)) await run(job);
    expect(delivered).toEqual([
      `meeting_starting:meeting-reminder:${view.id}:meeting_starting:${Date.parse(start)}`,
      `meeting_not_recorded:meeting-reminder:${view.id}:meeting_not_recorded:${Date.parse(start)}`,
    ]);
    expect(oldStart.getTime()).not.toBe(Date.parse(start));
  });

  it("only the end moves: the start is not asked of Google as new, both reminders are enqueued again, and the task is not told (it shows the start)", async () => {
    kit.activities.setTask({ id: "t1", kind: "pre_sales", deal: { id: "d1" } });
    const view = await kit.scheduled({ originTaskId: "t1" });
    expect(await kit.db.taskMeetingNotice.count()).toBe(1);
    const end = new Date(Date.parse(view.schedule.plannedStart) + 2 * HOUR).toISOString();
    expect((await patch(view.id, { plannedEnd: end })).status).toBe(200);
    expect((await row(view.id)).plannedEndsAt!.toISOString()).toBe(end);
    expect(theEvent().end!.dateTime).toBe(end);
    expect(theEvent().start!.dateTime).toBe(view.schedule.plannedStart);
    expect(await reminderJobs(view.id)).toHaveLength(4);
    // The host shows the title and the start: neither changed.
    expect(kit.fake.notices.map((n) => (n.body as Json)["event"])).toEqual(["linked"]);
    expect(await kit.db.taskMeetingNotice.count()).toBe(1);
  });

  it("an origin task's line follows a moved start (T13) with the new planned start and the next seq", async () => {
    kit.activities.setTask({ id: "t1", kind: "pre_sales", deal: { id: "d1" } });
    const view = await kit.scheduled({ originTaskId: "t1" });
    const start = at(30);
    expect((await patch(view.id, { plannedStart: start, plannedEnd: new Date(Date.parse(start) + HOUR).toISOString() })).status).toBe(200);
    const outbox = await kit.db.taskMeetingNotice.findMany({ orderBy: { seq: "asc" } });
    expect(outbox.map((r) => [r.seq, r.event, r.cancelled])).toEqual([[1, "linked", false], [2, "changed", false]]);
    expect(outbox[1]!.plannedStart!.toISOString()).toBe(start);
    expect(await kit.db.meetingJob.count({ where: { kind: "deliver_task_notice" } })).toBeGreaterThanOrEqual(2);
  });

  it("`online` to `in_person` removes the Meet; back to `online` adds a request that names the new version (AC-1.7); the host hears nothing of a format", async () => {
    const view = await schedule();
    expect(theEvent().conferenceData?.createRequest?.requestId).toBe(`${view.id}-0`);
    expect((await eventRow(view.id)).conference).toBe(true);

    expect((await patch(view.id, { format: "in_person" })).status).toBe(200);
    expect(theEvent().conferenceData).toBeUndefined();
    expect(await eventRow(view.id)).toMatchObject({ conference: false });
    expect(await row(view.id)).toMatchObject({ format: "in_person", scheduleVersion: 1 });

    expect((await patch(view.id, { format: "online" }, { version: 1 })).status).toBe(200);
    expect(theEvent().conferenceData?.createRequest?.requestId).toBe(`${view.id}-2`);
    expect(theEvent().conferenceData?.entryPoints?.[0]?.uri).toContain("meet.example.test");
    expect(await eventRow(view.id)).toMatchObject({ conference: true });
    expect(await row(view.id)).toMatchObject({ format: "online", scheduleVersion: 2 });

    expect(patches().map((c) => c.sendUpdates)).toEqual(["all", "all"]);
    // Neither the title nor the start moved: nothing for the host, nothing for the reminders.
    expect(kit.fake.notices.map((n) => (n.body as Json)["event"])).toEqual(["linked"]);
    expect(await reminderJobs(view.id)).toHaveLength(2);
  });

  it("a format that is already the event's asks for no second Meet", async () => {
    const view = await schedule();
    expect((await patch(view.id, { title: "Same format", format: "online" })).status).toBe(200);
    // The Meet of the create is the one still there: the patch carried no conference member.
    expect(theEvent().conferenceData?.createRequest?.requestId).toBe(`${view.id}-0`);
  });

  it("a language change rewrites the description in the new language (AC-3.1); the notice and the link, nothing else", async () => {
    const view = await schedule();
    expect(theEvent().description).toBe(`${recordingNotice.en}\n\n${env.SUITE_PUBLIC_URL}/my-meetings/m/${view.id}`);
    expect((await patch(view.id, { language: "it" })).status).toBe(200);
    expect(theEvent().description).toBe(describeEvent({ language: "it", meetingId: view.id, suitePublicUrl: env.SUITE_PUBLIC_URL as string }));
    expect(theEvent().description).toBe(`${recordingNotice.it}\n\n${env.SUITE_PUBLIC_URL}/my-meetings/m/${view.id}`);
    expect(await row(view.id)).toMatchObject({ language: "it", scheduleVersion: 1 });
  });

  it("every change carries the description, even a title-only one (AC-3.1: an event changed by Operai starts with the notice)", async () => {
    const view = await schedule();
    // Somebody edits the description in Google; the sync takes the etag (as the T26 merge does) and the next Operai change puts the notice back.
    await kit.google.patchEvent("ann@x.test", theEvent().id, { description: "my own text", sendUpdates: "none" });
    await kit.db.calendarEvent.update({ where: { meetingId: view.id }, data: { etag: theEvent().etag, googleUpdatedAt: new Date(theEvent().updated) } });
    expect(theEvent().description).toBe("my own text");
    expect((await patch(view.id, { title: "Now with notice" })).status).toBe(200);
    expect(theEvent().description).toBe(`${recordingNotice.en}\n\n${env.SUITE_PUBLIC_URL}/my-meetings/m/${view.id}`);
  });

  it("the time zone alone: the same instants in the new zone, a new version, no notice, no reminders", async () => {
    const view = await schedule();
    expect((await patch(view.id, { timeZone: "europe/london" })).status).toBe(200);
    expect(theEvent().start).toEqual({ dateTime: view.schedule.plannedStart, timeZone: "Europe/London" });
    expect(theEvent().end).toEqual({ dateTime: view.schedule.plannedEnd, timeZone: "Europe/London" });
    expect(await eventRow(view.id)).toMatchObject({ timeZone: "Europe/London" });
    expect(await row(view.id)).toMatchObject({ scheduleVersion: 1 });
    expect(kit.fake.notices).toHaveLength(1);
    expect(await reminderJobs(view.id)).toHaveLength(2);
  });
});

describe("the participants are the list given, and the event's guests are set to them again (AC-4.1, AC-5.5)", () => {
  it("a list: the event's attendees are the organiser and the invitees (externals with a name); the rows and the 'added' notification follow", async () => {
    kit.roster.set("bob", "Bob@X.test");
    const view = await schedule();
    const res = await patch(view.id, {
      participants: [
        { kind: "user", userId: "bob" },
        { kind: "external", name: "Cora Client", organisation: "Acme", email: "Cora@Client.EXAMPLE" },
      ],
    });
    expect(res.status).toBe(200);
    expect(theEvent().attendees?.map((a) => a.email)).toEqual(["ann@x.test", "bob@x.test", "cora@client.example"]);
    expect(theEvent().attendees?.find((a) => a.email === "cora@client.example")?.displayName).toBe("Cora Client");
    const rows = await participantsOf(view.id);
    expect(rows.map((r) => [r.userId, r.externalName, r.externalOrganisation, r.email, r.answer, r.addedBy])).toEqual([
      ["bob", null, null, "bob@x.test", "no_answer", "ann"],
      [null, "Cora Client", "Acme", "cora@client.example", "no_answer", "ann"],
    ]);
    expect(await row(view.id)).toMatchObject({ scheduleVersion: 1 });
    // The participants alone change neither the title nor the start: no notice for the host.
    expect(kit.fake.notices).toHaveLength(1);
    expect(kit.notified).toHaveLength(1);
    expect(kit.notified[0]).toMatchObject({ kind: "participant_added", recipientIds: ["bob"], actorId: "ann", meetingId: view.id });
    expect(patches()[0]!.sendUpdates).toBe("all");
  });

  it("removing a participant removes the guest; a kept one is not told 'added' again", async () => {
    const view = await kit.scheduled({ participants: [{ kind: "user", userId: "bob" }, { kind: "user", userId: "carl" }] });
    kit.notified.length = 0;
    expect((await patch(view.id, { participants: [{ kind: "user", userId: "bob" }] })).status).toBe(200);
    expect(theEvent().attendees?.map((a) => a.email)).toEqual(["ann@x.test", "bob@x.test"]);
    expect((await participantsOf(view.id)).map((r) => r.userId)).toEqual(["bob"]);
    expect(kit.notified).toHaveLength(0);
  });

  it("guests added in Google are removed by the next change made in Operai (AC-5.5); the meeting's participants were never touched", async () => {
    const view = await kit.scheduled({ participants: [{ kind: "user", userId: "bob" }] });
    const eventId = theEvent().id;
    // A person adds a guest in Google; the sync applies the new etag without touching the participants (T26).
    await kit.google.patchEvent("ann@x.test", eventId, {
      attendees: [...theEvent().attendees!, { email: "stranger@elsewhere.example" }],
      sendUpdates: "none",
    });
    await kit.db.calendarEvent.update({ where: { meetingId: view.id }, data: { etag: theEvent().etag, googleUpdatedAt: new Date(theEvent().updated) } });
    expect(theEvent().attendees?.map((a) => a.email)).toContain("stranger@elsewhere.example");
    expect((await participantsOf(view.id)).map((r) => r.userId)).toEqual(["bob"]);

    expect((await patch(view.id, { title: "Back to the list" })).status).toBe(200);
    expect(theEvent().attendees?.map((a) => a.email)).toEqual(["ann@x.test", "bob@x.test"]);
    expect(patches().at(-1)!.sendUpdates).toBe("all");
  });

  it("a guest removed in Google is invited again by the next change", async () => {
    const view = await kit.scheduled({ participants: [{ kind: "user", userId: "bob" }, { kind: "user", userId: "carl" }] });
    await kit.google.patchEvent("ann@x.test", theEvent().id, { attendees: theEvent().attendees!.filter((a) => a.email !== "carl@x.test"), sendUpdates: "none" });
    await kit.db.calendarEvent.update({ where: { meetingId: view.id }, data: { etag: theEvent().etag, googleUpdatedAt: new Date(theEvent().updated) } });
    expect((await patch(view.id, { format: "in_person" })).status).toBe(200);
    expect(theEvent().attendees?.map((a) => a.email)).toEqual(["ann@x.test", "bob@x.test", "carl@x.test"]);
  });

  it("answers stay with the guests that stay; a guest whose address changed starts again", async () => {
    const view = await kit.scheduled({
      participants: [{ kind: "user", userId: "bob" }, { kind: "external", name: "Cora", email: "cora@client.example" }, { kind: "external", name: "Dan", email: "dan@client.example" }],
    });
    await kit.db.meetingParticipant.updateMany({ where: { meetingId: view.id }, data: { answer: "accepted", answeredAt: new Date() } });

    const res = await patch(view.id, {
      title: "Answers kept",
      participants: [
        { kind: "user", userId: "bob" },
        { kind: "external", name: "Cora", email: "cora@client.example" },
        { kind: "external", name: "Dan", email: "dan.new@client.example" },
      ],
    });
    expect(res.status).toBe(200);
    const rows = await participantsOf(view.id);
    expect(rows.map((r) => [r.userId ?? r.externalName, r.email, r.answer])).toEqual([
      ["bob", "bob@x.test", "accepted"],
      ["Cora", "cora@client.example", "accepted"],
      ["Dan", "dan.new@client.example", "no_answer"],
    ]);
  });

  it("without a `participants` member the list stays and the directory is not asked: the stored addresses are invited again", async () => {
    const view = await kit.scheduled({ participants: [{ kind: "user", userId: "bob" }, { kind: "external", name: "Cora", email: "cora@client.example" }] });
    kit.directory.calls.length = 0;
    kit.directory.mode = "down";
    expect((await patch(view.id, { title: "Offline directory" })).status).toBe(200);
    expect(kit.directory.calls).toHaveLength(0);
    expect(theEvent().attendees?.map((a) => a.email)).toEqual(["ann@x.test", "bob@x.test", "cora@client.example"]);
  });

  it("the directory down for a list that is given: 503 identity_unavailable, nothing changed, no Google call, the event not leased", async () => {
    const view = await schedule();
    kit.directory.mode = "down";
    const before = await snapshot(view.id);
    const res = await patch(view.id, { participants: [{ kind: "user", userId: "bob" }] });
    expect(res.status).toBe(503);
    expect((await json(res)).code).toBe("identity_unavailable");
    expect(patches()).toHaveLength(0);
    expect(await snapshot(view.id)).toEqual(before);
  });

  it("a colleague who is not in the active roster: 422 on that entry, and an address that repeats another's is named", async () => {
    kit.roster.set("bob", "shared@x.test");
    const view = await schedule();
    const gone = await patch(view.id, { participants: [{ kind: "user", userId: "nobody" }] });
    expect(gone.status).toBe(422);
    expect((await json(gone)).errors).toEqual([{ field: "participants[0].userId", code: "not_active" }]);

    const clash = await patch(view.id, {
      participants: [{ kind: "user", userId: "bob" }, { kind: "external", name: "Eve", email: "Shared@X.test" }, { kind: "external", name: "Me", email: "ANN@x.test" }],
    });
    expect(clash.status).toBe(422);
    expect((await json(clash)).errors).toEqual([
      { field: "participants[1].email", code: "duplicate" },
      { field: "participants[2].email", code: "is_creator" },
    ]);
    expect(patches()).toHaveLength(0);
  });
});

describe("a change that Google refuses or cannot take changes nothing (AC-4.2)", () => {
  const failures: [string, "unavailable" | "refused" | "not_available" | "412", number, string][] = [
    ["unavailable", "unavailable", 503, "calendar_unavailable"],
    ["refused", "refused", 502, "calendar_refused"],
    ["not available", "not_available", 422, "calendar_not_available"],
    ["its etag moved (412)", "412", 409, "calendar_changed"],
  ];

  for (const [name, failure, status, code] of failures) {
    it(`Google ${name}: ${status} ${code}; the meeting, its participants, notices and reminders are as they were, and the lease is released`, async () => {
      kit.roster.set("bob", "bob@x.test");
      const view = await kit.scheduled({ participants: [{ kind: "user", userId: "carl" }] });
      kit.notified.length = 0;
      const before = await snapshot(view.id);
      kit.google.inject("patchEvent", failure);
      const res = await patch(view.id, {
        title: "Never applied",
        plannedStart: at(50),
        plannedEnd: at(51),
        format: "in_person",
        language: "it",
        participants: [{ kind: "user", userId: "bob" }],
      });
      expect(res.status).toBe(status);
      expect((await json(res)).code).toBe(code);

      expect(patches()).toHaveLength(1);
      expect(await snapshot(view.id)).toEqual(before);
      expect((await eventRow(view.id)).writeLeaseUntil).toBeNull();
      expect(kit.notified).toHaveLength(0);

      // Nothing is stuck: the same change goes through now.
      const again = await patch(view.id, { title: "Applied now" });
      expect(again.status).toBe(200);
      expect((await row(view.id)).scheduleVersion).toBe(1);
      expect(logged.join("\n")).not.toContain("Never applied");
    });
  }

  it("a Google that has the event deleted answers calendar_changed: the sync is about to cancel the meeting", async () => {
    const view = await schedule();
    kit.google.simulateDelete("ann@x.test", theEvent().id);
    const before = await row(view.id);
    const res = await patch(view.id, { title: "Too late" });
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe("calendar_changed");
    expect(await row(view.id)).toEqual(before);
    expect((await eventRow(view.id)).writeLeaseUntil).toBeNull();
  });

  it("a write that timed out but landed: 503 and the meeting is unchanged; Google then holds the new title, so the retry is a calendar_changed until the sync catches up", async () => {
    const view = await schedule();
    kit.google.inject("patchEvent", "committed-then-timeout");
    const res = await patch(view.id, { title: "Landed anyway" });
    expect(res.status).toBe(503);
    expect((await row(view.id)).title).toBe("Quarterly review");
    expect((await row(view.id)).scheduleVersion).toBe(0);
    expect(theEvent().summary).toBe("Landed anyway");
    expect((await eventRow(view.id)).writeLeaseUntil).toBeNull();

    const retry = await patch(view.id, { title: "Landed anyway" });
    expect(retry.status).toBe(409);
    expect((await json(retry)).code).toBe("calendar_changed");
    // The sync takes the new etag and title (T26); the same request is then an unchanged one: nothing to send, nothing to mail.
    await kit.db.calendarEvent.update({ where: { meetingId: view.id }, data: { etag: theEvent().etag, googleUpdatedAt: new Date(theEvent().updated) } });
    await kit.db.meeting.update({ where: { id: view.id }, data: { title: "Landed anyway", scheduleVersion: { increment: 1 } } });
    const settled = await patch(view.id, { title: "Landed anyway" }, { version: 1 });
    expect(settled.status).toBe(200);
    expect(patches()).toHaveLength(2);
  });

  it("a Google error that carries text is never logged or returned", async () => {
    const view = await schedule();
    kit.google.inject("patchEvent", "unavailable");
    const res = await patch(view.id, { title: "Secret Title", participants: [{ kind: "external", name: "Eve", email: "eve@client.example" }] });
    expect(res.status).toBe(503);
    const text = JSON.stringify(await json(res)) + logged.join("\n");
    for (const secret of ["Secret Title", "eve@client.example", "ann@x.test"]) expect(text).not.toContain(secret);
  });
});

describe("If-Match and who may change (AC-4.5, plan § Change step 1)", () => {
  it("no If-Match: 428 precondition_required, and so is one that is not `\"s<n>\"` (a bare number, a weak tag, a list); no Google call", async () => {
    const view = await schedule();
    const none = await patch(view.id, { title: "x" }, { version: null });
    expect(none.status).toBe(428);
    expect((await json(none)).code).toBe("precondition_required");
    for (const header of ['"0"', 's0', 'W/"s0"', '"s0", "s1"', '"sx"', '""', '"s-1"']) {
      const res = await patch(view.id, { title: "x" }, { version: null, headers: { "If-Match": header } });
      expect(res.status).toBe(428);
    }
    expect(patches()).toHaveLength(0);
    expect((await row(view.id)).title).toBe("Quarterly review");
  });

  it("a version that is not the meeting's: 412 stale, in both directions, with no Google call; a repeat of a finished change is stale too", async () => {
    const view = await schedule();
    const ahead = await patch(view.id, { title: "x" }, { version: 1 });
    expect(ahead.status).toBe(412);
    expect((await json(ahead)).code).toBe("stale");
    expect(patches()).toHaveLength(0);

    expect((await patch(view.id, { title: "First" })).status).toBe(200);
    const repeat = await patch(view.id, { title: "First" });
    expect(repeat.status).toBe(412);
    const behind = await patch(view.id, { title: "Second" }, { version: 0 });
    expect(behind.status).toBe(412);
    expect(patches()).toHaveLength(1);
    expect((await row(view.id)).scheduleVersion).toBe(1);
  });

  it("a stale version is answered before the body is judged", async () => {
    const view = await schedule();
    const res = await patch(view.id, { title: "" }, { version: 7 });
    expect(res.status).toBe(412);
  });

  it("the version follows the ETag: every applied change and nothing else moves it, and the view says the same number", async () => {
    const view = await schedule();
    expect(view.schedule.version).toBe(0);
    const first = await patch(view.id, { title: "One" });
    expect(first.headers.get("ETag")).toBe('"s1"');
    expect((await json(first)).schedule.version).toBe(1);
    const same = await patch(view.id, { title: "One" }, { version: 1 });
    expect(same.status).toBe(200);
    expect(same.headers.get("ETag")).toBe('"s1"');
    const second = await patch(view.id, { title: "Two" }, { version: 1 });
    expect(second.headers.get("ETag")).toBe('"s2"');
    const read = await kit.call("ann", "GET", `/meetings/${view.id}`);
    expect(read.headers.get("ETag")).toBe('"s2"');
  });

  it("a participant, and a reader of the host, cannot change it: 403 creator_only, with no Google call; a stranger gets the 404 of a missing id", async () => {
    const view = await kit.scheduled({ participants: [{ kind: "user", userId: "bob" }] });
    const participant = await kit.changeSchedule("bob", view.id, { title: "Mine now" });
    expect(participant.status).toBe(403);
    expect((await json(participant)).code).toBe("creator_only");

    const stranger = await kit.changeSchedule("carl", view.id, { title: "Mine now" });
    const missing = await kit.changeSchedule("carl", "does-not-exist", { title: "Mine now" });
    expect(stranger.status).toBe(404);
    expect(await json(stranger)).toEqual({ ...(await json(missing)), instance: `/meetings/${view.id}/schedule` });
    expect(patches()).toHaveLength(0);
    expect((await row(view.id)).title).toBe("Quarterly review");
  });

  it("a creator who is deactivated is frozen (403 frozen); one who lost `meetings:access` gets 403 meetings_access_required", async () => {
    const view = await schedule();
    kit.grant("ann");
    const noAccess = await patch(view.id, { title: "x" });
    expect(noAccess.status).toBe(403);
    expect((await json(noAccess)).code).toBe("meetings_access_required");
    kit.grant("ann", "access");
    kit.deactivate("ann");
    const frozen = await patch(view.id, { title: "x" });
    expect(frozen.status).toBe(403);
    expect((await json(frozen)).code).toBe("frozen");
    expect(patches()).toHaveLength(0);
  });

  it("no token is 401, an unknown id 404, and the switch off is the 404 of a missing path before authentication", async () => {
    const view = await schedule();
    expect((await kit.changeSchedule(null, view.id, { title: "x" })).status).toBe(401);
    expect((await patch("does-not-exist", { title: "x" })).status).toBe(404);
    setCalendarSwitchForTests(false);
    const off = await kit.changeSchedule(null, view.id, { title: "x" });
    expect(off.status).toBe(404);
    expect((await json(off)).detail).toBe(`PATCH /meetings/${view.id}/schedule does not exist`);
  });
});

describe("a meeting that has left `draft`, and one that is not scheduled (AC-4.6, plan § Change step 1)", () => {
  const left: [string, Record<string, unknown>][] = [
    ["recording started", { status: "recording" }],
    ["processing", { status: "processing", processingStartedAt: new Date() }],
    ["ready", { status: "ready", processingStartedAt: new Date() }],
    ["failed", { status: "failed", processingStartedAt: new Date() }],
    ["cancelled", { status: "cancelled", cancelledAt: new Date(), cancelledVia: "creator" }],
  ];
  for (const [name, over] of left) {
    it(`${name}: 409 not_draft with no Google call, whatever else is wrong with the request (428, 412, 422)`, async () => {
      const view = await schedule();
      await kit.db.meeting.update({ where: { id: view.id }, data: over as never });
      const before = await snapshot(view.id);
      for (const options of [{ version: 0 }, { version: null }, { version: 9 }]) {
        const res = await patch(view.id, { title: "" }, options);
        expect(res.status).toBe(409);
        expect((await json(res)).code).toBe("not_draft");
      }
      expect(kit.google.calls.filter((c) => c.method === "patchEvent")).toHaveLength(0);
      expect(await snapshot(view.id)).toEqual(before);
    });
  }

  it("a detached meeting: 409 not_following with zero Google calls, and cancel still works (T83)", async () => {
    const view = await schedule();
    await kit.db.calendarEvent.update({ where: { meetingId: view.id }, data: { detachedAt: new Date() } });
    const before = await snapshot(view.id);
    const calls = kit.google.calls.length;
    const res = await patch(view.id, { title: "Nope" }, { version: 0 });
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe("not_following");
    expect(kit.google.calls).toHaveLength(calls);
    expect(await snapshot(view.id)).toEqual(before);
    expect((await kit.cancel("ann", view.id)).status).toBe(200);
  });

  it("a draft with no calendar event: 409 not_scheduled, no Google call", async () => {
    const draft = await kit.seedDraft();
    const res = await patch(draft.id, { title: "x" }, { version: 0 });
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe("not_scheduled");
    expect(kit.google.calls).toHaveLength(0);
    expect(await row(draft.id)).toEqual(draft);
  });

  it("recording starts while Google is being asked: the change is refused (409 not_draft), the meeting keeps its values and the lease is released", async () => {
    const view = await schedule();
    const real = kit.google;
    setCalendarAccessForTests(
      createCalendarAccess({
        client: {
          ...real,
          patchEvent: async (subject, eventId, input) => {
            await kit.db.meeting.update({ where: { id: view.id }, data: { status: "processing", processingStartedAt: new Date() } });
            return real.patchEvent(subject, eventId, input);
          },
        },
        domains: ["x.test"],
      }),
    );
    const res = await patch(view.id, { title: "Raced" });
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe("not_draft");
    expect(await row(view.id)).toMatchObject({ title: "Quarterly review", scheduleVersion: 0, status: "processing" });
    expect((await eventRow(view.id)).writeLeaseUntil).toBeNull();
    expect(kit.fake.notices).toHaveLength(1);
  });
});

describe("the same rules as a create, over the stored meeting merged with the body (AC-1.3, US-2; T15)", () => {
  it("every invalid member is named in one pass, with codes only; nothing changes and Google is not asked", async () => {
    const view = await schedule();
    const before = await snapshot(view.id);
    const res = await patch(view.id, {
      title: "   ",
      format: "hybrid",
      language: "fr",
      plannedStart: at(-5),
      plannedEnd: at(-6),
      timeZone: "Not/AZone",
      participants: [{ kind: "user", userId: "ann" }, { kind: "external", name: "Eve" }],
    });
    expect(res.status).toBe(422);
    const body = await json(res);
    expect(body.code).toBe("validation");
    expect(body.errors).toEqual([
      { field: "title", code: "required" },
      { field: "format", code: "invalid" },
      { field: "language", code: "invalid" },
      { field: "plannedStart", code: "not_in_future" },
      { field: "plannedEnd", code: "not_after_start" },
      { field: "timeZone", code: "invalid" },
      { field: "participants[0].userId", code: "is_creator" },
      { field: "participants[1].email", code: "required" },
    ]);
    expect(kit.google.callsOf("patchEvent")).toHaveLength(0);
    expect(await snapshot(view.id)).toEqual(before);
  });

  it("a member that is null is a member given: it is judged, not skipped", async () => {
    const view = await schedule();
    const res = await patch(view.id, { title: null, plannedStart: null });
    expect(res.status).toBe(422);
    expect((await json(res)).errors).toEqual([
      { field: "title", code: "required" },
      { field: "plannedStart", code: "required" },
    ]);
  });

  it("the duration and the instants follow AC-1.3 against the stored time: an end alone is judged against the stored start (at most 3 h)", async () => {
    const view = await schedule();
    const tooLong = await patch(view.id, { plannedEnd: new Date(Date.parse(view.schedule.plannedStart) + 3 * HOUR + 1000).toISOString() });
    expect(tooLong.status).toBe(422);
    expect((await json(tooLong)).errors).toEqual([{ field: "plannedEnd", code: "too_long" }]);
    const before = await patch(view.id, { plannedEnd: new Date(Date.parse(view.schedule.plannedStart) - 1000).toISOString() });
    expect((await json(before)).errors).toEqual([{ field: "plannedEnd", code: "not_after_start" }]);
    // A start alone is judged against the stored end: moved past it, the pair is refused.
    const startOnly = await patch(view.id, { plannedStart: new Date(Date.parse(view.schedule.plannedEnd) + HOUR).toISOString() });
    expect((await json(startOnly)).errors).toEqual([{ field: "plannedEnd", code: "not_after_start" }]);
    const exactly = await patch(view.id, { plannedEnd: new Date(Date.parse(view.schedule.plannedStart) + 3 * HOUR).toISOString() });
    expect(exactly.status).toBe(200);
  });

  it("an instant needs an offset; a local time is refused, and 30 participants are the most", async () => {
    const view = await schedule();
    const local = await patch(view.id, { plannedStart: "2031-01-01T10:00:00" });
    expect((await json(local)).errors).toEqual([{ field: "plannedStart", code: "invalid" }]);
    const many = await patch(view.id, { participants: Array.from({ length: 31 }, (_, i) => ({ kind: "external", name: `P${i}`, email: `p${i}@client.example` })) });
    expect((await json(many)).errors).toEqual([{ field: "participants", code: "too_many" }]);
    expect(kit.google.callsOf("patchEvent")).toHaveLength(0);
  });

  it("a body that is not an object is a 422 on `body`, a list of unknown members is ignored (the host cannot be changed here, AC-4.8)", async () => {
    const view = await schedule();
    for (const body of [[], "title", 5]) {
      const res = await patch(view.id, body);
      expect(res.status).toBe(422);
    }
    const ignored = await patch(view.id, { title: "Kept host", host: { app: "crm", entityType: "deal", entityId: "d2" }, status: "ready", creatorUserId: "bob", originTaskId: "t9" });
    expect(ignored.status).toBe(200);
    expect(await row(view.id)).toMatchObject({ hostEntityId: "d1", status: "draft", creatorUserId: "ann", originTaskId: null, title: "Kept host" });
  });

  describe("a time Google moved is taken as it is (A9): a time the change does not touch is not judged again", () => {
    /** Google moved the meeting into the past and made it 5 hours long; the sync applied it (the version follows). */
    async function movedByGoogle(view: Json) {
      const start = new Date(Date.now() - 2 * HOUR);
      const end = new Date(start.getTime() + 5 * HOUR);
      await kit.db.meeting.update({ where: { id: view.id }, data: { startsAt: start, plannedEndsAt: end, scheduleVersion: 1 } });
      kit.google.simulateEdit("ann@x.test", theEvent().id, { start: { dateTime: start.toISOString() }, end: { dateTime: end.toISOString() } });
      await kit.db.calendarEvent.update({ where: { meetingId: view.id }, data: { etag: theEvent().etag, googleUpdatedAt: new Date(theEvent().updated) } });
      return { start, end };
    }

    it("a title edit works, and the event's times are not sent again", async () => {
      const view = await schedule();
      const { start, end } = await movedByGoogle(view);
      const res = await patch(view.id, { title: "Still editable" }, { version: 1 });
      expect(res.status).toBe(200);
      const meeting = await row(view.id);
      expect(meeting.title).toBe("Still editable");
      expect(meeting.startsAt.getTime()).toBe(start.getTime());
      expect(meeting.plannedEndsAt!.getTime()).toBe(end.getTime());
      expect(meeting.scheduleVersion).toBe(2);
      expect(theEvent().summary).toBe("Still editable");
      expect(new Date(theEvent().start!.dateTime).getTime()).toBe(start.getTime());
      // Neither the start nor the end is new: no task line, no reminder, and the host hears of the title only.
      expect(await reminderJobs(view.id)).toHaveLength(2);
      expect(kit.fake.notices.at(-1)!.body).toMatchObject({ event: "changed", meeting: { title: "Still editable" } });
    });

    it("the unchanged instants a client sends back are the same time, not a new one; a participant change also works", async () => {
      const view = await schedule();
      const { start, end } = await movedByGoogle(view);
      const res = await patch(
        view.id,
        { title: "Echo", plannedStart: start.toISOString(), plannedEnd: end.toISOString(), participants: [{ kind: "user", userId: "bob" }] },
        { version: 1 },
      );
      expect(res.status).toBe(200);
      expect((await participantsOf(view.id)).map((r) => r.userId)).toEqual(["bob"]);
      expect((await row(view.id)).scheduleVersion).toBe(2);
      expect(await reminderJobs(view.id)).toHaveLength(2);
    });

    it("a start that is changed is judged: in the past is refused; an end that is changed is judged against the stored start", async () => {
      const view = await schedule();
      const { start } = await movedByGoogle(view);
      const past = await patch(view.id, { plannedStart: at(-1), plannedEnd: at(-0.5) }, { version: 1 });
      expect(past.status).toBe(422);
      expect((await json(past)).errors).toEqual([{ field: "plannedStart", code: "not_in_future" }]);

      const longer = await patch(view.id, { plannedEnd: new Date(start.getTime() + 4 * HOUR).toISOString() }, { version: 1 });
      expect(longer.status).toBe(422);
      expect((await json(longer)).errors).toEqual([{ field: "plannedEnd", code: "too_long" }]);

      const shorter = await patch(view.id, { plannedEnd: new Date(start.getTime() + HOUR).toISOString() }, { version: 1 });
      expect(shorter.status).toBe(200);
      expect((await row(view.id)).plannedEndsAt!.getTime()).toBe(start.getTime() + HOUR);
      expect(await reminderJobs(view.id)).toHaveLength(4);
    });

    it("a start moved to the future with the end left over from Google's 5 hours is refused on the pair (the end is not 'unchanged' for it)", async () => {
      const view = await schedule();
      await movedByGoogle(view);
      const res = await patch(view.id, { plannedStart: at(5) }, { version: 1 });
      expect(res.status).toBe(422);
      expect((await json(res)).errors).toEqual([{ field: "plannedEnd", code: "not_after_start" }]);
    });
  });
});

describe("a change that changes nothing", () => {
  it("the same values (the participants too): 200 with the same version and ETag, no Google call, no notice, no job", async () => {
    const view = await kit.scheduled({ participants: [{ kind: "user", userId: "bob" }, { kind: "external", name: "Cora", email: "cora@client.example" }] });
    const before = await snapshot(view.id);
    const jobsBefore = await kit.db.meetingJob.count();
    kit.notified.length = 0;
    const res = await patch(view.id, {
      title: ` ${view.title} `,
      format: view.format,
      language: view.language,
      plannedStart: view.schedule.plannedStart,
      plannedEnd: view.schedule.plannedEnd,
      timeZone: view.schedule.timeZone,
      participants: [{ kind: "external", name: "Cora", email: "CORA@client.example" }, { kind: "user", userId: "bob" }],
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("ETag")).toBe('"s0"');
    expect((await json(res)).title).toBe(view.title);
    expect(patches()).toHaveLength(0);
    expect(await snapshot(view.id)).toEqual(before);
    expect(await kit.db.meetingJob.count()).toBe(jobsBefore);
    expect(kit.notified).toHaveLength(0);
  });

  it("an empty body does the same, and still needs the right version", async () => {
    const view = await schedule();
    const res = await patch(view.id, {});
    expect(res.status).toBe(200);
    expect((await json(res)).schedule.version).toBe(0);
    expect(patches()).toHaveLength(0);
    expect((await patch(view.id, {}, { version: 4 })).status).toBe(412);
  });

  it("the same instant in another spelling is the same time", async () => {
    const view = await schedule();
    // The stored start written as local time with a +02:00 offset: the very same instant.
    const spelled = (iso: string) => `${new Date(Date.parse(iso) + 2 * HOUR).toISOString().slice(0, 23)}+02:00`;
    const res = await patch(view.id, { plannedStart: spelled(view.schedule.plannedStart), plannedEnd: spelled(view.schedule.plannedEnd) });
    expect(res.status).toBe(200);
    expect(res.headers.get("ETag")).toBe('"s0"');
    expect(patches()).toHaveLength(0);
  });
});

describe("the write lease (plan § Change step 2)", () => {
  it("while a change is with Google the event is leased: a second change at the same version is 412 stale, with no second patch; the lease is cleared by the first's commit", async () => {
    const view = await schedule();
    const real = kit.google;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let entered!: () => void;
    const inside = new Promise<void>((r) => (entered = r));
    setCalendarAccessForTests(
      createCalendarAccess({
        client: {
          ...real,
          patchEvent: async (subject, eventId, input) => {
            entered();
            await gate;
            return real.patchEvent(subject, eventId, input);
          },
        },
        domains: ["x.test"],
      }),
    );
    const first = patch(view.id, { title: "First writer" });
    await inside;
    const leased = await eventRow(view.id);
    expect(leased.writeLeaseUntil).not.toBeNull();
    expect(leased.writeLeaseUntil!.getTime()).toBeGreaterThan(Date.now() + 20_000);
    expect(leased.writeLeaseUntil!.getTime()).toBeLessThanOrEqual(Date.now() + 30_000);

    const second = await patch(view.id, { title: "Second writer" });
    expect(second.status).toBe(412);
    expect((await json(second)).code).toBe("stale");

    release();
    expect((await first).status).toBe(200);
    expect(real.callsOf("patchEvent")).toHaveLength(1);
    expect(theEvent().summary).toBe("First writer");
    expect((await eventRow(view.id)).writeLeaseUntil).toBeNull();
    // The loser reloads and goes on at the new version.
    expect((await patch(view.id, { title: "Second writer" }, { version: 1 })).status).toBe(200);
  });

  it("two requests at once at the same version: exactly one is applied", async () => {
    const view = await schedule();
    const results = await Promise.all([patch(view.id, { title: "Alpha" }), patch(view.id, { title: "Beta" })]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 412]);
    expect(kit.google.callsOf("patchEvent")).toHaveLength(1);
    expect((await row(view.id)).scheduleVersion).toBe(1);
    expect((await row(view.id)).title).toBe(theEvent().summary!);
  });

  it("a lease another change still holds: 412 stale and the lease is left alone; an expired one is taken", async () => {
    const view = await schedule();
    const held = new Date(Date.now() + 25_000);
    await kit.db.calendarEvent.update({ where: { meetingId: view.id }, data: { writeLeaseUntil: held } });
    const res = await patch(view.id, { title: "Blocked" });
    expect(res.status).toBe(412);
    expect(patches()).toHaveLength(0);
    expect((await eventRow(view.id)).writeLeaseUntil!.getTime()).toBe(held.getTime());

    await kit.db.calendarEvent.update({ where: { meetingId: view.id }, data: { writeLeaseUntil: new Date(Date.now() - 1_000) } });
    expect((await patch(view.id, { title: "Free again" })).status).toBe(200);
    expect((await eventRow(view.id)).writeLeaseUntil).toBeNull();
  });
});

describe("a writer that gets in between", () => {
  it("the version moves (the sync applied a change) after the body was judged and before the lease: 412 stale, Google is not asked", async () => {
    const view = await schedule();
    const prior = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/authz/users/directory")) await kit.db.meeting.update({ where: { id: view.id }, data: { scheduleVersion: { increment: 1 } } });
      return prior(input, init);
    }) as typeof fetch;
    try {
      expect((await patch(view.id, { participants: [{ kind: "user", userId: "bob" }] })).status).toBe(412);
    } finally {
      globalThis.fetch = prior;
    }
    expect(patches()).toHaveLength(0);
    expect((await eventRow(view.id)).writeLeaseUntil).toBeNull();
  });

  it("the meeting leaves `draft` after the body was judged and before the lease: the lease statement refuses (412 stale), Google is not asked", async () => {
    const view = await schedule();
    const prior = globalThis.fetch;
    // The directory is asked for a list that is given, after the state was read and before the lease is taken.
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/authz/users/directory")) await kit.db.meeting.update({ where: { id: view.id }, data: { status: "processing", processingStartedAt: new Date() } });
      return prior(input, init);
    }) as typeof fetch;
    try {
      const res = await patch(view.id, { participants: [{ kind: "user", userId: "bob" }] });
      expect(res.status).toBe(412);
    } finally {
      globalThis.fetch = prior;
    }
    expect(patches()).toHaveLength(0);
    expect((await participantsOf(view.id)).length).toBe(0);
    expect((await eventRow(view.id)).writeLeaseUntil).toBeNull();
  });

  it("the lease is taken over while Google is asked (it ran out): the change is not written over the other writer's (409 calendar_changed), and the other's lease stays", async () => {
    const view = await schedule();
    const real = kit.google;
    const other = new Date(Date.now() + 120_000);
    setCalendarAccessForTests(
      createCalendarAccess({
        client: {
          ...real,
          patchEvent: async (subject, eventId, input) => {
            await kit.db.calendarEvent.update({ where: { meetingId: view.id }, data: { writeLeaseUntil: other } });
            return real.patchEvent(subject, eventId, input);
          },
        },
        domains: ["x.test"],
      }),
    );
    const res = await patch(view.id, { title: "Outlived" });
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe("calendar_changed");
    expect(await row(view.id)).toMatchObject({ title: "Quarterly review", scheduleVersion: 0 });
    expect((await eventRow(view.id)).writeLeaseUntil!.getTime()).toBe(other.getTime());
    expect(kit.fake.notices).toHaveLength(1);
  });
});

describe("when the transaction fails after Google took the change (plan R4)", () => {
  async function breakEtagWrites() {
    await kit.db.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION t19_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected for T19'; END $$`);
    await kit.db.$executeRawUnsafe(
      'CREATE TRIGGER t19_fail_trg BEFORE UPDATE ON "calendar_event" FOR EACH ROW WHEN (NEW."etag" IS DISTINCT FROM OLD."etag") EXECUTE FUNCTION t19_fail()',
    );
  }
  const repair = async () => {
    await kit.db.$executeRawUnsafe('DROP TRIGGER IF EXISTS t19_fail_trg ON "calendar_event"');
    await kit.db.$executeRawUnsafe("DROP FUNCTION IF EXISTS t19_fail()");
  };
  afterEach(repair);

  it("a database fault: 503, the meeting and its notices are as they were, the lease is released; Google holds the new title and the retry is calendar_changed until the sync catches up", async () => {
    const view = await kit.scheduled({ participants: [{ kind: "user", userId: "bob" }] });
    const before = await snapshot(view.id);
    await breakEtagWrites();
    const res = await patch(view.id, { title: "Half done", plannedStart: at(60), plannedEnd: at(61), participants: [{ kind: "user", userId: "carl" }] });
    expect(res.status).toBe(503);
    expect((await json(res)).code).toBe("calendar_unavailable");
    expect(theEvent().summary).toBe("Half done");

    const after = await snapshot(view.id);
    expect(after.meeting).toEqual(before.meeting);
    expect(after.participants).toEqual(before.participants);
    expect(after.reminders).toBe(before.reminders);
    expect(after.hostNotices).toBe(before.hostNotices);
    expect(after.sent).toBe(before.sent);
    expect(after.event).toEqual(before.event);
    expect((await eventRow(view.id)).writeLeaseUntil).toBeNull();
    expect(logged.join("\n")).not.toContain("Half done");

    await repair();
    const retry = await patch(view.id, { title: "Half done" });
    expect(retry.status).toBe(409);
    expect((await json(retry)).code).toBe("calendar_changed");
  });

  it("a transaction whose answer was lost is told from one that did not commit by the version and the etag Google gave", async () => {
    const { probeCommit } = await import("./scheduleChange");
    const view = await schedule();
    const etag = (await eventRow(view.id)).etag;
    // Nothing committed: the version is the one asked at, so the transaction is absent.
    expect(await probeCommit(view.id, 0, theEvent().etag)).toBe("absent");
    expect((await patch(view.id, { title: "Committed" })).status).toBe(200);
    const now = await eventRow(view.id);
    expect(now.etag).not.toBe(etag);
    expect(await probeCommit(view.id, 0, now.etag)).toBe("committed");
    // The version moved but not to Google's etag (another writer): not ours.
    expect(await probeCommit(view.id, 0, etag)).toBe("absent");
    expect(await probeCommit("gone", 0, now.etag)).toBe("absent");
  });
});

describe("whose calendar it is (AC-1.9)", () => {
  it("an address outside the allowed domains has no calendar to act on: 422 calendar_not_available and no Google call", async () => {
    const view = await schedule();
    setCalendarAccessForTests(createCalendarAccess({ client: kit.google, domains: ["other.test"] }));
    const before = await snapshot(view.id);
    const res = await patch(view.id, { title: "Nope" });
    expect(res.status).toBe(422);
    expect((await json(res)).code).toBe("calendar_not_available");
    expect(kit.google.callsOf("patchEvent")).toHaveLength(0);
    expect(await snapshot(view.id)).toEqual(before);
  });

  it("an event that was made on another address than the caller's now is not patched from here: 502, nothing asked of Google", async () => {
    const view = await schedule();
    await kit.db.calendarEvent.update({ where: { meetingId: view.id }, data: { organiserEmail: "ann.old@x.test" } });
    const res = await patch(view.id, { title: "Wrong calendar" });
    expect(res.status).toBe(502);
    expect((await json(res)).code).toBe("calendar_refused");
    expect(kit.google.callsOf("patchEvent")).toHaveLength(0);
    expect((await row(view.id)).title).toBe("Quarterly review");
  });
});

describe("what the host is told (AC-4.1, A9) and what a host that fails does not undo", () => {
  it("a host that cannot take the notice does not undo the change: it is kept for the creator's `Try again`, and a manual notice", async () => {
    const view = await schedule();
    kit.fake.mode.notices = { status: 500 };
    const res = await patch(view.id, { title: "Host is down" });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.title).toBe("Host is down");
    expect(body.hostNotice).toEqual({ state: "failed", event: "changed" });
    const rows = await kit.db.hostNotice.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ event: "changed", policy: "manual", scheduled: true, title: "Host is down" });
    expect(await kit.db.meetingJob.count({ where: { kind: "deliver_host_notice" } })).toBe(0);
  });

  it("a participants-only change tells the host nothing and spends no notice number", async () => {
    const view = await schedule();
    expect((await patch(view.id, { participants: [{ kind: "user", userId: "bob" }] })).status).toBe(200);
    expect((await row(view.id)).hostNoticeSeq).toBe(1);
    expect(kit.fake.notices).toHaveLength(1);
  });
});

describe("what a change does not touch", () => {
  it("the meeting's own other columns: the host, the creator, the source, the consent, the origin task", async () => {
    kit.activities.setTask({ id: "t1", kind: "pre_sales", deal: { id: "d1" } });
    const view = await kit.scheduled({ originTaskId: "t1" });
    const before = await row(view.id);
    expect((await patch(view.id, { title: "Only the title" })).status).toBe(200);
    const after = await row(view.id);
    expect({ ...after, title: before.title, scheduleVersion: before.scheduleVersion, updatedAt: before.updatedAt, hostNoticeSeq: before.hostNoticeSeq, taskNoticeSeq: before.taskNoticeSeq }).toEqual(before);
    expect(after.originTaskId).toBe("t1");
    expect(after.taskNoticeSeq).toBe(1);
  });

  it("a request that needs no organiser calendar call besides the one patch: no get, no insert, no list", async () => {
    const view = await schedule();
    const callsBefore = kit.google.calls.length;
    expect((await patch(view.id, { title: "One call" })).status).toBe(200);
    expect(kit.google.calls.slice(callsBefore).map((c) => c.method)).toEqual(["patchEvent"]);
  });
});
