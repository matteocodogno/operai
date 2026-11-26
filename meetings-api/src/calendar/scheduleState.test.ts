import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createKit, type Kit } from "../test-support/routeKit";

// AC-5.4 (specs/20261126-meeting-scheduling T21, plan Amendment 1): `GET /meetings/{id}/schedule-state` is the database's view of a
// scheduled meeting. Its `ETag` is `"s<scheduleVersion>.<lastSyncedAt epoch ms>"` (`.0` when never synced), the client builds its
// `If-None-Match` from the BODY, an answer that moves `lastSyncedAt` without the version makes it 200 again, and no request here
// ever reaches Google.

const kit: Kit = await createKit();
// after createKit: the guards must be imported under the auth mocks (test-support/testAuth.ts)
const { setCalendarSwitchForTests } = await import("./featureSwitch");
const { createCalendarAccess, setCalendarAccessForTests } = await import("./access");
const { createFakeGoogleCalendar } = await import("./fakeGoogleCalendar");
const { matchesIfNoneMatch, scheduleStateTag } = await import("./routes/scheduleState.routes");

const fake = createFakeGoogleCalendar();
let logs: ReturnType<typeof spyOn>[];

beforeAll(() => setCalendarSwitchForTests(true));
afterAll(() => {
  setCalendarSwitchForTests(null);
  setCalendarAccessForTests(null);
});
beforeEach(async () => {
  setCalendarSwitchForTests(true);
  await kit.reset();
  setCalendarAccessForTests(createCalendarAccess({ client: fake, domains: ["x.test"] }));
  for (const u of ["creator", "pat", "hank", "stranger"]) kit.grant(u, "access");
  kit.grant("nora"); // no meetings:access
  kit.fake.setEntity("widget", "w1", { title: "Widget one", href: "/testhost/widgets/w1", hostVisible: true });
  logs = [spyOn(console, "warn").mockImplementation(() => {}), spyOn(console, "error").mockImplementation(() => {}), spyOn(console, "log").mockImplementation(() => {})];
});
afterEach(() => {
  // The whole file: not one Google call.
  expect(fake.calls).toHaveLength(0);
  logs.forEach((s) => s.mockRestore());
});

type State = {
  status: string;
  scheduled: true;
  plannedStart: string;
  plannedEnd: string;
  title: string;
  scheduleVersion: number;
  lastSyncedAt: string | null;
  answers: { participantId: string; answer: string }[];
};
const state = (who: string | null, id: string, headers: Record<string, string> = {}) => kit.call(who, "GET", `/meetings/${id}/schedule-state`, undefined, headers);
const read = async (who: string, id: string) => (await (await state(who, id)).json()) as State;
/** What a client does: the tag from the body's two numbers. */
const tagOf = (s: Pick<State, "scheduleVersion" | "lastSyncedAt">) => `"s${s.scheduleVersion}.${s.lastSyncedAt === null ? 0 : Date.parse(s.lastSyncedAt)}"`;

