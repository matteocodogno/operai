/**
 * A project's service desk: read and activation (specs/20261221-service-desk T6; AC-1.1, AC-1.3, AC-1.4, AC-1.6, P9, P10).
 * Runs the ASSEMBLED app against the `*_test` database; auth, the teams read and the CRM are the fakes of
 * test-support/world.ts. Projects and desks are seeded straight in the database.
 */
import { beforeEach, describe, expect, it } from "bun:test";
import { attachTeam, authSystem, call, crm, db, makeTeam, resetWorld, teamsAuth, type PersonaName } from "../test-support/world";
import type { Prisma } from "../lib/generated/prisma/client";

beforeEach(async () => {
  await resetWorld();
});

/** A client project of wellD CH, straight in the database. */
const seed = (over: Partial<Prisma.ProjectUncheckedCreateInput> = {}) =>
  db.project.create({
    data: {
      name: "Client project",
      type: "fixed_price",
      entity: "welld_ch",
      companyId: "co-acme",
      projectManagerId: "user-pm-ch",
      createdById: "user-pm-ch",
      ...over,
    },
  });

const seedDesk = (projectId: string, over: Partial<Prisma.ServiceDeskUncheckedCreateInput> = {}) =>
  db.serviceDesk.create({ data: { projectId, defaultAssigneeId: "user-pm-ch", createdById: "user-pm-ch", ...over } });

const activate = (projectId: string, body: unknown = { defaultAssigneeId: "user-pm-ch" }, as: PersonaName | null = "pmCh") =>
  call("POST", `/projects/${projectId}/desk`, { as, body });
const read = (projectId: string, as: PersonaName | null = "viewer") => call("GET", `/projects/${projectId}/desk`, { as });
const deskCount = () => db.serviceDesk.count();
/** Zeroes the fakes' call counters, to assert what a request did and did not call. */
const resetCounters = () => {
  teamsAuth.calls = 0;
  crm.calls = 0;
  authSystem.tokenCalls = 0;
};

