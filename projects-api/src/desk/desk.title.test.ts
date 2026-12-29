/**
 * A desk's own title on the desk's routes (specs/20261221-service-desk-portal T29; US-10, AC-10.2 to AC-10.6; plan § The
 * title guests see, § Contracts (colleagues)). Runs the ASSEMBLED app against the `*_test` database, as desk.routes.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { attachTeam, call, db, makeTeam, resetWorld, teamsAuth, type PersonaName } from "../test-support/world";
import type { Prisma } from "../lib/generated/prisma/client";
import { env } from "../lib/env";

/** What this run's deployment sets; a test that sets another puts it back. */
const DEFAULT_TITLE = env.DESK_DEFAULT_TITLE;

beforeEach(async () => {
  await resetWorld();
});
afterEach(() => {
  env.DESK_DEFAULT_TITLE = DEFAULT_TITLE;
});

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

/** A project with a desk that has a title, a second member (to change the assignee to) and one guest on its list. */
async function seedDesk(
  projectOver: Partial<Prisma.ProjectUncheckedCreateInput> = {},
  deskOver: Partial<Prisma.ServiceDeskUncheckedCreateInput> = {},
) {
  const project = await seed(projectOver);
  await db.projectMember.create({ data: { projectId: project.id, userId: "user-viewer" } });
  const desk = await db.serviceDesk.create({
    data: { projectId: project.id, defaultAssigneeId: "user-pm-ch", createdById: "user-pm-ch", title: "Old title", ...deskOver },
  });
  const guest = await db.deskGuest.create({ data: { email: "a@client.test" } });
  await db.serviceDeskEntry.create({ data: { deskId: desk.id, guestId: guest.id, addedById: "user-pm-ch" } });
  return { project, desk };
}

const read = (projectId: string, as: PersonaName | null = "viewer") => call("GET", `/projects/${projectId}/desk`, { as });
const activate = (projectId: string, body: unknown) => call("POST", `/projects/${projectId}/desk`, { as: "pmCh", body });
const patch = (projectId: string, body: unknown, as: PersonaName | null = "pmCh", ifMatch?: number) =>
  call("PATCH", `/projects/${projectId}/desk`, { as, body, ...(ifMatch === undefined ? {} : { ifMatch }) });
const deskOf = (projectId: string) => db.serviceDesk.findUniqueOrThrow({ where: { projectId } });
const CLOSED = ["closed", "cancelled"] as const;

describe("a new desk (AC-10.2)", () => {
  it("has no title of its own, and the view carries the default guests see", async () => {
    const project = await seed();
    const res = await activate(project.id, { defaultAssigneeId: "user-pm-ch" });
    expect(res.status).toBe(201);
    expect(res.json).toMatchObject({ title: null, defaultTitle: DEFAULT_TITLE });
    expect((await deskOf(project.id)).title).toBeNull();
    expect((await read(project.id)).json).toMatchObject({ title: null, defaultTitle: DEFAULT_TITLE });
  });

  it("asks for no title: `title` in the activation body is 400, nothing written (A29)", async () => {
    const project = await seed();
    for (const title of ["Mine", null]) {
      const res = await activate(project.id, { defaultAssigneeId: "user-pm-ch", title });
      expect(res.status).toBe(400);
      expect(res.json).toMatchObject({ code: "validation_failed" });
    }
    expect(await db.serviceDesk.count()).toBe(0);
  });

  it("answers the deployment's default, not a constant, on the read, the activation and a change (AC-10.1)", async () => {
    env.DESK_DEFAULT_TITLE = "Another deployment's desk";
    const project = await seed();
    const activated = await activate(project.id, { defaultAssigneeId: "user-pm-ch" });
    const changed = await patch(project.id, { title: "Mine" }, "pmCh", 1);
    for (const res of [activated, await read(project.id), changed]) {
      expect(res.json.defaultTitle).toBe("Another deployment's desk");
    }
    // The default is never written on the desk: a changed setting reaches every desk without a title of its own.
    expect((await patch(project.id, { title: null }, "pmCh", 2)).json.title).toBeNull();
    expect((await deskOf(project.id)).title).toBeNull();
  });
});

