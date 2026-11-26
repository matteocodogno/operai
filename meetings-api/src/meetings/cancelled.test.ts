import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createKit, type Kit } from "../test-support/routeKit";
import { assertNotCancelled } from "./cancelledGuard";

// AC-4.7 (specs/20261126-meeting-scheduling T9): a `cancelled` meeting can be read, and deleted by its creator, and
// nothing else. Every write route of every group answers 409 `meeting_cancelled` and changes no row.

const kit: Kit = await createKit();

let logs: ReturnType<typeof spyOn>[];
beforeEach(async () => {
  await kit.reset();
  for (const user of ["alice", "bob", "carol", "dave"]) kit.grant(user, "access");
  // carol reads through the host entity; dave has the access grant and nothing else.
  kit.fake.setEntity("widget", "w1", { title: "Widget one", href: "/testhost/widgets/w1", hostVisible: true });
  logs = [spyOn(console, "warn").mockImplementation(() => {}), spyOn(console, "error").mockImplementation(() => {}), spyOn(console, "log").mockImplementation(() => {})];
});
afterEach(() => logs.forEach((s) => s.mockRestore()));

const json = async (res: Response) => (await res.json()) as Record<string, any>;
const CANCELLED_AT = new Date("2026-11-20T10:00:00.000Z");

/** A cancelled meeting that still has something in every table a write could touch, so "no row changed" means something. */
async function seedCancelled(over: Record<string, unknown> = {}) {
  const m = await kit.db.meeting.create({
    data: {
      title: "Quarterly review",
      format: "online",
      startsAt: new Date("2026-12-01T09:00:00.000Z"),
      language: "en",
      source: "recorded",
      status: "cancelled",
      cancelledAt: CANCELLED_AT,
      cancelledVia: "creator",
      creatorUserId: "alice",
      hostApp: "testhost",
      hostEntityType: "widget",
      hostEntityId: "w1",
      hostVisible: true,
      consentUserId: "alice",
      consentAt: CANCELLED_AT,
      consentNoticeVersion: "2026-11-05",
      participants: { create: [{ userId: "bob", addedBy: "alice" }] },
      ...over,
    } as never,
  });
  const session = await kit.db.recordingSession.create({ data: { meetingId: m.id, endedAt: CANCELLED_AT, endReason: "stopped" } });
  const point = await kit.db.agendaPoint.create({ data: { meetingId: m.id, position: 0, title: "Budget" } });
  const attachment = await kit.db.meetingAttachment.create({
    data: { meetingId: m.id, kind: "link", status: "stored", url: "https://example.test/a", label: "A", addedByUserId: "alice" },
  });
  const file = await kit.db.meetingAttachment.create({
    data: { meetingId: m.id, kind: "file", status: "pending", name: "a.pdf", contentType: "application/pdf", sizeBytes: 10, objectKey: `meetings/${m.id}/attachments/a`, addedByUserId: "alice" },
  });
  await kit.db.meetingNote.create({ data: { meetingId: m.id, userId: "bob", content: { type: "doc" } } });
  const segment = await kit.db.transcriptSegment.create({ data: { meetingId: m.id, ordinal: 0, startMs: 0, endMs: 1000, speakerKey: "s1", text: "Hello" } });
  await kit.db.transcriptGap.create({ data: { meetingId: m.id, startMs: 2000, endMs: 3000 } });
  const summary = await kit.db.summary.create({
    data: { meetingId: m.id, authorUserId: "alice", template: {}, language: "en", status: "failed", attemptId: "a1", transcriptVersion: 0 },
  });
  const turn = await kit.db.conversationTurn.create({ data: { meetingId: m.id, userId: "bob", question: "Why?", status: "failed", transcriptVersion: 0 } });
  await kit.db.meetingUpload.create({ data: { meetingId: m.id, objectKey: `meetings/${m.id}/upload/x`, contentType: "audio/ogg", sizeBytes: 5 } });
  return { id: m.id, sessionId: session.id, pointId: point.id, attachmentId: attachment.id, fileId: file.id, segmentId: segment.id, summaryId: summary.id, turnId: turn.id };
}

