/**
 * The migration `*_service_desk` (specs/20261221-service-desk T5): the desk of a project, the guests on its lists and
 * the list entries. Purely additive. Built in a scratch schema INSIDE a transaction that is rolled back (the pattern of
 * migration.attachedTeam.test.ts); the last test drives the shared `*_test` database through `resetWorld()`.
 */
import { SQL } from "bun";
import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { db, resetWorld } from "./test-support/world";

const MIGRATIONS = join(import.meta.dir, "..", "prisma", "migrations");
const DIRS = readdirSync(MIGRATIONS).filter((name) => name !== "migration_lock.toml").sort();
const sqlOf = (dir: string): string => readFileSync(join(MIGRATIONS, dir, "migration.sql"), "utf-8");

type Tx = { unsafe(query: string): Promise<Record<string, unknown>[]> };
class Rollback extends Error {}

const databaseUrl = (): string => {
  const url = new URL(process.env["DATABASE_URL"]!);
  url.search = "";
  return url.toString();
};

const NEW_MIGRATION = "20261221120000_service_desk";

/** Every migration before the new one in a scratch schema; the new one applied unless `apply` is false; rolled back after. */
async function withMigration(scenario: (tx: Tx) => Promise<void>, apply = true): Promise<void> {
  const sql = new SQL(databaseUrl());
  try {
    await sql.begin(async (tx: Tx) => {
      await tx.unsafe("CREATE SCHEMA migration_scratch_desk; SET LOCAL search_path TO migration_scratch_desk");
      for (const dir of DIRS.filter((name) => name < NEW_MIGRATION)) await tx.unsafe(sqlOf(dir));
      if (apply) await tx.unsafe(sqlOf(NEW_MIGRATION));
      await scenario(tx);
      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  } finally {
    await sql.close();
  }
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
/** Runs a statement under a savepoint, so a refusal does not abort the scenario's transaction; the refusal's message, else null. */
const refused = async (tx: Tx, query: string): Promise<string | null> => {
  await tx.unsafe("SAVEPOINT attempt");
  try {
    await tx.unsafe(query);
    await tx.unsafe("RELEASE SAVEPOINT attempt");
    return null;
  } catch (error) {
    await tx.unsafe("ROLLBACK TO SAVEPOINT attempt");
    return message(error);
  }
};

const seedProject = (id: string) =>
  `INSERT INTO "project" ("id", "name", "type", "entity", "companyId", "projectManagerId", "createdById", "updatedAt")
   VALUES ('${id}', 'P ${id}', 't_and_m', 'welld_ch', 'co-1', 'user-1', 'user-1', now())`;
const seedDesk = (id: string, projectId: string) =>
  `INSERT INTO "service_desk" ("id", "projectId", "defaultAssigneeId", "createdById", "updatedAt")
   VALUES ('${id}', '${projectId}', 'user-1', 'user-1', now())`;
const seedGuest = (id: string, email: string | null) =>
  email === null
    ? `INSERT INTO "desk_guest" ("id", "email", "erasedAt") VALUES ('${id}', NULL, now())`
    : `INSERT INTO "desk_guest" ("id", "email") VALUES ('${id}', '${email}')`;

describe("migration service_desk", () => {
  it("is the one after `20261126120000_attached_team`", () => {
    expect(DIRS.indexOf(NEW_MIGRATION)).toBe(DIRS.indexOf("20261126120000_attached_team") + 1);
  });

  it("applies on the schema as shipped, touching no existing row (AC-1.1)", async () => {
    await withMigration(async (tx) => {
      await tx.unsafe(seedProject("p0"));
      await tx.unsafe(sqlOf(NEW_MIGRATION));
      expect((await tx.unsafe(`SELECT count(*)::int AS n FROM "project"`))[0]!["n"]).toBe(1);
      for (const table of ["service_desk", "desk_guest", "service_desk_entry"]) {
        expect((await tx.unsafe(`SELECT count(*)::int AS n FROM "${table}"`))[0]!["n"]).toBe(0);
      }
    }, false);
  });

  it("holds one desk per project, active and at version 1 by default (AC-1.1)", async () => {
    await withMigration(async (tx) => {
      await tx.unsafe(seedProject("p1"));
      await tx.unsafe(seedDesk("d1", "p1"));
      const row = (await tx.unsafe(`SELECT "active", "version", "deactivatedAt" FROM "service_desk" WHERE "id" = 'd1'`))[0]!;
      expect(row["active"]).toBe(true);
      expect(row["version"]).toBe(1);
      expect(row["deactivatedAt"]).toBeNull();
      expect(await refused(tx, seedDesk("d2", "p1"))).toContain("service_desk_projectId_key");
      await tx.unsafe(seedProject("p2"));
      expect(await refused(tx, seedDesk("d3", "p2"))).toBeNull();
    });
  });

  it("refuses a desk on a project that does not exist", async () => {
    await withMigration(async (tx) => {
      expect(await refused(tx, seedDesk("d1", "nope"))).toContain("service_desk_projectId_fkey");
    });
  });

  it("refuses two equal non-null emails while any number of erased (NULL) guests coexist (AC-2.3)", async () => {
    await withMigration(async (tx) => {
      expect(await refused(tx, seedGuest("g1", "a@example.test"))).toBeNull();
      expect(await refused(tx, seedGuest("g2", "a@example.test"))).toContain("desk_guest_email_key");
      expect(await refused(tx, seedGuest("g3", null))).toBeNull();
      expect(await refused(tx, seedGuest("g4", null))).toBeNull();
    });
  });

  it("refuses a mixed erased row: email and erasedAt are both set or both unset (desk_guest_erased_shape)", async () => {
    await withMigration(async (tx) => {
      expect(await refused(tx, `INSERT INTO "desk_guest" ("id", "email", "erasedAt") VALUES ('g1', 'a@example.test', now())`)).toContain(
        "desk_guest_erased_shape",
      );
      expect(await refused(tx, `INSERT INTO "desk_guest" ("id", "email") VALUES ('g2', NULL)`)).toContain("desk_guest_erased_shape");
      await tx.unsafe(seedGuest("g3", "b@example.test"));
      expect(await refused(tx, `UPDATE "desk_guest" SET "email" = NULL WHERE "id" = 'g3'`)).toContain("desk_guest_erased_shape");
      expect(await refused(tx, `UPDATE "desk_guest" SET "email" = NULL, "erasedAt" = now() WHERE "id" = 'g3'`)).toBeNull();
    });
  });

  it("refuses a non-normalised or out-of-bounds email (desk_guest_email_shape)", async () => {
    await withMigration(async (tx) => {
      const bad = ["A@example.test", " a@example.test", "a@example.test ", "ab", "y".repeat(255)];
      for (const [i, email] of bad.entries()) {
        const error = await refused(tx, `INSERT INTO "desk_guest" ("id", "email") VALUES ('b${i}', '${email}')`);
        expect(error).toContain("desk_guest_email_shape");
      }
      for (const [i, email] of ["a.b@e.test", "abc", "y".repeat(254)].entries()) {
        expect(await refused(tx, `INSERT INTO "desk_guest" ("id", "email") VALUES ('ok${i}', '${email}')`)).toBeNull();
      }
    });
  });

  it("keys an entry by (deskId, guestId): once per pair, one guest on many desks, many guests on one desk", async () => {
    await withMigration(async (tx) => {
      await tx.unsafe(seedProject("p1"));
      await tx.unsafe(seedProject("p2"));
      await tx.unsafe(seedDesk("d1", "p1"));
      await tx.unsafe(seedDesk("d2", "p2"));
      await tx.unsafe(seedGuest("g1", "a@example.test"));
      await tx.unsafe(seedGuest("g2", "b@example.test"));
      const entry = (d: string, g: string) =>
        `INSERT INTO "service_desk_entry" ("deskId", "guestId", "addedById") VALUES ('${d}', '${g}', 'user-1')`;
      expect(await refused(tx, entry("d1", "g1"))).toBeNull();
      expect(await refused(tx, entry("d1", "g1"))).toContain("service_desk_entry_pkey");
      expect(await refused(tx, entry("d1", "g2"))).toBeNull();
      expect(await refused(tx, entry("d2", "g1"))).toBeNull();
      const row = (await tx.unsafe(`SELECT "name", "removedAt" FROM "service_desk_entry" WHERE "deskId" = 'd1' AND "guestId" = 'g1'`))[0]!;
      expect(row["name"]).toBeNull();
      expect(row["removedAt"]).toBeNull();
      expect(await refused(tx, entry("nope", "g1"))).toContain("service_desk_entry_deskId_fkey");
      expect(await refused(tx, entry("d1", "nope"))).toContain("service_desk_entry_guestId_fkey");
    });
  });

  it("indexes the guest id of an entry", async () => {
    await withMigration(async (tx) => {
      const rows = await tx.unsafe(
        `SELECT indexname FROM pg_indexes WHERE schemaname = 'migration_scratch_desk' AND tablename = 'service_desk_entry'`,
      );
      expect(rows.map((r) => r["indexname"])).toContain("service_desk_entry_guestId_idx");
    });
  });

  it("makes every foreign key ON DELETE RESTRICT: a project with a desk, a desk or a guest with an entry cannot be deleted", async () => {
    await withMigration(async (tx) => {
      const rules = await tx.unsafe(
        `SELECT conname, confdeltype FROM pg_constraint
          WHERE contype = 'f' AND conrelid IN ('service_desk'::regclass, 'desk_guest'::regclass, 'service_desk_entry'::regclass)`,
      );
      expect(rules.map((r) => r["conname"]).sort()).toEqual([
        "service_desk_entry_deskId_fkey",
        "service_desk_entry_guestId_fkey",
        "service_desk_projectId_fkey",
      ]);
      for (const rule of rules) expect(rule["confdeltype"]).toBe("r");

      await tx.unsafe(seedProject("p1"));
      await tx.unsafe(seedDesk("d1", "p1"));
      await tx.unsafe(seedGuest("g1", "a@example.test"));
      await tx.unsafe(`INSERT INTO "service_desk_entry" ("deskId", "guestId", "addedById") VALUES ('d1', 'g1', 'user-1')`);
      expect(await refused(tx, `DELETE FROM "desk_guest" WHERE "id" = 'g1'`)).toContain("service_desk_entry_guestId_fkey");
      expect(await refused(tx, `DELETE FROM "service_desk" WHERE "id" = 'd1'`)).toContain("service_desk_entry_deskId_fkey");
      expect(await refused(tx, `DELETE FROM "project" WHERE "id" = 'p1'`)).toContain("service_desk_projectId_fkey");
    });
  });
});

describe("resetWorld with a desk left behind (review finding B2)", () => {
  it("deletes the entries, the desks and the guests before the project, so a leftover desk does not break the next reset", async () => {
    await resetWorld();
    const project = await db.project.create({
      data: { name: "P desk", type: "t_and_m", entity: "welld_ch", companyId: "co-1", projectManagerId: "user-1", createdById: "user-1" },
    });
    const desk = await db.serviceDesk.create({ data: { projectId: project.id, defaultAssigneeId: "user-1", createdById: "user-1" } });
    const guest = await db.deskGuest.create({ data: { email: "left.behind@example.test" } });
    await db.serviceDeskEntry.create({ data: { deskId: desk.id, guestId: guest.id, addedById: "user-1" } });

    await resetWorld();

    expect(await db.serviceDeskEntry.count()).toBe(0);
    expect(await db.serviceDesk.count()).toBe(0);
    expect(await db.deskGuest.count()).toBe(0);
    expect(await db.project.count()).toBe(0);
  });
});
