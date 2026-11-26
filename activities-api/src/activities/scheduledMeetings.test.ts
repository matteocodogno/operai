/**
 * `scheduledMeetings` on every task view (specs/20261126-meeting-scheduling T34; AC-6.6, AC-6.7, AC-6.8, AC-10.2, A1):
 * `[{ meetingId, plannedStart, cancelled }]`, in planned order, to EVERY reader of the task, and NO title anywhere.
 * Real Postgres and the ASSEMBLED app; the lines are filed through the system route (meetings-api's call) where the
 * point is the whole chain, and straight into the table where a test needs exact control of the order.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { TEST_ISSUER } from "../test-support/testAuth";
import { app, call, db, env, hosts, makeCompany, makeProject, resetWorld } from "../test-support/world";
import { __setDefaultJwksForTests } from "../auth/systemAuth.middleware";

const SERVICE_AUD = "operai-scheduled-meetings-test";
const KID = "svc-scheduled-meetings-kid";

let signingKey: CryptoKey;
let previousJwks: ReturnType<typeof __setDefaultJwksForTests>;
let previousAudience: string | undefined;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  signingKey = pair.privateKey;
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

const meetingsApi = () =>
  new SignJWT({ scope: "task-meetings.write" })
    .setProtectedHeader({ alg: "RS256", kid: KID })
    .setIssuedAt()
    .setIssuer(TEST_ISSUER)
    .setSubject("system:meetings-api")
    .setAudience(SERVICE_AUD)
    .setExpirationTime("5m")
    .sign(signingKey);

async function fileLine(meetingId: string, taskId: string, plannedStart: string, seq = 1, cancelled = false) {
  const res = await app.request(`/system/v1/task-meetings/${meetingId}`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${await meetingsApi()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ seq, taskId, plannedStart, cancelled }),
  });
  expect(await res.json()).toEqual({ applied: true });
}

async function seedTask(host: { app: "crm" | "projects"; id: string }, over: Record<string, unknown> = {}) {
  const crm = host.app === "crm";
  return db.activity.create({
    data: {
      kind: crm ? "pre_sales" : "operational",
      type: "task",
      hostApp: host.app,
      hostType: crm ? "company" : "project",
      hostId: host.id,
      subject: "Prepare the demo",
      occurredAt: new Date("2026-11-01T09:00:00Z"),
      authorUserId: "user-consultant",
      assigneeUserId: "user-consultant",
      ...over,
    } as never,
  });
}

/** Every key at every depth of a value, to prove a key is nowhere in it. */
function deepKeys(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((v) => deepKeys(v, out));
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.add(k);
      deepKeys(v, out);
    }
  }
  return out;
}

const PLANNED = ["m-late", "m-early", "m-mid"];

/** A task with three meetings filed out of order; returns the task. */
async function taskWithThreeMeetings(host: { app: "crm" | "projects"; id: string }) {
  const task = await seedTask(host);
  await fileLine("m-late", task.id, "2026-12-20T09:00:00Z");
  await fileLine("m-early", task.id, "2026-12-01T09:00:00Z");
  await fileLine("m-mid", task.id, "2026-12-10T09:00:00Z", 1, true);
  return task;
}

const EXPECTED = [
  { meetingId: "m-early", plannedStart: "2026-12-01T09:00:00.000Z", cancelled: false },
  { meetingId: "m-mid", plannedStart: "2026-12-10T09:00:00.000Z", cancelled: true },
  { meetingId: "m-late", plannedStart: "2026-12-20T09:00:00.000Z", cancelled: false },
];

const the = (res: { json: { items: Array<{ id: string }> } }, id: string) => (res.json.items.find((i) => i.id === id) as any).scheduledMeetings;