/** Every row a write could add, change or remove, in a stable order. */
async function snapshot(id: string): Promise<string> {
  const where = { meetingId: id };
  const [meeting, ...rest] = await Promise.all([
    kit.db.meeting.findUnique({ where: { id } }),
    kit.db.recordingSession.findMany({ where, orderBy: { id: "asc" } }),
    kit.db.recordingChunk.findMany({ where, orderBy: { seq: "asc" } }),
    kit.db.meetingUpload.findMany({ where }),
    kit.db.meetingParticipant.findMany({ where, orderBy: { id: "asc" } }),
    kit.db.agendaPoint.findMany({ where, orderBy: { id: "asc" } }),
    kit.db.meetingAttachment.findMany({ where, orderBy: { id: "asc" } }),
    kit.db.meetingNote.findMany({ where, orderBy: { userId: "asc" } }),
    kit.db.transcriptSegment.findMany({ where, orderBy: { id: "asc" } }),
    kit.db.transcriptGap.findMany({ where, orderBy: { id: "asc" } }),
    kit.db.speakerLabel.findMany({ where, orderBy: { speakerKey: "asc" } }),
    kit.db.summary.findMany({ where, orderBy: { id: "asc" } }),
    kit.db.conversationTurn.findMany({ where, orderBy: { id: "asc" } }),
    kit.db.hostNotice.findMany({ where, orderBy: { seq: "asc" } }),
    kit.db.meetingJob.findMany({ where, orderBy: { id: "asc" } }),
    kit.db.aiRequest.count(),
  ]);
  return JSON.stringify([meeting, ...rest]);
}

type Seeded = Awaited<ReturnType<typeof seedCancelled>>;
interface WriteRoute {
  readonly name: string;
  readonly as: "alice" | "bob";
  readonly method: "POST" | "PUT" | "PATCH" | "DELETE";
  readonly path: (m: Seeded) => string;
  readonly body?: (m: Seeded) => unknown;
  readonly headers?: Record<string, string>;
}

const IF_MATCH = { "If-Match": '"1"' };
const IF_MATCH_0 = { "If-Match": '"0"' };

