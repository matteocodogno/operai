/**
 * A service desk's list of guests: add and remove (specs/20261221-service-desk T8; AC-1.3, AC-1.10, AC-2.1, AC-2.2, AC-2.3,
 * AC-2.7; plan P10, P11, P12, R-N2, R-N3, R-D32, R-D33). Runs the ASSEMBLED app against the `*_test` database; auth, the teams
 * read and the CRM are the fakes of test-support/world.ts. Projects, desks and entries are seeded straight in the database.
 *
 * The addresses and names below are synthetic. A guest's address and name are personal data of a non-employee: the sentinel
 * test at the end proves they are in no log line and no refusal body (ADR 20261221-a-guests-identity-lives-only-in-projects-api-…).
 */
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { authSystem, call, crm, db, identities, resetWorld, teamsAuth, type PersonaName } from "../test-support/world";
import type { Prisma } from "../lib/generated/prisma/client";

beforeEach(async () => {
  await resetWorld();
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

const seedDesk = (projectId: string, over: Partial<Prisma.ServiceDeskUncheckedCreateInput> = {}) =>
  db.serviceDesk.create({ data: { projectId, defaultAssigneeId: "user-pm-ch", createdById: "user-pm-ch", ...over } });

/** A project with a desk (active unless told otherwise). */
async function seedWithDesk(
  over: Partial<Prisma.ProjectUncheckedCreateInput> = {},
  deskOver: Partial<Prisma.ServiceDeskUncheckedCreateInput> = {},
) {
  const project = await seed(over);
  const desk = await seedDesk(project.id, deskOver);
  return { project, desk };
}

/** One guest on a desk's list, straight in the database. */
async function listGuest(deskId: string, email: string, name: string | null = null, removedAt: Date | null = null) {
  const guest = await db.deskGuest.create({ data: { email } });
  await db.serviceDeskEntry.create({ data: { deskId, guestId: guest.id, name, addedById: "user-pm-ch", removedAt } });
  return guest;
}

const add = (projectId: string, body: unknown, as: PersonaName | null = "pmCh") =>
  call("POST", `/projects/${projectId}/desk/guests`, { as, body });
const remove = (projectId: string, guestId: string, as: PersonaName | null = "pmCh") =>
  call("DELETE", `/projects/${projectId}/desk/guests/${guestId}`, { as });
const read = (projectId: string) => call("GET", `/projects/${projectId}/desk`, { as: "viewer" });
const patch = (projectId: string, body: unknown, ifMatch: number | string) =>
  call("PATCH", `/projects/${projectId}/desk`, { as: "pmCh", body, ifMatch });

const deskOf = (projectId: string) => db.serviceDesk.findUniqueOrThrow({ where: { projectId } });
const entriesOf = (deskId: string) => db.serviceDeskEntry.findMany({ where: { deskId }, orderBy: { guestId: "asc" } });
const guestCount = () => db.deskGuest.count();
const entryCount = () => db.serviceDeskEntry.count();
const CLOSED = ["closed", "cancelled"] as const;

/** Everything a refused write must leave as it was: the desk row (version included), its entries and every guest. */
const world = async () => ({
  desks: await db.serviceDesk.findMany({ orderBy: { id: "asc" } }),
  entries: await db.serviceDeskEntry.findMany({ orderBy: [{ deskId: "asc" }, { guestId: "asc" }] }),
  guests: await db.deskGuest.findMany({ orderBy: { id: "asc" } }),
});

const outboundCalls = () => teamsAuth.calls + crm.calls + authSystem.tokenCalls + identities.calls;
const resetCounters = () => {
  teamsAuth.calls = 0;
  crm.calls = 0;
  authSystem.tokenCalls = 0;
  identities.calls = 0;
};

/** A transaction that holds a lock and runs `work` on it until `release`, then commits. Resolves once the lock is taken. */
function holding(work: (tx: Prisma.TransactionClient) => Promise<void>) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let taken!: () => void;
  const lockTaken = new Promise<void>((resolve) => (taken = resolve));
  const done = db.$transaction(
    async (tx) => {
      await work(tx);
      taken();
      await held;
    },
    { timeout: 10_000 },
  );
  return { lockTaken, release, done };
}

// ─── POST /projects/{id}/desk/guests ─────────────────────────────────────────────────────────────────────────────

describe("POST /projects/{id}/desk/guests (AC-2.1)", () => {
  it("adds an address with a name: 201 `{entry, version}`, version + 1 as body and ETag, the entry stored", async () => {
    const { project, desk } = await seedWithDesk();
    const res = await add(project.id, { email: "tess@client.test", name: "Tess Guest" });
    expect(res.status).toBe(201);
    expect(res.headers.get("ETag")).toBe('"2"');
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(Object.keys(res.json).sort()).toEqual(["entry", "version"]);
    expect(res.json.version).toBe(2);
    expect(res.json.entry).toMatchObject({ email: "tess@client.test", name: "Tess Guest" });
    expect(typeof res.json.entry.guestId).toBe("string");
    expect(typeof res.json.entry.addedAt).toBe("string");
    const rows = await entriesOf(desk.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ guestId: res.json.entry.guestId, name: "Tess Guest", addedById: "user-pm-ch", removedAt: null });
    expect((await deskOf(project.id)).version).toBe(2);
  });

  it("adds an address without a name: the name is null", async () => {
    const { project, desk } = await seedWithDesk();
    const res = await add(project.id, { email: "nameless@client.test" });
    expect(res.status).toBe(201);
    expect(res.json.entry).toMatchObject({ email: "nameless@client.test", name: null });
    expect((await entriesOf(desk.id))[0]).toMatchObject({ name: null });
  });

  it("stores the address lower-cased and trimmed, and the name trimmed (an empty name is none)", async () => {
    const { project } = await seedWithDesk();
    const res = await add(project.id, { email: "  Tess.Guest@Client.TEST ", name: "  Tess  " });
    expect(res.status).toBe(201);
    expect(res.json.entry).toMatchObject({ email: "tess.guest@client.test", name: "Tess" });
    expect((await db.deskGuest.findMany()).map((g) => g.email)).toEqual(["tess.guest@client.test"]);
    const blank = await add(project.id, { email: "blank@client.test", name: "   " });
    expect(blank.status).toBe(201);
    expect(blank.json.entry.name).toBeNull();
  });

  it("a subdomain of a wellD domain is not a wellD domain: it is listed (AC-2.2)", async () => {
    const { project } = await seedWithDesk();
    expect((await add(project.id, { email: "a@sub.welld.ch" })).status).toBe(201);
    expect((await add(project.id, { email: "a@welld.ch.client.test" })).status).toBe(201);
  });

  it("makes no outbound call: no teams read, no CRM call, no service token, no name lookup", async () => {
    const { project } = await seedWithDesk();
    resetCounters();
    expect((await add(project.id, { email: "quiet@client.test" })).status).toBe(201);
    expect(outboundCalls()).toBe(0);
  });

  it("lists the guest in the desk view, by its name, and the add's version is the next GET's version and ETag (R-D33)", async () => {
    const { project } = await seedWithDesk();
    const res = await add(project.id, { email: "tess@client.test", name: "Tess" });
    const view = await read(project.id);
    expect(view.status).toBe(200);
    expect(view.json.version).toBe(res.json.version);
    expect(view.headers.get("ETag")).toBe(res.headers.get("ETag"));
    expect(view.json.guests).toEqual([res.json.entry]);
  });

  it("the version the add answered is a current `If-Match`: a PATCH with it is 200, not 409 (R-D33)", async () => {
    const { project } = await seedWithDesk();
    const res = await add(project.id, { email: "tess@client.test" });
    const changed = await patch(project.id, { active: false }, res.json.version);
    expect(changed.status).toBe(200);
    expect(changed.json).toMatchObject({ active: false, version: res.json.version + 1 });
  });

  it("two adds answer two successive versions; the card holding the older one gets `version_conflict` on its next PATCH (P11)", async () => {
    const { project } = await seedWithDesk();
    const first = await add(project.id, { email: "one@client.test" });
    const second = await add(project.id, { email: "two@client.test" });
    expect([first.json.version, second.json.version]).toEqual([2, 3]);
    const stale = await patch(project.id, { active: false }, first.json.version);
    expect(stale.status).toBe(409);
    expect(stale.json).toMatchObject({ code: "version_conflict", currentVersion: 3 });
  });

  it("an erased guest's address becomes a NEW guest on the same desk list (the row keeps its null email)", async () => {
    const { project, desk } = await seedWithDesk();
    const erased = await db.deskGuest.create({ data: { email: null, erasedAt: new Date() } });
    await db.serviceDeskEntry.create({ data: { deskId: desk.id, guestId: erased.id, addedById: "user-pm-ch", removedAt: new Date() } });
    const res = await add(project.id, { email: "back@client.test" });
    expect(res.status).toBe(201);
    expect(res.json.entry.guestId).not.toBe(erased.id);
  });

  it("one address on two desks is ONE guest with two entries, each with its own name", async () => {
    const one = await seedWithDesk({ name: "One" });
    const two = await seedWithDesk({ name: "Two" });
    const a = await add(one.project.id, { email: "shared@client.test", name: "On the first" });
    const b = await add(two.project.id, { email: "SHARED@client.test", name: "On the second" });
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.json.entry.guestId).toBe(b.json.entry.guestId);
    expect(await guestCount()).toBe(1);
    expect(a.json.entry.name).toBe("On the first");
    expect(b.json.entry.name).toBe("On the second");
    expect((await read(one.project.id)).json.guests[0].name).toBe("On the first");
  });
});