describe("POST /projects/{id}/desk (AC-1.1)", () => {
  it("activates a desk on a client project: 201 active, the assignee stored, ETag \"1\", the view's shape", async () => {
    const project = await seed();
    const res = await activate(project.id);
    expect(res.status).toBe(201);
    expect(res.headers.get("ETag")).toBe('"1"');
    expect(res.json).toMatchObject({
      projectId: project.id,
      active: true,
      deactivatedAt: null,
      defaultAssignee: { id: "user-pm-ch", name: "Name of user-pm-ch", onProject: true },
      guests: [],
      version: 1,
      may: { manage: true },
    });
    expect(typeof res.json.id).toBe("string");
    expect(typeof res.json.activatedAt).toBe("string");
    const row = await db.serviceDesk.findUniqueOrThrow({ where: { projectId: project.id } });
    expect(row).toMatchObject({ active: true, defaultAssigneeId: "user-pm-ch", createdById: "user-pm-ch", version: 1 });
  });

  it("takes a listed member, and a counted member of an attached team, as the default assignee", async () => {
    const project = await seed();
    await db.projectMember.create({ data: { projectId: project.id, userId: "user-viewer" } });
    expect((await activate(project.id, { defaultAssigneeId: "user-viewer" })).status).toBe(201);

    const other = await seed({ name: "With a team" });
    const team = makeTeam({ members: [{ id: "user-tm", name: "Tina", appAccess: true }] });
    await attachTeam(other.id, team.id);
    const res = await activate(other.id, { defaultAssigneeId: "user-tm" });
    expect(res.status).toBe(201);
    expect(res.json.defaultAssignee).toMatchObject({ id: "user-tm", onProject: true });
  });

  it.each(["closed", "cancelled"] as const)("refuses a %s project: 409 `project_not_open` with the state, no desk row", async (state) => {
    const project = await seed({ state });
    const res = await activate(project.id);
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ status: 409, code: "project_not_open", state });
    expect(await deskCount()).toBe(0);
  });

  it("refuses when the project is closed between the check and the insert (409 `project_not_open`, no row)", async () => {
    const project = await seed({ state: "active" });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    const close = db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "project" WHERE "id" = ${project.id} FOR UPDATE`;
        await tx.project.update({ where: { id: project.id }, data: { state: "closed" } });
        locked();
        await held;
      },
      { timeout: 10_000 },
    );
    await lockTaken;
    const pending = activate(project.id);
    await Bun.sleep(200);
    release();
    await close;
    const res = await pending;
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ code: "project_not_open", state: "closed" });
    expect(await deskCount()).toBe(0);
  });

  it("two concurrent activations: one 201, one 409 `desk_exists`, one desk", async () => {
    const project = await seed();
    const answers = await Promise.all([activate(project.id), activate(project.id)]);
    expect(answers.map((res) => res.status).sort()).toEqual([201, 409]);
    expect(answers.find((res) => res.status === 409)?.json).toMatchObject({ code: "desk_exists" });
    expect(await deskCount()).toBe(1);
  });
});

describe("POST /projects/{id}/desk: the refusals, in the plan's order (R-N2)", () => {
  it("a desk that exists: 409 `desk_exists`, before every later check", async () => {
    const project = await seed({ state: "closed" });
    await seedDesk(project.id);
    const res = await activate(project.id, { defaultAssigneeId: "user-nobody" });
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ code: "desk_exists" });
  });

  it("an internal project (AC-1.4): 422 `internal_project`, before `project_not_open`, nothing written", async () => {
    const project = await seed({ type: "internal", companyId: null, state: "closed" });
    const res = await activate(project.id);
    expect(res.status).toBe(422);
    expect(res.json).toMatchObject({ status: 422, code: "internal_project" });
    expect(await deskCount()).toBe(0);
  });

  it("a person not on the project: 422 `assignee_not_on_project`, nothing written", async () => {
    const project = await seed();
    const res = await activate(project.id, { defaultAssigneeId: "user-stranger" });
    expect(res.status).toBe(422);
    expect(res.json).toMatchObject({ code: "assignee_not_on_project" });
    expect(await deskCount()).toBe(0);
  });

  it("an attached team that cannot be read: 503 `teams_unavailable`, never `assignee_not_on_project`", async () => {
    const project = await seed();
    await attachTeam(project.id, makeTeam({ members: [{ id: "user-tm", appAccess: true }] }).id);
    teamsAuth.down = true;
    const res = await activate(project.id, { defaultAssigneeId: "user-tm" });
    expect(res.status).toBe(503);
    expect(res.json).toMatchObject({ code: "teams_unavailable" });
    expect(await deskCount()).toBe(0);
  });

  it("without `project:manage` for any entity, an invalid body is 403 `forbidden`, not 400", async () => {
    const project = await seed();
    for (const body of [{}, { defaultAssigneeId: 3 }, { defaultAssigneeId: "user-pm-ch", extra: 1 }]) {
      const res = await activate(project.id, body, "viewer");
      expect({ body, status: res.status, code: res.json.code }).toEqual({ body, status: 403, code: "forbidden" });
    }
    expect(await deskCount()).toBe(0);
  });

  it("with `project:manage` for the other entity only: an invalid body is 400, a valid one 403 `out_of_scope`", async () => {
    const project = await seed({ entity: "welld_it" });
    const invalid = await activate(project.id, {}, "pmCh");
    expect(invalid.status).toBe(400);
    expect(invalid.json).toMatchObject({ code: "validation_failed" });
    const valid = await activate(project.id, { defaultAssigneeId: "user-pm-ch" }, "pmCh");
    expect(valid.status).toBe(403);
    expect(valid.json).toMatchObject({ code: "out_of_scope" });
    expect(await deskCount()).toBe(0);
  });

  it("an unknown project: 404 carrying `project_not_found`, after the body and before the scope", async () => {
    const res = await activate("no-such-project");
    expect(res.status).toBe(404);
    expect(res.json).toMatchObject({ status: 404, code: "project_not_found" });
    expect((await activate("no-such-project", {})).status).toBe(400);
  });

  it("is refused 401 without a token and 403 `forbidden` without `projects:access`", async () => {
    const project = await seed();
    expect((await activate(project.id, undefined, null)).status).toBe(401);
    const res = await activate(project.id, { defaultAssigneeId: "user-pm-ch" }, "outsider");
    expect(res.status).toBe(403);
    expect(res.json).toMatchObject({ code: "forbidden" });
  });
});

describe("GET /projects/{id}/desk", () => {
  it("reads the desk with its ETag, to any holder of `projects:access`; `may.manage` follows the caller's scope", async () => {
    const project = await seed();
    const desk = await seedDesk(project.id);
    for (const [persona, manage] of [
      ["viewer", false],
      ["pmCh", true],
      ["salesIt", false],
      ["admin", true],
    ] as const) {
      const res = await read(project.id, persona);
      expect({ persona, status: res.status }).toEqual({ persona, status: 200 });
      expect(res.headers.get("ETag")).toBe('"1"');
      expect(res.json).toMatchObject({ id: desk.id, projectId: project.id, active: true, version: 1, may: { manage } });
    }
    expect((await read(project.id, "outsider")).status).toBe(403);
  });

  it("lists the current guests only, by label, with their address and name", async () => {
    const project = await seed();
    const desk = await seedDesk(project.id);
    const g = (email: string) => db.deskGuest.create({ data: { email } });
    const [b, a, gone] = [await g("b@client.test"), await g("a@client.test"), await g("gone@client.test")];
    await db.serviceDeskEntry.createMany({
      data: [
        { deskId: desk.id, guestId: b.id, addedById: "user-pm-ch" },
        { deskId: desk.id, guestId: a.id, name: "Zed", addedById: "user-pm-ch" },
        { deskId: desk.id, guestId: gone.id, addedById: "user-pm-ch", removedAt: new Date() },
      ],
    });
    const res = await read(project.id);
    expect(res.json.guests.map((entry: { email: string }) => entry.email)).toEqual(["b@client.test", "a@client.test"]);
    expect(res.json.guests[1]).toMatchObject({ guestId: a.id, email: "a@client.test", name: "Zed" });
    expect(res.json.guests[0]).toMatchObject({ name: null });
  });

  it("a desk that is not there: 404 `desk_not_found`; a project that is not: 404 `project_not_found`", async () => {
    const project = await seed();
    const none = await read(project.id);
    expect(none.status).toBe(404);
    expect(none.json).toMatchObject({ code: "desk_not_found" });
    const missing = await read("no-such-project");
    expect(missing.status).toBe(404);
    expect(missing.json).toMatchObject({ code: "project_not_found" });
  });

  it("keeps a default assignee who left the project (AC-1.6): `onProject: false`, the stored id kept", async () => {
    const project = await seed({ projectManagerId: "user-pm-ch" });
    await db.projectMember.create({ data: { projectId: project.id, userId: "user-viewer" } });
    await seedDesk(project.id, { defaultAssigneeId: "user-viewer" });
    expect((await read(project.id)).json.defaultAssignee).toMatchObject({ id: "user-viewer", onProject: true });
    await db.projectMember.deleteMany({ where: { projectId: project.id } });
    const res = await read(project.id);
    expect(res.status).toBe(200);
    expect(res.json.defaultAssignee).toEqual({ id: "user-viewer", name: "Name of user-viewer", onProject: false });
  });

  it("says `onProject: null` when an attached team cannot be read, and `true` for who is known to be on it", async () => {
    const project = await seed();
    await attachTeam(project.id, makeTeam({ members: [{ id: "user-tm", appAccess: true }] }).id);
    await seedDesk(project.id, { defaultAssigneeId: "user-tm" });
    teamsAuth.down = true;
    const res = await read(project.id);
    expect(res.status).toBe(200);
    expect(res.json.defaultAssignee).toMatchObject({ id: "user-tm", onProject: null });
    await db.serviceDesk.update({ where: { projectId: project.id }, data: { defaultAssigneeId: "user-pm-ch" } });
    expect((await read(project.id)).json.defaultAssignee).toMatchObject({ onProject: true });
  });

  it("is a read on a closed project too", async () => {
    const project = await seed({ state: "cancelled" });
    await seedDesk(project.id, { active: false, deactivatedAt: new Date() });
    const res = await read(project.id);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ active: false });
    expect(typeof res.json.deactivatedAt).toBe("string");
  });
});

// ─── PATCH /projects/{id}/desk (T7: AC-1.3, 1.5, 1.8, 1.9, 1.10, 1.11; P10, P11, R-N2) ───────────────────────────────────

const patch = (projectId: string, body: unknown, as: PersonaName | null = "pmCh", ifMatch?: number | string) =>
  call("PATCH", `/projects/${projectId}/desk`, { as, body, ...(ifMatch === undefined ? {} : { ifMatch }) });
const deskOf = (projectId: string) => db.serviceDesk.findUniqueOrThrow({ where: { projectId } });
const CLOSED = ["closed", "cancelled"] as const;

/** A project with an active desk that has one current entry and one removed one, to prove the list is never touched. */
async function seedWithList(over: Partial<Prisma.ProjectUncheckedCreateInput> = {}, deskOver: Partial<Prisma.ServiceDeskUncheckedCreateInput> = {}) {
  const project = await seed(over);
  const desk = await seedDesk(project.id, deskOver);
  const [a, b] = [await db.deskGuest.create({ data: { email: "a@client.test" } }), await db.deskGuest.create({ data: { email: "b@client.test" } })];
  await db.serviceDeskEntry.createMany({
    data: [
      { deskId: desk.id, guestId: a.id, addedById: "user-pm-ch" },
      { deskId: desk.id, guestId: b.id, addedById: "user-pm-ch", removedAt: new Date() },
    ],
  });
  return { project, desk };
}
const entriesOf = (deskId: string) => db.serviceDeskEntry.findMany({ where: { deskId }, orderBy: { guestId: "asc" } });
const outboundCalls = () => teamsAuth.calls + crm.calls + authSystem.tokenCalls;

describe("PATCH /projects/{id}/desk: deactivate, reactivate, change (AC-1.3, 1.5, 1.8, 1.9)", () => {
  it("deactivates: 200, `active: false`, `deactivatedAt` set, version + 1 as body and ETag, entries and project untouched, no teams or CRM call (AC-1.8)", async () => {
    const { project, desk } = await seedWithList();
    const before = await entriesOf(desk.id);
    resetCounters();
    const res = await patch(project.id, { active: false }, "pmCh", 1);
    expect(res.status).toBe(200);
    expect(res.headers.get("ETag")).toBe('"2"');
    expect(res.json).toMatchObject({ id: desk.id, active: false, version: 2, may: { manage: true } });
    expect(typeof res.json.deactivatedAt).toBe("string");
    expect(res.json.guests).toHaveLength(1);
    expect(outboundCalls()).toBe(0);
    expect(await entriesOf(desk.id)).toEqual(before);
    expect(await deskOf(project.id)).toMatchObject({ active: false, version: 2, defaultAssigneeId: "user-pm-ch" });
  });

  it("a deactivation says what the project's own rows prove about the default assignee, and reads no team (AC-1.6, AC-1.8)", async () => {
    const project = await seed();
    await seedDesk(project.id, { defaultAssigneeId: "user-viewer" });
    resetCounters();
    const alone = await patch(project.id, { active: false }, "pmCh", 1);
    // No attached team: the manager and the listed members are everybody, so "not on the project" is known.
    expect(alone.json.defaultAssignee).toMatchObject({ id: "user-viewer", onProject: false });
    expect(outboundCalls()).toBe(0);

    const teamed = await seed();
    await seedDesk(teamed.id, { defaultAssigneeId: "user-tm" });
    await attachTeam(teamed.id, makeTeam({ members: [{ id: "user-tm", appAccess: true }] }).id);
    resetCounters();
    const viaTeam = await patch(teamed.id, { active: false }, "pmCh", 1);
    expect(viaTeam.json.defaultAssignee).toMatchObject({ id: "user-tm", onProject: null });
    expect(outboundCalls()).toBe(0);
  });

  it("every answer that carries the list is `no-store`: a guest's address is personal data", async () => {
    const project = await seed();
    const answers = [
      await activate(project.id),
      await read(project.id),
      await patch(project.id, { active: false }, "pmCh", 1),
    ];
    expect(answers.map((res) => [res.status, res.headers.get("Cache-Control")])).toEqual([
      [201, "no-store"],
      [200, "no-store"],
      [200, "no-store"],
    ]);
  });

  it("deactivate then reactivate keeps the current entries: back to active, `deactivatedAt` null, version 3 (AC-1.9)", async () => {
    const { project, desk } = await seedWithList();
    const before = await entriesOf(desk.id);
    await patch(project.id, { active: false }, "pmCh", 1);
    const res = await patch(project.id, { active: true }, "pmCh", 2);
    expect(res.status).toBe(200);
    expect(res.headers.get("ETag")).toBe('"3"');
    expect(res.json).toMatchObject({ active: true, deactivatedAt: null, version: 3 });
    expect(res.json.guests.map((g: { email: string }) => g.email)).toEqual(["a@client.test"]);
    expect(await entriesOf(desk.id)).toEqual(before);
    expect((await read(project.id)).json).toMatchObject({ active: true, version: 3 });
  });

  it("changes the default assignee to someone on the project: stored, shown, no outbound write, the list untouched (AC-1.5)", async () => {
    const { project, desk } = await seedWithList();
    await db.projectMember.create({ data: { projectId: project.id, userId: "user-viewer" } });
    const before = await entriesOf(desk.id);
    resetCounters();
    const res = await patch(project.id, { defaultAssigneeId: "user-viewer" }, "pmCh", 1);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ defaultAssignee: { id: "user-viewer", onProject: true }, version: 2, active: true });
    expect(crm.calls + authSystem.tokenCalls).toBe(0);
    expect((await deskOf(project.id)).defaultAssigneeId).toBe("user-viewer");
    expect((await read(project.id)).json.defaultAssignee.id).toBe("user-viewer");
    expect(await entriesOf(desk.id)).toEqual(before);
  });

  it("takes a counted member of an attached team as the new default assignee", async () => {
    const { project } = await seedWithList();
    await attachTeam(project.id, makeTeam({ members: [{ id: "user-tm", name: "Tina", appAccess: true }] }).id);
    const res = await patch(project.id, { defaultAssigneeId: "user-tm" }, "pmCh", 1);
    expect(res.status).toBe(200);
    expect(res.json.defaultAssignee).toMatchObject({ id: "user-tm", onProject: true });
  });

  it("refuses an assignee who is not on the project (422) and an unreadable team (503), nothing changes", async () => {
    const { project } = await seedWithList();
    const stranger = await patch(project.id, { defaultAssigneeId: "user-stranger" }, "pmCh", 1);
    expect(stranger.status).toBe(422);
    expect(stranger.json).toMatchObject({ code: "assignee_not_on_project" });
    await attachTeam(project.id, makeTeam({ members: [{ id: "user-tm", appAccess: true }] }).id);
    teamsAuth.down = true;
    const down = await patch(project.id, { defaultAssigneeId: "user-tm" }, "pmCh", 1);
    expect(down.status).toBe(503);
    expect(down.json).toMatchObject({ code: "teams_unavailable" });
    expect(await deskOf(project.id)).toMatchObject({ version: 1, defaultAssigneeId: "user-pm-ch" });
  });

  it("a mixed body on an open project applies both parts in one version bump", async () => {
    const { project } = await seedWithList();
    await db.projectMember.create({ data: { projectId: project.id, userId: "user-viewer" } });
    const res = await patch(project.id, { active: false, defaultAssigneeId: "user-viewer" }, "pmCh", 1);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ active: false, version: 2, defaultAssignee: { id: "user-viewer" } });
  });

  it("is a compare-and-set: 428 without `If-Match`, 409 `version_conflict` with the current version for a stale one, nothing changes", async () => {
    const { project } = await seedWithList();
    const none = await patch(project.id, { active: false });
    expect(none.status).toBe(428);
    expect(none.json).toMatchObject({ code: "precondition_required" });
    const stale = await patch(project.id, { active: false }, "pmCh", 7);
    expect(stale.status).toBe(409);
    expect(stale.json).toMatchObject({ code: "version_conflict", currentVersion: 1 });
    expect(await deskOf(project.id)).toMatchObject({ active: true, version: 1 });
  });

  it("two concurrent changes on one version: one 200, one 409 `version_conflict`, version 2", async () => {
    const { project } = await seedWithList();
    await db.projectMember.create({ data: { projectId: project.id, userId: "user-viewer" } });
    const answers = await Promise.all([
      patch(project.id, { defaultAssigneeId: "user-viewer" }, "pmCh", 1),
      patch(project.id, { active: false }, "pmCh", 1),
    ]);
    expect(answers.map((res) => res.status).sort()).toEqual([200, 409]);
    expect(answers.find((res) => res.status === 409)?.json).toMatchObject({ code: "version_conflict", currentVersion: 2 });
    expect((await deskOf(project.id)).version).toBe(2);
  });

  it("reactivating an active desk keeps `activatedAt`; deactivating a deactivated one keeps `deactivatedAt`", async () => {
    const { project } = await seedWithList();
    const first = (await deskOf(project.id)).activatedAt;
    expect((await patch(project.id, { active: true }, "pmCh", 1)).status).toBe(200);
    expect((await deskOf(project.id)).activatedAt).toEqual(first);
    await patch(project.id, { active: false }, "pmCh", 2);
    const stamp = (await deskOf(project.id)).deactivatedAt;
    expect(stamp).not.toBeNull();
    expect((await patch(project.id, { active: false }, "pmCh", 3)).status).toBe(200);
    expect((await deskOf(project.id)).deactivatedAt).toEqual(stamp);
  });
});

describe("PATCH /projects/{id}/desk: a closed or cancelled project (AC-1.10, AC-1.11; R-D32, P10)", () => {
  it.each(CLOSED)("%s: reactivating is refused 409 `project_not_open` with the state, nothing changes", async (state) => {
    const { project, desk } = await seedWithList({ state }, { active: false, deactivatedAt: new Date() });
    const before = { desk: await deskOf(project.id), entries: await entriesOf(desk.id) };
    const res = await patch(project.id, { active: true }, "pmCh", 1);
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ code: "project_not_open", state });
    expect({ desk: await deskOf(project.id), entries: await entriesOf(desk.id) }).toEqual(before);
  });

  it.each(CLOSED)("%s: changing the default assignee is refused 409 `project_not_open`, with no teams read", async (state) => {
    const { project, desk } = await seedWithList({ state });
    await db.projectMember.create({ data: { projectId: project.id, userId: "user-viewer" } });
    const before = { desk: await deskOf(project.id), entries: await entriesOf(desk.id) };
    resetCounters();
    const res = await patch(project.id, { defaultAssigneeId: "user-viewer" }, "pmCh", 1);
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ code: "project_not_open", state });
    expect(teamsAuth.calls).toBe(0);
    expect({ desk: await deskOf(project.id), entries: await entriesOf(desk.id) }).toEqual(before);
  });

  it.each(CLOSED)("%s: a mixed `{active: false, defaultAssigneeId}` is refused as a whole, nothing changes", async (state) => {
    const { project } = await seedWithList({ state });
    await db.projectMember.create({ data: { projectId: project.id, userId: "user-viewer" } });
    const before = await deskOf(project.id);
    const res = await patch(project.id, { active: false, defaultAssigneeId: "user-viewer" }, "pmCh", 1);
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ code: "project_not_open", state });
    expect(await deskOf(project.id)).toEqual(before);
  });

  it.each(CLOSED)("%s: a stale `If-Match` answers `project_not_open`, not `version_conflict`; an `{active: true}` on an active desk too", async (state) => {
    const { project } = await seedWithList({ state });
    for (const [body, ifMatch] of [[{ active: true }, 9], [{ defaultAssigneeId: "user-pm-ch" }, 9], [{ active: true }, 1]] as const) {
      const res = await patch(project.id, body, "pmCh", ifMatch);
      expect({ body, status: res.status, code: res.json.code }).toEqual({ body, status: 409, code: "project_not_open" });
    }
    expect((await deskOf(project.id)).version).toBe(1);
  });

  it.each(CLOSED)("%s: an exact `{active: false}` deactivates: 200, version + 1, no teams read; the next `{active: true}` is 409", async (state) => {
    const { project, desk } = await seedWithList({ state });
    await attachTeam(project.id, makeTeam({ members: [{ id: "user-tm", appAccess: true }] }).id);
    teamsAuth.down = true;
    resetCounters();
    const res = await patch(project.id, { active: false }, "pmCh", 1);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ active: false, version: 2 });
    expect(res.headers.get("ETag")).toBe('"2"');
    expect(teamsAuth.calls).toBe(0);
    expect((await entriesOf(desk.id)).filter((e) => e.removedAt === null)).toHaveLength(1);
    const again = await patch(project.id, { active: true }, "pmCh", 2);
    expect(again.status).toBe(409);
    expect(again.json).toMatchObject({ code: "project_not_open", state });
    expect(await deskOf(project.id)).toMatchObject({ active: false, version: 2 });
  });

  it.each(CLOSED)("%s: a stale `If-Match` on an exact deactivation is still `version_conflict`", async (state) => {
    const { project } = await seedWithList({ state });
    const res = await patch(project.id, { active: false }, "pmCh", 5);
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ code: "version_conflict", currentVersion: 1 });
  });

  it("after `closed → active` the refused writes succeed on the desk as it was left", async () => {
    const { project } = await seedWithList({ state: "closed" }, { active: false, deactivatedAt: new Date() });
    await db.projectMember.create({ data: { projectId: project.id, userId: "user-viewer" } });
    expect((await patch(project.id, { active: true }, "pmCh", 1)).status).toBe(409);
    await db.project.update({ where: { id: project.id }, data: { state: "active" } });
    const reactivated = await patch(project.id, { active: true }, "pmCh", 1);
    expect(reactivated.status).toBe(200);
    expect(reactivated.json.guests).toHaveLength(1);
    const changed = await patch(project.id, { defaultAssigneeId: "user-viewer" }, "pmCh", 2);
    expect(changed.status).toBe(200);
    expect(changed.json).toMatchObject({ version: 3, defaultAssignee: { id: "user-viewer" } });
  });

  /** A close that holds the project row and commits after the request passed its unlocked check. */
  async function raceWithClose(projectId: string, request: () => Promise<{ status: number; json: any }>) {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    const close = db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "project" WHERE "id" = ${projectId} FOR UPDATE`;
        await tx.project.update({ where: { id: projectId }, data: { state: "closed" } });
        locked();
        await held;
      },
      { timeout: 10_000 },
    );
    await lockTaken;
    const pending = request();
    await Bun.sleep(200);
    release();
    await close;
    return pending;
  }

  it("a close holding the project row between the check and the write refuses a reactivation: 409, nothing changes", async () => {
    const { project } = await seedWithList({ state: "active" }, { active: false, deactivatedAt: new Date() });
    const res = await raceWithClose(project.id, () => patch(project.id, { active: true }, "pmCh", 1));
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ code: "project_not_open", state: "closed" });
    expect(await deskOf(project.id)).toMatchObject({ active: false, version: 1 });
  });

  it("a close holding the project row refuses a change of default assignee: 409, nothing changes", async () => {
    const { project } = await seedWithList({ state: "active" });
    await db.projectMember.create({ data: { projectId: project.id, userId: "user-viewer" } });
    const res = await raceWithClose(project.id, () => patch(project.id, { defaultAssigneeId: "user-viewer" }, "pmCh", 1));
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ code: "project_not_open", state: "closed" });
    expect(await deskOf(project.id)).toMatchObject({ defaultAssigneeId: "user-pm-ch", version: 1 });
  });
});