// One row per write route of the groups T9 names, each with a body that passes its schema, so the 409 is the guard's and
// not a 422 or a 428 in front of it. Creator-only routes as `alice`, shared ones (agenda, attachments, notes, summaries,
// conversation) as the participant `bob` too.
const ROUTES: readonly WriteRoute[] = [
  // capture
  { name: "recording start", as: "alice", method: "POST", path: (m) => `/meetings/${m.id}/recording/start` },
  { name: "chunk confirm", as: "alice", method: "POST", path: (m) => `/meetings/${m.id}/recording/chunks/0/confirm`, body: (m) => ({ sessionId: m.sessionId, durationMs: 1000 }) },
  { name: "chunk upload-url", as: "alice", method: "POST", path: (m) => `/meetings/${m.id}/recording/chunks/0/upload-url`, body: (m) => ({ sessionId: m.sessionId }) },
  { name: "heartbeat", as: "alice", method: "POST", path: (m) => `/meetings/${m.id}/recording/heartbeat`, body: (m) => ({ sessionId: m.sessionId, paused: false, capturedMs: 0 }) },
  { name: "recording stop", as: "alice", method: "POST", path: (m) => `/meetings/${m.id}/recording/stop`, body: (m) => ({ sessionId: m.sessionId, lastSeq: 0 }) },
  { name: "recording process", as: "alice", method: "POST", path: (m) => `/meetings/${m.id}/recording/process`, body: () => ({}) },
  { name: "recording discard", as: "alice", method: "POST", path: (m) => `/meetings/${m.id}/recording/discard`, body: () => ({}) },
  { name: "text", as: "alice", method: "PUT", path: (m) => `/meetings/${m.id}/text`, body: () => ({ text: "Some pasted text." }) },
  { name: "upload mint", as: "alice", method: "POST", path: (m) => `/meetings/${m.id}/upload`, body: () => ({ contentType: "audio/ogg", sizeBytes: 100 }) },
  { name: "upload confirm", as: "alice", method: "POST", path: (m) => `/meetings/${m.id}/upload/confirm`, body: () => ({}) },
  // agenda
  { name: "agenda put (creator)", as: "alice", method: "PUT", path: (m) => `/meetings/${m.id}/agenda`, body: () => ({ points: [{ title: "New" }] }), headers: IF_MATCH_0 },
  { name: "agenda put (participant)", as: "bob", method: "PUT", path: (m) => `/meetings/${m.id}/agenda`, body: () => ({ points: [{ title: "New" }] }), headers: IF_MATCH_0 },
  { name: "agenda covered", as: "bob", method: "PUT", path: (m) => `/meetings/${m.id}/agenda/points/${m.pointId}/covered`, body: () => ({ covered: true }) },
  // attachments
  { name: "attachment file", as: "alice", method: "POST", path: (m) => `/meetings/${m.id}/attachments/files`, body: () => ({ name: "b.pdf", contentType: "application/pdf", sizeBytes: 10 }) },
  { name: "attachment confirm", as: "alice", method: "POST", path: (m) => `/meetings/${m.id}/attachments/${m.fileId}/confirm`, body: () => ({}) },
  { name: "attachment link", as: "bob", method: "POST", path: (m) => `/meetings/${m.id}/attachments/links`, body: () => ({ url: "https://example.test/b", label: "B" }) },
  { name: "attachment delete", as: "bob", method: "DELETE", path: (m) => `/meetings/${m.id}/attachments/${m.attachmentId}` },
  // transcript
  { name: "segment edit", as: "alice", method: "PATCH", path: (m) => `/meetings/${m.id}/transcript/segments/${m.segmentId}`, body: () => ({ text: "Changed" }), headers: IF_MATCH },
  { name: "speaker label", as: "alice", method: "PUT", path: (m) => `/meetings/${m.id}/transcript/speakers/s1`, body: () => ({ text: "Mario" }) },
  { name: "speaker separate", as: "alice", method: "POST", path: (m) => `/meetings/${m.id}/transcript/speakers/s1/separate`, body: () => ({}) },
  { name: "gap dismiss", as: "alice", method: "POST", path: (m) => `/meetings/${m.id}/transcript/gaps/dismiss`, body: () => ({ startMs: 2000, endMs: 3000 }) },
  // summaries
  { name: "summary generate", as: "bob", method: "POST", path: (m) => `/meetings/${m.id}/summaries`, body: () => ({ templateId: "builtin:agenda" }) },
  { name: "summary regenerate", as: "alice", method: "POST", path: (m) => `/meetings/${m.id}/summaries/${m.summaryId}/regenerate`, body: () => ({}) },
  { name: "summary retry", as: "alice", method: "POST", path: (m) => `/meetings/${m.id}/summaries/${m.summaryId}/retry`, body: () => ({}) },
  { name: "summary edit", as: "alice", method: "PATCH", path: (m) => `/meetings/${m.id}/summaries/${m.summaryId}`, body: () => ({ sections: [{ heading: "H", body: "B" }] }), headers: IF_MATCH },
  { name: "summary delete", as: "alice", method: "DELETE", path: (m) => `/meetings/${m.id}/summaries/${m.summaryId}` },
  // conversation
  { name: "question ask", as: "bob", method: "POST", path: (m) => `/meetings/${m.id}/conversation/questions`, body: () => ({ question: "What was decided?" }) },
  { name: "question retry", as: "bob", method: "POST", path: (m) => `/meetings/${m.id}/conversation/questions/${m.turnId}/retry`, body: () => ({}) },
  { name: "conversation clear", as: "bob", method: "DELETE", path: (m) => `/meetings/${m.id}/conversation` },
  // notes
  { name: "notes put (first save)", as: "alice", method: "PUT", path: (m) => `/meetings/${m.id}/notes`, body: () => ({ content: { type: "doc", content: [] } }), headers: IF_MATCH_0 },
  { name: "notes put (update)", as: "bob", method: "PUT", path: (m) => `/meetings/${m.id}/notes`, body: () => ({ content: { type: "doc", content: [] } }), headers: IF_MATCH },
  // meetings: title, core, participants, consent
  { name: "title suggestion", as: "alice", method: "POST", path: (m) => `/meetings/${m.id}/title-suggestion`, body: () => ({}) },
  { name: "patch (title)", as: "alice", method: "PATCH", path: (m) => `/meetings/${m.id}`, body: () => ({ title: "Renamed" }) },
  { name: "patch (host)", as: "alice", method: "PATCH", path: (m) => `/meetings/${m.id}`, body: () => ({ host: null }) },
  { name: "participants", as: "alice", method: "PUT", path: (m) => `/meetings/${m.id}/participants`, body: () => ({ participants: [{ name: "Mario Rossi" }] }) },
  { name: "consent", as: "alice", method: "POST", path: (m) => `/meetings/${m.id}/consent`, body: () => ({ noticeVersion: "2026-11-05" }) },
];