describe("POST /projects/{id}/desk/guests: the refusals (AC-2.1, AC-2.2, AC-2.3)", () => {
  it("a deactivated desk: 409 `desk_inactive`, nothing written", async () => {
    const { project } = await seedWithDesk({}, { active: false, deactivatedAt: new Date() });
    const before = await world();
    const res = await add(project.id, { email: "late@client.test" });
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ status: 409, code: "desk_inactive" });
    expect(await world()).toEqual(before);
  });

  it.each(["a@welld.ch", "a@welld.it", "A@WELLD.CH", "  Colleague@Welld.It  "])(
    "an address of a wellD domain (%s): 422 `domain_not_allowed`, nothing written (AC-2.2)",
    async (email) => {
      const { project } = await seedWithDesk();
      const before = await world();
      const res = await add(project.id, { email });
      expect(res.status).toBe(422);
      expect(res.json).toMatchObject({ status: 422, code: "domain_not_allowed" });
      expect(await world()).toEqual(before);
    },
  );

  it("the same address in another case: 409 `already_listed`, one guest, one entry, no bump (AC-2.3)", async () => {
    const { project, desk } = await seedWithDesk();
    expect((await add(project.id, { email: "A@X.com" })).status).toBe(201);
    const before = await world();
    const res = await add(project.id, { email: "a@x.com", name: "Another name" });
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ status: 409, code: "already_listed" });
    expect(await world()).toEqual(before);
    expect(await entriesOf(desk.id)).toHaveLength(1);
    expect(await guestCount()).toBe(1);
  });

  it("an invalid body is 400 `validation_failed` and changes nothing", async () => {
    const { project } = await seedWithDesk();
    const before = await world();
    const long = "n".repeat(121);
    const bodies: unknown[] = [
      {},
      { email: 3 },
      { email: "" },
      { email: "no-at-sign" },
      { email: "two@@client.test" },
      { email: "a@b@client.test" },
      { email: "with space@client.test" },
      { email: "tab\t@client.test" },
      { email: "nul\u0000@client.test" },
      { email: "a@nodot" },
      { email: "ünï@client.test" }, // non-ASCII: refused, so the stored form is always what the database's lower() agrees with
      { email: `${"a".repeat(250)}@x.test` },
      { email: "ok@client.test", name: long },
      { email: "ok@client.test", name: "nul\u0000" },
      { email: "ok@client.test", name: 3 },
      { email: "ok@client.test", extra: 1 },
    ];
    for (const body of bodies) {
      const res = await add(project.id, body);
      expect({ body, status: res.status, code: res.json.code }).toEqual({ body, status: 400, code: "validation_failed" });
    }
    expect(await world()).toEqual(before);
  });

  it("a name of exactly 120 characters is accepted", async () => {
    const { project } = await seedWithDesk();
    expect((await add(project.id, { email: "long@client.test", name: "n".repeat(120) })).status).toBe(201);
  });
});

