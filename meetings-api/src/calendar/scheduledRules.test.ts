import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createKit, type Kit } from "../test-support/routeKit";
import { createFakeGoogleCalendar, type FakeGoogleCalendar } from "./fakeGoogleCalendar";

// AC-2.5, AC-4.5, AC-4.6, AC-4.8, AC-6.1, AC-7.3 (specs/20261126-meeting-scheduling T10): what a scheduled meeting (one with a
// `calendar_event` row) changes in the EXISTING routes, through the real app and Postgres. None of these routes talks to Google:
// the fake Google below is seeded with the meeting's event and must still have recorded no call at the end of every test (and
// the suite-wide guard fails a test that reaches googleapis.com by `fetch`).

const kit: Kit = await createKit();

let logs: ReturnType<typeof spyOn>[];
let google: FakeGoogleCalendar;
beforeEach(async () => {
  await kit.reset();
  for (const user of ["creator", "pat", "reader", "stranger"]) kit.grant(user, "access");
  kit.fake.setEntity("widget", "w1", { title: "Widget one", href: "/testhost/widgets/w1", hostVisible: true });
  kit.fake.setEntity("widget", "w2", { title: "Widget two", href: "/testhost/widgets/w2" });
  google = createFakeGoogleCalendar();
  logs = [spyOn(console, "warn").mockImplementation(() => {}), spyOn(console, "error").mockImplementation(() => {}), spyOn(console, "log").mockImplementation(() => {})];
});
afterEach(() => {
  // Whatever a test did, no route of these ever called Google.
  expect(google.calls).toHaveLength(0);
  logs.forEach((s) => s.mockRestore());
});

const json = async (res: Response) => (await res.json()) as Record<string, any>;
const W1 = { app: "testhost", entityType: "widget", entityId: "w1" };
const W2 = { app: "testhost", entityType: "widget", entityId: "w2" };
const patch = (id: string, body: Record<string, unknown>, who = "creator") => kit.call(who, "PATCH", `/meetings/${id}`, body);
const put = (id: string, participants: unknown[], who = "creator") => kit.call(who, "PUT", `/meetings/${id}/participants`, { participants });
const get = (id: string, who = "creator") => kit.call(who, "GET", `/meetings/${id}`);
const row = (id: string) => kit.db.meeting.findUniqueOrThrow({ where: { id } });
const event = (id: string) => kit.db.calendarEvent.findUniqueOrThrow({ where: { meetingId: id } });

/** A scheduled meeting plus its event in the fake Google (put there out of band, not a call), so "no call" is about something that exists. */
async function scheduled(over: Record<string, unknown> = {}, ev: Record<string, unknown> = {}) {
  const m = await kit.seedScheduled(over, ev);
  google.seedEvent("creator@welld.ch", {
    id: `m${m.id}`.toLowerCase().replace(/[^a-v0-9]/g, "a"),
    summary: m.title,
    start: { dateTime: m.startsAt.toISOString() },
    end: { dateTime: (m.plannedEndsAt ?? m.startsAt).toISOString() },
  });
  return m;
}

describe("PATCH /meetings/:id on a scheduled draft (AC-4.5)", () => {
  for (const [name, body] of [
    ["title", { title: "Renamed" }],
    ["startsAt", { startsAt: "2031-01-01T10:00:00.000Z" }],
    ["format", { format: "in_person" }],
    ["language", { language: "it" }],
    ["all four", { title: "Renamed", startsAt: "2031-01-01T10:00:00.000Z", format: "in_person", language: "it" }],
  ] as const) {
    it(`${name} is 409 use_schedule and nothing changes`, async () => {
      const m = await scheduled();
      const res = await patch(m.id, body);
      expect(res.status).toBe(409);
      expect(await json(res)).toMatchObject({ code: "use_schedule" });
      const after = await row(m.id);
      expect(after).toMatchObject({ title: m.title, format: m.format, language: m.language, scheduleVersion: 3 });
      expect(after.startsAt.getTime()).toBe(m.startsAt.getTime());
      expect(kit.fake.notices).toHaveLength(0);
    });
  }

  it("a title sent unchanged is refused too: the form belongs to the schedule route", async () => {
    const m = await scheduled();
    expect((await patch(m.id, { title: m.title })).status).toBe(409);
  });

  it("what the schedule does not own is still the plain route's: the source and the host-visible switch", async () => {
    const m = await scheduled();
    const res = await patch(m.id, { hostVisible: true, source: "uploaded" });
    expect(res.status).toBe(200);
    expect(await row(m.id)).toMatchObject({ hostVisible: true, source: "uploaded" });
  });

  it("only the creator: a participant is 403 creator_only and a stranger the identical 404, before any schedule rule", async () => {
    const m = await scheduled({ participants: { create: [{ userId: "pat", addedBy: "creator" }] } });
    const participant = await patch(m.id, { title: "x" }, "pat");
    expect(participant.status).toBe(403);
    expect((await json(participant))["code"]).toBe("creator_only");
    const stranger = await patch(m.id, { title: "x" }, "stranger");
    expect(stranger.status).toBe(404);
    expect((await json(stranger))["code"]).toBeUndefined();
  });
});