describe("every write on a cancelled meeting is 409 meeting_cancelled and changes nothing (AC-4.7)", () => {
  it.each(ROUTES.map((r) => [r.name, r] as const))("%s", async (_name, route) => {
    const m = await seedCancelled();
    const before = await snapshot(m.id);
    const res = await kit.call(route.as, route.method, route.path(m), route.body?.(m), route.headers);
    expect({ status: res.status, code: (await json(res))["code"] }).toEqual({ status: 409, code: "meeting_cancelled" });
    expect(await snapshot(m.id)).toBe(before);
    // the storage and the host were not asked to do anything either
    expect(kit.storage.keys()).toEqual([]);
    expect(kit.fake.notices).toEqual([]);
  });

  it("covers every write route the meeting groups mount (a new route must be added to the table)", async () => {
    const { app } = kit;
    const groups = /^\/meetings\/\{id\}(\/(recording|text|upload|agenda|attachments|transcript|summaries|conversation|notes|title-suggestion|participants|consent))?/;
    const spec = (await (await app.request("/openapi.json")).json()) as { paths?: Record<string, Record<string, unknown>> };
    const OUT_OF_SCOPE = new Set([
      // personal filing, never a change to the meeting (AC-4.7 lists the groups above)
      "PUT /meetings/{id}/folder",
      "DELETE /meetings/{id}/folder",
      // retry of a failed processing / audio deletion / host notice: each already refuses a meeting that never started
      "POST /meetings/{id}/retry",
      "DELETE /meetings/{id}/audio",
      "POST /meetings/{id}/host-notice/retry",
      // the creator's own delete is allowed on a cancelled meeting
      "DELETE /meetings/{id}",
      // the scheduling routes: T19 / T20 own their cancelled behaviour (not_scheduled / already_cancelled)
      "PATCH /meetings/{id}/schedule",
      "POST /meetings/{id}/schedule",
      "POST /meetings/{id}/cancel",
    ]);
    const mounted: string[] = [];
    for (const [path, ops] of Object.entries(spec.paths ?? {})) {
      const normal = path.replace(/\{[^}/]+\}/g, (p) => (p === "{id}" ? "{id}" : "{x}"));
      if (!groups.test(normal)) continue;
      for (const method of Object.keys(ops)) {
        if (method === "get") continue;
        const key = `${method.toUpperCase()} ${normal}`;
        if (!OUT_OF_SCOPE.has(key)) mounted.push(key);
      }
    }
    const covered = new Set(
      ROUTES.map((r) => {
        const m = { id: "{id}", sessionId: "{x}", pointId: "{x}", attachmentId: "{x}", fileId: "{x}", segmentId: "{x}", summaryId: "{x}", turnId: "{x}" } satisfies Seeded;
        return `${r.method} ${r.path(m).replace(/\/\d+\//, "/{x}/").replace(/\/speakers\/s1/, "/speakers/{x}")}`;
      }),
    );
    // POST /meetings/{id}/schedule-style routes of later tasks live outside these groups; only compare what T9 owns.
    expect(mounted.length).toBeGreaterThan(30);
    expect(mounted.filter((key) => !covered.has(key)).sort()).toEqual([]);
  });

  it("answers 409 before a 428, a 422 or a 404 that would also apply to the request", async () => {
    const m = await seedCancelled();
    // no If-Match at all
    expect((await json(await kit.call("alice", "PUT", `/meetings/${m.id}/agenda`, { points: [] })))["code"]).toBe("meeting_cancelled");
    expect((await json(await kit.call("alice", "PUT", `/meetings/${m.id}/notes`, { content: { type: "doc" } })))["code"]).toBe("meeting_cancelled");
    // an item that does not exist
    expect((await json(await kit.call("alice", "DELETE", `/meetings/${m.id}/summaries/nope`)))["code"]).toBe("meeting_cancelled");
    expect((await json(await kit.call("alice", "DELETE", `/meetings/${m.id}/attachments/nope`)))["code"]).toBe("meeting_cancelled");
    expect((await json(await kit.call("alice", "PUT", `/meetings/${m.id}/agenda/points/nope/covered`, { covered: true })))["code"]).toBe("meeting_cancelled");
  });
});