describe("POST /projects/{id}/desk/guests: the refusals, in the plan's order (R-N2, AC-1.3)", () => {
  it("without `project:manage` for any entity: 401 without a token, 403 `forbidden` before the body, nothing changes", async () => {
    const { project } = await seedWithDesk();
    const before = await world();
    expect((await add(project.id, { email: "a@client.test" }, null)).status).toBe(401);
    for (const body of [{}, { email: "a@client.test" }, { email: "a@welld.ch" }]) {
      for (const as of ["viewer", "outsider", "accounting"] as const) {
        const res = await add(project.id, body, as);
        expect({ body, as, status: res.status, code: res.json.code }).toEqual({ body, as, status: 403, code: "forbidden" });
      }
    }
    expect(await world()).toEqual(before);
  });

  it("with `project:manage` for the other entity only: an invalid body 400, a valid one 403 `out_of_scope`, nothing changes", async () => {
    const { project } = await seedWithDesk({ entity: "welld_it" });
    const before = await world();
    expect((await add(project.id, {})).status).toBe(400);
    const res = await add(project.id, { email: "a@client.test" });
    expect(res.status).toBe(403);
    expect(res.json).toMatchObject({ code: "out_of_scope" });
    expect(await world()).toEqual(before);
  });

  it("an unknown project is 404 `project_not_found`; a project without a desk 404 `desk_not_found`, before everything after it", async () => {
    const missing = await add("no-such-project", { email: "a@client.test" });
    expect(missing.status).toBe(404);
    expect(missing.json).toMatchObject({ code: "project_not_found" });
    const project = await seed({ state: "closed" });
    const none = await add(project.id, { email: "a@welld.ch" });
    expect(none.status).toBe(404);
    expect(none.json).toMatchObject({ code: "desk_not_found" });
  });

  it("the entity scope is checked before the desk is looked for: another entity's project without a desk is 403 `out_of_scope`", async () => {
    const project = await seed({ entity: "welld_it" });
    const res = await add(project.id, { email: "a@client.test" });
    expect(res.status).toBe(403);
    expect(res.json).toMatchObject({ code: "out_of_scope" });
  });

  it.each(CLOSED)("%s: `project_not_open` comes before `desk_inactive`, before `domain_not_allowed` and before `already_listed`", async (state) => {
    const { project, desk } = await seedWithDesk({ state }, { active: false, deactivatedAt: new Date() });
    await listGuest(desk.id, "listed@client.test");
    for (const email of ["new@client.test", "a@welld.ch", "listed@client.test"]) {
      const res = await add(project.id, { email });
      expect({ email, status: res.status, code: res.json.code, state: res.json.state }).toEqual({ email, status: 409, code: "project_not_open", state });
    }
  });

  it("`desk_inactive` comes before `domain_not_allowed`", async () => {
    const { project } = await seedWithDesk({}, { active: false, deactivatedAt: new Date() });
    const res = await add(project.id, { email: "a@welld.ch" });
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ code: "desk_inactive" });
  });
});

