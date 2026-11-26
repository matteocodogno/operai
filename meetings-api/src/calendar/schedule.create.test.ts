import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { env } from "../lib/env";
import { createCalendarKit } from "../test-support/calendarKit";
import { describe as describeEvent, recordingNotice } from "./recordingNotice";

// AC-1.2 to AC-1.9, AC-2.1, AC-2.2, AC-2.4 to AC-2.6, AC-3.1, AC-3.3, AC-3.4, AC-6.4, AC-6.8, AC-9.5 (specs/20261126-meeting-scheduling
// T16): `POST /meetings/schedule` through the real app over the real Postgres, with the fake Google behind the real CalendarAccess, the
// fake crm host, the fake activities-api and the fake auth directory. Nothing here reaches Google or any network but 127.0.0.1.
// The idempotency and atomicity rules are proved in schedule.idempotency.test.ts.

const kit = await createCalendarKit();
// The registry and the route modules load after the kit installed the auth mocks.
const { buildRegistry, setRegistryForTests } = await import("../hosts/registry");
const { setCalendarSwitchForTests } = await import("./featureSwitch");
const { CalendarError } = await import("./calendarClient");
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

const meetings = () => kit.db.meeting.findMany();
const eventsOf = (user = "ann") => kit.google.eventsOf(`${user}@x.test`);
const created = async (over: Record<string, unknown> = {}, sub = "ann") => {
  const res = await kit.schedule(sub, kit.validBody(over));
  expect(res.status).toBe(201);
  return json(res);
};

describe("a valid form makes one meeting and one event (AC-1.4, AC-1.7, AC-3.1, AC-3.3)", () => {
  it("one `draft` meeting, recorded, with the host, title, planned time and a `s0` ETag", async () => {
    const body = kit.validBody();
    const res = await kit.schedule("ann", body);
    expect(res.status).toBe(201);
    expect(res.headers.get("ETag")).toBe('"s0"');
    const view = await json(res);

    expect(view).toMatchObject({
      status: "draft",
      title: "Quarterly review",
      format: "online",
      language: "en",
      source: "recorded",
      scheduled: true,
      durationMs: null,
      host: { app: "crm", entityType: "deal", entityId: "d1", state: "open" },
      schedule: { version: 0, timeZone: "Europe/Rome", plannedStart: body.plannedStart, plannedEnd: body.plannedEnd },
      can: { editSchedule: true, cancel: true },
    });

    const rows = await meetings();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: view.id,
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
    expect(rows[0]!.startsAt.toISOString()).toBe(body.plannedStart as string);
    expect(rows[0]!.plannedEndsAt!.toISOString()).toBe(body.plannedEnd as string);

    const event = await kit.db.calendarEvent.findUniqueOrThrow({ where: { meetingId: view.id } });
    expect(event).toMatchObject({ organiserUserId: "ann", organiserEmail: "ann@x.test", timeZone: "Europe/Rome", conference: true });
    expect(event.etag).not.toBe("");
  });

  it("the event: organiser = the caller's email, the planned time, the title, the attendees, the description, the meeting id", async () => {
    kit.roster.set("bob", "Bob@X.test");
    const body = kit.validBody({
      participants: [
        { kind: "user", userId: "bob" },
        { kind: "external", name: "Cora Client", organisation: "Acme", email: "Cora@Client.EXAMPLE" },
      ],
    });
    const view = await json(await kit.schedule("ann", body));

    expect(kit.google.callsOf("insertEvent")).toHaveLength(1);
    expect(kit.google.calls.filter((c) => c.method !== "insertEvent")).toHaveLength(0);
    const call = kit.google.callsOf("insertEvent")[0]!;
    expect(call).toMatchObject({ subject: "ann@x.test", calendarId: "primary", sendUpdates: "all" });

    const events = eventsOf();
    expect(events).toHaveLength(1);
    const event = events[0]!;
    expect(event.id).toBe(call.eventId as string);
    expect(event.summary).toBe("Quarterly review");
    expect(event.start).toEqual({ dateTime: body.plannedStart as string, timeZone: "Europe/Rome" });
    expect(event.end).toEqual({ dateTime: body.plannedEnd as string, timeZone: "Europe/Rome" });
    expect(event.attendees?.map((a) => a.email)).toEqual(["ann@x.test", "bob@x.test", "cora@client.example"]);
    expect(event.attendees?.find((a) => a.email === "cora@client.example")?.displayName).toBe("Cora Client");
    expect(event.attendees?.find((a) => a.email === "bob@x.test")?.displayName).toBeUndefined();
    // Ownership (plan amendment 5): the request's own id next to the meeting's.
    const request = await kit.db.scheduleRequest.findFirstOrThrow();
    expect(event.extendedProperties?.private).toEqual({ operaiMeetingId: view.id, operaiRequestId: request.id });
    expect(request.meetingId).toBe(view.id);
    // AC-3.1, AC-3.3: the notice in the meeting's language, a blank line, the link; nothing else.
    expect(event.description).toBe(describeEvent({ language: "en", meetingId: view.id, suitePublicUrl: env.SUITE_PUBLIC_URL as string }));
    expect(event.description).toBe(`${recordingNotice.en}\n\n${env.SUITE_PUBLIC_URL}/my-meetings/m/${view.id}`);
    expect(event.description).not.toContain("Big deal");
    expect(event.description).not.toContain("Quarterly review");
    expect(event.description).not.toContain("Acme");
  });

  it("an Italian meeting's description is the Italian notice", async () => {
    const view = await created({ language: "it" });
    expect(eventsOf()[0]!.description).toBe(`${recordingNotice.it}\n\n${env.SUITE_PUBLIC_URL}/my-meetings/m/${view.id}`);
  });


  it("`online` asks for a Meet with the meeting id in its request id; `in_person` carries none (AC-1.7)", async () => {
    const online = await created({ format: "online" });
    expect(eventsOf()[0]!.conferenceData?.createRequest?.requestId).toBe(`${online.id}-0`);
    expect((await kit.db.calendarEvent.findUniqueOrThrow({ where: { meetingId: online.id } })).conference).toBe(true);

    await kit.reset();
    const inPerson = await created({ format: "in_person" });
    expect(eventsOf()[0]!.conferenceData).toBeUndefined();
    expect((await kit.db.calendarEvent.findUniqueOrThrow({ where: { meetingId: inPerson.id } })).conference).toBe(false);
  });

  it("recording cannot start on the new draft without the consent attestation, as for any meeting (AC-3.4)", async () => {
    const view = await created();
    const res = await kit.call("ann", "POST", `/meetings/${view.id}/recording/start`);
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe("consent_required");
    expect(await kit.db.recordingSession.count()).toBe(0);
  });

  it("the meeting is a draft with no duration: the planned time is nobody's recording (AC-9.5)", async () => {
    const view = await created();
    expect(view.durationMs).toBeNull();
    const row = await kit.db.meeting.findUniqueOrThrow({ where: { id: view.id } });
    expect(row.durationMs).toBeNull();
    expect(row.status).toBe("draft");
  });
});

