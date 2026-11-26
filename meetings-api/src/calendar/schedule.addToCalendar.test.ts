import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { env } from "../lib/env";
import { createCalendarKit } from "../test-support/calendarKit";
import { describe as describeEvent, recordingNotice } from "./recordingNotice";

// AC-7.1, AC-7.2, AC-7.3 (specs/20261126-meeting-scheduling T18; plan § Atomicity of create and change): `POST /meetings/{id}/schedule`
// ("Add to calendar") through the real app over the real Postgres, with the fake Google behind the real CalendarAccess, the fake crm
// host, the fake activities-api and the fake auth directory. Nothing here reaches Google or any network but 127.0.0.1. The create rules
// it shares with `POST /meetings/schedule` are proved for that route in schedule.create.test.ts and schedule.idempotency.test.ts; this
// file proves that the SAME rules hold for a meeting that already exists, and what only this route has: the state it refuses (AC-7.2),
// the form that completes the participants (AC-7.3), the lock that makes the rechecks hold, and the participants it reconciles.

const kit = await createCalendarKit();
// The calendar modules pull in the JWT middleware: they load after the kit installed the auth mocks.
const { setCalendarSwitchForTests } = await import("./featureSwitch");
const { createCalendarAccess, setCalendarAccessForTests } = await import("./access");
const { googleEventIdFor } = await import("./scheduleRequests");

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

const KEY = "6f1c9c52-5b1e-4f4e-9b7d-2f6b0f3c1a11";
const eventsOf = (user = "ann") => kit.google.eventsOf(`${user}@x.test`);
const live = (user = "ann") => eventsOf(user).filter((e) => e.status === "confirmed");
const row = (id: string) => kit.db.meeting.findUniqueOrThrow({ where: { id } });
const participantsOf = (id: string) => kit.db.meetingParticipant.findMany({ where: { meetingId: id }, orderBy: { createdAt: "asc" } });

/** One body for a meeting in the idempotency tests: a repeat carries exactly what the first request carried, as a real client's does. */
const BASE = kit.formBody();
const form = (over: Record<string, unknown> = {}) => ({ ...BASE, ...over });

/** A draft and a scheduling that succeeded: the common start of a test. */
async function added(over: Record<string, unknown> = {}, draft: Record<string, unknown> = {}) {
  const meeting = await kit.seedDraft(draft);
  const res = await kit.addToCalendar("ann", meeting.id, kit.formBody(over));
  expect(res.status).toBe(201);
  return { meeting, view: await json(res) };
}

/** What a scheduling leaves in the database (and what a refusal must leave untouched). */
async function counts() {
  return {
    meetings: await kit.db.meeting.count(),
    participants: await kit.db.meetingParticipant.count(),
    events: await kit.db.calendarEvent.count(),
    requests: await kit.db.scheduleRequest.count(),
    reminders: await kit.db.meetingJob.count({ where: { kind: "meeting_reminder" } }),
    recovery: await kit.db.meetingJob.count({ where: { kind: "schedule_recovery" } }),
    hostNotices: await kit.db.hostNotice.count(),
    taskNotices: await kit.db.taskMeetingNotice.count(),
    notices: kit.fake.notices.length,
  };
}

/** Nothing happened: no Google call, no row of the scheduling, and the meeting is as it was. */
async function untouched(before: Awaited<ReturnType<typeof kit.seedDraft>>) {
  expect(kit.google.calls).toHaveLength(0);
  const after = await row(before.id);
  expect(after).toEqual(before);
  expect(await kit.db.calendarEvent.count()).toBe(0);
  expect(await kit.db.scheduleRequest.count()).toBe(0);
  expect(await kit.db.meetingJob.count({ where: { kind: { in: ["meeting_reminder", "calendar_channels", "schedule_recovery"] } } })).toBe(0);
  expect(kit.fake.notices).toHaveLength(0);
}

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};

/** Google wrapped so that a test can hold (or watch) the FIRST insert in flight; later inserts go straight through. */
function withInsertHook(hook: () => Promise<void>) {
  let first = true;
  const wrapped = {
    ...kit.google,
    insertEvent: async (subject: string, input: Parameters<typeof kit.google.insertEvent>[1]) => {
      if (first) {
        first = false;
        await hook();
      }
      return kit.google.insertEvent(subject, input);
    },
  };
  setCalendarAccessForTests(createCalendarAccess({ client: wrapped, domains: ["x.test"] }));
}

/** Waits until the fake Google has seen `n` inserts (the request is then past Google and on its way to the transaction). */
async function insertsSeen(n: number) {
  for (let i = 0; i < 200 && kit.google.callsOf("insertEvent").length < n; i++) await Bun.sleep(5);
  expect(kit.google.callsOf("insertEvent")).toHaveLength(n);
}