describe("POST /projects/{id}/desk/guests: a closed or cancelled project (AC-1.10; R-D32, P10)", () => {
  it.each(CLOSED)("%s: refused 409 `project_not_open` with the state, desk row, version and entries unchanged", async (state) => {
    const { project, desk } = await seedWithDesk({ state });
    await listGuest(desk.id, "listed@client.test", "Listed");
    const before = await world();
    const res = await add(project.id, { email: "new@client.test", name: "New" });
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ status: 409, code: "project_not_open", state });
    expect(await world()).toEqual(before);
  });

  it("after `closed → active` the same add succeeds on the desk as it was left", async () => {
    const { project } = await seedWithDesk({ state: "closed" });
    expect((await add(project.id, { email: "back@client.test" })).status).toBe(409);
    await db.project.update({ where: { id: project.id }, data: { state: "active" } });
    const res = await add(project.id, { email: "back@client.test" });
    expect(res.status).toBe(201);
    expect(res.json.version).toBe(2);
  });

  it("a close holding the project row between the check and the write refuses the add: 409, nothing changes", async () => {
    const { project } = await seedWithDesk({ state: "active" });
    const before = await world();
    const close = holding(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "project" WHERE "id" = ${project.id} FOR UPDATE`;
      await tx.project.update({ where: { id: project.id }, data: { state: "closed" } });
    });
    await close.lockTaken;
    const pending = add(project.id, { email: "raced@client.test" });
    await Bun.sleep(200);
    close.release();
    await close.done;
    const res = await pending;
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ code: "project_not_open", state: "closed" });
    expect(await world()).toEqual(before);
  });
});

describe("POST /projects/{id}/desk/guests: re-adding a removed entry (AC-2.7)", () => {
  it("re-opens the entry in place: the same guest id, `removedAt` cleared, the new name, no second row", async () => {
    const { project, desk } = await seedWithDesk();
    const first = await add(project.id, { email: "back@client.test", name: "Old name" });
    expect((await remove(project.id, first.json.entry.guestId)).status).toBe(200);
    const again = await add(project.id, { email: "BACK@client.test", name: "New name" });
    expect(again.status).toBe(201);
    expect(again.json.entry).toMatchObject({ guestId: first.json.entry.guestId, email: "back@client.test", name: "New name" });
    expect(again.json.version).toBe(4);
    const rows = await entriesOf(desk.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ guestId: first.json.entry.guestId, name: "New name", removedAt: null });
    expect(await guestCount()).toBe(1);
    expect((await read(project.id)).json.guests.map((g: { guestId: string }) => g.guestId)).toEqual([first.json.entry.guestId]);
  });

  it("a re-add without a name clears the old name", async () => {
    const { project } = await seedWithDesk();
    const first = await add(project.id, { email: "back@client.test", name: "Old name" });
    await remove(project.id, first.json.entry.guestId);
    const again = await add(project.id, { email: "back@client.test" });
    expect(again.json.entry.name).toBeNull();
  });

  it("a guest removed from one desk and listed on another: re-adding to the first re-opens only its own entry", async () => {
    const one = await seedWithDesk({ name: "One" });
    const two = await seedWithDesk({ name: "Two" });
    const a = await add(one.project.id, { email: "both@client.test", name: "A" });
    await add(two.project.id, { email: "both@client.test", name: "B" });
    await remove(one.project.id, a.json.entry.guestId);
    expect((await entriesOf(two.desk.id))[0]!.removedAt).toBeNull();
    expect((await add(one.project.id, { email: "both@client.test", name: "A2" })).status).toBe(201);
    expect((await entriesOf(two.desk.id))[0]).toMatchObject({ name: "B", removedAt: null });
  });
});

describe("POST /projects/{id}/desk/guests: the races (AC-2.1; P12, R-N3)", () => {
  it("(a) a deactivation holding the desk row, committed after the add started: the add answers `desk_inactive`, no entry, the deactivation's version", async () => {
    const { project, desk } = await seedWithDesk();
    const deactivation = holding(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "service_desk" WHERE "id" = ${desk.id} FOR UPDATE`;
      await tx.serviceDesk.update({ where: { id: desk.id }, data: { active: false, deactivatedAt: new Date(), version: { increment: 1 } } });
    });
    await deactivation.lockTaken;
    const pending = add(project.id, { email: "late@client.test" });
    await Bun.sleep(250);
    deactivation.release();
    await deactivation.done;
    const res = await pending;
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ code: "desk_inactive" });
    expect(await entryCount()).toBe(0);
    expect(await guestCount()).toBe(0);
    expect(await deskOf(project.id)).toMatchObject({ active: false, version: 2 });
  });

  it("(b) a write holding the desk row and bumping its version, committed after a deactivation with the earlier `If-Match` started: `version_conflict`, the desk stays active", async () => {
    const { project, desk } = await seedWithDesk();
    const bump = holding(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "service_desk" WHERE "id" = ${desk.id} FOR UPDATE`;
      await tx.serviceDesk.update({ where: { id: desk.id }, data: { version: { increment: 1 } } });
    });
    await bump.lockTaken;
    const pending = patch(project.id, { active: false }, 1);
    await Bun.sleep(250);
    bump.release();
    await bump.done;
    const res = await pending;
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ code: "version_conflict", currentVersion: 2 });
    expect(await deskOf(project.id)).toMatchObject({ active: true, version: 2, deactivatedAt: null });
  });

  it("(b') a real add and a deactivation of the same version, started together: whichever loses gets a coherent answer and the desk is consistent", async () => {
    const { project, desk } = await seedWithDesk();
    const [added, deactivated] = await Promise.all([add(project.id, { email: "tie@client.test" }), patch(project.id, { active: false }, 1)]);
    const row = await deskOf(project.id);
    const entries = await entriesOf(desk.id);
    if (added.status === 201) {
      // the add went first: it bumped the version, so the deactivation held a stale one
      expect(deactivated.status).toBe(409);
      expect(deactivated.json.code).toBe("version_conflict");
      expect(row).toMatchObject({ active: true, version: 2 });
      expect(entries).toHaveLength(1);
    } else {
      // the deactivation went first: the add found the desk inactive and wrote nothing
      expect(deactivated.status).toBe(200);
      expect(added.status).toBe(409);
      expect(added.json.code).toBe("desk_inactive");
      expect(row).toMatchObject({ active: false, version: 2 });
      expect(entries).toHaveLength(0);
    }
  });

  it("(c) two concurrent adds of one address: one 201, one 409 `already_listed`, one entry, one guest, one bump", async () => {
    const { project, desk } = await seedWithDesk();
    const answers = await Promise.all([add(project.id, { email: "twin@client.test" }), add(project.id, { email: "TWIN@client.test" })]);
    expect(answers.map((res) => res.status).sort()).toEqual([201, 409]);
    expect(answers.find((res) => res.status === 409)?.json).toMatchObject({ code: "already_listed" });
    expect(await entriesOf(desk.id)).toHaveLength(1);
    expect(await guestCount()).toBe(1);
    expect((await deskOf(project.id)).version).toBe(2);
  });

  it("two adds of one address on two different desks at once: both 201, one guest", async () => {
    const one = await seedWithDesk({ name: "One" });
    const two = await seedWithDesk({ name: "Two" });
    const answers = await Promise.all([
      add(one.project.id, { email: "cross@client.test" }),
      add(two.project.id, { email: "cross@client.test" }),
    ]);
    expect(answers.map((res) => res.status)).toEqual([201, 201]);
    expect(await guestCount()).toBe(1);
    expect(await entryCount()).toBe(2);
  });

  it("two concurrent adds of different addresses: two 201s, versions 2 and 3, two entries", async () => {
    const { project, desk } = await seedWithDesk();
    const answers = await Promise.all([add(project.id, { email: "x@client.test" }), add(project.id, { email: "y@client.test" })]);
    expect(answers.map((res) => res.status)).toEqual([201, 201]);
    expect(answers.map((res) => res.json.version).sort()).toEqual([2, 3]);
    expect(await entriesOf(desk.id)).toHaveLength(2);
  });
});

// ─── DELETE /projects/{id}/desk/guests/{guestId} ─────────────────────────────────────────────────────────────────

describe("DELETE /projects/{id}/desk/guests/{guestId} (AC-2.7)", () => {
  it("removes a current entry: 200 `{version}` (not 204), version + 1 as body and ETag, only `removedAt` written", async () => {
    const { project, desk } = await seedWithDesk();
    const guest = await listGuest(desk.id, "gone@client.test", "Gone");
    const [entryBefore] = await entriesOf(desk.id);
    const guestBefore = await db.deskGuest.findUniqueOrThrow({ where: { id: guest.id } });
    resetCounters();
    const res = await remove(project.id, guest.id);
    expect(res.status).toBe(200);
    expect(res.headers.get("ETag")).toBe('"2"');
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.json).toEqual({ version: 2 });
    const [entryAfter] = await entriesOf(desk.id);
    expect(entryAfter!.removedAt).toBeInstanceOf(Date);
    expect({ ...entryAfter, removedAt: null }).toEqual({ ...entryBefore, removedAt: null });
    expect(await db.deskGuest.findUniqueOrThrow({ where: { id: guest.id } })).toEqual(guestBefore);
    expect(await deskOf(project.id)).toMatchObject({ version: 2, active: true, defaultAssigneeId: "user-pm-ch" });
    expect(outboundCalls()).toBe(0);
  });

  it("the guest leaves the desk view, and the answer's version is the next GET's version and ETag; a PATCH with it is 200 (R-D33)", async () => {
    const { project, desk } = await seedWithDesk();
    const guest = await listGuest(desk.id, "gone@client.test");
    const res = await remove(project.id, guest.id);
    const view = await read(project.id);
    expect(view.json.guests).toEqual([]);
    expect(view.json.version).toBe(res.json.version);
    expect(view.headers.get("ETag")).toBe(res.headers.get("ETag"));
    expect((await patch(project.id, { active: false }, res.json.version)).status).toBe(200);
  });

  it("removes from a deactivated desk too: the list is kept and can be edited while it is off", async () => {
    const { project, desk } = await seedWithDesk({}, { active: false, deactivatedAt: new Date() });
    const guest = await listGuest(desk.id, "gone@client.test");
    const res = await remove(project.id, guest.id);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ version: 2 });
  });

  it("a removed entry: 404 `guest_not_listed`, nothing bumped; a guest never listed, and one listed on another desk, likewise", async () => {
    const { project, desk } = await seedWithDesk();
    const other = await seedWithDesk({ name: "Other" });
    const removed = await listGuest(desk.id, "removed@client.test", null, new Date());
    const elsewhere = await listGuest(other.desk.id, "elsewhere@client.test");
    const before = await world();
    for (const guestId of [removed.id, elsewhere.id, "no-such-guest"]) {
      const res = await remove(project.id, guestId);
      expect({ guestId, status: res.status, code: res.json.code }).toEqual({ guestId, status: 404, code: "guest_not_listed" });
    }
    expect(await world()).toEqual(before);
  });

  it("an entry of one desk cannot be removed through another project's path (IDOR): the other list is untouched", async () => {
    const mine = await seedWithDesk({ name: "Mine" });
    const theirs = await seedWithDesk({ name: "Theirs" });
    const guest = await listGuest(theirs.desk.id, "theirs@client.test");
    const res = await remove(mine.project.id, guest.id);
    expect(res.status).toBe(404);
    expect((await entriesOf(theirs.desk.id))[0]!.removedAt).toBeNull();
    expect((await deskOf(theirs.project.id)).version).toBe(1);
  });

  it("two concurrent removals of one entry: one 200, one 404 `guest_not_listed`, bumped once", async () => {
    const { project, desk } = await seedWithDesk();
    const guest = await listGuest(desk.id, "twice@client.test");
    const answers = await Promise.all([remove(project.id, guest.id), remove(project.id, guest.id)]);
    expect(answers.map((res) => res.status).sort()).toEqual([200, 404]);
    expect(answers.find((res) => res.status === 404)?.json).toMatchObject({ code: "guest_not_listed" });
    expect((await deskOf(project.id)).version).toBe(2);
  });

  it("a removal racing an add of the same address ends consistent: the removal always succeeds, the entry is current iff the add came after it", async () => {
    const { project, desk } = await seedWithDesk();
    const guest = await listGuest(desk.id, "flip@client.test");
    const [removed, added] = await Promise.all([remove(project.id, guest.id), add(project.id, { email: "flip@client.test" })]);
    expect(removed.status).toBe(200);
    const [entry] = await entriesOf(desk.id);
    const version = (await deskOf(project.id)).version;
    if (added.status === 201) {
      // the add came after the removal and re-opened the entry in place
      expect(entry!.removedAt).toBeNull();
      expect(version).toBe(3);
    } else {
      // the add found the entry still current: refused, and the entry ends removed
      expect(added.status).toBe(409);
      expect(added.json.code).toBe("already_listed");
      expect(entry!.removedAt).not.toBeNull();
      expect(version).toBe(2);
    }
    expect(await entriesOf(desk.id)).toHaveLength(1);
  });
});

describe("DELETE /projects/{id}/desk/guests/{guestId}: the refusals, in the plan's order (R-N2, AC-1.3, AC-1.10)", () => {
  it("without `project:manage`: 401 without a token, 403 `forbidden`; nothing changes", async () => {
    const { project, desk } = await seedWithDesk();
    const guest = await listGuest(desk.id, "kept@client.test");
    const before = await world();
    expect((await remove(project.id, guest.id, null)).status).toBe(401);
    for (const as of ["viewer", "outsider", "accounting"] as const) {
      const res = await remove(project.id, guest.id, as);
      expect({ as, status: res.status, code: res.json.code }).toEqual({ as, status: 403, code: "forbidden" });
    }
    expect(await world()).toEqual(before);
  });

  it("with `project:manage` for the other entity only: 403 `out_of_scope`, nothing changes", async () => {
    const { project, desk } = await seedWithDesk({ entity: "welld_it" });
    const guest = await listGuest(desk.id, "kept@client.test");
    const before = await world();
    const res = await remove(project.id, guest.id);
    expect(res.status).toBe(403);
    expect(res.json).toMatchObject({ code: "out_of_scope" });
    expect(await world()).toEqual(before);
  });

  it("404 `project_not_found`, then 404 `desk_not_found`", async () => {
    const missing = await remove("no-such-project", "g1");
    expect(missing.status).toBe(404);
    expect(missing.json).toMatchObject({ code: "project_not_found" });
    const project = await seed({ state: "closed" });
    const none = await remove(project.id, "g1");
    expect(none.status).toBe(404);
    expect(none.json).toMatchObject({ code: "desk_not_found" });
  });

  it.each(CLOSED)("%s: refused 409 `project_not_open` with the state, before `guest_not_listed`; the entry and version unchanged", async (state) => {
    const { project, desk } = await seedWithDesk({ state });
    const guest = await listGuest(desk.id, "kept@client.test");
    const before = await world();
    const current = await remove(project.id, guest.id);
    expect(current.status).toBe(409);
    expect(current.json).toMatchObject({ code: "project_not_open", state });
    // an unknown id is told the project is closed, not whether the guest is on the list
    const unknown = await remove(project.id, "no-such-guest");
    expect(unknown.status).toBe(409);
    expect(unknown.json).toMatchObject({ code: "project_not_open", state });
    expect(await world()).toEqual(before);
  });

  it("after `closed → active` the same removal succeeds", async () => {
    const { project, desk } = await seedWithDesk({ state: "closed" });
    const guest = await listGuest(desk.id, "kept@client.test");
    expect((await remove(project.id, guest.id)).status).toBe(409);
    await db.project.update({ where: { id: project.id }, data: { state: "active" } });
    expect((await remove(project.id, guest.id)).status).toBe(200);
  });

  it("a close holding the project row between the check and the write refuses the removal: 409, nothing changes", async () => {
    const { project, desk } = await seedWithDesk({ state: "active" });
    const guest = await listGuest(desk.id, "kept@client.test");
    const before = await world();
    const close = holding(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "project" WHERE "id" = ${project.id} FOR UPDATE`;
      await tx.project.update({ where: { id: project.id }, data: { state: "closed" } });
    });
    await close.lockTaken;
    const pending = remove(project.id, guest.id);
    await Bun.sleep(200);
    close.release();
    await close.done;
    const res = await pending;
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ code: "project_not_open", state: "closed" });
    expect(await world()).toEqual(before);
  });
});