describe("what the same transaction writes (AC-1.4, AC-6.4, AC-6.8, AC-9.5)", () => {
  it("the crm host is told `linked` with `scheduled: true` and the planned start; the notice is delivered and its row gone", async () => {
    const body = kit.validBody();
    const res = await kit.schedule("ann", body);
    const view = await json(res);
    expect(kit.fake.notices).toHaveLength(1);
    const notice = kit.fake.notices[0]!;
    expect(notice.applied).toBe(true);
    expect(notice.body).toMatchObject({
      event: "linked",
      meeting: { id: view.id, title: "Quarterly review", startsAt: body.plannedStart, creatorId: "ann", scheduled: true },
      entity: { type: "deal", id: "d1" },
    });
    expect(await kit.db.hostNotice.count()).toBe(0);
  });

  it("a company host gets the same notice with `entity.type: company`", async () => {
    await created({ host: { app: "crm", entityType: "company", entityId: "c1" } });
    expect(kit.fake.notices).toHaveLength(1);
    expect(kit.fake.notices[0]!.body).toMatchObject({ event: "linked", meeting: { scheduled: true }, entity: { type: "company", id: "c1" } });
  });

  it("a project host is told nothing and asked only to resolve (AC-6.8)", async () => {
    setRegistryForTests(buildRegistry({ production: false, crmApiUrl: `${kit.fake.url}/testhost`, projectsApiUrl: `${kit.fake.url}/projects`, testHosts: kit.fake.definitions }));
    try {
      kit.fake.setEntity("project", "p1", { title: "Plant", href: "/projects/p1" });
      const view = await created({ host: { app: "projects", entityType: "project", entityId: "p1" } });
      expect(view.host).toMatchObject({ app: "projects", entityType: "project", entityId: "p1", state: "open" });
      expect(kit.fake.notices).toHaveLength(0);
      const projectCalls = kit.fake.requests.filter((r) => r.includes("/projects/"));
      expect(projectCalls.length).toBeGreaterThan(0);
      expect(projectCalls.every((r) => r === "POST /projects/meeting-host/v1/resolve")).toBe(true);
      expect(await kit.db.hostNotice.count()).toBe(0);
    } finally {
      setRegistryForTests(buildRegistry({ production: false, crmApiUrl: `${kit.fake.url}/testhost`, testHosts: kit.fake.definitions }));
    }
  });

  it("a host that cannot take the notice does not undo the meeting: it is kept for the creator's `Try again`", async () => {
    kit.fake.mode.notices = { status: 500 };
    const view = await created();
    expect(view.hostNotice).toEqual({ state: "failed", event: "linked" });
    expect(await kit.db.meeting.count()).toBe(1);
    expect(eventsOf()).toHaveLength(1);
  });

  it("the two reminders are queued at the planned start and at the planned end + 15 minutes", async () => {
    const body = kit.validBody();
    const view = await json(await kit.schedule("ann", body));
    const jobs = await kit.db.meetingJob.findMany({ where: { kind: "meeting_reminder", meetingId: view.id }, orderBy: { runAfter: "asc" } });
    expect(jobs.map((j) => j.runAfter.toISOString())).toEqual([
      body.plannedStart as string,
      new Date(Date.parse(body.plannedEnd as string) + 15 * 60_000).toISOString(),
    ]);
  });

  it("the organiser's watch channel is woken: one `calendar_channels` job, due now", async () => {
    await created();
    const jobs = await kit.db.meetingJob.findMany({ where: { kind: "calendar_channels" } });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.state).toBe("queued");
    expect(jobs[0]!.runAfter.getTime()).toBeLessThanOrEqual(Date.now() + 1_000);
  });

  it("the request is `done` with its payload nulled and no recovery job left waiting", async () => {
    const view = await created();
    const rows = await kit.db.scheduleRequest.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: "done", meetingId: view.id, creatorUserId: "ann", organiserEmail: "ann@x.test", leaseUntil: null, payload: null });
    expect(await kit.db.meetingJob.count({ where: { kind: "schedule_recovery" } })).toBe(0);
  });

  it("a meeting without an origin task writes no task notice", async () => {
    await created();
    expect(await kit.db.taskMeetingNotice.count()).toBe(0);
    expect(await kit.db.meetingJob.count({ where: { kind: "deliver_task_notice" } })).toBe(0);
  });
});

