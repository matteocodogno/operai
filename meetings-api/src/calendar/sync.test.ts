import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createCalendarKit } from "../test-support/calendarKit";

// AC-5.1 to AC-5.6, AC-5.9, AC-6.4, AC-9.3, A9 (specs/20261126-meeting-scheduling T26; plan § Sync from Google): the `calendar_sync` job over the
// real Postgres, with the fake Google behind the real CalendarAccess, the fake crm host, the fake activities-api and the fake auth directory.
// A person's edit in Google is `FakeGoogleCalendar.simulate*`; the push is the real webhook route; the job is run by the real runner.
// Nothing here reaches Google or any network but 127.0.0.1.

const kit = await createCalendarKit();
// The calendar modules pull in the JWT middleware: they load after the kit installed the auth mocks.
const { createCalendarAccess, setCalendarAccessForTests } = await import("./access");
const { hashChannelToken } = await import("./channels");
const { calendarSync } = await import("../jobs/handlers/calendarSync");
const { createRunner, PermanentJobError, TransientJobError } = await import("../jobs/runner");
const { LEASE_REQUEUE_MS, syncChannel } = await import("./sync");
const { SYNC_DELAY_MS } = await import("./routes/webhook.routes");
const { createMeetingReminder } = await import("../jobs/handlers/meetingReminder");
type CalendarClient = import("./calendarClient").CalendarClient;
type CalendarEvent = import("./calendarClient").CalendarEvent;
type ListEventsResult = import("./calendarClient").ListEventsResult;

type Json = Record<string, any>;
const HOUR = 3_600_000;
const ANN = "ann@x.test";
const at = (hoursFromNow: number) => new Date(Date.now() + hoursFromNow * HOUR).toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let logged: string[];
let spies: ReturnType<typeof spyOn>[];
beforeEach(async () => {
  await kit.reset();
  logged = [];
  const capture = (...args: unknown[]) => void logged.push(args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : String(a))).join(" "));
  spies = [spyOn(console, "log").mockImplementation(capture), spyOn(console, "warn").mockImplementation(capture), spyOn(console, "error").mockImplementation(capture)];
});
afterEach(() => spies.forEach((s) => s.mockRestore()));