describe("the body (AC-5.4)", () => {
  it("status, planned times, title, scheduleVersion, lastSyncedAt and each participant's answer", async () => {
    const meeting = await kit.seedScheduled({ title: "Quarterly review" }, { lastSyncedAt: new Date("2026-11-26T08:00:00.000Z") });
    const ann = await kit.db.meetingParticipant.create({ data: { meetingId: meeting.id, userId: "pat", addedBy: "creator", answer: "accepted", answeredAt: new Date() } });
    const ext = await kit.db.meetingParticipant.create({
      data: { meetingId: meeting.id, externalName: "Eve", email: "eve@client.example", addedBy: "creator", answer: "no_answer" },
    });
    const dec = await kit.db.meetingParticipant.create({ data: { meetingId: meeting.id, externalName: "Dan", email: "dan@client.example", addedBy: "creator", answer: "declined" } });
    const tent = await kit.db.meetingParticipant.create({ data: { meetingId: meeting.id, externalName: "Tia", email: "tia@client.example", addedBy: "creator", answer: "tentative" } });

    const res = await state("creator", meeting.id);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    const body = (await res.json()) as State;
    expect(body).toEqual({
      status: "draft",
      scheduled: true,
      plannedStart: meeting.startsAt.toISOString(),
      plannedEnd: meeting.plannedEndsAt!.toISOString(),
      title: "Quarterly review",
      scheduleVersion: 3,
      lastSyncedAt: "2026-11-26T08:00:00.000Z",
      answers: [
        { participantId: ann.id, answer: "accepted" },
        { participantId: ext.id, answer: "noAnswer" },
        { participantId: dec.id, answer: "declined" },
        { participantId: tent.id, answer: "tentative" },
      ],
    });
    expect(res.headers.get("etag")).toBe(`"s3.${Date.parse("2026-11-26T08:00:00.000Z")}"`);
  });

  it("no name and no email of anyone in the body", async () => {
    const meeting = await kit.seedScheduled();
    await kit.db.meetingParticipant.create({ data: { meetingId: meeting.id, externalName: "Eve Externa", email: "eve@client.example", addedBy: "creator", answer: "accepted" } });
    const text = await (await state("creator", meeting.id)).text();
    expect(text).not.toContain("eve@client.example");
    expect(text).not.toContain("Eve");
    expect(text).not.toContain("@");
  });

  it("a participant whose answer is not set reads noAnswer; a meeting nobody was invited to has no answers", async () => {
    const meeting = await kit.seedScheduled();
    expect((await read("creator", meeting.id)).answers).toEqual([]);
    const row = await kit.db.meetingParticipant.create({ data: { meetingId: meeting.id, userId: "pat", addedBy: "creator" } });
    expect((await read("creator", meeting.id)).answers).toEqual([{ participantId: row.id, answer: "noAnswer" }]);
  });

  it("a never-synced meeting has lastSyncedAt null and the tag ends in .0", async () => {
    const meeting = await kit.seedScheduled();
    const res = await state("creator", meeting.id);
    expect(((await res.json()) as State).lastSyncedAt).toBeNull();
    expect(res.headers.get("etag")).toBe('"s3.0"');
  });

  it("a cancelled meeting is shown cancelled", async () => {
    const meeting = await kit.seedScheduled({ status: "cancelled", cancelledAt: new Date(), cancelledVia: "creator" });
    expect((await read("creator", meeting.id)).status).toBe("cancelled");
  });

  it("the planned end falls back to the start when none is stored", async () => {
    const meeting = await kit.seedScheduled({ plannedEndsAt: null });
    const body = await read("creator", meeting.id);
    expect(body.plannedEnd).toBe(body.plannedStart);
  });

  it("a recording that went silent reads interrupted, as everywhere else", async () => {
    const meeting = await kit.seedScheduled({ status: "recording" });
    expect((await read("creator", meeting.id)).status).toBe("interrupted");
  });

  it("is never stored by a browser or a proxy", async () => {
    const meeting = await kit.seedScheduled();
    expect((await state("creator", meeting.id)).headers.get("cache-control")).toBe("private, no-store");
  });
});