describe("PATCH sets, changes and empties the title (AC-10.2, AC-10.3)", () => {
  it("sets and changes it: 200, the view, ETag, version + 1, stored; nothing else moves, the desk stays `no-store`", async () => {
    const { project, desk } = await seedDesk({}, { title: null });
    const before = await deskOf(project.id);
    const entries = await db.serviceDeskEntry.findMany({ where: { deskId: desk.id } });
    const first = await patch(project.id, { title: "Acme Help" }, "pmCh", 1);
    expect(first.status).toBe(200);
    expect(first.headers.get("ETag")).toBe('"2"');
    expect(first.headers.get("Cache-Control")).toBe("no-store");
    expect(first.json).toMatchObject({ title: "Acme Help", defaultTitle: DEFAULT_TITLE, version: 2, active: true });
    const second = await patch(project.id, { title: "Acme Support" }, "pmCh", 2);
    expect(second.json).toMatchObject({ title: "Acme Support", version: 3 });
    expect((await read(project.id)).json).toMatchObject({ title: "Acme Support", version: 3 });
    const after = await deskOf(project.id);
    expect(after).toEqual({ ...before, title: "Acme Support", version: 3, updatedAt: after.updatedAt });
    expect(await db.serviceDeskEntry.findMany({ where: { deskId: desk.id } })).toEqual(entries);
  });

  // The last four hold nothing that can be seen (D52); the whole list of cases is deskTitle.test.ts's.
  it.each([null, "", "  ", "\u200B", " \u3164 \u2800 ", "\u00AD\u200E\u202E", "\u200B".repeat(61)])("%j leaves the desk with no title of its own", async (title) => {
    const { project } = await seedDesk();
    const res = await patch(project.id, { title }, "pmCh", 1);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ title: null, version: 2 });
    expect((await deskOf(project.id)).title).toBeNull();
    expect((await read(project.id)).json.title).toBeNull();
  });

  it.each([
    ["  Aiuto  Città  SA  ", "Aiuto  Città  SA"],
    [`  ${"a".repeat(60)}  `, "a".repeat(60)],
    ["🙂".repeat(60), "🙂".repeat(60)],
    ["<b>x</b> https://x.test", "<b>x</b> https://x.test"],
    ['Città, "S&A" <Test> \u202e🙂', 'Città, "S&A" <Test> \u202e🙂'],
  ])("saves %j as %j, whole and as written", async (sent, saved) => {
    const { project } = await seedDesk();
    const res = await patch(project.id, { title: sent }, "pmCh", 1);
    expect(res.status).toBe(200);
    expect(res.json.title).toBe(saved);
    expect((await deskOf(project.id)).title).toBe(saved);
  });

  it("keeps the title when the body does not name it", async () => {
    const { project } = await seedDesk();
    const res = await patch(project.id, { defaultAssigneeId: "user-viewer" }, "pmCh", 1);
    expect(res.json).toMatchObject({ title: "Old title", version: 2 });
  });

  it("goes with another change in one version", async () => {
    const { project } = await seedDesk();
    const res = await patch(project.id, { title: "New", defaultAssigneeId: "user-viewer", active: false }, "pmCh", 1);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ title: "New", active: false, version: 2, defaultAssignee: { id: "user-viewer" } });
  });

  it("is saved while an attached team cannot be read: a title decides nothing about who is on the project", async () => {
    const { project } = await seedDesk();
    await attachTeam(project.id, makeTeam({ members: [{ id: "user-tm", appAccess: true }] }).id);
    teamsAuth.down = true;
    const res = await patch(project.id, { title: "New" }, "pmCh", 1);
    expect(res.status).toBe(200);
    expect(res.json.title).toBe("New");
  });
});