const row = (id: string) => kit.db.meeting.findUniqueOrThrow({ where: { id } });
const eventRow = (id: string) => kit.db.calendarEvent.findUniqueOrThrow({ where: { meetingId: id } });
const participants = (id: string) => kit.db.meetingParticipant.findMany({ where: { meetingId: id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
const reminderJobs = (id: string) => kit.db.meetingJob.findMany({ where: { kind: "meeting_reminder", meetingId: id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
const noticeEvents = () => kit.fake.notices.map((n) => (n.body as Json)["event"] as string);
const channelRow = (id: string) => kit.db.calendarChannel.findUniqueOrThrow({ where: { id } });
const listCalls = () => kit.google.callsOf("listEvents");
const googleEvent = (gid: string): CalendarEvent => kit.google.eventOf(ANN, gid)!;

/** A scheduled meeting of ann's (deal-hosted, online, tomorrow for an hour) with bob and an external guest, and ann's open channel. */
async function world(over: Record<string, unknown> = {}) {
  const view = await kit.scheduled({ participants: [{ kind: "user", userId: "bob" }, { kind: "external", name: "Cora Client", email: "cora@client.example" }], ...over });
  const channel = await kit.openChannel("ann");
  const gid = (await eventRow(view.id)).googleEventId;
  return { view, id: view.id as string, channel, cid: channel.id, gid };
}

/** Runs one job of the channel through the real runner (the claim, the handler, the runner's own bookkeeping) and returns its final row. */
async function runJob(channelId: string, jobId?: string) {
  const job = jobId ? { id: jobId } : await kit.db.meetingJob.create({ data: { kind: "calendar_sync", channelId, maxAttempts: 3 } });
  const runner = createRunner({ db: kit.db, handlers: { calendar_sync: calendarSync }, listenUrl: null });
  await runner.tick();
  while (runner.running() > 0) await sleep(5);
  await runner.stop(1000);
  return kit.db.meetingJob.findUniqueOrThrow({ where: { id: job.id } });
}

/** A client that is the kit's fake, except that an incremental list answers `pages` (the first-token walk still goes to the fake). */
function scriptedPages(pages: readonly (readonly CalendarEvent[])[], onList?: () => void): void {
  const wrapped = {
    ...kit.google,
    listEvents: async (subject: string, input: Parameters<CalendarClient["listEvents"]>[1]): Promise<ListEventsResult> => {
      if (input.syncToken === undefined && input.pageToken === undefined) return kit.google.listEvents(subject, input);
      onList?.();
      const i = input.pageToken === undefined ? 0 : Number(input.pageToken.slice(1));
      return { items: pages[i] ?? [], ...(i + 1 < pages.length ? { nextPageToken: `p${i + 1}` } : { nextSyncToken: `sync.scripted.${i}` }) };
    },
  } as unknown as CalendarClient;
  setCalendarAccessForTests(createCalendarAccess({ client: wrapped, domains: ["x.test"] }));
}

describe("a move in Google reaches the meeting (AC-5.1, AC-9.3)", () => {
  it("the fake moves the event -> the push (T23) queues one job -> the runner runs it -> the planned time, the version and the reminders follow, the token moves", async () => {
    const { id, channel, cid, gid } = await world();
    const before = await row(id);
    const oldReminders = await reminderJobs(id);
    expect(oldReminders).toHaveLength(2);
    const start = at(48);
    const end = new Date(Date.parse(start) + 90 * 60_000).toISOString();
    kit.google.simulateEdit(ANN, gid, { start: { dateTime: start }, end: { dateTime: end } });

    // The push: the real route, the real channel token (the fake holds the clear one; only its hash is stored).
    const google = kit.google.channels(ANN)[0]!;
    const pushedAt = Date.now();
    const res = await kit.app.request("/google/calendar/v1/notifications", {
      method: "POST",
      headers: { "X-Goog-Channel-ID": cid, "X-Goog-Channel-Token": google.token, "X-Goog-Resource-ID": google.resourceId, "X-Goog-Resource-State": "exists", "X-Goog-Message-Number": "2" },
    });
    expect(res.status).toBe(204);
    expect(channel.tokenHash).toBe(hashChannelToken(google.token));
    const queued = await kit.db.meetingJob.findMany({ where: { kind: "calendar_sync" } });
    expect(queued).toHaveLength(1);
    // Due in seconds, far inside AC-5.1's 5 minutes.
    expect(queued[0]!.runAfter.getTime() - pushedAt).toBeLessThan(SYNC_DELAY_MS + 5_000);
    expect(queued[0]!.runAfter.getTime() - pushedAt).toBeLessThan(5 * 60_000);
    await kit.db.meetingJob.update({ where: { id: queued[0]!.id }, data: { runAfter: new Date() } });

    const done = await runJob(cid, queued[0]!.id);
    expect(done).toMatchObject({ state: "done", lastErrorCode: null });

    const meeting = await row(id);
    expect(meeting.startsAt.toISOString()).toBe(start);
    expect(meeting.plannedEndsAt!.toISOString()).toBe(end);
    expect(meeting.scheduleVersion).toBe(before.scheduleVersion + 1);
    expect(meeting).toMatchObject({ status: "draft", title: "Quarterly review", cancelledVia: null });

    // The ordering guard and the schedule state's tag moved; the token was advanced after the last page.
    const stored = await eventRow(id);
    expect(stored.etag).toBe(googleEvent(gid).etag);
    expect(stored.googleUpdatedAt.toISOString()).toBe(new Date(googleEvent(gid).updated).toISOString());
    expect(stored.lastSyncedAt).not.toBeNull();
    expect(stored.lastSyncedAt!.getTime()).toBeGreaterThanOrEqual(pushedAt);
    const after = await channelRow(cid);
    expect(after.syncToken).not.toBe(channel.syncToken);
    expect(after.lastSyncedAt).not.toBeNull();

    // The host is told `changed` with the new start (until delivered; delivered here) and `scheduled: true`.
    expect(noticeEvents()).toEqual(["linked", "changed"]);
    expect(kit.fake.notices[1]!.body).toMatchObject({ seq: 2, meeting: { id, title: "Quarterly review", startsAt: start, scheduled: true }, entity: { type: "deal", id: "d1" } });
    expect(await kit.db.hostNotice.count()).toBe(0);

    // Reminders were enqueued again for the new time; the old ones are superseded and do nothing (AC-9.3).
    const jobs = await reminderJobs(id);
    expect(jobs).toHaveLength(4);
    expect(jobs.slice(2).map((j) => j.attemptId)).toEqual([`start:${start}`, `end:${start}`]);
    expect(jobs.slice(2).map((j) => j.runAfter.toISOString())).toEqual([start, new Date(Date.parse(end) + 15 * 60_000).toISOString()]);
    const delivered: string[] = [];
    const handler = createMeetingReminder({ now: () => new Date(Date.parse(start) + 6 * HOUR), deliver: async (e) => (delivered.push(`${e.kind}:${e.idempotencyKey}`), "sent") });
    const run = (j: (typeof jobs)[number]) =>
      handler({ job: { id: j.id, kind: "meeting_reminder", meetingId: j.meetingId, summaryId: null, noticeId: null, attemptId: j.attemptId, attempts: 1, maxAttempts: 6 }, attemptId: j.attemptId, attempt: 1, signal: new AbortController().signal, commit: async () => ({ committed: false as const }) });
    for (const j of jobs.slice(0, 2)) await run(j);
    expect(delivered).toEqual([]);
    for (const j of jobs.slice(2)) await run(j);
    expect(delivered).toHaveLength(2);
  });

  it("the new time is taken as it is: in the past, and longer than 3 hours (A9)", async () => {
    const { id, cid, gid } = await world();
    const start = at(-30);
    const end = new Date(Date.parse(start) + 6 * HOUR).toISOString();
    kit.google.simulateEdit(ANN, gid, { start: { dateTime: start }, end: { dateTime: end } });
    expect(await kit.sync(cid)).toMatchObject({ applied: 1, tokenSaved: true });
    const meeting = await row(id);
    expect([meeting.startsAt.toISOString(), meeting.plannedEndsAt!.toISOString()]).toEqual([start, end]);
  });

  // The planned start is what the kit derives from "now + 24 h"; "now" is pinned here at hh:mm UTC (a day well ahead of the real one, so the
  // kit's real-time JWTs stay valid) and the planned start passed explicitly, so that start + 2 h lands on both sides of UTC midnight.
  describe.each(["21:30", "22:30", "23:30", "00:30"])("an offset in Google's answer is the same instant (the instant is what is stored), clock pinned at %s UTC", (hhmm) => {
    it("is stored as that instant", async () => {
      const pinnedNow = Date.parse(`${new Date(Date.now() + 2 * 24 * HOUR).toISOString().slice(0, 10)}T${hhmm}:00.000Z`);
      const { id, cid, gid, view } = await world({ plannedStart: new Date(pinnedNow + 24 * HOUR).toISOString(), plannedEnd: new Date(pinnedNow + 25 * HOUR).toISOString() });
      const start = new Date(Math.floor((Date.parse(view.schedule.plannedStart) + 2 * HOUR) / 1000) * 1000);
      const end = new Date(start.getTime() + HOUR);
      // The same instant written at +02:00: the wall clock is the instant shifted by 2 h (with its own date), then the offset.
      const offset = (d: Date) => new Date(d.getTime() + 2 * HOUR).toISOString().replace(/\.\d{3}Z$/, "+02:00");
      kit.google.simulateEdit(ANN, gid, { start: { dateTime: offset(start) }, end: { dateTime: offset(end) } });
      await kit.sync(cid);
      expect((await row(id)).startsAt.getTime()).toBe(start.getTime());
    });
  });

  it("only the end moves: the version moves and the reminders follow, but the host is told nothing (it shows the title and the start) and neither is the task", async () => {
    kit.activities.setTask({ id: "t1", kind: "pre_sales", deal: { id: "d1" } });
    const { id, cid, gid, view } = await world({ originTaskId: "t1" });
    const end = new Date(Date.parse(view.schedule.plannedStart) + 3 * HOUR).toISOString();
    kit.google.simulateEdit(ANN, gid, { end: { dateTime: end } });
    expect(await kit.sync(cid)).toMatchObject({ applied: 1 });
    const meeting = await row(id);
    expect(meeting.plannedEndsAt!.toISOString()).toBe(end);
    expect(meeting.scheduleVersion).toBe(1);
    expect(noticeEvents()).toEqual(["linked"]);
    expect(await kit.db.taskMeetingNotice.count()).toBe(1);
    expect(await reminderJobs(id)).toHaveLength(4);
  });

  it("the task's line follows a moved start with the next seq (AC-6.6)", async () => {
    kit.activities.setTask({ id: "t1", kind: "pre_sales", deal: { id: "d1" } });
    const { cid, gid } = await world({ originTaskId: "t1" });
    const start = at(30);
    kit.google.simulateEdit(ANN, gid, { start: { dateTime: start }, end: { dateTime: new Date(Date.parse(start) + HOUR).toISOString() } });
    await kit.sync(cid);
    const outbox = await kit.db.taskMeetingNotice.findMany({ orderBy: { seq: "asc" } });
    expect(outbox.map((r) => [r.seq, r.event, r.cancelled])).toEqual([[1, "linked", false], [2, "changed", false]]);
    expect(outbox[1]!.plannedStart!.toISOString()).toBe(start);
  });

  it("a host that is down does not stop the sync: the `changed` notice stays until-delivered with its retry job (AC-6.4)", async () => {
    const { id, cid, gid } = await world();
    kit.google.simulateEdit(ANN, gid, { summary: "Renamed in Google" });
    kit.fake.mode.notices = { status: 503 };
    try {
      expect(await kit.sync(cid)).toMatchObject({ applied: 1, tokenSaved: true });
    } finally {
      kit.fake.mode.notices = {};
    }
    expect((await row(id)).title).toBe("Renamed in Google");
    const pending = await kit.db.hostNotice.findMany({ where: { event: "changed" } });
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ policy: "until_delivered", title: "Renamed in Google", scheduled: true });
    expect(await kit.db.meetingJob.count({ where: { kind: "deliver_host_notice", noticeId: pending[0]!.id } })).toBe(1);
  });
});

describe("a cancellation or a deletion in Google cancels the meeting (AC-5.2, AC-6.5, AC-6.6)", () => {
  it("deleted in Google -> `cancelled` via google, the version moves, both notices, no title in them, the channel wake-up", async () => {
    kit.activities.setTask({ id: "t1", kind: "pre_sales", deal: { id: "d1" } });
    const { id, cid, gid, view } = await world({ originTaskId: "t1" });
    kit.google.simulateDelete(ANN, gid);
    const wakesBefore = await kit.db.meetingJob.count({ where: { kind: "calendar_channels" } });
    expect(await kit.sync(cid)).toMatchObject({ cancelled: 1, applied: 0, tokenSaved: true });

    const meeting = await row(id);
    expect(meeting).toMatchObject({ status: "cancelled", cancelledVia: "google", scheduleVersion: 1 });
    expect(meeting.cancelledAt).not.toBeNull();
    // The calendar row stays (a cancelled meeting is still a scheduled one); nothing is called on Google to cancel it again.
    const stored = await eventRow(id);
    expect(stored.writeLeaseUntil).toBeNull();
    expect(kit.google.calls.filter((c) => c.method === "deleteEvent" || c.method === "patchEvent")).toHaveLength(0);

    expect(noticeEvents()).toEqual(["linked", "cancelled"]);
    const sent = kit.fake.notices[1]!.body as Json;
    expect(sent).toMatchObject({ seq: 2, event: "cancelled", meeting: { id }, entity: { type: "deal", id: "d1" } });
    expect(JSON.stringify(sent)).not.toContain("Quarterly review");
    const outbox = await kit.db.taskMeetingNotice.findMany({ orderBy: { seq: "asc" } });
    expect(outbox.map((r) => [r.seq, r.event, r.cancelled])).toEqual([[1, "linked", false], [2, "cancelled", true]]);
    expect(outbox[1]!.plannedStart!.toISOString()).toBe(view.schedule.plannedStart);
    expect(await kit.db.meetingJob.count({ where: { kind: "calendar_channels" } })).toBeGreaterThanOrEqual(Math.max(1, wakesBefore));

    // Nothing un-cancels: a later item for the same event changes nothing.
    expect(await kit.sync(cid)).toMatchObject({ cancelled: 0, applied: 0 });
    expect((await row(id)).status).toBe("cancelled");
  });

  it("a cancellation is applied even though a retitle came first in the same list (the latest state wins, once)", async () => {
    const { id, cid, gid } = await world();
    kit.google.simulateEdit(ANN, gid, { summary: "Soon gone" });
    kit.google.simulateDelete(ANN, gid);
    // One list, one item (the fake reports the latest state of an event): the tombstone.
    expect(await kit.sync(cid)).toMatchObject({ cancelled: 1 });
    expect(await row(id)).toMatchObject({ status: "cancelled", title: "Quarterly review" });
    expect(noticeEvents()).toEqual(["linked", "cancelled"]);
  });
});

describe("a retitle in Google follows (AC-5.3)", () => {
  it("the title follows, trimmed; one `changed` notice with it; the version moves; nothing else changes", async () => {
    const { id, cid, gid, view } = await world();
    kit.google.simulateEdit(ANN, gid, { summary: "   New name from the phone  " });
    expect(await kit.sync(cid)).toMatchObject({ applied: 1 });
    const meeting = await row(id);
    expect(meeting).toMatchObject({ title: "New name from the phone", scheduleVersion: 1, status: "draft" });
    expect(meeting.startsAt.toISOString()).toBe(view.schedule.plannedStart);
    expect(noticeEvents()).toEqual(["linked", "changed"]);
    expect(kit.fake.notices[1]!.body).toMatchObject({ meeting: { title: "New name from the phone", startsAt: view.schedule.plannedStart } });
    // The time did not move: the same two reminders.
    expect(await reminderJobs(id)).toHaveLength(2);
  });

  it("a title of 300 characters is clipped to 200", async () => {
    const { id, cid, gid } = await world();
    kit.google.simulateEdit(ANN, gid, { summary: "é".repeat(300) });
    await kit.sync(cid);
    expect(Array.from((await row(id)).title)).toHaveLength(200);
  });

  it("an empty title in Google leaves the stored one", async () => {
    const { id, cid, gid } = await world();
    kit.google.simulateEdit(ANN, gid, { summary: "   " });
    expect(await kit.sync(cid)).toMatchObject({ applied: 1 });
    expect(await row(id)).toMatchObject({ title: "Quarterly review", scheduleVersion: 0 });
    expect(noticeEvents()).toEqual(["linked"]);
  });
});

describe("answers (AC-5.4) and guests (AC-5.5)", () => {
  it("an answer is shown next to the participant; no answer stays `no_answer`; no notice and no version bump, but the tag's `lastSyncedAt` moves", async () => {
    const { id, cid, gid } = await world();
    expect((await participants(id)).map((p) => p.answer)).toEqual(["no_answer", "no_answer"]);
    kit.google.simulateRespond(ANN, gid, "bob@x.test", "accepted");
    kit.google.simulateRespond(ANN, gid, "cora@client.example", "tentative");
    const before = await eventRow(id);
    expect(await kit.sync(cid)).toMatchObject({ applied: 1, tokenSaved: true });

    const rows = await participants(id);
    expect(rows.map((p) => [p.email, p.answer])).toEqual([["bob@x.test", "accepted"], ["cora@client.example", "tentative"]]);
    expect(rows.every((p) => p.answeredAt !== null)).toBe(true);
    const meeting = await row(id);
    expect(meeting.scheduleVersion).toBe(0);
    expect(noticeEvents()).toEqual(["linked"]);
    expect(await reminderJobs(id)).toHaveLength(2);
    const after = await eventRow(id);
    expect(after.lastSyncedAt).not.toBeNull();
    expect(after.googleUpdatedAt.getTime()).toBeGreaterThan(before.googleUpdatedAt.getTime());

    // declined, then back to no answer
    kit.google.simulateRespond(ANN, gid, "bob@x.test", "declined");
    await kit.sync(cid);
    expect((await participants(id)).find((p) => p.email === "bob@x.test")!.answer).toBe("declined");
    kit.google.simulateRespond(ANN, gid, "bob@x.test", "needsAction");
    await kit.sync(cid);
    const bob = (await participants(id)).find((p) => p.email === "bob@x.test")!;
    expect([bob.answer, bob.answeredAt]).toEqual(["no_answer", null]);
    expect((await row(id)).scheduleVersion).toBe(0);
  });

  it("guests added or removed in Google leave the participants as they were; the organiser's own answer is not shown", async () => {
    const { id, cid, gid } = await world();
    const before = await participants(id);
    const event = googleEvent(gid);
    await kit.google.patchEvent(ANN, gid, {
      attendees: [...event.attendees!.filter((a) => a.email !== "cora@client.example"), { email: "stranger@elsewhere.example", responseStatus: "accepted" }],
      sendUpdates: "none",
    });
    expect(await kit.sync(cid)).toMatchObject({ applied: 1, tokenSaved: true });
    expect(await participants(id)).toEqual(before);
    expect(await kit.db.meetingParticipant.count({ where: { meetingId: id } })).toBe(2);
    expect((await row(id)).scheduleVersion).toBe(0);
  });
});

describe("only a draft follows Google (AC-5.6)", () => {
  for (const status of ["recording", "processing", "ready", "failed"] as const) {
    it(`a meeting that is \`${status}\` is untouched by a retitle, a move and a cancellation`, async () => {
      const { id, cid, gid } = await world();
      await kit.db.meeting.update({ where: { id }, data: { status } });
      const before = { meeting: await row(id), event: await eventRow(id), participants: await participants(id), jobs: await kit.db.meetingJob.count(), notices: await kit.db.hostNotice.count() };
      const start = at(60);
      kit.google.simulateEdit(ANN, gid, { summary: "Hijacked", start: { dateTime: start }, end: { dateTime: new Date(Date.parse(start) + HOUR).toISOString() } });
      kit.google.simulateRespond(ANN, gid, "bob@x.test", "accepted");
      expect(await kit.sync(cid)).toMatchObject({ applied: 0, ignored: 1, cancelled: 0, tokenSaved: true });
      kit.google.simulateDelete(ANN, gid);
      expect(await kit.sync(cid)).toMatchObject({ applied: 0, ignored: 1, cancelled: 0 });
      expect(await row(id)).toEqual(before.meeting);
      expect(await eventRow(id)).toEqual(before.event);
      expect(await participants(id)).toEqual(before.participants);
      expect(await kit.db.meetingJob.count()).toBe(before.jobs);
      expect(await kit.db.hostNotice.count()).toBe(before.notices);
      expect(noticeEvents()).toEqual(["linked"]);
    });
  }

  it("a meeting cancelled in Operai is not touched by Google either", async () => {
    const { id, cid, gid } = await world();
    expect((await kit.cancel("ann", id)).status).toBe(200);
    const before = await row(id);
    const storedBefore = await eventRow(id);
    // Operai's own cancellation deleted the event: the sync lists that tombstone, and it changes nothing.
    expect(kit.google.eventOf(ANN, gid)!.status).toBe("cancelled");
    expect(await kit.sync(cid)).toMatchObject({ applied: 0, cancelled: 0, ignored: 1 });
    expect(await row(id)).toEqual(before);
    expect(await eventRow(id)).toEqual(storedBefore);
    expect(before.cancelledVia).toBe("creator");
  });
});

describe("the same change twice, or out of order (AC-5.9)", () => {
  async function twoVersions() {
    const w = await world();
    kit.google.simulateEdit(ANN, w.gid, { summary: "Version one" });
    const v1 = structuredClone(googleEvent(w.gid));
    const start = at(72);
    kit.google.simulateEdit(ANN, w.gid, { summary: "Version two", start: { dateTime: start }, end: { dateTime: new Date(Date.parse(start) + HOUR).toISOString() } });
    const v2 = structuredClone(googleEvent(w.gid));
    expect(Date.parse(v1.updated)).toBeLessThan(Date.parse(v2.updated));
    return { ...w, v1, v2, start };
  }

  it("the same page replayed (in one list and in two runs): the latest state, one host notice", async () => {
    const { id, cid, v2, start } = await twoVersions();
    scriptedPages([[v2], [v2]]);
    expect(await kit.sync(cid)).toMatchObject({ applied: 1, ignored: 1 });
    scriptedPages([[v2]]);
    expect(await kit.sync(cid)).toMatchObject({ applied: 0, ignored: 1 });
    const meeting = await row(id);
    expect(meeting).toMatchObject({ title: "Version two", scheduleVersion: 1 });
    expect(meeting.startsAt.toISOString()).toBe(start);
    expect(noticeEvents()).toEqual(["linked", "changed"]);
    expect(await kit.db.hostNotice.count()).toBe(0);
    expect(await reminderJobs(id)).toHaveLength(4);
  });

  it("pages out of order (the newer first, the older after): the final state is the latest and the older one is a no-op", async () => {
    const { id, cid, v1, v2 } = await twoVersions();
    scriptedPages([[v2], [v1]]);
    expect(await kit.sync(cid)).toMatchObject({ applied: 1, ignored: 1, tokenSaved: true });
    expect(await row(id)).toMatchObject({ title: "Version two", scheduleVersion: 1 });
    expect(noticeEvents()).toEqual(["linked", "changed"]);
    expect((await eventRow(id)).etag).toBe(v2.etag);
  });

  it("pages in order (older, then newer) end in the same state; each is a real change to the host", async () => {
    const { id, cid, v1, v2 } = await twoVersions();
    scriptedPages([[v1], [v2]]);
    expect(await kit.sync(cid)).toMatchObject({ applied: 2 });
    expect(await row(id)).toMatchObject({ title: "Version two", scheduleVersion: 2 });
    expect(noticeEvents()).toEqual(["linked", "changed", "changed"]);
  });

  it("the echo of our own write is a no-op: a change made in Operai, then the sync that lists it", async () => {
    const { id, cid, view } = await world();
    const res = await kit.changeSchedule("ann", id, kit.formBody({ title: "Renamed in Operai", participants: [{ kind: "user", userId: "bob" }, { kind: "external", name: "Cora Client", email: "cora@client.example" }] }), { version: view.schedule.version });
    expect(res.status).toBe(200);
    const before = await row(id);
    expect(await kit.sync(cid)).toMatchObject({ applied: 0, ignored: 1, tokenSaved: true });
    expect(await row(id)).toEqual(before);
    expect(noticeEvents()).toEqual(["linked", "changed"]);
  });

  it("two syncs at once apply the change once and send one notice", async () => {
    const { id, cid, gid } = await world();
    kit.google.simulateEdit(ANN, gid, { summary: "Raced" });
    const [a, b] = await Promise.all([kit.sync(cid), kit.sync(cid)]);
    expect(a.applied + b.applied).toBe(1);
    expect(await row(id)).toMatchObject({ title: "Raced", scheduleVersion: 1 });
    expect(noticeEvents()).toEqual(["linked", "changed"]);
    // the token is the latest of the two, never an older one
    expect((await channelRow(cid)).syncToken).toMatch(/^sync\./);
  });

  it("paging: the token moves only after the LAST page; a page that fails leaves it, and the next run converges", async () => {
    const { id, cid, channel, gid } = await world();
    const second = await kit.scheduled({ title: "Second", plannedStart: at(50), plannedEnd: at(51) });
    const secondGid = (await eventRow(second.id)).googleEventId;
    kit.google.simulateEdit(ANN, gid, { summary: "First moved" });
    kit.google.simulateEdit(ANN, secondGid, { summary: "Second moved" });
    // page size 1: two pages. The second page fails once.
    let n = 0;
    const real = kit.google;
    const flaky = { ...real, listEvents: async (s: string, i: Parameters<CalendarClient["listEvents"]>[1]) => {
      if (i.syncToken !== undefined || i.pageToken !== undefined) {
        n += 1;
        if (n === 2) throw new (await import("./calendarClient")).CalendarError("unavailable", 503);
      }
      return real.listEvents(s, i);
    } } as unknown as CalendarClient;
    setCalendarAccessForTests(createCalendarAccess({ client: flaky, domains: ["x.test"] }));
    const failure = await kit.sync(cid, { pageSize: 1 }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(TransientJobError);
    // the first page was applied and its notice still went out; the token did not move
    expect(noticeEvents().filter((e) => e === "changed")).toHaveLength(1);
    expect((await row(id)).title).toBe("First moved");
    expect((await row(second.id)).title).toBe("Second");
    expect((await channelRow(cid)).syncToken).toBe(channel.syncToken);
    // the retry lists both again from the old token: the first is a no-op, the second applies
    expect(await kit.sync(cid, { pageSize: 1 })).toMatchObject({ applied: 1, ignored: 1, tokenSaved: true });
    expect((await row(second.id)).title).toBe("Second moved");
    expect(noticeEvents().filter((e) => e === "changed")).toHaveLength(2);
    expect((await channelRow(cid)).syncToken).not.toBe(channel.syncToken);
  });
});

describe("a meeting with a live write lease is skipped and re-queued (the plan's lease)", () => {
  it("skipped: nothing applied, the token stays; re-queued in 30 s; applied once the lease is gone", async () => {
    const { id, cid, channel, gid } = await world();
    kit.google.simulateEdit(ANN, gid, { summary: "While a change is in flight" });
    await kit.db.calendarEvent.update({ where: { meetingId: id }, data: { writeLeaseUntil: new Date(Date.now() + 60_000) } });

    const finished = await runJob(cid);
    expect(finished).toMatchObject({ state: "done", lastErrorCode: null });
    expect(await row(id)).toMatchObject({ title: "Quarterly review", scheduleVersion: 0 });
    expect((await channelRow(cid)).syncToken).toBe(channel.syncToken);
    expect(noticeEvents()).toEqual(["linked"]);
    const queued = await kit.db.meetingJob.findMany({ where: { kind: "calendar_sync", state: "queued" } });
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ channelId: cid });
    const wait = queued[0]!.runAfter.getTime() - Date.now();
    expect(wait).toBeGreaterThan(LEASE_REQUEUE_MS - 5_000);
    expect(wait).toBeLessThanOrEqual(LEASE_REQUEUE_MS);

    // the lease ends; the queued run (made due) sees the same item again and applies it
    await kit.db.calendarEvent.update({ where: { meetingId: id }, data: { writeLeaseUntil: null } });
    await kit.db.meetingJob.update({ where: { id: queued[0]!.id }, data: { runAfter: new Date() } });
    expect(await runJob(cid, queued[0]!.id)).toMatchObject({ state: "done" });
    expect(await row(id)).toMatchObject({ title: "While a change is in flight", scheduleVersion: 1 });
    expect(noticeEvents()).toEqual(["linked", "changed"]);
    expect(await kit.db.meetingJob.count({ where: { kind: "calendar_sync", state: "queued" } })).toBe(0);
  });

  it("an expired lease is not a lease", async () => {
    const { id, cid, gid } = await world();
    kit.google.simulateEdit(ANN, gid, { summary: "After a crashed change" });
    await kit.db.calendarEvent.update({ where: { meetingId: id }, data: { writeLeaseUntil: new Date(Date.now() - 1_000) } });
    expect(await kit.sync(cid)).toMatchObject({ applied: 1, leased: 0 });
  });

  it("a lease on one meeting does not hold back another's change, but the token waits for both", async () => {
    const { id, cid, channel, gid } = await world();
    const second = await kit.scheduled({ title: "Second", plannedStart: at(50), plannedEnd: at(51) });
    const secondGid = (await eventRow(second.id)).googleEventId;
    kit.google.simulateEdit(ANN, gid, { summary: "Leased one" });
    kit.google.simulateEdit(ANN, secondGid, { summary: "Free one" });
    await kit.db.calendarEvent.update({ where: { meetingId: id }, data: { writeLeaseUntil: new Date(Date.now() + 60_000) } });
    expect(await kit.sync(cid)).toMatchObject({ applied: 1, leased: 1, tokenSaved: false });
    expect((await row(second.id)).title).toBe("Free one");
    expect((await row(id)).title).toBe("Quarterly review");
    expect((await channelRow(cid)).syncToken).toBe(channel.syncToken);
  });

  it("the re-queue is at most one queued job per channel: a push that queued one meanwhile absorbs it, and a running job does not count", async () => {
    const { cid } = await world();
    const running = await kit.db.meetingJob.create({ data: { kind: "calendar_sync", channelId: cid, maxAttempts: 3, state: "running", attempts: 1 } });
    const { queueSync } = await import("./sync");
    const due = new Date(Date.now() + 30_000);
    expect(await kit.db.$transaction((tx) => queueSync(tx, cid, due))).toBe(true);
    expect(await kit.db.$transaction((tx) => queueSync(tx, cid, new Date(Date.now() + 99_000)))).toBe(false);
    const queued = await kit.db.meetingJob.findMany({ where: { kind: "calendar_sync", state: "queued" } });
    expect(queued.map((j) => j.runAfter.getTime())).toEqual([due.getTime()]);
    expect((await kit.db.meetingJob.findUniqueOrThrow({ where: { id: running.id } })).state).toBe("running");
  });
});

describe("an event made recurring in Google is no longer followed (A9)", () => {
  it("nothing is applied, one closed-code line, and nothing on any later item that still carries the recurrence", async () => {
    const { id, cid, gid } = await world();
    const before = { meeting: await row(id), event: await eventRow(id), participants: await participants(id) };
    kit.google.makeRecurring(ANN, gid);
    expect(await kit.sync(cid)).toMatchObject({ detached: 1, applied: 0, tokenSaved: true });
    const lines = logged.filter((l) => l.includes("detached code="));
    expect(lines).toEqual(["[calendar] sync detached code=recurring_event"]);
    expect(await row(id)).toEqual(before.meeting);
    // the one thing the sync writes: `detachedAt`, once (T83, plan amendment 7 d)
    const detachedAt = (await eventRow(id)).detachedAt;
    expect(detachedAt).toBeInstanceOf(Date);
    expect(await eventRow(id)).toEqual({ ...before.event, detachedAt });

    // a later edit of the series (title, time, a cancellation) is still not taken; the second detach item does not move `detachedAt`
    kit.google.simulateEdit(ANN, gid, { summary: "The series, renamed" });
    kit.google.simulateRespond(ANN, gid, "bob@x.test", "accepted");
    expect(await kit.sync(cid)).toMatchObject({ applied: 0, cancelled: 0 });
    expect((await eventRow(id)).detachedAt).toEqual(detachedAt);
    expect(logged.filter((l) => l.includes("detached code="))).toHaveLength(1);
    expect(await row(id)).toEqual(before.meeting);
    expect(await participants(id)).toEqual(before.participants);
    expect(noticeEvents()).toEqual(["linked"]);
    expect(await reminderJobs(id)).toHaveLength(2);

    // Permanent: even the series being DELETED in Google is not taken (the meeting is cancelled from Operai alone).
    kit.google.simulateDelete(ANN, gid);
    expect(await kit.sync(cid)).toMatchObject({ cancelled: 0, applied: 0 });
    expect(await row(id)).toEqual(before.meeting);
  });

  it("made non-recurring again, then moved, retitled and cancelled in Google: nothing changes in the meeting (T83)", async () => {
    const { id, cid, gid } = await world();
    const before = await row(id);
    kit.google.makeRecurring(ANN, gid);
    expect(await kit.sync(cid)).toMatchObject({ detached: 1 });
    const detachedAt = (await eventRow(id)).detachedAt;
    const base = googleEvent(gid);
    const later = (n: number) => new Date(Date.parse(base.updated) + n * 1000).toISOString();
    const { recurrence: _r, recurringEventId: _i, ...single } = base as CalendarEvent & { recurrence?: unknown; recurringEventId?: unknown };
    scriptedPages([
      [{ ...single, updated: later(1) }],
      [{ ...single, updated: later(2), summary: "Moved and retitled", start: { dateTime: at(70) }, end: { dateTime: at(71) } }],
      [{ ...single, updated: later(3), status: "cancelled" }],
    ]);
    for (let i = 0; i < 3; i++) expect(await kit.sync(cid)).toMatchObject({ applied: 0, cancelled: 0, detached: 0 });
    expect(await row(id)).toEqual(before);
    expect((await eventRow(id)).detachedAt).toEqual(detachedAt);
    expect(logged.filter((l) => l.includes("detached code="))).toHaveLength(1);
  });

  it("an instance of the series (recurringEventId) detaches the same way", async () => {
    const { id, cid, gid } = await world();
    const before = await row(id);
    const inst = googleEvent(gid);
    scriptedPages([[{ ...inst, id: gid, recurringEventId: "someseriesid", updated: new Date(Date.parse(inst.updated) + 1000).toISOString(), summary: "Instance title" }]]);
    expect(await kit.sync(cid)).toMatchObject({ detached: 1, applied: 0 });
    expect(await row(id)).toEqual(before);
  });
});

describe("410 Gone: every followed meeting is read once, then a new token (plan: 410 -> events.get)", () => {
  it("events.get per followed meeting only, the change that was lost is applied, a new token is stored, a deleted event is a cancellation", async () => {
    const a = await world();
    const b = await kit.scheduled({ title: "Second", plannedStart: at(50), plannedEnd: at(51) });
    const c = await kit.scheduled({ title: "Third", plannedStart: at(52), plannedEnd: at(53) });
    const d = await kit.scheduled({ title: "Done already", plannedStart: at(54), plannedEnd: at(55) });
    await kit.db.meeting.update({ where: { id: d.id }, data: { status: "ready" } });
    const bGid = (await eventRow(b.id)).googleEventId;
    const cGid = (await eventRow(c.id)).googleEventId;
    kit.google.simulateEdit(ANN, a.gid, { summary: "Lost in the gap" });
    kit.google.simulateDelete(ANN, cGid);
    kit.google.invalidateSyncTokens(ANN);
    const calls = kit.google.calls.length;

    const result = await kit.sync(a.cid);
    expect(result).toMatchObject({ outcome: "resynced", applied: 1, cancelled: 1, tokenSaved: true });
    const made = kit.google.calls.slice(calls);
    // the invalid token (410), a new token walk, then one get per FOLLOWED meeting (three; the one that is `ready` is not read)
    expect(made.map((m) => m.method)).toEqual(["listEvents", "listEvents", "getEvent", "getEvent", "getEvent"]);
    expect(made[0]!.syncToken).toBeDefined();
    expect(made[1]!.syncToken).toBeUndefined();
    expect(made.slice(2).map((m) => m.eventId).sort()).toEqual([a.gid, bGid, cGid].sort());
    expect(made.every((m) => m.subject === ANN && m.calendarId === "primary")).toBe(true);

    expect((await row(a.id)).title).toBe("Lost in the gap");
    expect(await row(b.id)).toMatchObject({ title: "Second", status: "draft" });
    expect(await row(c.id)).toMatchObject({ status: "cancelled", cancelledVia: "google" });
    expect((await row(d.id)).status).toBe("ready");

    const after = await channelRow(a.cid);
    expect(after.syncToken).not.toBe(a.channel.syncToken);
    expect(after.syncToken).toMatch(/^sync\./);
    // and the new token works: the next run is an ordinary incremental one that finds nothing to do
    const next = await kit.sync(a.cid);
    expect(next).toMatchObject({ outcome: "synced", applied: 0, cancelled: 0, tokenSaved: true });
    expect(listCalls().at(-1)!.syncToken).toBe(after.syncToken ?? undefined);
  });

  it("a detached event is not read: no events.get for it (T83)", async () => {
    const a = await world();
    const b = await kit.scheduled({ title: "Second", plannedStart: at(50), plannedEnd: at(51) });
    kit.google.makeRecurring(ANN, a.gid);
    await kit.sync(a.cid);
    kit.google.invalidateSyncTokens(ANN);
    const calls = kit.google.calls.length;
    await kit.sync(a.cid);
    const gets = kit.google.calls.slice(calls).filter((m) => m.method === "getEvent");
    expect(gets.map((m) => m.eventId)).toEqual([(await eventRow(b.id)).googleEventId]);
  });

  it("a change made in Google after the new token was minted is in the next list (the token is minted BEFORE the gets)", async () => {
    const { id, cid, gid } = await world();
    kit.google.invalidateSyncTokens(ANN);
    const real = kit.google;
    // Edit the event in the middle of the resync: right after the token walk, before the get.
    const racing = { ...real, getEvent: async (s: string, e: string) => {
      const got = await real.getEvent(s, e);
      real.simulateEdit(ANN, gid, { summary: "Edited during the resync" });
      return got;
    } } as unknown as CalendarClient;
    setCalendarAccessForTests(createCalendarAccess({ client: racing, domains: ["x.test"] }));
    expect(await kit.sync(cid)).toMatchObject({ outcome: "resynced", tokenSaved: true });
    expect((await row(id)).title).toBe("Quarterly review");
    expect(await kit.sync(cid)).toMatchObject({ outcome: "synced", applied: 1 });
    expect((await row(id)).title).toBe("Edited during the resync");
  });

  it("a channel with no token yet is resynced the same way", async () => {
    const { id, cid, gid } = await world();
    kit.google.simulateEdit(ANN, gid, { summary: "Before any token" });
    await kit.db.calendarChannel.update({ where: { id: cid }, data: { syncToken: null } });
    expect(await kit.sync(cid)).toMatchObject({ outcome: "resynced", applied: 1, tokenSaved: true });
    expect((await row(id)).title).toBe("Before any token");
    expect((await channelRow(cid)).syncToken).toMatch(/^sync\./);
  });

  it("a read that fails transiently keeps the old (cleared) token off: the run is retried and nothing is lost", async () => {
    const { id, cid, gid } = await world();
    kit.google.simulateEdit(ANN, gid, { summary: "Needs two tries" });
    kit.google.invalidateSyncTokens(ANN);
    kit.google.inject("getEvent", "unavailable");
    const first = await kit.sync(cid);
    expect(first).toMatchObject({ failed: 1, tokenSaved: false });
    expect((await channelRow(cid)).syncToken).toBeNull();
    expect(await kit.sync(cid)).toMatchObject({ outcome: "resynced", applied: 1, tokenSaved: true });
    expect((await row(id)).title).toBe("Needs two tries");
  });
});

describe("what is not ours is dropped unread (R7, AC-5.8)", () => {
  it("a personal event in the same page is neither stored nor logged, and is never read back", async () => {
    const { id, cid, gid } = await world();
    kit.google.seedEvent(ANN, {
      id: "personalsecretevent1",
      summary: "Salary negotiation with Mario Rossi",
      start: { dateTime: at(5) },
      end: { dateTime: at(6) },
      attendees: [{ email: "mario.rossi@private.example" }],
    });
    kit.google.simulateEdit(ANN, gid, { summary: "Ours, renamed" });
    const calls = kit.google.calls.length;
    expect(await kit.sync(cid)).toMatchObject({ listed: 2, dropped: 1, applied: 1, tokenSaved: true });
    expect((await row(id)).title).toBe("Ours, renamed");
    expect(kit.google.calls.slice(calls).map((c) => c.method)).toEqual(["listEvents"]);

    const text = logged.join("\n");
    for (const secret of ["Salary negotiation", "Mario", "Rossi", "private.example", "personalsecretevent1"]) expect(text).not.toContain(secret);
    // nothing of it in any table the sync can write
    const dump = JSON.stringify({
      meetings: await kit.db.meeting.findMany(),
      events: await kit.db.calendarEvent.findMany(),
      participants: await kit.db.meetingParticipant.findMany(),
      channels: await kit.db.calendarChannel.findMany(),
      jobs: await kit.db.meetingJob.findMany(),
      hostNotices: await kit.db.hostNotice.findMany(),
      taskNotices: await kit.db.taskMeetingNotice.findMany(),
    });
    for (const secret of ["Salary negotiation", "Mario", "Rossi", "private.example", "personalsecretevent1"]) expect(dump).not.toContain(secret);
    // the log holds counts and closed words only: no id, no address, no title
    for (const line of logged.filter((l) => l.startsWith("[calendar] sync"))) {
      expect(line).toMatch(/^\[calendar\] sync (resynced|synced|detached|meeting failed|resync read) /);
      for (const forbidden of [gid, id, cid, ANN, "x.test", "Quarterly", "Ours, renamed", "bob", "cora"]) expect(line).not.toContain(forbidden);
    }
  });

  it("an item whose id is another organiser's event is dropped (the id check is per organiser)", async () => {
    const mine = await world();
    const bob = await kit.scheduled({ title: "Bob's own" }, "bob");
    const bobGid = (await eventRow(bob.id)).googleEventId;
    // In ann's calendar there is an event with the id of bob's meeting (an invitation copy, a collision): it is not ann's meeting.
    kit.google.seedEvent(ANN, { id: bobGid, summary: "Injected title", start: { dateTime: at(5) }, end: { dateTime: at(6) } });
    expect(await kit.sync(mine.cid)).toMatchObject({ listed: 1, dropped: 1, applied: 0 });
    expect(await row(bob.id)).toMatchObject({ title: "Bob's own", scheduleVersion: 0 });
  });

  it("nothing but the primary calendar of the organiser is ever asked", async () => {
    const { cid, gid } = await world();
    kit.google.simulateEdit(ANN, gid, { summary: "x" });
    const calls = kit.google.calls.length;
    await kit.sync(cid);
    const made = kit.google.calls.slice(calls);
    expect(made.length).toBeGreaterThan(0);
    expect(made.every((c) => c.subject === ANN && c.calendarId === "primary")).toBe(true);
  });
});

describe("failures of the run (retried or failed by the runner, never half-saved)", () => {
  it("Google down: transient, the token stays, nothing applied", async () => {
    const { id, cid, channel, gid } = await world();
    kit.google.simulateEdit(ANN, gid, { summary: "Later" });
    kit.google.inject("listEvents", "unavailable");
    expect(await kit.sync(cid).catch((e: unknown) => e)).toBeInstanceOf(TransientJobError);
    expect((await channelRow(cid)).syncToken).toBe(channel.syncToken);
    expect((await row(id)).title).toBe("Quarterly review");
    expect(await kit.sync(cid)).toMatchObject({ applied: 1 });
  });

  it("the organiser is no longer reachable: permanent `not_available`", async () => {
    const { cid } = await world();
    kit.google.inject("listEvents", "not_available");
    const failure = await kit.sync(cid).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(PermanentJobError);
    expect((failure as InstanceType<typeof PermanentJobError>).code).toBe("not_available");
  });

  it("through the runner: a transient failure is retried with the runner's own backoff and the job is not lost", async () => {
    const { cid } = await world();
    kit.google.inject("listEvents", "unavailable");
    const job = await runJob(cid);
    expect(job).toMatchObject({ state: "queued", lastErrorCode: "unavailable", attempts: 1 });
  });

  it("a channel that is gone ends the job quietly and asks Google nothing", async () => {
    const { cid } = await world();
    await kit.db.calendarChannel.delete({ where: { id: cid } });
    const calls = kit.google.calls.length;
    expect(await kit.sync(cid)).toMatchObject({ outcome: "no_channel", listed: 0 });
    expect(kit.google.calls.length).toBe(calls);
    expect(await runJob(cid)).toMatchObject({ state: "done" });
  });

  it("a push on a channel being replaced is served by the organiser's live channel", async () => {
    const { id, cid, gid } = await world();
    const old = await channelRow(cid);
    await kit.db.calendarChannel.update({ where: { id: cid }, data: { state: "stopping" } });
    await kit.db.calendarChannel.create({
      data: { id: crypto.randomUUID(), organiserUserId: old.organiserUserId, organiserEmail: old.organiserEmail, resourceId: "res-new", tokenHash: "0".repeat(64), expiresAt: new Date(Date.now() + 7 * 24 * HOUR), syncToken: old.syncToken, state: "active" },
    });
    kit.google.simulateEdit(ANN, gid, { summary: "Through the successor" });
    expect(await kit.sync(cid)).toMatchObject({ applied: 1, tokenSaved: true });
    expect((await row(id)).title).toBe("Through the successor");
    expect((await channelRow(cid)).syncToken).toBe(old.syncToken);
  });

  it("a job without a channel fails permanently", async () => {
    const job = await kit.db.meetingJob.create({ data: { kind: "calendar_sync", maxAttempts: 3 } });
    expect(await runJob("", job.id)).toMatchObject({ state: "failed", lastErrorCode: "no_channel" });
  });

  it("an item for a meeting deleted since the list is dropped without failing the run", async () => {
    const { id, cid, gid } = await world();
    kit.google.simulateEdit(ANN, gid, { summary: "Too late" });
    // The meeting's calendar row is read for the id check, then the meeting goes: a delete racing the sync.
    const real = kit.google;
    const racing = { ...real, listEvents: async (s: string, i: Parameters<CalendarClient["listEvents"]>[1]) => {
      const got = await real.listEvents(s, i);
      if (i.syncToken !== undefined) await kit.db.meeting.delete({ where: { id } });
      return got;
    } } as unknown as CalendarClient;
    setCalendarAccessForTests(createCalendarAccess({ client: racing, domains: ["x.test"] }));
    expect(await kit.sync(cid)).toMatchObject({ dropped: 1, applied: 0, failed: 0, tokenSaved: true });
  });
});

describe("the static rules of this module", () => {
  const source = readFileSync(join(import.meta.dir, "sync.ts"), "utf8");
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

  it("Google is reached only through getCalendarAccess().forOrganiser(<row>.organiserEmail), once", () => {
    expect(code.match(/getCalendarAccess\(\)\.forOrganiser\(([^)]*)\)/g)).toEqual(["getCalendarAccess().forOrganiser(channel.organiserEmail)"]);
    expect(code).not.toMatch(/forCaller|forRequest|googleCalendar|google-auth-library|fetch\(/);
  });

  it("no log line interpolates anything but counts and closed words", () => {
    const logs = [...code.matchAll(/logLine\(([^;]*)\);/g)].map((m) => m[1]!);
    expect(logs.length).toBeGreaterThan(3);
    const allowed = /^(outcome|summary\.\w+|tokenSaved \? "saved" : "kept"|error instanceof Error \? error\.name : "unexpected"|error instanceof CalendarError \? error\.code : "unexpected")$/;
    for (const l of logs) for (const m of l.matchAll(/\$\{([^}]*)\}/g)) expect([l, allowed.test(m[1]!.trim())]).toEqual([l, true]);
    // the one console call of the module is inside logLine
    expect(code.match(/console\./g)).toHaveLength(1);
  });

  it("only a draft is ever written: the meeting is read under its lock, and the merge decides", () => {
    expect(code).toContain("lockMeeting(tx, meetingId)");
    expect(code).toContain("mergeGoogleItem(");
    expect(code).not.toMatch(/meeting\.updateMany/);
  });
});