describe("a CRM task's lines (GET /activities, GET /tasks)", () => {
  it("two or more meetings from one task come back as separate entries in planned order, no title key anywhere", async () => {
    const co = makeCompany();
    const task = await taskWithThreeMeetings({ app: "crm", id: co.id });
    expect(PLANNED).toHaveLength(3);

    const list = await call("GET", `/activities?companyId=${co.id}`, { as: "consultant" });
    expect(list.status).toBe(200);
    expect(the(list, task.id)).toEqual(EXPECTED);

    const tasks = await call("GET", "/tasks?kind=pre_sales", { as: "consultant" });
    expect(the(tasks, task.id)).toEqual(EXPECTED);

    // deep-key assertion: nothing but the three keys, so no title, subject, name, href or link
    for (const lines of [the(list, task.id), the(tasks, task.id)]) {
      expect([...deepKeys(lines)].sort()).toEqual(["cancelled", "meetingId", "plannedStart"]);
    }
  });

  it("two meetings at the same instant keep a stable order (by id)", async () => {
    const co = makeCompany();
    const task = await seedTask({ app: "crm", id: co.id });
    await fileLine("m-b", task.id, "2026-12-01T09:00:00Z");
    await fileLine("m-a", task.id, "2026-12-01T09:00:00Z");
    const list = await call("GET", `/activities?companyId=${co.id}`, { as: "consultant" });
    expect(the(list, task.id).map((l: { meetingId: string }) => l.meetingId)).toEqual(["m-a", "m-b"]);
  });

  it("a task with no meeting has an empty array, and so does everything that is not a task", async () => {
    const co = makeCompany();
    const task = await seedTask({ app: "crm", id: co.id });
    const note = await call("POST", "/activities", { as: "consultant", body: { type: "note", subject: "x", companyId: co.id } });
    const created = await call("POST", "/activities", { as: "consultant", body: { type: "task", subject: "Fresh", companyId: co.id } });
    expect(note.status).toBe(201);
    expect(note.json.scheduledMeetings).toEqual([]);
    expect(created.json.scheduledMeetings).toEqual([]);
    const list = await call("GET", `/activities?companyId=${co.id}`, { as: "consultant" });
    expect(the(list, task.id)).toEqual([]);
    expect(list.json.items.every((i: any) => Array.isArray(i.scheduledMeetings))).toBe(true);
  });

  it("an activity write answers the view with the lines (PATCH, start, complete)", async () => {
    const co = makeCompany();
    const task = await taskWithThreeMeetings({ app: "crm", id: co.id });
    const patched = await call("PATCH", `/activities/${task.id}`, { as: "consultant", body: { subject: "Renamed" } });
    expect(patched.status).toBe(200);
    expect(patched.json.scheduledMeetings).toEqual(EXPECTED);
    const started = await call("POST", `/activities/${task.id}/start`, { as: "consultant" });
    expect(started.json.scheduledMeetings).toEqual(EXPECTED);
    const completed = await call("POST", `/activities/${task.id}/complete`, { as: "consultant" });
    expect(completed.json.scheduledMeetings).toEqual(EXPECTED);
  });

  it("every reader of the task sees the date-times, including one who may not read its details (A1)", async () => {
    const co = makeCompany();
    const task = await seedTask({ app: "crm", id: co.id }, { detailsVisibility: "author", description: { type: "doc", content: [] } });
    await fileLine("m1", task.id, "2026-12-01T09:00:00Z");

    const author = await call("GET", `/activities?companyId=${co.id}`, { as: "consultant" });
    expect(the(author, task.id)).toHaveLength(1);
    const other = await call("GET", `/activities?companyId=${co.id}`, { as: "colleague" });
    expect(other.status).toBe(200);
    const row = other.json.items.find((i: any) => i.id === task.id);
    expect(row.detailsHidden).toBe(true);
    expect(row.scheduledMeetings).toEqual([{ meetingId: "m1", plannedStart: "2026-12-01T09:00:00.000Z", cancelled: false }]);
    expect([...deepKeys(row.scheduledMeetings)]).not.toContain("title");
  });

  it("the by-ids read (GET /activities?ids=) carries them too", async () => {
    const co = makeCompany();
    const task = await taskWithThreeMeetings({ app: "crm", id: co.id });
    const res = await call("GET", `/activities?ids=${task.id}`, { as: "consultant" });
    expect(the(res, task.id)).toEqual(EXPECTED);
  });

  it("a deleted meeting's line is gone from the task; the others stay", async () => {
    const co = makeCompany();
    const task = await taskWithThreeMeetings({ app: "crm", id: co.id });
    const res = await app.request("/system/v1/task-meetings/m-mid?seq=2", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${await meetingsApi()}` },
    });
    expect(await res.json()).toEqual({ applied: true });
    const list = await call("GET", `/activities?companyId=${co.id}`, { as: "consultant" });
    expect(the(list, task.id).map((l: { meetingId: string }) => l.meetingId)).toEqual(["m-early", "m-late"]);
  });
});

describe("a project task's lines (GET /tasks?projectId=, My tasks)", () => {
  it("a project task carries its lines on the project card and in My tasks, and nothing is written to projects-api", async () => {
    const pr = makeProject("Rollout");
    const task = await seedTask({ app: "projects", id: pr.id }, { assigneeUserId: "user-pm", authorUserId: "user-pm" });
    await fileLine("m-late", task.id, "2026-12-20T09:00:00Z");
    await fileLine("m-early", task.id, "2026-12-01T09:00:00Z");

    const card = await call("GET", `/tasks?projectId=${pr.id}`, { as: "viewer" });
    expect(card.status).toBe(200);
    expect(the(card, task.id).map((l: { meetingId: string }) => l.meetingId)).toEqual(["m-early", "m-late"]);
    expect([...deepKeys(the(card, task.id))].sort()).toEqual(["cancelled", "meetingId", "plannedStart"]);

    const mine = await call("GET", "/tasks?kind=all&assignee=me", { as: "pm" });
    expect(mine.status).toBe(200);
    expect(the(mine, task.id).map((l: { meetingId: string }) => l.meetingId)).toEqual(["m-early", "m-late"]);

    // the line lives only here: the project host was only ever asked to resolve and read, never to write a record
    expect(hosts.projects.resolves.length).toBeGreaterThan(0);
    expect(hosts.projects.resolves.every((r: unknown) => !JSON.stringify(r).includes("m-early"))).toBe(true);
  });

  it("My tasks across both tools carries each task's own lines", async () => {
    const co = makeCompany();
    const pr = makeProject("Rollout");
    const crmTask = await seedTask({ app: "crm", id: co.id }, { assigneeUserId: "user-alice" });
    const projTask = await seedTask({ app: "projects", id: pr.id }, { assigneeUserId: "user-alice" });
    await fileLine("m-crm", crmTask.id, "2026-12-02T09:00:00Z");
    await fileLine("m-proj", projTask.id, "2026-12-03T09:00:00Z");

    const mine = await call("GET", "/tasks?kind=all&assignee=me", { as: "alice" });
    expect(mine.status).toBe(200);
    expect(the(mine, crmTask.id).map((l: { meetingId: string }) => l.meetingId)).toEqual(["m-crm"]);
    expect(the(mine, projTask.id).map((l: { meetingId: string }) => l.meetingId)).toEqual(["m-proj"]);
  });
});