describe("If-None-Match (plan Amendment 1)", () => {
  it("a tag built from the body matches: 304, no body, the tag repeated", async () => {
    const meeting = await kit.seedScheduled({}, { lastSyncedAt: new Date("2026-11-26T08:00:00.000Z") });
    const first = await read("creator", meeting.id);
    const res = await state("creator", meeting.id, { "If-None-Match": tagOf(first) });
    expect(res.status).toBe(304);
    expect(await res.text()).toBe("");
    expect(res.headers.get("etag")).toBe(tagOf(first));
  });

  it("the same for a never-synced meeting (.0)", async () => {
    const meeting = await kit.seedScheduled();
    expect(tagOf(await read("creator", meeting.id))).toBe('"s3.0"');
    expect((await state("creator", meeting.id, { "If-None-Match": '"s3.0"' })).status).toBe(304);
  });

  it("an answer that changes lastSyncedAt with the version unchanged is a 200 again, with the answer", async () => {
    const meeting = await kit.seedScheduled({}, { lastSyncedAt: new Date("2026-11-26T08:00:00.000Z") });
    const row = await kit.db.meetingParticipant.create({ data: { meetingId: meeting.id, userId: "pat", addedBy: "creator", answer: "no_answer" } });
    const before = await read("creator", meeting.id);
    expect((await state("creator", meeting.id, { "If-None-Match": tagOf(before) })).status).toBe(304);

    // The sync applies an answer: the participant row and lastSyncedAt move, scheduleVersion does not.
    await kit.db.meetingParticipant.update({ where: { id: row.id }, data: { answer: "accepted", answeredAt: new Date() } });
    await kit.db.calendarEvent.update({ where: { meetingId: meeting.id }, data: { lastSyncedAt: new Date("2026-11-26T08:01:00.000Z") } });

    const res = await state("creator", meeting.id, { "If-None-Match": tagOf(before) });
    expect(res.status).toBe(200);
    const after = (await res.json()) as State;
    expect(after.scheduleVersion).toBe(before.scheduleVersion);
    expect(after.answers).toEqual([{ participantId: row.id, answer: "accepted" }]);
    expect(res.headers.get("etag")).toBe(tagOf(after));
    expect(tagOf(after)).not.toBe(tagOf(before));
    // ... and the new tag is a 304 again.
    expect((await state("creator", meeting.id, { "If-None-Match": tagOf(after) })).status).toBe(304);
  });

  it("a first sync of a never-synced meeting changes the tag from .0", async () => {
    const meeting = await kit.seedScheduled();
    await kit.db.calendarEvent.update({ where: { meetingId: meeting.id }, data: { lastSyncedAt: new Date(5_000) } });
    const res = await state("creator", meeting.id, { "If-None-Match": '"s3.0"' });
    expect(res.status).toBe(200);
    expect(res.headers.get("etag")).toBe('"s3.5000"');
  });

  it("a new schedule version is a 200 with the new title and time", async () => {
    const meeting = await kit.seedScheduled({}, { lastSyncedAt: new Date("2026-11-26T08:00:00.000Z") });
    const before = await read("creator", meeting.id);
    const moved = new Date(meeting.startsAt.getTime() + 7_200_000);
    await kit.db.meeting.update({ where: { id: meeting.id }, data: { scheduleVersion: 4, title: "Moved", startsAt: moved, plannedEndsAt: new Date(moved.getTime() + 1_800_000) } });
    const res = await state("creator", meeting.id, { "If-None-Match": tagOf(before) });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ scheduleVersion: 4, title: "Moved", plannedStart: moved.toISOString() });
  });

  it("any other tag, an old one or a garbage one is a 200", async () => {
    const meeting = await kit.seedScheduled();
    for (const tag of ['"s2.0"', '"s3.1"', '"s3"', "s3.0", '"S3.0"', "", "garbage"]) {
      expect((await state("creator", meeting.id, { "If-None-Match": tag })).status, tag).toBe(200);
    }
  });

  it("the header may be weak, a list, or `*` (RFC 9110)", async () => {
    const meeting = await kit.seedScheduled();
    for (const tag of ['W/"s3.0"', '"s1.0", "s3.0"', '"s1.0",W/"s3.0"', "*"]) {
      expect((await state("creator", meeting.id, { "If-None-Match": tag })).status, tag).toBe(304);
    }
  });

  it("the matcher is exact", () => {
    expect(scheduleStateTag(3, null)).toBe('"s3.0"');
    expect(scheduleStateTag(3, new Date(1234))).toBe('"s3.1234"');
    expect(matchesIfNoneMatch(undefined, '"s3.0"')).toBe(false);
    expect(matchesIfNoneMatch('"s3.0"', '"s3.0"')).toBe(true);
    expect(matchesIfNoneMatch('"s3.00"', '"s3.0"')).toBe(false);
  });

  it("a 304 is only for someone who may read: a non-reader with the right tag still gets the 404", async () => {
    const meeting = await kit.seedScheduled();
    const res = await state("stranger", meeting.id, { "If-None-Match": '"s3.0"' });
    expect(res.status).toBe(404);
  });
});