// ─── The ADR's rule: no log line and no refusal body names a guest ───────────────────────────────────────────────

describe("a guest's address and name are in no log line and no refusal body (ADR 20261221-a-guests-identity-…)", () => {
  const ADDRESS = "sentinel.guest.9f3a7c@client.test";
  const NAME = "Sentinel Nameplate 4d1e";
  const OWN = "sentinel.colleague.5b2e@welld.ch";
  const SECRETS = [ADDRESS, NAME, OWN, "9f3a7c", "4d1e", "5b2e"];

  const lines: string[] = [];
  const spies: ReturnType<typeof spyOn>[] = [];
  beforeEach(() => {
    lines.length = 0;
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      spies.push(spyOn(console, method).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" "))));
    }
  });
  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  });

  it("holds through every add and remove, refused or not", async () => {
    const { project, desk } = await seedWithDesk();
    const closed = await seedWithDesk({ name: "Closed", state: "closed" });
    const inactive = await seedWithDesk({ name: "Inactive" }, { active: false, deactivatedAt: new Date() });
    const bodies: string[] = [];
    const note = (res: { status: number; json: unknown }) => bodies.push(JSON.stringify(res.json ?? null));

    const added = await add(project.id, { email: ADDRESS, name: NAME });
    expect(added.status).toBe(201);
    note(await add(project.id, { email: ADDRESS.toUpperCase(), name: NAME })); // already_listed
    note(await add(project.id, { email: OWN, name: NAME })); // domain_not_allowed
    note(await add(project.id, { email: `${ADDRESS} x`, name: NAME })); // validation
    note(await add(project.id, { email: ADDRESS, name: NAME.repeat(10) })); // validation
    note(await add(project.id, { email: ADDRESS, name: NAME }, "viewer")); // forbidden
    note(await add(closed.project.id, { email: ADDRESS, name: NAME })); // project_not_open
    note(await add(inactive.project.id, { email: ADDRESS, name: NAME })); // desk_inactive
    note(await add("no-such-project", { email: ADDRESS, name: NAME })); // project_not_found
    note(await remove(project.id, added.json.entry.guestId));
    note(await remove(project.id, added.json.entry.guestId)); // guest_not_listed
    note(await remove(closed.project.id, added.json.entry.guestId));
    void desk;

    const all = [...bodies, ...lines].join("\n").toLowerCase();
    for (const secret of SECRETS) expect({ secret, leaked: all.includes(secret.toLowerCase()) }).toEqual({ secret, leaked: false });
  });

  it("an unexpected database failure is answered 500 and logged without the guest's data", async () => {
    const { project } = await seedWithDesk();
    // A real failure whose own text quotes the row, as a CHECK violation's does ("Failing row contains (…)"): a trigger that
    // raises with the entry's name. It lives for this test only.
    await db.$executeRawUnsafe(`CREATE FUNCTION desk_guests_test_boom() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'Failing row contains (%)', NEW."name" USING ERRCODE = '23514'; END $$`);
    await db.$executeRawUnsafe(
      `CREATE TRIGGER desk_guests_test_boom BEFORE INSERT ON "service_desk_entry" FOR EACH ROW EXECUTE FUNCTION desk_guests_test_boom()`,
    );
    let res;
    try {
      res = await add(project.id, { email: ADDRESS, name: NAME });
    } finally {
      await db.$executeRawUnsafe(`DROP TRIGGER desk_guests_test_boom ON "service_desk_entry"`);
      await db.$executeRawUnsafe(`DROP FUNCTION desk_guests_test_boom()`);
    }
    expect(res.status).toBe(500);
    expect(await entryCount()).toBe(0);
    expect(lines.some((line) => line.includes("A desk guest write failed"))).toBe(true); // the failure is logged, without the row
    // No exclusion: lib/db.ts logs a failed query by its code only (T17), so Prisma's own line cannot quote the row either.
    expect(lines.some((line) => line.includes("prisma:error"))).toBe(true); // the operator still gets a signal
    const all = [JSON.stringify(res.json), ...lines].join("\n").toLowerCase();
    for (const secret of SECRETS) expect({ secret, leaked: all.includes(secret.toLowerCase()) }).toEqual({ secret, leaked: false });
  });
});