describe("a hosted draft becomes a scheduled meeting (AC-7.1)", () => {
  it("201 and a `s0` ETag: the SAME meeting, now with the form's title, format, language and planned time, still a `draft` of its host", async () => {
    const draft = await kit.seedDraft();
    const body = kit.formBody({ title: "Quarterly review", format: "online", language: "it" });
    const res = await kit.addToCalendar("ann", draft.id, body);
    expect(res.status).toBe(201);
    expect(res.headers.get("ETag")).toBe('"s0"');
    const view = await json(res);

    expect(view).toMatchObject({
      id: draft.id,
      status: "draft",
      title: "Quarterly review",
      format: "online",
      language: "it",
      source: "recorded",
      scheduled: true,
      durationMs: null,
      host: { app: "crm", entityType: "deal", entityId: "d1", state: "open" },
      schedule: { version: 0, timeZone: "Europe/Rome", plannedStart: body["plannedStart"], plannedEnd: body["plannedEnd"] },
      can: { editSchedule: true, cancel: true, addToCalendar: false },
    });

    expect(await kit.db.meeting.count()).toBe(1);
    const after = await row(draft.id);
    expect(after).toMatchObject({
      status: "draft",
      source: "recorded",
      creatorUserId: "ann",
      hostApp: "crm",
      hostEntityType: "deal",
      hostEntityId: "d1",
      originTaskId: null,
      scheduleVersion: 0,
      consentUserId: null,
    });
    expect(after.startsAt.toISOString()).toBe(body["plannedStart"] as string);
    expect(after.plannedEndsAt!.toISOString()).toBe(body["plannedEnd"] as string);
    expect(after.createdAt.getTime()).toBe(draft.createdAt.getTime());

    const event = await kit.db.calendarEvent.findUniqueOrThrow({ where: { meetingId: draft.id } });
    expect(event).toMatchObject({ organiserUserId: "ann", organiserEmail: "ann@x.test", timeZone: "Europe/Rome", conference: true });
    expect(event.etag).not.toBe("");
  });

  it("one fake event under the create rules: organiser, planned time, title, attendees, notice + link, the meeting's id, Meet for `online`", async () => {
    kit.roster.set("bob", "Bob@X.test");
    const draft = await kit.seedDraft();
    const body = kit.formBody({
      format: "online",
      participants: [
        { kind: "user", userId: "bob" },
        { kind: "external", name: "Cora Client", organisation: "Acme", email: "Cora@Client.EXAMPLE" },
      ],
    });
    expect((await kit.addToCalendar("ann", draft.id, body)).status).toBe(201);

    expect(kit.google.callsOf("insertEvent")).toHaveLength(1);
    expect(kit.google.calls.filter((c) => c.method !== "insertEvent")).toHaveLength(0);
    const call = kit.google.callsOf("insertEvent")[0]!;
    expect(call).toMatchObject({ subject: "ann@x.test", calendarId: "primary", sendUpdates: "all" });

    const events = eventsOf();
    expect(events).toHaveLength(1);
    const event = events[0]!;
    expect(event.id).toBe(call.eventId as string);
    expect(event.summary).toBe("Quarterly review");
    expect(event.start).toEqual({ dateTime: body["plannedStart"] as string, timeZone: "Europe/Rome" });
    expect(event.end).toEqual({ dateTime: body["plannedEnd"] as string, timeZone: "Europe/Rome" });
    expect(event.attendees?.map((a) => a.email)).toEqual(["ann@x.test", "bob@x.test", "cora@client.example"]);
    expect(event.attendees?.find((a) => a.email === "cora@client.example")?.displayName).toBe("Cora Client");
    // Ownership (plan amendment 5): the event names the meeting it is FOR and the request that inserted it; the request stores the real id.
    const request = await kit.db.scheduleRequest.findFirstOrThrow();
    expect(event.extendedProperties?.private).toEqual({ operaiMeetingId: draft.id, operaiRequestId: request.id });
    expect(request.meetingId).toBe(draft.id);
    expect(event.conferenceData?.createRequest?.requestId).toBe(`${draft.id}-0`);
    // AC-3.1, AC-3.3: the notice, a blank line, the link to THIS meeting; nothing else of it.
    expect(event.description).toBe(describeEvent({ language: "en", meetingId: draft.id, suitePublicUrl: env.SUITE_PUBLIC_URL as string }));
    expect(event.description).toBe(`${recordingNotice.en}\n\n${env.SUITE_PUBLIC_URL}/my-meetings/m/${draft.id}`);
    expect(event.description).not.toContain("Big deal");
    expect(event.description).not.toContain("Quarterly review");
  });

  it("an `in_person` form asks for no Meet and says so on the event row; the description is in the FORM's language", async () => {
    const { view } = await added({ format: "in_person", language: "it" }, { format: "online", language: "en" });
    expect(eventsOf()[0]!.conferenceData).toBeUndefined();
    expect((await kit.db.calendarEvent.findUniqueOrThrow({ where: { meetingId: view.id } })).conference).toBe(false);
    expect(eventsOf()[0]!.description).toBe(`${recordingNotice.it}\n\n${env.SUITE_PUBLIC_URL}/my-meetings/m/${view.id}`);
  });

  it("the crm host is told `linked` with `scheduled: true`, the form's title and the planned start; the notice is delivered and its row gone", async () => {
    const draft = await kit.seedDraft({ hostNoticeSeq: 4 });
    const body = kit.formBody();
    const res = await kit.addToCalendar("ann", draft.id, body);
    expect(res.status).toBe(201);
    expect(kit.fake.notices).toHaveLength(1);
    const notice = kit.fake.notices[0]!;
    expect(notice.applied).toBe(true);
    expect(notice.body).toMatchObject({
      event: "linked",
      seq: 5,
      meeting: { id: draft.id, title: "Quarterly review", startsAt: body["plannedStart"], creatorId: "ann", scheduled: true },
      entity: { type: "deal", id: "d1" },
    });
    expect(await kit.db.hostNotice.count()).toBe(0);
    expect((await row(draft.id)).hostNoticeSeq).toBe(5);
  });

  it("a host that cannot take the notice does not undo the scheduling: it is kept for the creator's `Try again`", async () => {
    kit.fake.mode.notices = { status: 500 };
    const { view } = await added();
    expect(view.hostNotice).toEqual({ state: "failed", event: "linked" });
    expect(live()).toHaveLength(1);
    expect(await kit.db.calendarEvent.count()).toBe(1);
  });

  it("the two reminders, the organiser's channel wake-up, the request `done` with its payload nulled, no recovery job, no task notice", async () => {
    const draft = await kit.seedDraft();
    const body = kit.formBody();
    expect((await kit.addToCalendar("ann", draft.id, body, { key: KEY })).status).toBe(201);

    const jobs = await kit.db.meetingJob.findMany({ where: { kind: "meeting_reminder", meetingId: draft.id }, orderBy: { runAfter: "asc" } });
    expect(jobs.map((j) => j.runAfter.toISOString())).toEqual([
      body["plannedStart"] as string,
      new Date(Date.parse(body["plannedEnd"] as string) + 15 * 60_000).toISOString(),
    ]);
    const wake = await kit.db.meetingJob.findMany({ where: { kind: "calendar_channels" } });
    expect(wake).toHaveLength(1);
    expect(wake[0]!.runAfter.getTime()).toBeLessThanOrEqual(Date.now() + 1_000);

    const requests = await kit.db.scheduleRequest.findMany();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ state: "done", creatorUserId: "ann", idempotencyKey: KEY, organiserEmail: "ann@x.test", leaseUntil: null, payload: null });
    expect(requests[0]!.googleEventId).toBe(googleEventIdFor("ann", KEY));
    expect(await kit.db.meetingJob.count({ where: { kind: "schedule_recovery" } })).toBe(0);
    expect(await kit.db.taskMeetingNotice.count()).toBe(0);
    expect(await kit.db.meetingJob.count({ where: { kind: "deliver_task_notice" } })).toBe(0);
  });

  it("a draft that carries an origin task writes its `linked` task notice, with the form's planned start", async () => {
    kit.activities.setTask({ id: "t1", kind: "pre_sales", deal: { id: "d1" }, company: { id: "c1" } });
    const draft = await kit.seedDraft({ originTaskId: "t1" });
    const body = kit.formBody();
    expect((await kit.addToCalendar("ann", draft.id, body)).status).toBe(201);
    // The task is checked again, as the caller, like a create's.
    expect(kit.activities.reads).toHaveLength(1);
    expect(kit.activities.reads[0]).toMatchObject({ path: "/activities/t1", sub: "ann" });
    const outbox = await kit.db.taskMeetingNotice.findMany();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ meetingId: draft.id, taskId: "t1", seq: 1, event: "linked", cancelled: false });
    expect(outbox[0]!.plannedStart!.toISOString()).toBe(body["plannedStart"] as string);
  });

  it("a task that cannot be found as the caller refuses before Google: 422 origin_task_not_found, the draft untouched", async () => {
    const draft = await kit.seedDraft({ originTaskId: "t1" });
    const res = await kit.addToCalendar("ann", draft.id, kit.formBody());
    expect(res.status).toBe(422);
    expect((await json(res)).code).toBe("origin_task_not_found");
    await untouched(draft);
  });

  it("the meeting is a scheduled draft for the rest of the app: the plain routes say `use_schedule` and `scheduled_host_locked`", async () => {
    const { view } = await added();
    const title = await kit.call("ann", "PATCH", `/meetings/${view.id}`, { title: "Other" });
    expect(title.status).toBe(409);
    expect((await json(title)).code).toBe("use_schedule");
    const list = await kit.call("ann", "PUT", `/meetings/${view.id}/participants`, { participants: [{ name: "Eli" }] });
    expect(list.status).toBe(409);
    expect((await json(list)).code).toBe("use_schedule");
    const host = await kit.call("ann", "PATCH", `/meetings/${view.id}`, { host: null });
    expect(host.status).toBe(409);
    expect((await json(host)).code).toBe("scheduled_host_locked");
    // Recording still needs the consent attestation, as for any meeting (AC-3.4).
    const start = await kit.call("ann", "POST", `/meetings/${view.id}/recording/start`);
    expect(start.status).toBe(409);
    expect((await json(start)).code).toBe("consent_required");
  });

  it("the stored source and consent of the draft are the creator's own: nothing the form carries changes them", async () => {
    const draft = await kit.seedDraft({ source: "uploaded", hostVisible: true });
    expect((await kit.addToCalendar("ann", draft.id, kit.formBody({ source: "text", hostVisible: false, status: "ready", creatorUserId: "bob" }))).status).toBe(201);
    expect(await row(draft.id)).toMatchObject({ source: "uploaded", hostVisible: true, status: "draft", creatorUserId: "ann" });
  });

  it("a `host` member in the form is ignored: the host is the meeting's own", async () => {
    kit.fake.setEntity("deal", "d2", { title: "Other deal", href: "/crm/deals/d2" });
    const draft = await kit.seedDraft();
    expect((await kit.addToCalendar("ann", draft.id, { ...kit.formBody(), host: { app: "crm", entityType: "deal", entityId: "d2" } })).status).toBe(201);
    expect(await row(draft.id)).toMatchObject({ hostEntityId: "d1" });
    expect(kit.fake.notices[0]!.body).toMatchObject({ entity: { type: "deal", id: "d1" } });
  });
});

