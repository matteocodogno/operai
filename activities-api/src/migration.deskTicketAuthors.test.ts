/**
 * specs/20261221-service-desk-portal T3 (AC-5.1, AC-4.4; R-B1): a ticket a guest or an application opens has no author, and
 * a file a guest uploads has a guest uploader. The two walls are asserted by constraint NAME, so a row refused for another
 * reason cannot pass:
 *  - `activity_author_or_ticket`: only a ticket may have no author;
 *  - `activity_file_uploader`: a file has exactly one uploader, a colleague or a guest.
 *
 * The last test takes the database back to the shape before the migration, puts rows in it and runs the migration FILE
 * over them, inside a transaction that is always rolled back (DDL is transactional in Postgres).
 *
 * Runs against the `*_test` database (src/test-support/env.ts, the `bun test` preload).
 */
import { beforeEach, describe, expect, it } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { db } from "./lib/db";
import type { Prisma } from "./lib/generated/prisma/client";

// The suite deletes rows: it must never be pointed at anything but a test database.
if (!new URL(process.env["DATABASE_URL"]!).pathname.endsWith("_test")) throw new Error("refusing to run: not a _test database");

beforeEach(async () => {
  await db.activityFile.deleteMany();
  await db.taskBlocker.deleteMany();
  await db.activityParticipant.deleteMany();
  await db.activity.deleteMany();
});

type Tx = Prisma.TransactionClient;

const insertActivity = (tx: Tx, id: string, author: string | null, ticket: string | null) =>
  tx.$executeRaw`
    INSERT INTO activity (id, kind, type, "hostApp", "hostType", "hostId", subject, "occurredAt", "authorUserId", "ticketGuestId", "updatedAt")
    VALUES (${id}, 'operational', 'task', 'projects', 'project', 'project-1', 'Printer is down', now(), ${author}, ${ticket}, now())`;

const insertFile = (tx: Tx, id: string, user: string | null, guest: string | null) =>
  tx.$executeRaw`
    INSERT INTO activity_file (id, "activityId", kind, "fileName", "contentType", "sizeBytes", "objectKey", "uploadedByUserId", "uploadedByGuestId")
    VALUES (${id}, 'a1', 'attachment', 'x.pdf', 'application/pdf', 10, ${`activities/a1/${id}`}, ${user}, ${guest})`;

const refusedBy = (constraint: string, write: PromiseLike<unknown>) =>
  expect(
    (async () => {
      await write;
    })(),
  ).rejects.toEqual(expect.objectContaining({ message: expect.stringContaining(constraint) }));

describe("activity_author_or_ticket", () => {
  const WALL = "activity_author_or_ticket";

  it("accepts a ticket without an author, a ticket with one, and an internal task with one", async () => {
    await insertActivity(db, "a1", null, "guest-1");
    await insertActivity(db, "a2", "user-1", "guest-1");
    await insertActivity(db, "a3", "user-1", null);
    const rows = await db.activity.findMany({ orderBy: { id: "asc" }, select: { authorUserId: true } });
    expect(rows.map((row) => row.authorUserId)).toEqual([null, "user-1", "user-1"]);
  });

  it("refuses an activity with neither, at insert and at update", async () => {
    await refusedBy(WALL, insertActivity(db, "a1", null, null));
    await insertActivity(db, "a2", "user-1", null);
    await refusedBy(WALL, db.$executeRaw`UPDATE activity SET "authorUserId" = NULL WHERE id = 'a2'`);
  });
});

describe("activity_file_uploader", () => {
  const WALL = "activity_file_uploader";
  beforeEach(async () => {
    await insertActivity(db, "a1", "user-1", "guest-1");
  });

  it("accepts a colleague's file and a guest's file, neither declared at creation unless it says so", async () => {
    await insertFile(db, "f1", "user-1", null);
    await insertFile(db, "f2", null, "guest-1");
    const rows = await db.activityFile.findMany({
      orderBy: { id: "asc" },
      select: { uploadedByUserId: true, uploadedByGuestId: true, declaredAtCreate: true },
    });
    expect(rows).toEqual([
      { uploadedByUserId: "user-1", uploadedByGuestId: null, declaredAtCreate: false },
      { uploadedByUserId: null, uploadedByGuestId: "guest-1", declaredAtCreate: false },
    ]);
  });

  it("refuses no uploader and two uploaders", async () => {
    await refusedBy(WALL, insertFile(db, "f1", null, null));
    await refusedBy(WALL, insertFile(db, "f2", "user-1", "guest-1"));
    expect(await db.activityFile.count()).toBe(0);
  });
});

const migrationSql = (): string => {
  const root = join(import.meta.dir, "..", "prisma", "migrations");
  const name = readdirSync(root).find((dir) => dir.endsWith("_desk_ticket_authors"));
  if (!name) throw new Error("the desk_ticket_authors migration is missing");
  expect(name > "20261221120000_desk_tickets").toBe(true);
  return readFileSync(join(root, name, "migration.sql"), "utf8");
};

describe("the migration over rows that were there before it", () => {
  it("applies, validates both checks and reads declaredAtCreate = false on an existing file", async () => {
    const statements = migrationSql()
      .replace(/--.*$/gm, "")
      .split(";")
      .map((statement) => statement.trim())
      .filter(Boolean);
    const rollback = new Error("rollback");

    await expect(
      db.$transaction(async (tx) => {
        for (const undo of [
          "ALTER TABLE activity DROP CONSTRAINT activity_author_or_ticket",
          'ALTER TABLE activity ALTER COLUMN "authorUserId" SET NOT NULL',
          "ALTER TABLE activity_file DROP CONSTRAINT activity_file_uploader",
          'ALTER TABLE activity_file DROP COLUMN "uploadedByGuestId"',
          'ALTER TABLE activity_file DROP COLUMN "declaredAtCreate"',
          'ALTER TABLE activity_file ALTER COLUMN "uploadedByUserId" SET NOT NULL',
        ]) await tx.$executeRawUnsafe(undo);
        await insertActivity(tx, "a1", "user-1", null);
        await tx.$executeRaw`
          INSERT INTO activity_file (id, "activityId", kind, "fileName", "contentType", "sizeBytes", "objectKey", "uploadedByUserId")
          VALUES ('f1', 'a1', 'attachment', 'x.pdf', 'application/pdf', 10, 'activities/a1/f1', 'user-1')`;

        for (const statement of statements) await tx.$executeRawUnsafe(statement);

        const files = await tx.$queryRaw`SELECT "uploadedByUserId", "uploadedByGuestId", "declaredAtCreate" FROM activity_file`;
        expect(files).toEqual([{ uploadedByUserId: "user-1", uploadedByGuestId: null, declaredAtCreate: false }]);
        const checks = await tx.$queryRaw`
          SELECT conname, convalidated FROM pg_constraint
          WHERE conname IN ('activity_author_or_ticket', 'activity_file_uploader') ORDER BY conname`;
        expect(checks).toEqual([
          { conname: "activity_author_or_ticket", convalidated: true },
          { conname: "activity_file_uploader", convalidated: true },
        ]);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });
});