describe("a refused title (AC-10.4)", () => {
  const SENTINEL = "SENTINEL";
  const refused: ReadonlyArray<readonly [string, unknown]> = [
    ["61 characters", SENTINEL + "x".repeat(53)],
    ["61 emoji", "🙂".repeat(61)],
    ["a line break inside", `${SENTINEL}\nx`],
    ["a trailing line break", `${SENTINEL}\n`],
    ["a carriage return", `${SENTINEL}\rx`],
    ["a tab at the start", `\t${SENTINEL}`],
    ["a NUL", `${SENTINEL}\u0000`],
    ["DEL", `${SENTINEL}\u007f`],
    ["U+0085", `${SENTINEL}\u0085`],
    ["U+2028", `${SENTINEL}\u2028`],
    ["U+2029", `\u2029${SENTINEL}`],
    ["half a surrogate pair", `${SENTINEL}\ud800`],
    ["a number", 3],
    ["an object", { text: SENTINEL }],
  ];

  it.each(refused)("%s: 400 `validation_failed` on `title`, not repeated, nothing changes", async (_, title) => {
    const { project } = await seedDesk();
    const before = await deskOf(project.id);
    const res = await patch(project.id, { title }, "pmCh", 1);
    expect(res.status).toBe(400);
    expect(res.json).toMatchObject({ code: "validation_failed", field: "title" });
    expect(JSON.stringify(res.json)).not.toContain(SENTINEL);
    expect(await deskOf(project.id)).toEqual(before);
  });

  it("refuses the whole body: a deactivation sent with it does not happen", async () => {
    const { project } = await seedDesk();
    const res = await patch(project.id, { active: false, title: "a".repeat(61) }, "pmCh", 1);
    expect(res.status).toBe(400);
    expect(await deskOf(project.id)).toMatchObject({ active: true, title: "Old title", version: 1 });
  });

  it("says why, telling the length from the character", async () => {
    const { project } = await seedDesk();
    expect((await patch(project.id, { title: "a".repeat(61) }, "pmCh", 1)).json.detail).toBe("title: A title can have at most 60 characters");
    expect((await patch(project.id, { title: "a\nb" }, "pmCh", 1)).json.detail).toBe(
      "title: A title cannot hold a line break or another control character",
    );
  });
});

describe("who may change it (AC-10.5)", () => {
  it("a reader reads it, and their change is refused 403, nothing changed", async () => {
    const { project } = await seedDesk();
    expect((await read(project.id, "viewer")).json).toMatchObject({ title: "Old title", may: { manage: false } });
    const res = await patch(project.id, { title: "Mine" }, "viewer", 1);
    expect(res.status).toBe(403);
    expect(res.json).toMatchObject({ code: "forbidden" });
    expect(await deskOf(project.id)).toMatchObject({ title: "Old title", version: 1 });
  });

  it("a manager of the other entity is refused 403 `out_of_scope`, nothing changed", async () => {
    const { project } = await seedDesk({ entity: "welld_it" });
    const res = await patch(project.id, { title: "Mine" }, "pmCh", 1);
    expect(res.status).toBe(403);
    expect(res.json).toMatchObject({ code: "out_of_scope" });
    expect(await deskOf(project.id)).toMatchObject({ title: "Old title", version: 1 });
  });

  it("a change from an out-of-date card is 409 `version_conflict`, one without `If-Match` 428; nothing changed", async () => {
    const { project } = await seedDesk();
    const none = await patch(project.id, { title: "Mine" });
    expect(none.status).toBe(428);
    const stale = await patch(project.id, { title: "Mine" }, "pmCh", 7);
    expect(stale.status).toBe(409);
    expect(stale.json).toMatchObject({ code: "version_conflict", currentVersion: 1 });
    expect(await deskOf(project.id)).toMatchObject({ title: "Old title", version: 1 });
  });

  it("two saves of the same version: one 200, one 409, the stored title is the winner's", async () => {
    const { project } = await seedDesk();
    const answers = await Promise.all([patch(project.id, { title: "A" }, "pmCh", 1), patch(project.id, { title: "B" }, "pmCh", 1)]);
    expect(answers.map((res) => res.status).sort()).toEqual([200, 409]);
    expect(await deskOf(project.id)).toMatchObject({ title: answers.find((res) => res.status === 200)!.json.title, version: 2 });
  });
});