describe("the participants are the form's list (AC-7.1, AC-2.1, AC-2.2, AC-2.5)", () => {
  it("a colleague and an external who stay keep their rows (with the address now invited); the others go; new ones are made", async () => {
    kit.roster.set("bob", "Bob@X.test");
    const draft = await kit.seedDraft({}, [{ userId: "bob" }, { userId: "carl" }, { name: "Cora Client", organisation: "Acme" }, { name: "Old Guest" }]);
    const before = await participantsOf(draft.id);
    const bobRow = before.find((r) => r.userId === "bob")!;
    const coraRow = before.find((r) => r.externalName === "Cora Client")!;

    const res = await kit.addToCalendar(
      "ann",
      draft.id,
      kit.formBody({
        participants: [
          { kind: "user", userId: "bob" },
          { kind: "user", userId: "dora" },
          { kind: "external", name: "Cora Client", organisation: "Acme", email: "Cora@Client.EXAMPLE" },
          { kind: "external", name: "Newcomer", email: "new@client.example" },
        ],
      }),
    );
    expect(res.status).toBe(201);

    const after = await participantsOf(draft.id);
    const shape = after.map((r) => [r.userId, r.externalName, r.externalOrganisation, r.email, r.answer, r.addedBy]).sort((a, b) => String(a).localeCompare(String(b)));
    expect(shape).toEqual(
      [
        ["bob", null, null, "bob@x.test", "no_answer", "ann"],
        ["dora", null, null, "dora@x.test", "no_answer", "ann"],
        [null, "Cora Client", "Acme", "cora@client.example", "no_answer", "ann"],
        [null, "Newcomer", null, "new@client.example", "no_answer", "ann"],
      ].sort((a, b) => String(a).localeCompare(String(b))),
    );
    // The rows that stayed ARE the rows of before (what points at them, a speaker label, keeps pointing).
    expect(after.find((r) => r.userId === "bob")!.id).toBe(bobRow.id);
    expect(after.find((r) => r.externalName === "Cora Client")!.id).toBe(coraRow.id);
    expect(after.some((r) => r.userId === "carl" || r.externalName === "Old Guest")).toBe(false);
    expect(eventsOf()[0]!.attendees?.map((a) => a.email)).toEqual(["ann@x.test", "bob@x.test", "dora@x.test", "cora@client.example", "new@client.example"]);
  });

  it("an empty form list empties the meeting's list; the creator is the organiser only", async () => {
    const draft = await kit.seedDraft({}, [{ userId: "bob" }, { name: "Old Guest" }]);
    expect((await kit.addToCalendar("ann", draft.id, kit.formBody({ participants: [] }))).status).toBe(201);
    expect(await participantsOf(draft.id)).toHaveLength(0);
    expect(eventsOf()[0]!.attendees?.map((a) => a.email)).toEqual(["ann@x.test"]);
  });

  it("two externals who swap addresses do not meet at the unique address index", async () => {
    const draft = await kit.seedDraft({}, [
      { name: "Eli", email: "one@client.example" },
      { name: "Fay", email: "two@client.example" },
    ]);
    const res = await kit.addToCalendar(
      "ann",
      draft.id,
      kit.formBody({
        participants: [
          { kind: "external", name: "Eli", email: "two@client.example" },
          { kind: "external", name: "Fay", email: "one@client.example" },
        ],
      }),
    );
    expect(res.status).toBe(201);
    const rows = await participantsOf(draft.id);
    expect(rows.map((r) => [r.externalName, r.email]).sort()).toEqual([["Eli", "two@client.example"], ["Fay", "one@client.example"]]);
  });

  it("only the colleagues NEW to the meeting are told they were added; one who was on it already is not, and an external never is", async () => {
    const draft = await kit.seedDraft({}, [{ userId: "bob" }]);
    await added2(draft.id, [
      { kind: "user", userId: "bob" },
      { kind: "user", userId: "carl" },
      { kind: "external", name: "Cora", email: "cora@client.example" },
    ]);
    await Bun.sleep(30);
    expect(kit.notified).toHaveLength(1);
    expect(kit.notified[0]).toMatchObject({ kind: "participant_added", meetingId: draft.id, recipientIds: ["carl"], actorId: "ann" });

    async function added2(id: string, participants: unknown[]) {
      expect((await kit.addToCalendar("ann", id, kit.formBody({ participants }))).status).toBe(201);
    }
  });

  it("colleagues are invited at the directory's address, asked as the caller", async () => {
    const draft = await kit.seedDraft();
    await kit.addToCalendar("ann", draft.id, kit.formBody({ participants: [{ kind: "user", userId: "bob" }] }));
    expect(kit.directory.calls).toHaveLength(1);
    expect(kit.directory.calls[0]!.authorization).toBe(`Bearer ${await kit.tokenFor("ann")}`);
  });
});