describe("PATCH /meetings/:id: the host of a scheduled meeting is locked (AC-4.8)", () => {
  for (const [name, host] of [
    ["changed", W2],
    ["set (to the one it has)", W1],
    ["removed (null)", null],
  ] as const) {
    it(`host ${name} is 409 scheduled_host_locked, with no host asked and no notice`, async () => {
      const m = await scheduled();
      const res = await patch(m.id, { host });
      expect(res.status).toBe(409);
      expect(await json(res)).toMatchObject({ code: "scheduled_host_locked" });
      expect(await row(m.id)).toMatchObject({ hostApp: "testhost", hostEntityType: "widget", hostEntityId: "w1" });
      expect(kit.fake.resolves).toHaveLength(0);
      expect(kit.fake.notices).toHaveLength(0);
    });
  }

  it("also after draft", async () => {
    const m = await scheduled({ status: "processing", processingStartedAt: new Date() });
    for (const host of [W2, W1, null]) {
      const res = await patch(m.id, { host });
      expect(res.status).toBe(409);
      expect((await json(res))["code"]).toBe("scheduled_host_locked");
    }
  });

  it("wins over use_schedule when the body carries both", async () => {
    const m = await scheduled();
    const res = await patch(m.id, { title: "x", host: W2 });
    expect((await json(res))["code"]).toBe("scheduled_host_locked");
  });

  it("an unscheduled meeting keeps relinking as before", async () => {
    const m = await kit.db.meeting.create({
      data: { title: "Plain", format: "online", startsAt: new Date(), language: "en", source: "recorded", creatorUserId: "creator", hostApp: "testhost", hostEntityType: "widget", hostEntityId: "w1" },
    });
    expect((await patch(m.id, { host: W2 })).status).toBe(200);
    expect((await patch(m.id, { host: null })).status).toBe(200);
  });
});

describe("PATCH /meetings/:id after the meeting left draft (AC-4.6)", () => {
  const started = () => scheduled({ status: "processing", processingStartedAt: new Date(), durationMs: 60_000 });

  it("the title is 200 and changes nothing in Google, nor the event row, nor the schedule version", async () => {
    const m = await started();
    const before = await event(m.id);
    const res = await patch(m.id, { title: "Better title" });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body["title"]).toBe("Better title");
    expect(body["schedule"]).toMatchObject({ version: 3, following: false });
    expect(await event(m.id)).toEqual(before);
    expect((await row(m.id)).scheduleVersion).toBe(3);
    // the host's own copy of the title follows, as for any hosted meeting
    expect(kit.fake.notices.map((n) => (n.body as { event: string }).event)).toEqual(["changed"]);
    expect(google.calls).toHaveLength(0);
  });

  it("the planned time can no longer change (409 not_draft); the same time is no change", async () => {
    const m = await started();
    const moved = await patch(m.id, { startsAt: "2031-01-01T10:00:00.000Z" });
    expect(moved.status).toBe(409);
    expect((await json(moved))["code"]).toBe("not_draft");
    expect((await row(m.id)).startsAt.getTime()).toBe(m.startsAt.getTime());
    const same = await patch(m.id, { startsAt: m.startsAt.toISOString() });
    expect(same.status).toBe(200);
  });

  it("a meeting that is only recording counts as left draft too", async () => {
    const m = await scheduled({ status: "recording" });
    await kit.db.recordingSession.create({ data: { meetingId: m.id, lastBeatAt: new Date() } });
    const res = await patch(m.id, { title: "While recording" });
    expect(res.status).toBe(200);
    expect((await json(res))["schedule"]).toMatchObject({ following: false });
  });

  it("a cancelled meeting is meeting_cancelled whatever the body says", async () => {
    const m = await scheduled({ status: "cancelled", cancelledAt: new Date(), cancelledVia: "creator" });
    for (const body of [{ title: "x" }, { host: W2 }, { host: null }]) {
      const res = await patch(m.id, body);
      expect(res.status).toBe(409);
      expect((await json(res))["code"]).toBe("meeting_cancelled");
    }
  });
});