describe("who still gets which answer (visibility and the creator gate come first)", () => {
  it("a stranger still gets the identical 404, never the 409", async () => {
    const m = await seedCancelled({ hostVisible: false, hostApp: null, hostEntityType: null, hostEntityId: null });
    const missing = await kit.call("dave", "PUT", `/meetings/nope/notes`, { content: { type: "doc" } }, IF_MATCH_0);
    for (const [method, path, body, headers] of [
      ["PUT", `/meetings/${m.id}/notes`, { content: { type: "doc" } }, IF_MATCH_0],
      ["PUT", `/meetings/${m.id}/agenda`, { points: [] }, IF_MATCH_0],
      ["POST", `/meetings/${m.id}/summaries`, { templateId: "builtin:agenda" }, undefined],
    ] as const) {
      const res = await kit.call("dave", method, path, body, headers);
      expect(res.status).toBe(404);
      const unknown = path.replace(m.id, "nope");
      // byte-identical to a meeting that does not exist, apart from the request path the problem echoes
      expect((await res.text()).replace(path, "<path>")).toBe((await (await kit.call("dave", method, unknown, body, headers)).text()).replace(unknown, "<path>"));
    }
    expect(missing.status).toBe(404);
  });

  it("a participant on a creator-only route still gets creator_only, not meeting_cancelled", async () => {
    const m = await seedCancelled();
    const res = await kit.call("bob", "PATCH", `/meetings/${m.id}`, { title: "Mine now" });
    expect({ status: res.status, code: (await json(res))["code"] }).toEqual({ status: 403, code: "creator_only" });
  });

  it("a host reader cannot write either: the shared routes refuse her as before", async () => {
    const m = await seedCancelled();
    const res = await kit.call("carol", "PUT", `/meetings/${m.id}/agenda`, { points: [] }, IF_MATCH_0);
    expect(res.status).toBe(403);
  });
});