describe("who may add a meeting to the calendar, and which one (AC-7.2)", () => {
  it("a standalone meeting: 409 no_host, nothing asked of Google, nothing changed", async () => {
    const draft = await kit.seedDraft({ hostApp: null, hostEntityType: null, hostEntityId: null });
    const res = await kit.addToCalendar("ann", draft.id, kit.formBody());
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe("no_host");
    await untouched(draft);
    expect(kit.fake.resolves).toHaveLength(0);
  });

  it.each([
    ["recording", { status: "recording" }],
    ["processing", { status: "processing", processingStartedAt: new Date() }],
    ["ready", { status: "ready", processingStartedAt: new Date(), processedAt: new Date() }],
    ["cancelled", { status: "cancelled", cancelledAt: new Date(), cancelledVia: "creator" }],
  ])("a meeting that is %s: 409 not_draft, nothing asked of Google, nothing changed", async (_, over) => {
    const draft = await kit.seedDraft(over);
    const res = await kit.addToCalendar("ann", draft.id, kit.formBody());
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe("not_draft");
    await untouched(draft);
  });

  it("a draft that is already scheduled: 409 already_scheduled, no second event, and the schedule is as it was", async () => {
    const { view } = await added({ title: "First form" });
    const before = await counts();
    const calls = kit.google.calls.length;
    const res = await kit.addToCalendar("ann", view.id, kit.formBody({ title: "Second form" }));
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe("already_scheduled");
    expect(kit.google.calls).toHaveLength(calls);
    expect(await counts()).toEqual(before);
    expect((await row(view.id)).title).toBe("First form");
  });

  it("a meeting made by `POST /meetings/schedule` is already scheduled too", async () => {
    const made = await json(await kit.schedule("ann", kit.validBody()));
    const res = await kit.addToCalendar("ann", made.id, kit.formBody());
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe("already_scheduled");
    expect(kit.google.callsOf("insertEvent")).toHaveLength(1);
  });

  it("a participant is 403 creator_only, and a host reader too: Google is not asked and nothing changes", async () => {
    kit.fake.setEntity("deal", "d1", { title: "Big deal", href: "/crm/deals/d1", hostVisible: true });
    const draft = await kit.seedDraft({ hostVisible: true }, [{ userId: "bob" }]);
    for (const who of ["bob", "carl"]) {
      const res = await kit.addToCalendar(who, draft.id, kit.formBody());
      expect(res.status).toBe(403);
      expect((await json(res)).code).toBe("creator_only");
    }
    await untouched(draft);
  });

  it("a stranger and a missing id get the identical 404, before any rule of the meeting", async () => {
    const draft = await kit.seedDraft();
    const strange = await kit.addToCalendar("dora", draft.id, kit.formBody());
    const missing = await kit.addToCalendar("ann", "nosuchmeeting", kit.formBody());
    expect([strange.status, missing.status]).toEqual([404, 404]);
    const a = await json(strange);
    const b = await json(missing);
    delete a["instance"];
    delete b["instance"];
    expect(a).toEqual(b);
    expect(a["code"]).toBeUndefined();
    await untouched(draft);
  });

  it("creator control comes first: a participant with a bad form and a missing key is still 403 creator_only", async () => {
    const draft = await kit.seedDraft({}, [{ userId: "bob" }]);
    const res = await kit.addToCalendar("bob", draft.id, { title: "" }, { key: null });
    expect(res.status).toBe(403);
    expect((await json(res)).code).toBe("creator_only");
  });

  it("a deactivated creator is 403 frozen", async () => {
    const draft = await kit.seedDraft();
    kit.deactivate("ann");
    const res = await kit.addToCalendar("ann", draft.id, kit.formBody());
    expect(res.status).toBe(403);
    expect((await json(res)).code).toBe("frozen");
    await untouched(draft);
  });

  it("an identity outage is 503, never a pass", async () => {
    const draft = await kit.seedDraft();
    kit.setIdentitiesDown(true);
    const res = await kit.addToCalendar("ann", draft.id, kit.formBody());
    expect(res.status).toBe(503);
    await untouched(draft);
  });

  it("the creator without `meetings:access` is 403 meetings_access_required", async () => {
    const draft = await kit.seedDraft();
    kit.grant("ann");
    const res = await kit.addToCalendar("ann", draft.id, kit.formBody());
    expect(res.status).toBe(403);
    expect((await json(res)).code).toBe("meetings_access_required");
    await untouched(draft);
  });

  it("no token is 401; with the calendar switched off the route does not exist, before any authentication", async () => {
    const draft = await kit.seedDraft();
    expect((await kit.addToCalendar(null, draft.id, kit.formBody())).status).toBe(401);
    setCalendarSwitchForTests(false);
    expect((await kit.addToCalendar(null, draft.id, kit.formBody())).status).toBe(404);
    expect((await kit.addToCalendar("ann", draft.id, kit.formBody())).status).toBe(404);
    await untouched(draft);
  });

  it.each(["ann@elsewhere.example", "ann@sub.x.test", "ann@x.test.evil.example"])(
    "a creator whose address is %s has no calendar to act on: 422 calendar_not_available, no Google call, nothing written (AC-1.9)",
    async (email) => {
      const draft = await kit.seedDraft();
      const token = await kit.harness.signToken({ sub: "ann", email });
      const res = await kit.app.request(`/meetings/${draft.id}/schedule`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify(kit.formBody()),
      });
      expect(res.status).toBe(422);
      expect((await json(res)).code).toBe("calendar_not_available");
      await untouched(draft);
    },
  );

  it("the host is verified again, as the caller: closed or gone is the identical 422, an unreachable host 503; nothing is made", async () => {
    const draft = await kit.seedDraft();
    kit.fake.setEntity("deal", "d1", { title: "Big deal", href: "/crm/deals/d1", stateFor: { ann: "closed" } });
    const closed = await kit.addToCalendar("ann", draft.id, kit.formBody());
    expect(closed.status).toBe(422);
    expect((await json(closed)).code).toBe("host_entity_not_found");

    const gone = await kit.seedDraft({ hostEntityId: "nowhere" });
    const missing = await kit.addToCalendar("ann", gone.id, kit.formBody());
    expect(missing.status).toBe(422);
    expect((await json(missing)).code).toBe("host_entity_not_found");

    kit.fake.setEntity("deal", "d1", { title: "Big deal", href: "/crm/deals/d1" });
    kit.fake.mode.resolve = { status: 503 };
    const down = await kit.addToCalendar("ann", draft.id, kit.formBody());
    expect(down.status).toBe(503);
    expect((await json(down)).code).toBe("host_unavailable");

    await untouched(draft);
    expect(await row(gone.id)).toMatchObject({ title: "Prep notes" });
  });

  it("the host is asked as the caller, with the caller's own Bearer", async () => {
    const draft = await kit.seedDraft();
    await kit.addToCalendar("ann", draft.id, kit.formBody());
    expect(kit.fake.resolves.length).toBeGreaterThan(0);
    for (const call of kit.fake.resolves) expect(call.authorization).toBe(`Bearer ${await kit.tokenFor("ann")}`);
  });
});

describe("the form's fields; an external's address (AC-7.3, AC-2.4, AC-2.5)", () => {
  it("an external without an address is 422 `participants[i].email` `required`, one per row, and no Google call", async () => {
    const draft = await kit.seedDraft({}, [{ name: "Cora" }, { name: "Dan" }]);
    const res = await kit.addToCalendar(
      "ann",
      draft.id,
      kit.formBody({
        participants: [
          { kind: "external", name: "Cora" },
          { kind: "user", userId: "bob" },
          { kind: "external", name: "Dan", email: "  " },
          { kind: "external", name: "Eli", email: "eli@client.example" },
        ],
      }),
    );
    expect(res.status).toBe(422);
    const body = await json(res);
    expect(body["code"]).toBe("validation");
    expect(body["errors"]).toEqual([
      { field: "participants[0].email", code: "required" },
      { field: "participants[2].email", code: "required" },
    ]);
    expect(await participantsOf(draft.id)).toHaveLength(2);
    await untouched(draft);
    // Nothing else was asked of anyone either: the refusal is the form's.
    expect(kit.directory.calls).toHaveLength(0);
    expect(kit.fake.resolves).toHaveLength(0);
  });

  it("once every external has an address the same meeting goes through", async () => {
    const draft = await kit.seedDraft({}, [{ name: "Cora" }]);
    const bad = await kit.addToCalendar("ann", draft.id, kit.formBody({ participants: [{ kind: "external", name: "Cora" }] }));
    expect(bad.status).toBe(422);
    const ok = await kit.addToCalendar("ann", draft.id, kit.formBody({ participants: [{ kind: "external", name: "Cora", email: "cora@client.example" }] }));
    expect(ok.status).toBe(201);
    expect((await participantsOf(draft.id)).map((r) => r.email)).toEqual(["cora@client.example"]);
  });

  it("names every invalid field at once as `errors: [{ field, code }]` with no message text, and makes nothing", async () => {
    const draft = await kit.seedDraft();
    const res = await kit.addToCalendar(
      "ann",
      draft.id,
      kit.formBody({
        title: "   ",
        plannedStart: new Date(Date.now() - 3_600_000).toISOString(),
        plannedEnd: new Date(Date.now() - 1_800_000).toISOString(),
        timeZone: "Mars/Olympus",
        participants: [{ kind: "external", name: "Cora", email: "not-an-email" }],
      }),
      { key: null },
    );
    expect(res.status).toBe(422);
    const body = await json(res);
    expect(body["code"]).toBe("validation");
    expect(body["errors"]).toEqual([
      { field: "Idempotency-Key", code: "required" },
      { field: "title", code: "required" },
      { field: "plannedStart", code: "not_in_future" },
      { field: "timeZone", code: "invalid" },
      { field: "participants[0].email", code: "invalid" },
    ]);
    expect(JSON.stringify(body)).not.toContain("not-an-email");
    await untouched(draft);
  });

  it("the creator among the participants, a repeated address, and an external at a colleague's directory address are refused on their rows", async () => {
    const draft = await kit.seedDraft();
    const own = await kit.addToCalendar("ann", draft.id, kit.formBody({ participants: [{ kind: "user", userId: "ann" }] }));
    expect((await json(own))["errors"]).toEqual([{ field: "participants[0].userId", code: "is_creator" }]);

    const twice = await kit.addToCalendar(
      "ann",
      draft.id,
      kit.formBody({
        participants: [
          { kind: "external", name: "Cora", email: "cora@client.example" },
          { kind: "external", name: "Cora Two", email: "CORA@client.example" },
        ],
      }),
    );
    expect((await json(twice))["errors"]).toEqual([{ field: "participants[1].email", code: "duplicate" }]);

    const colleague = await kit.addToCalendar(
      "ann",
      draft.id,
      kit.formBody({ participants: [{ kind: "user", userId: "bob" }, { kind: "external", name: "Bob again", email: "BOB@x.test" }] }),
    );
    expect(colleague.status).toBe(422);
    expect((await json(colleague))["errors"]).toEqual([{ field: "participants[1].email", code: "duplicate" }]);

    const mine = await kit.addToCalendar("ann", draft.id, kit.formBody({ participants: [{ kind: "external", name: "Me", email: "ANN@x.test" }] }));
    expect((await json(mine))["errors"]).toEqual([{ field: "participants[0].email", code: "is_creator" }]);
    await untouched(draft);
  });

  it("an id outside the active roster is 422 on its position; the directory down is 503 identity_unavailable; nothing is made", async () => {
    const draft = await kit.seedDraft();
    const gone = await kit.addToCalendar("ann", draft.id, kit.formBody({ participants: [{ kind: "user", userId: "bob" }, { kind: "user", userId: "zed" }] }));
    expect(gone.status).toBe(422);
    expect((await json(gone))["errors"]).toEqual([{ field: "participants[1].userId", code: "not_active" }]);
    for (const mode of ["down", "malformed"] as const) {
      kit.directory.mode = mode;
      const res = await kit.addToCalendar("ann", draft.id, kit.formBody({ participants: [{ kind: "user", userId: "bob" }] }));
      expect(res.status).toBe(503);
      expect((await json(res))["code"]).toBe("identity_unavailable");
    }
    await untouched(draft);
  });

  it("31 participants are refused (the creator is not counted); 30 are accepted", async () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ kind: "external", name: `Guest ${i}`, email: `guest${i}@client.example` }));
    const draft = await kit.seedDraft();
    const refused = await kit.addToCalendar("ann", draft.id, kit.formBody({ participants: many(31) }));
    expect(refused.status).toBe(422);
    expect((await json(refused))["errors"]).toEqual([{ field: "participants", code: "too_many" }]);
    await untouched(draft);
    expect((await kit.addToCalendar("ann", draft.id, kit.formBody({ participants: many(30) }))).status).toBe(201);
    expect(eventsOf()[0]!.attendees).toHaveLength(31);
  });

  it("a body that is not an object, and no body at all, are `body` invalid, not a 500", async () => {
    const draft = await kit.seedDraft();
    const list = await kit.addToCalendar("ann", draft.id, ["a", "list"]);
    expect(list.status).toBe(422);
    expect((await json(list))["errors"]).toEqual([{ field: "body", code: "invalid" }]);
    const none = await kit.addToCalendar("ann", draft.id, undefined);
    expect(none.status).toBe(422);
    await untouched(draft);
  });
});