describe("who may read it: the rule of GET /meetings/{id}", () => {
  it("an Operai participant and a host reader get it; a host reader needs the host's open answer", async () => {
    const meeting = await kit.seedScheduled({ hostVisible: true });
    await kit.db.meetingParticipant.create({ data: { meetingId: meeting.id, userId: "pat", addedBy: "creator" } });
    expect((await state("pat", meeting.id)).status).toBe(200);
    expect((await state("hank", meeting.id)).status).toBe(200);
    // The host stops vouching: a stranger to the meeting is a stranger.
    kit.fake.setEntity("widget", "w1", { title: "Widget one", href: "/x", state: "closed" });
    expect((await state("hank", meeting.id)).status).toBe(404);
    expect((await state("pat", meeting.id)).status).toBe(200);
  });

  it("the creator and a participant need no host call", async () => {
    const meeting = await kit.seedScheduled({ hostVisible: true });
    await kit.db.meetingParticipant.create({ data: { meetingId: meeting.id, userId: "pat", addedBy: "creator" } });
    kit.fake.resolves.length = 0;
    expect((await state("creator", meeting.id)).status).toBe(200);
    expect((await state("pat", meeting.id)).status).toBe(200);
    expect(kit.fake.resolves).toHaveLength(0);
  });

  it("a non-reader, an unknown id and a deleted one get the identical 404", async () => {
    const hidden = await kit.seedScheduled({ hostVisible: false });
    const gone = await kit.seedScheduled();
    await kit.db.meeting.delete({ where: { id: gone.id } });
    const answers: { status: number; text: string }[] = [];
    for (const [who, id] of [["stranger", hidden.id], ["nora", hidden.id], ["hank", hidden.id], ["stranger", "no-such-meeting"], ["creator", gone.id]] as const) {
      const res = await state(who, id);
      answers.push({ status: res.status, text: (await res.text()).replaceAll(id, "ID") });
    }
    for (const a of answers) expect(a.status).toBe(404);
    expect(new Set(answers.map((a) => a.text)).size).toBe(1);
  });

  it("without a token it is a 401", async () => {
    const meeting = await kit.seedScheduled();
    expect((await state(null, meeting.id)).status).toBe(401);
  });

  it("it does not depend on `auth` being up for the creator and a participant (as GET /meetings/{id})", async () => {
    const meeting = await kit.seedScheduled();
    await kit.db.meetingParticipant.create({ data: { meetingId: meeting.id, userId: "pat", addedBy: "creator" } });
    kit.setAuthDown(true);
    expect((await state("creator", meeting.id)).status).toBe(200);
    expect((await state("pat", meeting.id)).status).toBe(200);
  });

  it("a meeting that is not on the calendar has no schedule state: 409 not_scheduled to a reader, the same 404 to a stranger", async () => {
    const plain = await kit.db.meeting.create({
      data: { title: "Plain", format: "online", startsAt: new Date(), language: "en", source: "recorded", creatorUserId: "creator" } as never,
    });
    const res = await state("creator", plain.id);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "not_scheduled" });
    expect((await state("stranger", plain.id)).status).toBe(404);
  });
});

describe("never reaches Google, and is dark with the switch off", () => {
  it("answers, 304s and refusals make no Google call (the afterEach asserts it for the whole file), and the module cannot import the access", () => {
    const source = readFileSync(join(import.meta.dir, "routes", "scheduleState.routes.ts"), "utf8");
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/from\s+["'][^"']*\/access["']/);
    expect(code).not.toMatch(/getCalendarAccess|calendarClient|googleCalendar/);
  });

  it("with the switch off it is the 404 of a path that does not exist, even for the creator", async () => {
    const meeting = await kit.seedScheduled();
    setCalendarSwitchForTests(false);
    expect((await state("creator", meeting.id)).status).toBe(404);
  });
});