describe("PUT /meetings/:id/participants on a scheduled meeting (AC-4.5)", () => {
  it("a scheduled draft is 409 use_schedule, before any identity is asked, and the list is untouched", async () => {
    const m = await scheduled({ participants: { create: [{ userId: "pat", addedBy: "creator" }] } });
    kit.identityCalls.length = 0;
    const res = await put(m.id, [{ userId: "pat" }, { name: "Eve", email: "eve@acme.test" }]);
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: "use_schedule" });
    expect(kit.identityCalls.filter((ids) => ids.includes("pat"))).toHaveLength(0);
    expect((await kit.db.meetingParticipant.findMany({ where: { meetingId: m.id } })).map((p) => p.userId)).toEqual(["pat"]);
    // an empty list is no exception
    expect((await put(m.id, [])).status).toBe(409);
  });

  it("only the creator is told 409: a participant is still 403 and a stranger 404", async () => {
    const m = await scheduled({ participants: { create: [{ userId: "pat", addedBy: "creator" }] } });
    expect((await put(m.id, [], "pat")).status).toBe(403);
    expect((await put(m.id, [], "stranger")).status).toBe(404);
  });

  it("after draft the list is the creator's again, an address included", async () => {
    const m = await scheduled({ status: "ready", processingStartedAt: new Date() });
    const res = await put(m.id, [{ name: "Late guest", email: "Late@Guest.TEST" }]);
    expect(res.status).toBe(200);
    expect((await json(res))["participants"]).toMatchObject([{ kind: "external", name: "Late guest", email: "late@guest.test" }]);
  });
});