describe("the idempotency rules hold (AC-1.6)", () => {
  const send = (id: string, body: unknown = BASE, key: string | null = KEY, sub = "ann") => kit.addToCalendar(sub, id, body, { key });

  it.each([
    [null, "required"],
    ["", "required"],
    ["not-a-uuid", "invalid"],
  ])("a key of %j is refused as `Idempotency-Key` %s, with nothing asked of anyone", async (key, code) => {
    const draft = await kit.seedDraft();
    const res = await send(draft.id, form(), key as string | null);
    expect(res.status).toBe(422);
    expect((await json(res))["errors"]).toEqual([{ field: "Idempotency-Key", code }]);
    await untouched(draft);
    expect(kit.fake.resolves).toHaveLength(0);
  });

  it("the same key twice: the repeat is 200 with the same meeting and ETag, and makes and sends nothing more", async () => {
    const draft = await kit.seedDraft({}, [{ userId: "bob" }]);
    const body = form({ participants: [{ kind: "user", userId: "bob" }, { kind: "user", userId: "carl" }, { kind: "external", name: "Cora", email: "cora@client.example" }] });
    const first = await send(draft.id, body);
    expect(first.status).toBe(201);
    await Bun.sleep(30);
    const before = await counts();
    const notifiedBefore = kit.notified.length;
    const calls = kit.google.calls.length;

    const second = await send(draft.id, body);
    expect(second.status).toBe(200);
    expect(second.headers.get("ETag")).toBe(first.headers.get("ETag"));
    expect((await json(second))["id"]).toBe(draft.id);

    await Bun.sleep(30);
    expect(await counts()).toEqual(before);
    expect(before).toMatchObject({ meetings: 1, participants: 3, events: 1, requests: 1, reminders: 2, recovery: 0, notices: 1 });
    expect(kit.google.calls).toHaveLength(calls);
    expect(kit.notified).toHaveLength(notifiedBefore);
    expect(live()).toHaveLength(1);
    expect(await kit.db.meetingJob.count({ where: { kind: "calendar_channels" } })).toBe(1);
    expect((await row(draft.id)).hostNoticeSeq).toBe(1);
  });

  it("a repeat is answered even though the meeting is scheduled now, and the host, the directory and the task service are down", async () => {
    const draft = await kit.seedDraft();
    const body = form({ participants: [{ kind: "user", userId: "bob" }] });
    expect((await send(draft.id, body)).status).toBe(201);
    kit.fake.mode.resolve = { status: 503 };
    kit.directory.mode = "down";
    kit.activities.mode.activity = { status: 503 };
    const again = await send(draft.id, body);
    expect(again.status).toBe(200);
    expect((await json(again))["id"]).toBe(draft.id);
  });

  it("the key's spelling does not matter (a UUID in upper case is the same key)", async () => {
    const draft = await kit.seedDraft();
    expect([(await send(draft.id, form(), KEY.toUpperCase())).status, (await send(draft.id, form(), KEY)).status]).toEqual([201, 200]);
    expect(live()).toHaveLength(1);
  });

  it("a different form under the same key is 422 idempotency_key_reused: nothing is made, nothing asked of Google", async () => {
    const draft = await kit.seedDraft();
    expect((await send(draft.id)).status).toBe(201);
    const calls = kit.google.calls.length;
    const before = await counts();
    for (const other of [form({ title: "Another title" }), form({ format: "in_person" }), form({ participants: [{ kind: "user", userId: "bob" }] })]) {
      const res = await send(draft.id, other);
      expect(res.status).toBe(422);
      expect((await json(res))["code"]).toBe("idempotency_key_reused");
    }
    expect(kit.google.calls).toHaveLength(calls);
    expect(await counts()).toEqual(before);
  });

  it("the same key and form for ANOTHER draft is 422 idempotency_key_reused: one key makes one event, and the event id is the key's", async () => {
    const one = await kit.seedDraft();
    const two = await kit.seedDraft({ title: "Another draft" });
    expect((await send(one.id)).status).toBe(201);
    const res = await send(two.id);
    expect(res.status).toBe(422);
    expect((await json(res))["code"]).toBe("idempotency_key_reused");
    expect(kit.google.callsOf("insertEvent")).toHaveLength(1);
    expect(await row(two.id)).toEqual(two);
    expect(await kit.db.calendarEvent.count({ where: { meetingId: two.id } })).toBe(0);
  });

  it("a key spent on `POST /meetings/schedule` is reused for this route's form, and the other way round", async () => {
    const draft = await kit.seedDraft();
    expect((await kit.schedule("ann", kit.validBody(), { key: KEY })).status).toBe(201);
    const res = await send(draft.id);
    expect(res.status).toBe(422);
    expect((await json(res))["code"]).toBe("idempotency_key_reused");

    const other = "0b6f4a1e-6a3c-4c2e-8b5a-1d7d9c0e2f33";
    expect((await send(draft.id, form(), other)).status).toBe(201);
    const back = await kit.schedule("ann", kit.validBody(), { key: other });
    expect(back.status).toBe(422);
    expect((await json(back))["code"]).toBe("idempotency_key_reused");
    expect(live()).toHaveLength(2);
  });

  it("the key is the caller's: another user's identical key makes their own event, and cannot touch this draft", async () => {
    const draft = await kit.seedDraft();
    const theirs = await kit.seedDraft({ creatorUserId: "bob" });
    expect((await send(draft.id, form(), KEY, "ann")).status).toBe(201);
    expect((await send(theirs.id, form(), KEY, "bob")).status).toBe(201);
    expect(live("ann")[0]!.id).not.toBe(live("bob")[0]!.id);
    // Bob's key against Ann's draft: not his to open, the identical 404, nothing made.
    const nosy = await send(draft.id, form(), crypto.randomUUID(), "bob");
    expect([404, 403]).toContain(nosy.status);
    expect(live("bob")).toHaveLength(1);
  });

  it("the meeting of a finished add was deleted since: the key cannot make it again (404 for the missing meeting)", async () => {
    const draft = await kit.seedDraft();
    expect((await send(draft.id)).status).toBe(201);
    await kit.db.meeting.delete({ where: { id: draft.id } });
    const res = await send(draft.id);
    expect(res.status).toBe(404);
    expect(kit.google.callsOf("insertEvent")).toHaveLength(1);
  });

  it("while the first is in flight the second is 409 schedule_in_progress with Retry-After; then both resolve to one event", async () => {
    const draft = await kit.seedDraft();
    const entered = deferred();
    const release = deferred();
    withInsertHook(async () => {
      entered.resolve();
      await release.promise;
    });

    const first = send(draft.id);
    await entered.promise;
    const during = await send(draft.id);
    expect(during.status).toBe(409);
    expect(during.headers.get("Retry-After")).toBe("2");
    expect((await json(during))["code"]).toBe("schedule_in_progress");
    expect(await kit.db.calendarEvent.count()).toBe(0);
    expect((await row(draft.id)).title).toBe("Prep notes");

    release.resolve();
    const done = await first;
    expect(done.status).toBe(201);
    const after = await send(draft.id);
    expect(after.status).toBe(200);
    expect(await counts()).toMatchObject({ meetings: 1, events: 1, requests: 1 });
    expect(live()).toHaveLength(1);
    expect(kit.google.callsOf("insertEvent")).toHaveLength(1);
  });

  it.each([2, 3, 6])("%i requests fired together with one key: exactly one 201, one event, one calendar_event, one notice", async (n) => {
    for (let round = 0; round < 3; round++) {
      await kit.reset();
      const draft = await kit.seedDraft({}, [{ userId: "bob" }]);
      const key = crypto.randomUUID();
      const body = form({ participants: [{ kind: "user", userId: "bob" }] });
      const results = await Promise.all(Array.from({ length: n }, () => send(draft.id, body, key)));
      const statuses = results.map((r) => r.status);
      expect(statuses.filter((s) => s === 201)).toHaveLength(1);
      expect(statuses.every((s) => s === 201 || s === 200 || s === 409)).toBe(true);
      expect(await counts()).toMatchObject({ meetings: 1, participants: 1, events: 1, requests: 1, reminders: 2, notices: 1 });
      expect(live()).toHaveLength(1);
      expect(kit.google.callsOf("insertEvent")).toHaveLength(1);
    }
  });

  it("two requests for one draft with DIFFERENT keys: one wins, the other's event is taken back (sendUpdates=all), exactly one event stays", async () => {
    const draft = await kit.seedDraft();
    const entered = deferred();
    const release = deferred();
    withInsertHook(async () => {
      entered.resolve();
      await release.promise;
    });
    const slow = send(draft.id, form({ title: "Slow form" }), KEY);
    await entered.promise;
    const fast = await send(draft.id, form({ title: "Fast form" }), "0b6f4a1e-6a3c-4c2e-8b5a-1d7d9c0e2f33");
    expect(fast.status).toBe(201);

    release.resolve();
    const lost = await slow;
    expect(lost.status).toBe(409);
    expect((await json(lost))["code"]).toBe("already_scheduled");

    expect(kit.google.callsOf("insertEvent")).toHaveLength(2);
    const deletes = kit.google.callsOf("deleteEvent");
    expect(deletes).toHaveLength(1);
    expect(deletes[0]).toMatchObject({ subject: "ann@x.test", sendUpdates: "all", eventId: googleEventIdFor("ann", KEY) });
    expect(live()).toHaveLength(1);
    const stored = await kit.db.calendarEvent.findUniqueOrThrow({ where: { meetingId: draft.id } });
    expect(stored.googleEventId).toBe(live()[0]!.id);
    expect((await row(draft.id)).title).toBe("Fast form");
    expect(await counts()).toMatchObject({ events: 1, reminders: 2, notices: 1, hostNotices: 0 });
    // The loser's request is gone (nothing is left for the recovery job), the winner's is done.
    expect((await kit.db.scheduleRequest.findMany()).map((r) => r.state)).toEqual(["done"]);
    expect(await kit.db.meetingJob.count({ where: { kind: "schedule_recovery" } })).toBe(0);
  });
});