describe("the participants (AC-2.1, AC-2.2, AC-2.4, AC-2.5, AC-2.6)", () => {
  it("colleagues are invited at the directory's address, asked as the caller; externals at their own, lower-cased, all stored", async () => {
    kit.roster.set("bob", "Bob@X.test");
    const view = await created({
      participants: [
        { kind: "external", name: "Cora Client", organisation: "Acme", email: "Cora@Client.EXAMPLE" },
        { kind: "user", userId: "bob" },
        { kind: "user", userId: "carl" },
      ],
    });
    expect(kit.directory.calls).toHaveLength(1);
    expect(kit.directory.calls[0]!.authorization).toBe(`Bearer ${await kit.tokenFor("ann")}`);

    const rows = await kit.db.meetingParticipant.findMany({ where: { meetingId: view.id }, orderBy: { createdAt: "asc" } });
    expect(rows.map((r) => [r.userId, r.externalName, r.externalOrganisation, r.email, r.answer, r.addedBy])).toEqual([
      ["bob", null, null, "bob@x.test", "no_answer", "ann"],
      ["carl", null, null, "carl@x.test", "no_answer", "ann"],
      [null, "Cora Client", "Acme", "cora@client.example", "no_answer", "ann"],
    ]);
    // An external's address is shown, a colleague's never is (T10).
    const text = JSON.stringify(view);
    expect(text).toContain("cora@client.example");
    expect(text).not.toContain("bob@x.test");
    expect(text).not.toContain("carl@x.test");
    expect(view.participants.map((p: Json) => p.answer)).toEqual(["noAnswer", "noAnswer", "noAnswer"]);
  });

  it("30 participants are accepted, the creator not counted and always an attendee; 31 are refused (AC-2.1)", async () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ kind: "external", name: `Guest ${i}`, email: `guest${i}@client.example` }));
    const ok = await kit.schedule("ann", kit.validBody({ participants: many(30) }));
    expect(ok.status).toBe(201);
    expect(eventsOf()[0]!.attendees).toHaveLength(31);
    expect(eventsOf()[0]!.attendees?.[0]?.email).toBe("ann@x.test");

    const calls = kit.google.calls.length;
    const refused = await kit.schedule("ann", kit.validBody({ participants: many(31) }));
    expect(refused.status).toBe(422);
    expect((await json(refused)).errors).toEqual([{ field: "participants", code: "too_many" }]);
    expect(kit.google.calls).toHaveLength(calls);
  });

  it("the creator listed among the participants is refused", async () => {
    const res = await kit.schedule("ann", kit.validBody({ participants: [{ kind: "user", userId: "ann" }] }));
    expect(res.status).toBe(422);
    expect((await json(res)).errors).toEqual([{ field: "participants[0].userId", code: "is_creator" }]);
    expect(kit.google.calls).toHaveLength(0);
  });

  it.each([
    ["after the colleague", [{ kind: "user", userId: "bob" }, { kind: "external", name: "Bob again", email: "BOB@x.test" }], "participants[1].email"],
    ["before the colleague", [{ kind: "external", name: "Bob again", email: "bob@x.test" }, { kind: "user", userId: "bob" }], "participants[0].email"],
  ])("an external whose address is an invited colleague's directory address is a duplicate on the external (%s)", async (_, participants, field) => {
    const res = await kit.schedule("ann", kit.validBody({ participants }));
    expect(res.status).toBe(422);
    const body = await json(res);
    expect(body.code).toBe("validation");
    expect(body.errors).toEqual([{ field, code: "duplicate" }]);
    expect(kit.google.calls).toHaveLength(0);
    expect(await kit.db.meeting.count()).toBe(0);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
  });

  it("an external with the organiser's own address, and two colleagues sharing one address, are refused too", async () => {
    const own = await kit.schedule("ann", kit.validBody({ participants: [{ kind: "external", name: "Me", email: "ANN@x.test" }] }));
    expect(own.status).toBe(422);
    expect((await json(own)).errors).toEqual([{ field: "participants[0].email", code: "is_creator" }]);

    kit.roster.set("carl", "bob@x.test");
    const twins = await kit.schedule("ann", kit.validBody({ participants: [{ kind: "user", userId: "bob" }, { kind: "user", userId: "carl" }] }));
    expect(twins.status).toBe(422);
    expect((await json(twins)).errors).toEqual([{ field: "participants[1].userId", code: "duplicate" }]);
    expect(kit.google.calls).toHaveLength(0);
  });

  it("an id outside the active roster is 422 on its position, nothing created", async () => {
    const res = await kit.schedule("ann", kit.validBody({ participants: [{ kind: "user", userId: "bob" }, { kind: "user", userId: "zed" }] }));
    expect(res.status).toBe(422);
    expect((await json(res)).errors).toEqual([{ field: "participants[1].userId", code: "not_active" }]);
    expect(kit.google.calls).toHaveLength(0);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
  });

  it.each(["down", "malformed"] as const)("the directory %s: 503 identity_unavailable, fail closed, nothing created", async (mode) => {
    kit.directory.mode = mode;
    const res = await kit.schedule("ann", kit.validBody({ participants: [{ kind: "user", userId: "bob" }] }));
    expect(res.status).toBe(503);
    expect((await json(res)).code).toBe("identity_unavailable");
    expect(kit.google.calls).toHaveLength(0);
    expect(await kit.db.meeting.count()).toBe(0);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
  });

  it("a meeting with no colleague asks the directory nothing", async () => {
    await created();
    expect(kit.directory.calls).toHaveLength(0);
  });

  it("the added colleagues are told once; an external is never notified (AC-2.5)", async () => {
    await created({ participants: [{ kind: "user", userId: "bob" }, { kind: "external", name: "Cora", email: "cora@client.example" }] });
    await Bun.sleep(30);
    expect(kit.notified).toHaveLength(1);
    expect(kit.notified[0]).toMatchObject({ kind: "participant_added", recipientIds: ["bob"], actorId: "ann" });
  });

  it("a picked CRM contact is stored as an external with name, organisation and email, no contact id, and never follows the contact (AC-2.2, AC-2.6)", async () => {
    kit.fake.setEntity("deal", "d1", {
      title: "Big deal",
      href: "/crm/deals/d1",
      invitees: { state: "ok", organisation: "Acme", contacts: [{ id: "k1", name: "Cora Client", email: "cora@acme.example" }, { id: "k2", name: "No Mail", email: null }] },
    });
    const offered = await json(await kit.call("ann", "GET", "/hosts/crm/deal/d1/invitee-candidates"));
    expect(offered).toMatchObject({ state: "ok", organisation: "Acme" });
    expect(offered.contacts).toHaveLength(1);
    const pick = offered.contacts[0] as { key: string; name: string; email: string };

    const view = await created({ participants: [{ kind: "external", name: pick.name, organisation: offered.organisation, email: pick.email }] });

    // The contact is renamed and re-addressed in the CRM, and later erased: the participant is as it was.
    kit.fake.setEntity("deal", "d1", {
      title: "Big deal",
      href: "/crm/deals/d1",
      invitees: { state: "ok", organisation: "Acme Renamed", contacts: [{ id: "k1", name: "Cora Renamed", email: "new@acme.example" }] },
    });
    kit.fake.setEntity("deal", "d1", { title: "Big deal", href: "/crm/deals/d1", invitees: { state: "none" } });
    const row = await kit.db.meetingParticipant.findFirstOrThrow({ where: { meetingId: view.id } });
    expect([row.userId, row.externalName, row.externalOrganisation, row.email]).toEqual([null, "Cora Client", "Acme", "cora@acme.example"]);
    expect(JSON.stringify(row)).not.toContain("k1");

    // No column of the meeting side can hold a contact reference.
    const columns = await kit.db.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns WHERE table_name IN ('meeting_participant', 'meeting', 'calendar_event', 'schedule_request')`;
    expect(columns.map((c) => c.column_name).filter((c) => /contact/i.test(c))).toEqual([]);
  });
});

describe("the origin task (AC-1.2)", () => {
  it("a task of the same deal is recorded on the meeting and mirrored to the task line's outbox, as the caller", async () => {
    kit.activities.setTask({ id: "t1", kind: "pre_sales", deal: { id: "d1" }, company: { id: "c1" } });
    const body = kit.validBody({ originTaskId: "t1" });
    const view = await json(await kit.schedule("ann", body));
    expect(view.id).toBeString();

    expect(kit.activities.reads).toHaveLength(1);
    expect(kit.activities.reads[0]).toMatchObject({ path: "/activities/t1", sub: "ann" });
    const row = await kit.db.meeting.findUniqueOrThrow({ where: { id: view.id } });
    expect(row.originTaskId).toBe("t1");
    expect(row.taskNoticeSeq).toBe(1);
    const outbox = await kit.db.taskMeetingNotice.findMany();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ meetingId: view.id, taskId: "t1", seq: 1, event: "linked", cancelled: false });
    expect(outbox[0]!.plannedStart!.toISOString()).toBe(body.plannedStart as string);
    expect(await kit.db.meetingJob.count({ where: { kind: "deliver_task_notice", state: "queued" } })).toBe(1);
  });

  it.each([
    ["a task of another deal", { id: "t1", kind: "pre_sales", deal: { id: "d9" } }, "origin_task_host_mismatch", {}],
    ["a deal's task named under its company", { id: "t1", kind: "pre_sales", deal: { id: "d1" } }, "origin_task_host_mismatch", { host: { app: "crm", entityType: "company", entityId: "c1" } }],
    ["a task with no parent", { id: "t1", kind: "pre_sales" }, "origin_task_without_parent", {}],
    ["a task hidden from the caller", { id: "t1", kind: "pre_sales", deal: { id: "d1" }, hiddenFor: ["ann"] }, "origin_task_not_found", {}],
    ["an activity that is not a task", { id: "t1", kind: "pre_sales", type: "note", deal: { id: "d1" } }, "origin_task_not_found", {}],
    ["a task that does not exist", null, "origin_task_not_found", {}],
  ])("%s is refused: 422 %s... nothing created", async (_, task, code, over) => {
    if (task !== null) kit.activities.setTask(task as never);
    const res = await kit.schedule("ann", kit.validBody({ originTaskId: "t1", ...over }));
    expect(res.status).toBe(422);
    expect((await json(res)).code).toBe(code);
    expect(kit.google.calls).toHaveLength(0);
    expect(await kit.db.meeting.count()).toBe(0);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
  });

  it.each([503, 500, 429])("activities-api answering %i fails closed: 503 activities_unavailable, nothing created", async (status) => {
    kit.activities.setTask({ id: "t1", kind: "pre_sales", deal: { id: "d1" } });
    kit.activities.mode.activity = { status };
    const res = await kit.schedule("ann", kit.validBody({ originTaskId: "t1" }));
    expect(res.status).toBe(503);
    expect((await json(res)).code).toBe("activities_unavailable");
    expect(kit.google.calls).toHaveLength(0);
    expect(await kit.db.meeting.count()).toBe(0);
  });
});

describe("who may schedule, and on what (AC-1.8, AC-1.9)", () => {
  it("no token is 401; without `meetings:access` 403 meetings_access_required, and Google is not asked", async () => {
    expect((await kit.schedule(null, kit.validBody())).status).toBe(401);
    kit.grant("ann");
    const res = await kit.schedule("ann", kit.validBody());
    expect(res.status).toBe(403);
    expect((await json(res)).code).toBe("meetings_access_required");
    expect(kit.google.calls).toHaveLength(0);
    expect(await kit.db.meeting.count()).toBe(0);
  });

  it("a host the caller cannot open is the identical 422 whether it is closed or missing, and an unknown host is its own 422; no Google call", async () => {
    kit.fake.setEntity("deal", "shut", { title: "Shut", href: "/crm/deals/shut", stateFor: { ann: "closed" } });
    const answers: Json[] = [];
    for (const entityId of ["shut", "nowhere"]) {
      const res = await kit.schedule("ann", kit.validBody({ host: { app: "crm", entityType: "deal", entityId } }));
      expect(res.status).toBe(422);
      const body = await json(res);
      expect(body.code).toBe("host_entity_not_found");
      answers.push(body);
    }
    expect(answers[0]).toEqual(answers[1]!);

    const unknown = await kit.schedule("ann", kit.validBody({ host: { app: "nosuch", entityType: "thing", entityId: "x" } }));
    expect(unknown.status).toBe(422);
    expect((await json(unknown)).code).toBe("host_not_registered");

    expect(kit.google.calls).toHaveLength(0);
    expect(await kit.db.meeting.count()).toBe(0);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
  });

  it("the host is verified as the caller, with the caller's own Bearer", async () => {
    await created();
    expect(kit.fake.resolves.length).toBeGreaterThan(0);
    for (const call of kit.fake.resolves) expect(call.authorization).toBe(`Bearer ${await kit.tokenFor("ann")}`);
  });

  it("a host that cannot answer is 503 host_unavailable, never an allow", async () => {
    kit.fake.mode.resolve = { status: 503 };
    const res = await kit.schedule("ann", kit.validBody());
    expect(res.status).toBe(503);
    expect((await json(res)).code).toBe("host_unavailable");
    expect(kit.google.calls).toHaveLength(0);
  });

  it.each(["ann@elsewhere.example", "ann@sub.x.test", "ann@x.test.evil.example"])(
    "a caller whose address is %s has no calendar to act on: 422 calendar_not_available, no Google call, nothing written (AC-1.9)",
    async (email) => {
      const token = await kit.harness.signToken({ sub: "ann", email });
      const res = await kit.app.request("/meetings/schedule", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify(kit.validBody()),
      });
      expect(res.status).toBe(422);
      expect((await json(res)).code).toBe("calendar_not_available");
      expect(kit.google.calls).toHaveLength(0);
      expect(await kit.db.meeting.count()).toBe(0);
      expect(await kit.db.scheduleRequest.count()).toBe(0);
    },
  );

  it("with the calendar switched off the route does not exist, before any authentication", async () => {
    setCalendarSwitchForTests(false);
    expect((await kit.schedule(null, kit.validBody())).status).toBe(404);
    expect((await kit.schedule("ann", kit.validBody())).status).toBe(404);
    expect(kit.google.calls).toHaveLength(0);
    expect(await kit.db.meeting.count()).toBe(0);
  });
});

describe("the form's fields (AC-1.3, AC-2.4, AC-7.3)", () => {
  it("names every invalid field at once as `errors: [{ field, code }]`, and makes nothing", async () => {
    const res = await kit.schedule(
      "ann",
      kit.validBody({
        title: "   ",
        host: undefined,
        plannedStart: new Date(Date.now() - 3_600_000).toISOString(),
        plannedEnd: new Date(Date.now() - 1_800_000).toISOString(),
        timeZone: "Mars/Olympus",
        participants: [{ kind: "external", name: "Cora", email: "not-an-email" }],
      }),
    );
    expect(res.status).toBe(422);
    const body = await json(res);
    expect(body.code).toBe("validation");
    expect(body.errors).toEqual([
      { field: "title", code: "required" },
      { field: "plannedStart", code: "not_in_future" },
      { field: "timeZone", code: "invalid" },
      { field: "participants[0].email", code: "invalid" },
      { field: "host", code: "required" },
    ]);
    expect(body.field).toBe("title");
    expect(JSON.stringify(body)).not.toContain("not-an-email");
    expect(kit.google.calls).toHaveLength(0);
    expect(kit.fake.resolves).toHaveLength(0);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
    expect(await kit.db.meeting.count()).toBe(0);
  });

  it("an external without an address is `required` on that row (the form asks per row)", async () => {
    const res = await kit.schedule("ann", kit.validBody({ participants: [{ kind: "external", name: "Cora" }] }));
    expect(res.status).toBe(422);
    expect((await json(res)).errors).toEqual([{ field: "participants[0].email", code: "required" }]);
  });

  it.each([
    ["an end 3 hours and a second after the start", (s: number) => ({ plannedEnd: new Date(s + 3 * 3_600_000 + 1_000).toISOString() }), { field: "plannedEnd", code: "too_long" }],
    ["an end that is the start", (s: number) => ({ plannedEnd: new Date(s).toISOString() }), { field: "plannedEnd", code: "not_after_start" }],
    ["a start without an offset", () => ({ plannedStart: "2031-01-01T10:00:00" }), { field: "plannedStart", code: "invalid" }],
    ["an unknown format", () => ({ format: "hybrid" }), { field: "format", code: "invalid" }],
    ["a title of 201 characters", () => ({ title: "x".repeat(201) }), { field: "title", code: "too_long" }],
    ["a host with a blank entity id", () => ({ host: { app: "crm", entityType: "deal", entityId: " " } }), { field: "host.entityId", code: "required" }],
    ["a host that is not an object", () => ({ host: "crm/deal/d1" }), { field: "host", code: "invalid" }],
    ["an origin task id that is not text", () => ({ originTaskId: 7 }), { field: "originTaskId", code: "invalid" }],
    ["an origin task id of 65 characters", () => ({ originTaskId: "t".repeat(65) }), { field: "originTaskId", code: "too_long" }],
  ])("%s", async (_, over, error) => {
    const start = Date.now() + 24 * 3_600_000;
    const res = await kit.schedule("ann", kit.validBody({ plannedStart: new Date(start).toISOString(), plannedEnd: new Date(start + 3_600_000).toISOString(), ...over(start) }));
    expect(res.status).toBe(422);
    expect((await json(res)).errors).toContainEqual(error);
    expect(kit.google.calls).toHaveLength(0);
  });

  it("a body that is not an object is `body` invalid", async () => {
    const res = await kit.schedule("ann", ["a", "list"]);
    expect(res.status).toBe(422);
    expect((await json(res)).errors).toEqual([{ field: "body", code: "invalid" }]);
  });
});

describe("Google failures create nothing (AC-1.5)", () => {
  const nothingCreated = async () => {
    expect(await kit.db.meeting.count()).toBe(0);
    expect(await kit.db.meetingParticipant.count()).toBe(0);
    expect(await kit.db.calendarEvent.count()).toBe(0);
    expect(await kit.db.hostNotice.count()).toBe(0);
    expect(await kit.db.taskMeetingNotice.count()).toBe(0);
    expect(await kit.db.meetingJob.count({ where: { kind: { in: ["meeting_reminder", "calendar_channels", "deliver_task_notice"] } } })).toBe(0);
    expect(kit.fake.notices).toHaveLength(0);
  };

  it("Google refuses the event: 502 calendar_refused, no meeting, no event, the claim removed", async () => {
    kit.google.inject("insertEvent", "refused");
    const res = await kit.schedule("ann", kit.validBody());
    expect(res.status).toBe(502);
    expect((await json(res)).code).toBe("calendar_refused");
    await nothingCreated();
    expect(eventsOf()).toHaveLength(0);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
    expect(await kit.db.meetingJob.count({ where: { kind: "schedule_recovery" } })).toBe(0);
  });

  it("Google refuses the account (delegation not granted, user suspended): 422 calendar_not_available", async () => {
    kit.google.inject("insertEvent", "not_available");
    const res = await kit.schedule("ann", kit.validBody());
    expect(res.status).toBe(422);
    expect((await json(res)).code).toBe("calendar_not_available");
    await nothingCreated();
    expect(eventsOf()).toHaveLength(0);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
  });

  it("Google is unavailable and the event is not there: 503 calendar_unavailable, nothing created, the request kept for a repeat and the recovery job", async () => {
    kit.google.inject("insertEvent", "unavailable");
    const res = await kit.schedule("ann", kit.validBody());
    expect(res.status).toBe(503);
    expect((await json(res)).code).toBe("calendar_unavailable");
    await nothingCreated();
    expect(eventsOf()).toHaveLength(0);
    const rows = await kit.db.scheduleRequest.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: "pending", leaseUntil: null });
    expect(await kit.db.meetingJob.count({ where: { kind: "schedule_recovery", state: "queued", attemptId: rows[0]!.id } })).toBe(1);
    expect(kit.google.calls.map((c) => c.method)).toEqual(["insertEvent", "getEvent"]);
  });

  it("the insert landed but timed out and Google then says it is not there (get 404): 503, no meeting; the request stays for the recovery job", async () => {
    const blind = {
      ...kit.google,
      getEvent: async () => {
        throw new CalendarError("refused", 404);
      },
    };
    setCalendarAccessForTests(createCalendarAccess({ client: blind, domains: ["x.test"] }));
    kit.google.inject("insertEvent", "committed-then-timeout");
    const res = await kit.schedule("ann", kit.validBody());
    expect(res.status).toBe(503);
    expect((await json(res)).code).toBe("calendar_unavailable");
    await nothingCreated();
    // The event DID land in this fake: a late write like that is exactly what the pending request and its job are for (T17).
    expect(eventsOf()).toHaveLength(1);
    const rows = await kit.db.scheduleRequest.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: "pending", leaseUntil: null });
    expect(await kit.db.meetingJob.count({ where: { kind: "schedule_recovery", state: "queued" } })).toBe(1);
  });

  it("the insert timed out after landing and `events.get` finds it: that IS the success (one meeting, one event)", async () => {
    kit.google.inject("insertEvent", "committed-then-timeout");
    const res = await kit.schedule("ann", kit.validBody());
    expect(res.status).toBe(201);
    expect(await kit.db.meeting.count()).toBe(1);
    expect(eventsOf()).toHaveLength(1);
    expect(kit.google.calls.map((c) => c.method)).toEqual(["insertEvent", "getEvent"]);
  });

  it("neither the answer nor any log line carries an address, a title or Google's text", async () => {
    kit.roster.set("bob", "bob@x.test");
    const body = kit.validBody({ title: "Secret merger talks", participants: [{ kind: "user", userId: "bob" }, { kind: "external", name: "Cora", email: "cora@client.example" }] });
    const answers: string[] = [];
    // A failure's answer (a success's carries the meeting, as it must) and everything logged on the way.
    const fail = async () => {
      const res = await kit.schedule("ann", body);
      if (res.status !== 201) answers.push(await res.text());
    };
    for (const failure of ["refused", "not_available", "unavailable", "committed-then-timeout"] as const) {
      kit.google.inject("insertEvent", failure);
      await fail();
    }
    kit.google.inject("insertEvent", "unavailable");
    kit.google.inject("getEvent", "unavailable");
    await fail();
    kit.directory.mode = "down";
    await fail();
    expect(answers).toHaveLength(5);

    const text = [...logged, ...answers].join("\n");
    for (const secret of ["ann@x.test", "bob@x.test", "cora@client.example", "Secret merger talks", "Bearer "]) expect(text).not.toContain(secret);
  });
});

describe("an event is the request's own only by operaiRequestId (plan amendment 5)", () => {
  const KEY = "6f1c9c52-5b1e-4f4e-9b7d-2f6b0f3c1a11";
  const foreign = (props: Record<string, string>) =>
    kit.google.insertEvent("ann@x.test", {
      id: googleEventIdFor("ann", KEY),
      summary: "somebody's own",
      description: "",
      start: { dateTime: new Date(Date.now() + 3_600_000).toISOString() },
      end: { dateTime: new Date(Date.now() + 7_200_000).toISOString() },
      attendees: [{ email: "ann@x.test", responseStatus: "accepted" }],
      guestsCanInviteOthers: false,
      guestsCanModify: false,
      extendedProperties: { private: props },
      sendUpdates: "none",
    });

  it("a same-key retry after a 409 adopts the event it made: the 201 carries the request's id on the event", async () => {
    const body = kit.validBody(); // one body: a repeat carries exactly what the first request carried
    kit.google.inject("insertEvent", "committed-then-timeout");
    kit.google.inject("getEvent", "unavailable");
    expect((await kit.schedule("ann", body, { key: KEY })).status).toBe(503);
    const retry = await kit.schedule("ann", body, { key: KEY });
    expect(retry.status).toBe(201);
    const request = await kit.db.scheduleRequest.findFirstOrThrow();
    expect(eventsOf()).toHaveLength(1);
    expect(eventsOf()[0]!.extendedProperties?.private).toEqual({ operaiMeetingId: (await json(retry)).id, operaiRequestId: request.id });
  });

  it("an event at that id with a meeting id but no request id, or another request's id, is not adopted: 422 idempotency_key_reused, nothing deleted", async () => {
    for (const props of [{ operaiMeetingId: "canything" }, { operaiRequestId: crypto.randomUUID() }, { operaiMeetingId: "canything", operaiRequestId: crypto.randomUUID() }]) {
      await kit.reset();
      await foreign(props);
      const res = await kit.schedule("ann", kit.validBody(), { key: KEY });
      expect(res.status).toBe(422);
      expect((await json(res)).code).toBe("idempotency_key_reused");
      expect(await kit.db.meeting.count()).toBe(0);
      expect(await kit.db.scheduleRequest.count()).toBe(0);
      expect(kit.google.callsOf("deleteEvent")).toHaveLength(0);
      expect(eventsOf().filter((e) => e.status === "confirmed")).toHaveLength(1);
    }
  });
});