describe("the view of a scheduled meeting (AC-2.5, AC-6.1)", () => {
  async function withPeople() {
    return scheduled({
      hostVisible: true,
      participants: {
        create: [
          { userId: "pat", addedBy: "creator", email: "pat.directory@welld.ch", answer: "accepted" },
          { externalName: "Eve", externalOrganisation: "ACME", email: "eve@acme.test", answer: "no_answer", addedBy: "creator" },
        ],
      },
    });
  }

  it("carries scheduled, the schedule and `schedule.version` equal to the number in the ETag of the same response", async () => {
    const m = await withPeople();
    const res = await get(m.id);
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body["scheduled"]).toBe(true);
    expect(body["schedule"]).toEqual({
      version: 3,
      plannedStart: m.startsAt.toISOString(),
      plannedEnd: m.plannedEndsAt!.toISOString(),
      timeZone: "Europe/Rome",
      organiser: { id: "creator", name: "Name creator", status: "active" },
      following: true,
      lastSyncedAt: null,
    });
    expect(res.headers.get("ETag")).toBe(`"s${body["schedule"].version}"`);
    expect(res.headers.get("ETag")).toBe('"s3"');
  });

  it("the ETag follows the version, on a read after a bump and on a PATCH response", async () => {
    const m = await withPeople();
    await kit.db.meeting.update({ where: { id: m.id }, data: { scheduleVersion: 9 } });
    const res = await get(m.id);
    expect(res.headers.get("ETag")).toBe('"s9"');
    expect((await json(res))["schedule"].version).toBe(9);
    const patched = await patch(m.id, { hostVisible: false });
    expect(patched.headers.get("ETag")).toBe('"s9"');
    expect((await json(patched))["schedule"].version).toBe(9);
  });

  it("an unscheduled meeting has scheduled false, schedule null and no ETag", async () => {
    const m = await kit.db.meeting.create({ data: { title: "Plain", format: "online", startsAt: new Date(), language: "en", source: "recorded", creatorUserId: "creator" } });
    const res = await get(m.id);
    expect(await json(res)).toMatchObject({ scheduled: false, schedule: null });
    expect(res.headers.get("ETag")).toBeNull();
  });

  it("an external shows its address and answer; an Operai participant's address never appears, for anyone", async () => {
    const m = await withPeople();
    for (const who of ["creator", "pat", "reader"]) {
      const res = await get(m.id, who);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain("pat.directory");
      const body = JSON.parse(text) as { participants: Record<string, unknown>[] };
      // OWASP F5: the external's address is the creator's and an Operai participant's; a host reader gets null.
      const email = who === "reader" ? null : "eve@acme.test";
      expect(body.participants).toEqual([
        { id: expect.any(String), kind: "operai", person: { id: "pat", name: "Name pat", status: "active" }, answer: "accepted" },
        { id: expect.any(String), kind: "external", name: "Eve", organisation: "ACME", email, answer: "noAnswer" },
      ]);
    }
  });

  it("the creator may edit the schedule, cancel it and may not link; a participant and a host reader may do none of it", async () => {
    const m = await withPeople();
    const creator = (await json(await get(m.id, "creator")))["can"];
    expect(creator).toMatchObject({ editSchedule: true, cancel: true, addToCalendar: false, link: false, edit: false, manageParticipants: false, changeLanguage: false });
    for (const who of ["pat", "reader"]) {
      const can = (await json(await get(m.id, who)))["can"];
      expect(can).toMatchObject({ editSchedule: false, cancel: false, addToCalendar: false, link: false });
    }
  });

  it("a creator who lost meetings:access, or whose account is deactivated, may not edit the schedule", async () => {
    const m = await withPeople();
    kit.grant("creator");
    expect((await json(await get(m.id)))["can"]).toMatchObject({ editSchedule: false, cancel: false, addToCalendar: false });
    kit.grant("creator", "access");
    kit.deactivate("creator");
    expect((await json(await get(m.id)))["can"]).toMatchObject({ editSchedule: false, cancel: false });
  });

  it("past draft the schedule is read-only, the title is editable, `following` is false", async () => {
    const m = await scheduled({ status: "ready", processingStartedAt: new Date() });
    const body = await json(await get(m.id));
    expect(body["schedule"]).toMatchObject({ following: false });
    expect(body["can"]).toMatchObject({ editSchedule: false, cancel: false, addToCalendar: false, link: false, edit: true });
  });

  it("a cancelled meeting keeps its schedule for reading and every flag but deleteMeeting is false (AC-4.7)", async () => {
    const m = await scheduled({ status: "cancelled", cancelledAt: new Date(), cancelledVia: "google" });
    const body = await json(await get(m.id));
    expect(body).toMatchObject({ status: "cancelled", scheduled: true, schedule: { following: false } });
    expect(Object.entries(body["can"]).filter(([, on]) => on).map(([k]) => k)).toEqual(["deleteMeeting"]);
  });

  it("a hosted unscheduled draft offers addToCalendar to its creator alone; a standalone one does not", async () => {
    const hosted = await kit.db.meeting.create({
      data: { title: "Hosted", format: "online", startsAt: new Date(), language: "en", source: "recorded", creatorUserId: "creator", hostApp: "testhost", hostEntityType: "widget", hostEntityId: "w1", hostVisible: true, participants: { create: [{ userId: "pat", addedBy: "creator" }] } },
    });
    const plain = await kit.db.meeting.create({ data: { title: "Plain", format: "online", startsAt: new Date(), language: "en", source: "recorded", creatorUserId: "creator" } });
    expect((await json(await get(hosted.id)))["can"]).toMatchObject({ addToCalendar: true, editSchedule: false, cancel: false, link: true, edit: true });
    expect((await json(await get(hosted.id, "pat")))["can"].addToCalendar).toBe(false);
    expect((await json(await get(hosted.id, "reader")))["can"].addToCalendar).toBe(false);
    expect((await json(await get(plain.id)))["can"].addToCalendar).toBe(false);
  });
});