describe("a retry after a failure makes one event for the draft (AC-1.5, AC-1.6)", () => {
  const send = (id: string, body: unknown = BASE) => kit.addToCalendar("ann", id, body, { key: KEY });

  /** Nothing of the scheduling exists: the draft is as it was, and no Google event is live. */
  async function nothingMade(draft: Awaited<ReturnType<typeof kit.seedDraft>>) {
    expect(await row(draft.id)).toEqual(draft);
    expect(await kit.db.calendarEvent.count()).toBe(0);
    expect(await kit.db.meetingJob.count({ where: { kind: { in: ["meeting_reminder", "calendar_channels", "deliver_task_notice"] } } })).toBe(0);
    expect(await kit.db.hostNotice.count()).toBe(0);
    expect(kit.fake.notices).toHaveLength(0);
  }

  it("Google refuses the event: 502 calendar_refused, the draft untouched, the claim removed, and the same key may be tried again", async () => {
    const draft = await kit.seedDraft({}, [{ userId: "bob" }]);
    const participants = await participantsOf(draft.id);
    kit.google.inject("insertEvent", "refused");
    const res = await send(draft.id);
    expect(res.status).toBe(502);
    expect((await json(res))["code"]).toBe("calendar_refused");
    await nothingMade(draft);
    expect(eventsOf()).toHaveLength(0);
    expect(await participantsOf(draft.id)).toEqual(participants);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
    expect(await kit.db.meetingJob.count({ where: { kind: "schedule_recovery" } })).toBe(0);
    expect((await send(draft.id)).status).toBe(201);
  });

  it("Google refuses the account: 422 calendar_not_available, the draft untouched", async () => {
    const draft = await kit.seedDraft();
    kit.google.inject("insertEvent", "not_available");
    const res = await send(draft.id);
    expect(res.status).toBe(422);
    expect((await json(res))["code"]).toBe("calendar_not_available");
    await nothingMade(draft);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
  });

  it("Google is unavailable and the event is not there: 503 calendar_unavailable, the draft untouched, the request kept pending with ONE recovery job", async () => {
    const draft = await kit.seedDraft();
    kit.google.inject("insertEvent", "unavailable");
    const res = await send(draft.id);
    expect(res.status).toBe(503);
    expect((await json(res))["code"]).toBe("calendar_unavailable");
    await nothingMade(draft);
    const rows = await kit.db.scheduleRequest.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: "pending", leaseUntil: null });
    // The request stores the REAL meeting id; the recovery job decides on the request's id and the `calendar_event` row, not on it.
    expect(rows[0]!.meetingId).toBe(draft.id);
    expect(await kit.db.meetingJob.count({ where: { kind: "schedule_recovery", state: "queued", attemptId: rows[0]!.id } })).toBe(1);
    expect(kit.google.calls.map((c) => c.method)).toEqual(["insertEvent", "getEvent"]);

    const retry = await send(draft.id);
    expect(retry.status).toBe(201);
    expect(await counts()).toMatchObject({ meetings: 1, events: 1, requests: 1, recovery: 0, reminders: 2, notices: 1 });
    expect(live()).toHaveLength(1);
  });

  it("the insert timed out after landing and `events.get` finds it: that IS the success, the event is the meeting's", async () => {
    const draft = await kit.seedDraft();
    kit.google.inject("insertEvent", "committed-then-timeout");
    const res = await send(draft.id);
    expect(res.status).toBe(201);
    expect(live()).toHaveLength(1);
    expect(live()[0]!.extendedProperties?.private?.["operaiMeetingId"]).toBe(draft.id);
    expect(kit.google.calls.map((c) => c.method)).toEqual(["insertEvent", "getEvent"]);
    expect((await send(draft.id)).status).toBe(200);
    expect(live()).toHaveLength(1);
  });

  it("after a timeout that landed the event and a get that failed too: the retry meets the 409, finds the event ours and adopts it", async () => {
    const draft = await kit.seedDraft();
    kit.google.inject("insertEvent", "committed-then-timeout");
    kit.google.inject("getEvent", "unavailable");
    const first = await send(draft.id);
    expect(first.status).toBe(503);
    await nothingMade(draft);
    expect(live()).toHaveLength(1);

    const retry = await send(draft.id);
    expect(retry.status).toBe(201);
    expect((await json(retry))["id"]).toBe(draft.id);
    expect(await counts()).toMatchObject({ meetings: 1, events: 1, requests: 1, recovery: 0, reminders: 2, notices: 1 });
    expect(live()).toHaveLength(1);
    const inserts = kit.google.callsOf("insertEvent");
    expect(inserts).toHaveLength(2);
    expect(inserts[1]!.eventId).toBe(inserts[0]!.eventId);
  });

  it("an event whose id was used by something else is not adopted: 422 idempotency_key_reused, the draft untouched", async () => {
    const draft = await kit.seedDraft();
    const foreign = kit.google.seedEvent("ann@x.test", {
      id: googleEventIdFor("ann", KEY),
      summary: "Someone else's",
      start: { dateTime: new Date(Date.now() + 3_600_000).toISOString() },
      end: { dateTime: new Date(Date.now() + 7_200_000).toISOString() },
    });
    expect(foreign).toBeDefined();
    const res = await send(draft.id);
    expect(res.status).toBe(422);
    expect((await json(res))["code"]).toBe("idempotency_key_reused");
    await nothingMade(draft);
    expect(kit.google.callsOf("deleteEvent")).toHaveLength(0);
  });
});

