/**
 * `PUT`/`DELETE /system/v1/task-meetings/{meetingId}` (specs/20261126-meeting-scheduling T34; AC-6.6, AC-6.7, AC-6.8, AC-10.2; plan § Tasks):
 * meetings-api's outbox files the line a task shows for a meeting planned from it. Real Postgres (`activities_test`) and the ASSEMBLED
 * app; the service JWTs are signed with a key whose JWKS is injected into the middleware, so no live `auth` is needed.
 *
 * The contract: PUT creates the line, a lower or equal seq is `applied: false`, DELETE tombstones and a later PUT cannot resurrect,
 * a deleted task or a non-task is `applied: false` and settled (200, nothing written), and only `system:meetings-api` with the
 * `task-meetings.write` scope is a credential.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { TEST_ISSUER } from "../test-support/testAuth";
import { app, bearerOf, db, env, hosts, resetWorld } from "../test-support/world";
import { __setDefaultJwksForTests } from "../auth/systemAuth.middleware";

const SERVICE_AUD = "operai-task-meetings-test";
const KID = "svc-task-meetings-kid";
const SCOPE = "task-meetings.write";
const MEETINGS = "system:meetings-api";

let signingKey: CryptoKey;
let otherKey: CryptoKey;
let previousJwks: ReturnType<typeof __setDefaultJwksForTests>;
let previousAudience: string | undefined;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  signingKey = pair.privateKey;
  otherKey = (await generateKeyPair("RS256")).privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: KID, alg: "RS256", use: "sig" };
  previousJwks = __setDefaultJwksForTests(createLocalJWKSet({ keys: [jwk] }));
  previousAudience = env.SERVICE_AUDIENCE;
  env.SERVICE_AUDIENCE = SERVICE_AUD;
});
afterAll(() => {
  __setDefaultJwksForTests(previousJwks);
  if (previousAudience === undefined) delete env.SERVICE_AUDIENCE;
  else env.SERVICE_AUDIENCE = previousAudience;
});
beforeEach(async () => {
  await resetWorld();
  await db.taskMeetingState.deleteMany();
});

const serviceJwt = (o: { sub?: string; scope?: string | null; aud?: string; exp?: string; signer?: CryptoKey } = {}) =>
  new SignJWT(o.scope === null ? {} : { scope: o.scope ?? SCOPE })
    .setProtectedHeader({ alg: "RS256", kid: KID })
    .setIssuedAt()
    .setIssuer(TEST_ISSUER)
    .setSubject(o.sub ?? MEETINGS)
    .setAudience(o.aud ?? SERVICE_AUD)
    .setExpirationTime(o.exp ?? "5m")
    .sign(o.signer ?? signingKey);

async function sys(method: string, path: string, opts: { body?: unknown; token?: string | null | undefined } = {}) {
  const headers: Record<string, string> = {};
  const token = opts.token === undefined ? await serviceJwt() : opts.token;
  if (token !== null) headers["Authorization"] = `Bearer ${token}`;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  const res = await app.request(path, { method, headers, ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}) });
  const text = await res.text();
  return { status: res.status, text, json: text ? (JSON.parse(text) as any) : undefined };
}

const put = (meetingId: string, body: Record<string, unknown>) => sys("PUT", `/system/v1/task-meetings/${meetingId}`, { body });
const del = (meetingId: string, seq: number | string) => sys("DELETE", `/system/v1/task-meetings/${meetingId}?seq=${seq}`);

const START = "2026-12-03T09:00:00.000Z";
const line = (taskId: string, seq: number, extra: Record<string, unknown> = {}) => ({ seq, taskId, plannedStart: START, cancelled: false, ...extra });

async function seedTask(over: Record<string, unknown> = {}) {
  return db.activity.create({
    data: {
      kind: "pre_sales",
      type: "task",
      hostApp: "crm",
      hostType: "company",
      hostId: "co-seed",
      subject: "A task",
      occurredAt: new Date("2026-11-01T09:00:00Z"),
      authorUserId: "user-consultant",
      assigneeUserId: "user-tech",
      ...over,
    } as never,
  });
}

const lines = (taskId?: string) =>
  db.taskScheduledMeeting.findMany({ ...(taskId ? { where: { taskId } } : {}), orderBy: { meetingId: "asc" } });

describe("the credential: only meetings-api with task-meetings.write", () => {
  const routes: Array<[string, string, unknown]> = [
    ["PUT", "/system/v1/task-meetings/m1", line("t1", 1)],
    ["DELETE", "/system/v1/task-meetings/m1?seq=1", undefined],
  ];
  const credentials: Array<[string, () => Promise<string | null>]> = [
    ["no credential", async () => null],
    ["a user JWT", async () => (await bearerOf("alice")).slice("Bearer ".length)],
    ["the user audience", () => serviceJwt({ aud: "operai-suite" })],
    ["no scope", () => serviceJwt({ scope: null })],
    ["another scope", () => serviceJwt({ scope: "notifications.push" })],
    ["crm-api's scope", () => serviceJwt({ scope: "activities.write" })],
    ["crm-api with this scope", () => serviceJwt({ sub: "system:crm-api" })],
    ["another system sub", () => serviceJwt({ sub: "system:estimai-api" })],
    ["a non-system sub", () => serviceJwt({ sub: "user-alice" })],
    ["an expired token", () => serviceJwt({ exp: "-1m" })],
    ["a token signed with another key", () => serviceJwt({ signer: otherKey })],
    ["garbage", async () => "not-a-jwt"],
  ];

  for (const [method, path, body] of routes) {
    it(`${method} ${path}: every wrong credential is the same 401 and nothing changes`, async () => {
      const task = await seedTask();
      const bodies = new Set<string>();
      for (const [label, make] of credentials) {
        const res = await sys(method, path, { token: await make(), body: body === undefined ? undefined : line(task.id, 1) });
        expect({ credential: label, status: res.status }).toEqual({ credential: label, status: 401 });
        bodies.add(res.text);
      }
      expect(bodies.size).toBe(1);
      expect(await lines()).toEqual([]);
      expect(await db.taskMeetingState.count()).toBe(0);
    });
  }

  it("the valid credential is not refused (so the 401s are not vacuous)", async () => {
    const task = await seedTask();
    expect((await put("m1", line(task.id, 1))).status).toBe(200);
    expect((await del("m1", 2)).status).toBe(200);
  });

  it("with SERVICE_AUDIENCE unset every call is a 401 (fail closed)", async () => {
    const before = env.SERVICE_AUDIENCE;
    delete env.SERVICE_AUDIENCE;
    try {
      const task = await seedTask();
      expect((await put("m1", line(task.id, 1))).status).toBe(401);
    } finally {
      env.SERVICE_AUDIENCE = before;
    }
  });
});

describe("PUT /system/v1/task-meetings/{meetingId}", () => {
  it("creates the line, with no title anywhere in the row, and records the seq", async () => {
    const task = await seedTask();
    const res = await put("m1", line(task.id, 1));
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ applied: true });
    expect(await lines()).toMatchObject([{ meetingId: "m1", taskId: task.id, plannedStart: new Date(START), cancelled: false }]);
    expect(await db.taskMeetingState.findUnique({ where: { meetingId: "m1" } })).toMatchObject({ lastSeq: 1, deleted: false });
    // activities-api stores no title for it (A1): neither column exists
    const columns = await db.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns WHERE table_name IN ('task_scheduled_meeting', 'task_meeting_state')`;
    expect(columns.map((c) => c.column_name).filter((n) => /title|subject|name|link|href/i.test(n))).toEqual([]);
  });

  it("a newer seq moves it and cancels it; a lower or equal seq changes nothing", async () => {
    const task = await seedTask();
    await put("m1", line(task.id, 5));

    for (const seq of [5, 4, 0]) {
      const stale = await put("m1", line(task.id, seq, { plannedStart: "2027-01-01T00:00:00Z", cancelled: true }));
      expect({ seq, ...stale.json }).toEqual({ seq, applied: false });
    }
    expect(await lines()).toMatchObject([{ plannedStart: new Date(START), cancelled: false }]);

    const moved = await put("m1", line(task.id, 6, { plannedStart: "2026-12-04T15:30:00+01:00" }));
    expect(moved.json).toEqual({ applied: true });
    const cancelled = await put("m1", line(task.id, 7, { plannedStart: "2026-12-04T15:30:00+01:00", cancelled: true }));
    expect(cancelled.json).toEqual({ applied: true });
    expect(await lines()).toMatchObject([{ plannedStart: new Date("2026-12-04T14:30:00Z"), cancelled: true }]);
    expect((await db.taskMeetingState.findUnique({ where: { meetingId: "m1" } }))?.lastSeq).toBe(7);
  });

  it("a repeated delivery is harmless", async () => {
    const task = await seedTask();
    expect((await put("m1", line(task.id, 1))).json).toEqual({ applied: true });
    expect((await put("m1", line(task.id, 1))).json).toEqual({ applied: false });
    expect(await lines()).toHaveLength(1);
  });

  it("two meetings from one task are two lines", async () => {
    const task = await seedTask();
    await put("m1", line(task.id, 1));
    await put("m2", line(task.id, 1, { plannedStart: "2026-12-01T09:00:00Z" }));
    expect((await lines(task.id)).map((l) => l.meetingId)).toEqual(["m1", "m2"]);
  });

  it("the task of a meeting never changes: a later seq naming another task keeps the first", async () => {
    const a = await seedTask();
    const b = await seedTask();
    await put("m1", line(a.id, 1));
    await put("m1", line(b.id, 2, { cancelled: true }));
    expect(await lines()).toMatchObject([{ taskId: a.id, cancelled: true }]);
  });

  it("an unknown task is applied: false and settled, with nothing written (not even the seq)", async () => {
    const res = await put("m1", line("no-such-task", 1));
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ applied: false });
    expect(await lines()).toEqual([]);
    expect(await db.taskMeetingState.count()).toBe(0);
  });

  it("a task deleted after its line was filed takes the line with it, and a later PUT is applied: false", async () => {
    const task = await seedTask();
    await put("m1", line(task.id, 1));
    await db.activity.delete({ where: { id: task.id } });
    expect(await lines()).toEqual([]);
    expect((await put("m1", line(task.id, 2))).json).toEqual({ applied: false });
    expect(await lines()).toEqual([]);
  });

  it("a non-task (note, call, email, meeting) is applied: false and nothing is written", async () => {
    for (const type of ["note", "call", "email"] as const) {
      const row = await seedTask({ type, assigneeUserId: null });
      expect((await put(`m-${type}`, line(row.id, 1))).json).toEqual({ applied: false });
    }
    const meeting = await seedTask({ type: "meeting", assigneeUserId: null, meetingId: "mtg-1" });
    expect((await put("m-meeting", line(meeting.id, 1))).json).toEqual({ applied: false });
    expect(await lines()).toEqual([]);
    expect(await db.taskMeetingState.count()).toBe(0);
  });

  it("a project task carries its line and nothing is asked of, or written to, any host", async () => {
    const task = await seedTask({ kind: "operational", hostApp: "projects", hostType: "project", hostId: "pr-1" });
    expect((await put("m1", line(task.id, 1))).json).toEqual({ applied: true });
    expect(await lines(task.id)).toHaveLength(1);
    expect(hosts.crm.resolves).toHaveLength(0);
    expect(hosts.projects.resolves).toHaveLength(0);
  });

  it("refuses a malformed body with 422 and writes nothing", async () => {
    const task = await seedTask();
    const bad: Array<[string, Record<string, unknown>]> = [
      ["a title", line(task.id, 1, { title: "Kick-off" })],
      ["an unknown key", line(task.id, 1, { extra: true })],
      ["a negative seq", line(task.id, -1)],
      ["a fractional seq", line(task.id, 1.5)],
      ["a seq over INT4", line(task.id, 2_147_483_648)],
      ["a bad date", line(task.id, 1, { plannedStart: "tomorrow" })],
      ["a date without offset", line(task.id, 1, { plannedStart: "2026-12-03T09:00:00" })],
      ["a non-boolean cancelled", line(task.id, 1, { cancelled: "no" })],
      ["a missing task", { seq: 1, plannedStart: START, cancelled: false }],
      ["an empty task id", line("", 1)],
    ];
    for (const [label, body] of bad) {
      const res = await put("m1", body);
      expect({ label, status: res.status }).toEqual({ label, status: 422 });
    }
    expect(await lines()).toEqual([]);
    expect(await db.taskMeetingState.count()).toBe(0);
  });

  it("concurrent deliveries of one meeting: the highest seq wins, whatever the order", async () => {
    const task = await seedTask();
    const results = await Promise.all(
      [3, 1, 4, 2].map((seq) => put("m1", line(task.id, seq, { plannedStart: `2026-12-0${seq}T09:00:00Z` }))),
    );
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(await lines()).toMatchObject([{ plannedStart: new Date("2026-12-04T09:00:00Z") }]);
    expect((await db.taskMeetingState.findUnique({ where: { meetingId: "m1" } }))?.lastSeq).toBe(4);
  });
});

describe("DELETE /system/v1/task-meetings/{meetingId}?seq=", () => {
  it("removes the line and tombstones it; a repeat is applied: false", async () => {
    const task = await seedTask();
    await put("m1", line(task.id, 1));
    const res = await del("m1", 2);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ applied: true });
    expect(await lines()).toEqual([]);
    expect(await db.taskMeetingState.findUnique({ where: { meetingId: "m1" } })).toMatchObject({ lastSeq: 2, deleted: true });
    expect((await del("m1", 3)).json).toEqual({ applied: false });
    // the task itself is untouched
    expect(await db.activity.count({ where: { id: task.id } })).toBe(1);
  });

  it("a later PUT cannot resurrect it, whatever its seq", async () => {
    const task = await seedTask();
    await put("m1", line(task.id, 1));
    await del("m1", 5);
    for (const seq of [1, 5, 6, 1000]) {
      expect({ seq, ...(await put("m1", line(task.id, seq))).json }).toEqual({ seq, applied: false });
    }
    expect(await lines()).toEqual([]);
  });

  it("a DELETE that arrives before any PUT tombstones the meeting: the late PUT is dropped", async () => {
    const task = await seedTask();
    expect((await del("m1", 2)).json).toEqual({ applied: true });
    expect((await put("m1", line(task.id, 1))).json).toEqual({ applied: false });
    expect(await lines()).toEqual([]);
  });

  it("a stale DELETE (seq <= lastSeq) keeps the line", async () => {
    const task = await seedTask();
    await put("m1", line(task.id, 4));
    for (const seq of [4, 3, 0]) expect((await del("m1", seq)).json).toEqual({ applied: false });
    expect(await lines()).toHaveLength(1);
  });

  it("deleting one meeting leaves the task's other lines", async () => {
    const task = await seedTask();
    await put("m1", line(task.id, 1));
    await put("m2", line(task.id, 1));
    await del("m1", 2);
    expect((await lines(task.id)).map((l) => l.meetingId)).toEqual(["m2"]);
  });

  it("a deleted task is not an error: applied true (tombstone) and still 200", async () => {
    const res = await del("m-orphan", 1);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ applied: true });
  });

  it("refuses a missing, negative or non-numeric seq with 422", async () => {
    for (const seq of ["", "-1", "abc", "1.5", "2147483648"]) {
      const res = await del("m1", seq);
      expect({ seq, status: res.status }).toEqual({ seq, status: 422 });
    }
    expect((await sys("DELETE", "/system/v1/task-meetings/m1")).status).toBe(422);
    expect(await db.taskMeetingState.count()).toBe(0);
  });
});