/** Every way of naming `title` beside the other members of the body. */
const TITLE_BODIES: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
  ["set", { title: "New" }],
  ["change to null", { title: null }],
  ["empty", { title: "" }],
  ["spaces", { title: "  " }],
  ["deactivate and set", { active: false, title: "New" }],
  ["deactivate and empty with null", { active: false, title: null }],
  ["deactivate and empty with a string", { active: false, title: "" }],
  ["reactivate and set", { active: true, title: "New" }],
  ["assignee and set", { defaultAssigneeId: "user-viewer", title: "New" }],
  ["all three", { active: false, defaultAssigneeId: "user-viewer", title: "New" }],
];

describe("a closed or cancelled project takes no change of title (AC-10.6)", () => {
  for (const state of CLOSED) {
    it.each(TITLE_BODIES)(`${state}: %s is 409 \`project_not_open\`, nothing changes, stale or not`, async (_, body) => {
      const { project } = await seedDesk({ state });
      const before = await deskOf(project.id);
      for (const ifMatch of [1, 9]) {
        const res = await patch(project.id, body, "pmCh", ifMatch);
        expect(res.status).toBe(409);
        expect(res.json).toMatchObject({ code: "project_not_open", state });
      }
      expect(await deskOf(project.id)).toEqual(before);
    });

    it(`${state}: the exact deactivation still works and keeps the title`, async () => {
      const { project } = await seedDesk({ state });
      const res = await patch(project.id, { active: false }, "pmCh", 1);
      expect(res.status).toBe(200);
      expect(res.json).toMatchObject({ active: false, title: "Old title" });
      expect((await deskOf(project.id)).title).toBe("Old title");
    });
  }

  it("a deactivated desk of an open project takes a title and stays deactivated", async () => {
    const stamp = new Date("2026-01-01T00:00:00Z");
    const { project } = await seedDesk({}, { active: false, deactivatedAt: stamp });
    const res = await patch(project.id, { title: "New" }, "pmCh", 1);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ title: "New", active: false });
    expect(await deskOf(project.id)).toMatchObject({ title: "New", active: false, deactivatedAt: stamp });
  });

  it("deactivating and reactivating keep the title", async () => {
    const { project } = await seedDesk();
    expect((await patch(project.id, { active: false }, "pmCh", 1)).json.title).toBe("Old title");
    expect((await patch(project.id, { active: true }, "pmCh", 2)).json.title).toBe("Old title");
    expect((await deskOf(project.id)).title).toBe("Old title");
  });

  /** A close that holds the project row and commits after the request passed its unlocked check. */
  async function raceWithClose(projectId: string, state: "closed" | "cancelled", request: () => Promise<{ status: number; json: any }>) {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    const close = db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "project" WHERE "id" = ${projectId} FOR UPDATE`;
        await tx.project.update({ where: { id: projectId }, data: { state } });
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

  const RACED = TITLE_BODIES.filter(([name]) => ["set", "change to null", "deactivate and set", "deactivate and empty with null"].includes(name));

  it.each(RACED)("a project that closes in the middle of the request: %s is refused 409, nothing changes", async (_, body) => {
    const { project } = await seedDesk({ state: "active" });
    const before = await deskOf(project.id);
    const res = await raceWithClose(project.id, "closed", () => patch(project.id, body, "pmCh", 1));
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ code: "project_not_open", state: "closed" });
    expect(await deskOf(project.id)).toEqual(before);
  });

  it("the same for a project cancelled in the middle", async () => {
    const { project } = await seedDesk({ state: "active" });
    const res = await raceWithClose(project.id, "cancelled", () => patch(project.id, { active: false, title: "New" }, "pmCh", 1));
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ code: "project_not_open", state: "cancelled" });
    expect(await deskOf(project.id)).toMatchObject({ title: "Old title", active: true, version: 1 });
  });
});