describe("what a cancelled meeting still allows", () => {
  it("the creator, an Operai participant and a host reader still read it (200)", async () => {
    const m = await seedCancelled();
    for (const who of ["alice", "bob", "carol"]) {
      const res = await kit.call(who, "GET", `/meetings/${m.id}`);
      expect(res.status).toBe(200);
      const body = await json(res);
      expect(body).toMatchObject({ id: m.id, status: "cancelled", cancelled: { at: CANCELLED_AT.toISOString(), via: "creator" }, durationMs: null });
    }
    // and the readable sub-resources
    for (const path of ["agenda", "attachments", "transcript", "summaries", "notes", "conversation"]) {
      expect((await kit.call("alice", "GET", `/meetings/${m.id}/${path}`)).status).toBe(200);
    }
  });

  it("a stranger still cannot read it", async () => {
    const m = await seedCancelled({ hostVisible: false });
    expect((await kit.call("dave", "GET", `/meetings/${m.id}`)).status).toBe(404);
  });

  it("the view's can.* is false for everyone, except the creator's deleteMeeting", async () => {
    const m = await seedCancelled();
    const flags = async (who: string) => Object.entries((await json(await kit.call(who, "GET", `/meetings/${m.id}`)))["can"] as Record<string, boolean>);
    const aliceOn = (await flags("alice")).filter(([, on]) => on).map(([flag]) => flag);
    expect(aliceOn).toEqual(["deleteMeeting"]);
    for (const who of ["bob", "carol"]) expect((await flags(who)).filter(([, on]) => on)).toEqual([]);
  });

  it("the agenda and attachment lists hint can.edit false", async () => {
    const m = await seedCancelled();
    for (const who of ["alice", "bob"]) {
      expect((await json(await kit.call(who, "GET", `/meetings/${m.id}/agenda`)))["can"]).toEqual({ edit: false });
      expect((await json(await kit.call(who, "GET", `/meetings/${m.id}/attachments`)))["can"]).toEqual({ edit: false });
    }
  });

  it("the creator deletes it (204) and it is gone", async () => {
    const m = await seedCancelled();
    expect((await kit.call("bob", "DELETE", `/meetings/${m.id}`)).status).toBe(403);
    expect((await kit.call("alice", "DELETE", `/meetings/${m.id}`)).status).toBe(204);
    expect((await kit.call("alice", "GET", `/meetings/${m.id}`)).status).toBe(404);
    expect(await kit.db.meeting.count({ where: { id: m.id } })).toBe(0);
  });

  it("is listed under status=cancelled for its creator and its participant, and only there", async () => {
    const m = await seedCancelled();
    const live = await kit.db.meeting.create({
      data: { title: "Live", format: "online", startsAt: new Date("2026-12-02T09:00:00.000Z"), language: "en", source: "recorded", status: "draft", creatorUserId: "alice" },
    });
    for (const who of ["alice", "bob"]) {
      const body = await json(await kit.call(who, "GET", "/meetings?status=cancelled"));
      expect(body["items"].map((i: { id: string }) => i.id)).toEqual([m.id]);
      expect(body["items"][0]["status"]).toBe("cancelled");
    }
    expect((await json(await kit.call("alice", "GET", "/meetings?status=draft")))["items"].map((i: { id: string }) => i.id)).toEqual([live.id]);
  });
});

describe("assertNotCancelled", () => {
  it("passes for every other status, 409 for cancelled, the identical 404 for a missing meeting", async () => {
    const m = await seedCancelled();
    await expect(assertNotCancelled(kit.db, m.id)).rejects.toMatchObject({ status: 409, code: "meeting_cancelled" });
    await expect(assertNotCancelled(kit.db, "nope")).rejects.toMatchObject({ status: 404 });
    for (const status of ["draft", "recording", "processing", "ready", "failed"] as const) {
      await kit.db.$executeRawUnsafe(`UPDATE "meeting" SET "status" = '${status}', "cancelledAt" = NULL, "cancelledVia" = NULL WHERE "id" = $1`, m.id);
      await expect(assertNotCancelled(kit.db, m.id)).resolves.toBeUndefined();
    }
  });
});
