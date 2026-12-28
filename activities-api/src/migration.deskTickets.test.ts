/**
 * specs/20261221-service-desk T1 (AC-6.1, AC-6.6): the external mark of a ticket, `activity.ticketGuestId`, and the two
 * walls the database puts around it, asserted by constraint NAME so a row refused for another reason cannot pass:
 *  - `activity_ticket_shape`: only a projects task carries it, 1 to 64 characters;
 *  - `activity_ticket_mark_immutable` (trigger): a direct SQL UPDATE cannot set, change or clear it.
 *
 * Runs against the `*_test` database (src/test-support/env.ts, the `bun test` preload).
 */
import { beforeEach, describe, expect, it } from "bun:test";
import { db } from "./lib/db";
import type { Prisma } from "./lib/generated/prisma/client";

beforeEach(async () => {
  await db.taskBlocker.deleteMany();
  await db.activityParticipant.deleteMany();
  await db.activity.deleteMany();
  await db.taskMeetingState.deleteMany();
});

const at = new Date("2026-12-22T10:00:00Z");

const crmData = (over: Partial<Prisma.ActivityUncheckedCreateInput> = {}): Prisma.ActivityUncheckedCreateInput => ({
  kind: "pre_sales",
  type: "note",
  hostApp: "crm",
  hostType: "company",
  hostId: "company-1",
  subject: "Call notes",
  occurredAt: at,
  authorUserId: "user-1",
  ...over,
});

const projectTask = (over: Partial<Prisma.ActivityUncheckedCreateInput> = {}): Prisma.ActivityUncheckedCreateInput => ({
  kind: "operational",
  type: "task",
  hostApp: "projects",
  hostType: "project",
  hostId: "project-1",
  subject: "Printer is down",
  occurredAt: at,
  authorUserId: "user-1",
  ...over,
});

const make = (data: Prisma.ActivityUncheckedCreateInput) => db.activity.create({ data });
const refusedBy = (constraint: string, write: PromiseLike<unknown>) =>
  expect(
    (async () => {
      await write;
    })(),
  ).rejects.toEqual(expect.objectContaining({ message: expect.stringContaining(constraint) }));

const markOf = async (id: string) =>
  (await db.$queryRaw<{ ticketGuestId: string | null }[]>`SELECT "ticketGuestId" FROM activity WHERE id = ${id}`)[0]
    ?.ticketGuestId;

describe("activity_ticket_shape (AC-6.1)", () => {
  const SHAPE = "activity_ticket_shape";

  it("accepts a projects task with a ticketGuestId, and every row without one", async () => {
    const ticket = await make(projectTask({ ticketGuestId: "guest-1" }));
    expect(await markOf(ticket.id)).toBe("guest-1");
    expect(await markOf((await make(projectTask())).id)).toBeNull();
    expect(await markOf((await make(crmData())).id)).toBeNull();
    expect(await markOf((await make(projectTask({ ticketGuestId: "g".repeat(64) }))).id)).toBe("g".repeat(64));
  });

  it("refuses a CRM activity, even a task, with one", async () => {
    await refusedBy(SHAPE, make(crmData({ ticketGuestId: "guest-1" })));
    await refusedBy(SHAPE, make(crmData({ type: "task", ticketGuestId: "guest-1" })));
  });

  it("refuses an empty or over-long one", async () => {
    await refusedBy(SHAPE, make(projectTask({ ticketGuestId: "" })));
    await refusedBy(SHAPE, make(projectTask({ ticketGuestId: "g".repeat(65) })));
  });

  it("refuses a non-task with one, by this rule alone", async () => {
    // A projects non-task is also refused by activity_host_shape, which Postgres evaluates first (name order). The
    // ticket rule is proven alone inside a transaction that drops that sibling and is ALWAYS rolled back (DDL is
    // transactional in Postgres), so nothing leaks into the next test.
    const rollback = new Error("rollback");
    await expect(
      db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("ALTER TABLE activity DROP CONSTRAINT activity_host_shape");
        await tx.activity.create({ data: projectTask({ type: "note", ticketGuestId: "guest-1" }) });
        throw rollback;
      }),
    ).rejects.toEqual(expect.objectContaining({ message: expect.stringContaining(SHAPE) }));
    // The sibling is still there: a projects note without a mark is still refused by it.
    await refusedBy("activity_host_shape", make(projectTask({ type: "note" })));
  });
});

describe("activity_ticket_mark_immutable (AC-6.6, the second wall)", () => {
  const WALL = "activity_ticket_mark_immutable";

  it("refuses a direct UPDATE that sets the mark on an internal task", async () => {
    const task = await make(projectTask());
    await refusedBy(WALL, db.$executeRaw`UPDATE activity SET "ticketGuestId" = 'guest-1' WHERE id = ${task.id}`);
    expect(await markOf(task.id)).toBeNull();
  });

  it("refuses a direct UPDATE that changes it", async () => {
    const ticket = await make(projectTask({ ticketGuestId: "guest-1" }));
    await refusedBy(WALL, db.$executeRaw`UPDATE activity SET "ticketGuestId" = 'guest-2' WHERE id = ${ticket.id}`);
    expect(await markOf(ticket.id)).toBe("guest-1");
  });

  it("refuses a direct UPDATE that clears it", async () => {
    const ticket = await make(projectTask({ ticketGuestId: "guest-1" }));
    await refusedBy(WALL, db.$executeRaw`UPDATE activity SET "ticketGuestId" = NULL WHERE id = ${ticket.id}`);
    expect(await markOf(ticket.id)).toBe("guest-1");
  });

  it("refuses the same through the ORM", async () => {
    const ticket = await make(projectTask({ ticketGuestId: "guest-1" }));
    await refusedBy(WALL, db.activity.update({ where: { id: ticket.id }, data: { ticketGuestId: null } }));
  });

  it("lets every other column of a ticket, and of an internal task, change; setting the same mark is not a change", async () => {
    const ticket = await make(projectTask({ ticketGuestId: "guest-1" }));
    const done = await db.activity.update({ where: { id: ticket.id }, data: { subject: "Renamed", completedAt: at, completedByUserId: "user-2" } });
    expect(done.subject).toBe("Renamed");
    await db.$executeRaw`UPDATE activity SET "ticketGuestId" = 'guest-1' WHERE id = ${ticket.id}`;
    expect(await markOf(ticket.id)).toBe("guest-1");
    const task = await make(projectTask());
    expect((await db.activity.update({ where: { id: task.id }, data: { subject: "Other" } })).subject).toBe("Other");
    expect(await markOf(task.id)).toBeNull();
  });
});