describe("an event is the request's own only by operaiRequestId (plan amendment 5)", () => {
  const send = (id: string) => kit.addToCalendar("ann", id, BASE, { key: KEY });

  it("an event at that id that names THIS meeting but carries no request id (or another's) is not adopted: 422 idempotency_key_reused, nothing deleted", async () => {
    for (const other of [undefined, crypto.randomUUID()]) {
      await kit.reset();
      const draft = await kit.seedDraft();
      await kit.google.insertEvent("ann@x.test", {
        id: googleEventIdFor("ann", KEY),
        summary: "somebody's own",
        description: "",
        start: { dateTime: new Date(Date.now() + 3_600_000).toISOString() },
        end: { dateTime: new Date(Date.now() + 7_200_000).toISOString() },
        attendees: [{ email: "ann@x.test", responseStatus: "accepted" }],
        guestsCanInviteOthers: false,
        guestsCanModify: false,
        extendedProperties: { private: { operaiMeetingId: draft.id, ...(other ? { operaiRequestId: other } : {}) } },
        sendUpdates: "none",
      });
      const res = await send(draft.id);
      expect(res.status).toBe(422);
      expect((await json(res))["code"]).toBe("idempotency_key_reused");
      expect(await kit.db.calendarEvent.count()).toBe(0);
      expect(await kit.db.scheduleRequest.count()).toBe(0);
      expect(kit.google.callsOf("deleteEvent")).toHaveLength(0);
      expect(live()).toHaveLength(1);
    }
  });

  it("the request's own event, found by the 409 after a lost answer, is adopted and carries the request id and the real meeting id", async () => {
    const draft = await kit.seedDraft();
    kit.google.inject("insertEvent", "committed-then-timeout");
    kit.google.inject("getEvent", "unavailable");
    expect((await send(draft.id)).status).toBe(503);
    const request = await kit.db.scheduleRequest.findFirstOrThrow();
    expect(live()[0]!.extendedProperties?.private).toEqual({ operaiMeetingId: draft.id, operaiRequestId: request.id });
    expect((await send(draft.id)).status).toBe(201);
    expect(live()).toHaveLength(1);
    expect(await kit.db.calendarEvent.findUniqueOrThrow({ where: { meetingId: draft.id } })).toMatchObject({ googleEventId: request.googleEventId });
  });
});

describe("a failed transaction takes the event back (AC-1.5)", () => {
  /** A real database fault inside the transaction: the calendar_event insert raises. */
  async function breakCalendarEvent() {
    await kit.db.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION t18_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected for T18'; END $$`);
    await kit.db.$executeRawUnsafe('CREATE TRIGGER t18_fail_trg BEFORE INSERT ON "calendar_event" FOR EACH ROW EXECUTE FUNCTION t18_fail()');
  }
  const repair = async () => {
    await kit.db.$executeRawUnsafe('DROP TRIGGER IF EXISTS t18_fail_trg ON "calendar_event"');
    await kit.db.$executeRawUnsafe("DROP FUNCTION IF EXISTS t18_fail()");
  };
  afterEach(repair);

  it("a database fault after the insert: events.delete(sendUpdates=all), 503; the draft, its participants and its title are exactly as they were", async () => {
    await breakCalendarEvent();
    const draft = await kit.seedDraft({}, [{ userId: "carl" }, { name: "Old Guest" }]);
    const participants = await participantsOf(draft.id);
    const res = await kit.addToCalendar("ann", draft.id, kit.formBody({ participants: [{ kind: "user", userId: "bob" }, { kind: "external", name: "Cora", email: "cora@client.example" }] }), { key: KEY });
    expect(res.status).toBe(503);
    expect((await json(res))["code"]).toBe("calendar_unavailable");

    const deletes = kit.google.callsOf("deleteEvent");
    expect(deletes).toHaveLength(1);
    expect(deletes[0]).toMatchObject({ subject: "ann@x.test", sendUpdates: "all", eventId: googleEventIdFor("ann", KEY) });
    expect(live()).toHaveLength(0);
    expect(eventsOf()[0]!.status).toBe("cancelled");

    // The whole transaction rolled back: the meeting row and the list it had, no notice, no reminder, no request, no recovery job.
    expect(await row(draft.id)).toEqual(draft);
    expect(await participantsOf(draft.id)).toEqual(participants);
    expect(await counts()).toMatchObject({ meetings: 1, participants: 2, events: 0, requests: 0, reminders: 0, recovery: 0, hostNotices: 0, notices: 0 });
    expect(await kit.db.meetingJob.count({ where: { kind: { in: ["calendar_channels", "deliver_task_notice"] } } })).toBe(0);
    expect(kit.notified).toHaveLength(0);
  });

  it("Google refuses ids twice, so the key that failed this way is used up (422 idempotency_key_reused); a new key works", async () => {
    await breakCalendarEvent();
    const draft = await kit.seedDraft();
    expect((await kit.addToCalendar("ann", draft.id, BASE, { key: KEY })).status).toBe(503);
    await repair();
    const again = await kit.addToCalendar("ann", draft.id, BASE, { key: KEY });
    expect(again.status).toBe(422);
    expect((await json(again))["code"]).toBe("idempotency_key_reused");
    expect(await kit.db.scheduleRequest.count()).toBe(0);
    expect(live()).toHaveLength(0);

    const fresh = await kit.addToCalendar("ann", draft.id, BASE, { key: crypto.randomUUID() });
    expect(fresh.status).toBe(201);
    expect(live()).toHaveLength(1);
  });

  it("when taking the event back fails too, the request stays pending with its recovery job, and the event is the job's to remove", async () => {
    await breakCalendarEvent();
    kit.google.inject("deleteEvent", "unavailable");
    const draft = await kit.seedDraft();
    const res = await kit.addToCalendar("ann", draft.id, BASE, { key: KEY });
    expect(res.status).toBe(503);
    expect(live()).toHaveLength(1);
    expect(await kit.db.calendarEvent.count()).toBe(0);
    const request = await kit.db.scheduleRequest.findFirstOrThrow();
    expect(request).toMatchObject({ state: "pending", leaseUntil: null });
    expect(await kit.db.meetingJob.count({ where: { kind: "schedule_recovery", state: "queued", attemptId: request.id } })).toBe(1);
    expect(await row(draft.id)).toEqual(draft);
  });
});