describe("PATCH /projects/{id}/desk: the refusals, in the plan's order (R-N2, AC-1.3)", () => {
  it("without `project:manage` for any entity: 403 `forbidden`, before the body, the version and the project; nothing changes", async () => {
    const { project } = await seedWithList();
    for (const [body, ifMatch] of [[{}, undefined], [{ active: 3 }, 1], [{ active: false }, undefined], [{ active: false }, 1]] as const) {
      const res = await patch(project.id, body, "viewer", ifMatch);
      expect({ body, status: res.status, code: res.json.code }).toEqual({ body, status: 403, code: "forbidden" });
    }
    expect(await deskOf(project.id)).toMatchObject({ active: true, version: 1, defaultAssigneeId: "user-pm-ch" });
  });

  it("with `project:manage` for the other entity only: an invalid body 400, no `If-Match` 428, then 403 `out_of_scope`; nothing changes", async () => {
    const { project } = await seedWithList({ entity: "welld_it" });
    for (const body of [{}, { active: "yes" }, { defaultAssigneeId: "" }, { active: false, extra: 1 }]) {
      const res = await patch(project.id, body, "pmCh", 1);
      expect({ body, status: res.status, code: res.json.code }).toEqual({ body, status: 400, code: "validation_failed" });
    }
    expect((await patch(project.id, { active: false }, "pmCh")).status).toBe(428);
    const res = await patch(project.id, { active: false }, "pmCh", 1);
    expect(res.status).toBe(403);
    expect(res.json).toMatchObject({ code: "out_of_scope" });
    expect(await deskOf(project.id)).toMatchObject({ active: true, version: 1 });
  });

  it("428 comes before the 404s; an unknown project is 404 `project_not_found`, a project without a desk 404 `desk_not_found`", async () => {
    expect((await patch("no-such-project", { active: false })).status).toBe(428);
    const missing = await patch("no-such-project", { active: false }, "pmCh", 1);
    expect(missing.status).toBe(404);
    expect(missing.json).toMatchObject({ code: "project_not_found" });
    const project = await seed();
    const none = await patch(project.id, { active: false }, "pmCh", 1);
    expect(none.status).toBe(404);
    expect(none.json).toMatchObject({ code: "desk_not_found" });
  });

  it("the entity scope is checked before the desk is looked for: another entity's project without a desk is 403 `out_of_scope`", async () => {
    const project = await seed({ entity: "welld_it" });
    const res = await patch(project.id, { active: false }, "pmCh", 1);
    expect(res.status).toBe(403);
    expect(res.json).toMatchObject({ code: "out_of_scope" });
  });

  it("is 401 without a token and 403 `forbidden` without `projects:access`", async () => {
    const { project } = await seedWithList();
    expect((await patch(project.id, { active: false }, null, 1)).status).toBe(401);
    expect((await patch(project.id, { active: false }, "outsider", 1)).status).toBe(403);
  });
});