describe("what the meeting is, checked again under its lock (AC-7.2)", () => {
  const send = (id: string) => kit.addToCalendar("ann", id, BASE, { key: KEY });

  /** After the real insert, `action` runs (the meeting changes while Google was being asked). */
  function afterInsert(action: () => Promise<unknown>) {
    const wrapped = {
      ...kit.google,
      insertEvent: async (subject: string, input: Parameters<typeof kit.google.insertEvent>[1]) => {
        const written = await kit.google.insertEvent(subject, input);
        await action();
        return written;
      },
    };
    setCalendarAccessForTests(createCalendarAccess({ client: wrapped, domains: ["x.test"] }));
  }

  /** The event is taken back, the request removed, and nothing of the scheduling is written. */
  async function takenBack(draftId: string) {
    const deletes = kit.google.callsOf("deleteEvent");
    expect(deletes).toHaveLength(1);
    expect(deletes[0]).toMatchObject({ subject: "ann@x.test", sendUpdates: "all", eventId: googleEventIdFor("ann", KEY) });
    expect(live()).toHaveLength(0);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
    expect(await kit.db.calendarEvent.count()).toBe(0);
    expect(await kit.db.meetingJob.count({ where: { kind: { in: ["meeting_reminder", "calendar_channels", "schedule_recovery"] } } })).toBe(0);
    expect(await kit.db.hostNotice.count({ where: { meetingId: draftId } })).toBe(0);
    expect(kit.fake.notices).toHaveLength(0);
  }

  it("it stopped being a draft while Google was asked: 409 not_draft, the event taken back, the meeting as the other change left it", async () => {
    const draft = await kit.seedDraft();
    afterInsert(() => kit.db.meeting.update({ where: { id: draft.id }, data: { status: "processing", processingStartedAt: new Date() } }));
    const res = await send(draft.id);
    expect(res.status).toBe(409);
    expect((await json(res))["code"]).toBe("not_draft");
    await takenBack(draft.id);
    expect(await row(draft.id)).toMatchObject({ status: "processing", title: "Prep notes" });
  });

  it("it lost its host while Google was asked: 409 no_host, the event taken back", async () => {
    const draft = await kit.seedDraft();
    afterInsert(() => kit.db.meeting.update({ where: { id: draft.id }, data: { hostApp: null, hostEntityType: null, hostEntityId: null } }));
    const res = await send(draft.id);
    expect(res.status).toBe(409);
    expect((await json(res))["code"]).toBe("no_host");
    await takenBack(draft.id);
  });

  it("it moved to another host (which was not the one verified): 409 meeting_changed, the event taken back, nothing told to either host", async () => {
    const draft = await kit.seedDraft();
    kit.fake.setEntity("deal", "d2", { title: "Other deal", href: "/crm/deals/d2" });
    afterInsert(() => kit.db.meeting.update({ where: { id: draft.id }, data: { hostEntityId: "d2" } }));
    const res = await send(draft.id);
    expect(res.status).toBe(409);
    expect((await json(res))["code"]).toBe("meeting_changed");
    await takenBack(draft.id);
    expect(await row(draft.id)).toMatchObject({ hostEntityId: "d2", title: "Prep notes" });
  });

  it("it was deleted while Google was asked: the identical 404, the event taken back", async () => {
    const draft = await kit.seedDraft();
    afterInsert(() => kit.db.meeting.delete({ where: { id: draft.id } }));
    const res = await send(draft.id);
    expect(res.status).toBe(404);
    await takenBack(draft.id);
  });

  it("it was given an event by another request while Google was asked: 409 already_scheduled, THIS event taken back, the other's kept", async () => {
    const draft = await kit.seedDraft();
    let otherEvent = "";
    afterInsert(async () => {
      otherEvent = "eventofanotherrequest0000000000000000000000";
      await kit.db.calendarEvent.create({
        data: { meetingId: draft.id, googleEventId: otherEvent, organiserUserId: "ann", organiserEmail: "ann@x.test", timeZone: "Europe/Rome", conference: false, etag: '"e"', googleUpdatedAt: new Date() },
      });
    });
    const res = await send(draft.id);
    expect(res.status).toBe(409);
    expect((await json(res))["code"]).toBe("already_scheduled");
    expect(kit.google.callsOf("deleteEvent")).toHaveLength(1);
    expect(live()).toHaveLength(0);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
    expect((await kit.db.calendarEvent.findUniqueOrThrow({ where: { meetingId: draft.id } })).googleEventId).toBe(otherEvent);
  });

  it("the meeting is locked BEFORE the event row is written: a change holding the lock decides the add, which reads the meeting after it", async () => {
    const draft = await kit.seedDraft();
    const holding = deferred();
    const release = deferred();
    // Another request locks the meeting and keeps it while the add (whose Google call is quick) arrives at its transaction.
    const holder = kit.db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "meeting" WHERE "id" = ${draft.id} FOR UPDATE`;
        holding.resolve();
        await release.promise;
        await tx.meeting.update({ where: { id: draft.id }, data: { status: "processing", processingStartedAt: new Date() } });
      },
      { timeout: 20_000 },
    );
    await holding.promise;

    const pending = send(draft.id);
    await insertsSeen(1);
    await Bun.sleep(150);
    // The add is waiting at the lock: it has written nothing yet, and has not answered.
    expect(await kit.db.calendarEvent.count()).toBe(0);
    expect(await kit.db.scheduleRequest.count({ where: { state: "pending" } })).toBe(1);

    release.resolve();
    await holder;
    const res = await pending;
    expect(res.status).toBe(409);
    expect((await json(res))["code"]).toBe("not_draft");
    await takenBack(draft.id);
    expect(await row(draft.id)).toMatchObject({ status: "processing", title: "Prep notes" });
  });

  it("a claim taken over while this request was working: it makes nothing and does NOT delete the event the new owner is about to adopt", async () => {
    const draft = await kit.seedDraft();
    afterInsert(() => kit.db.scheduleRequest.updateMany({ data: { leaseUntil: new Date(Date.now() + 3_600_000) } }));
    const res = await send(draft.id);
    expect(res.status).toBe(409);
    expect((await json(res))["code"]).toBe("schedule_in_progress");
    expect(kit.google.callsOf("deleteEvent")).toHaveLength(0);
    expect(live()).toHaveLength(1);
    expect(await kit.db.calendarEvent.count()).toBe(0);
    expect(await row(draft.id)).toEqual(draft);
  });
});

describe("what is logged and answered (AC-8.4)", () => {
  it("neither an answer nor any log line carries an address, a title or Google's text", async () => {
    kit.roster.set("bob", "bob@x.test");
    const draft = await kit.seedDraft({}, [{ userId: "bob" }]);
    const body = kit.formBody({ title: "Secret merger talks", participants: [{ kind: "user", userId: "bob" }, { kind: "external", name: "Cora", email: "cora@client.example" }] });
    const answers: string[] = [];
    const fail = async () => {
      const res = await kit.addToCalendar("ann", draft.id, body);
      if (res.status !== 201) answers.push(await res.text());
    };
    for (const failure of ["refused", "not_available", "unavailable"] as const) {
      kit.google.inject("insertEvent", failure);
      await fail();
    }
    kit.google.inject("insertEvent", "unavailable");
    kit.google.inject("getEvent", "unavailable");
    await fail();
    kit.directory.mode = "down";
    await fail();
    kit.directory.mode = "ok";
    // A refusal of the meeting's state names no one either.
    await kit.db.meeting.update({ where: { id: draft.id }, data: { status: "processing", processingStartedAt: new Date() } });
    await fail();
    expect(answers).toHaveLength(6);

    const text = [...logged, ...answers].join("\n");
    for (const secret of ["ann@x.test", "bob@x.test", "cora@client.example", "Secret merger talks", "Prep notes", "Bearer "]) expect(text).not.toContain(secret);
  });
});
