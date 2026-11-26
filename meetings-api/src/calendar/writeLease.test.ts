import { beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createCalendarKit } from "../test-support/calendarKit";

// The write lease (specs/20261126-meeting-scheduling T70): the claim / check / release the change, the cancel and the deactivation pass
// share, over the real Postgres. A meeting is scheduled through the route (the fake Google holds its event); nothing here reaches Google.

const kit = await createCalendarKit();
const { LEASE_HOLDER_SELECT, LeaseLost, WRITE_LEASE_CLEARED, WRITE_LEASE_MS, claimWriteLease, holdsWriteLease, isWriteLeased, releaseWriteLease } =
  await import("./writeLease");

beforeEach(async () => {
  await kit.reset();
});

const SECOND = 1000;
const eventOf = (id: string) => kit.db.calendarEvent.findUniqueOrThrow({ where: { meetingId: id } });
const meetingOf = (id: string) => kit.db.meeting.findUniqueOrThrow({ where: { id } });

describe("claimWriteLease", () => {
  it("grants the lease for WRITE_LEASE_MS from `at` and stores exactly that instant", async () => {
    const m = await kit.scheduled();
    const at = new Date();
    const lease = await claimWriteLease(m.id, 0, at);
    expect(lease?.getTime()).toBe(at.getTime() + WRITE_LEASE_MS);
    expect((await eventOf(m.id)).writeLeaseUntil?.getTime()).toBe(lease!.getTime());
  });

  it("is refused while another writer holds the event, and the holder's lease is untouched", async () => {
    const m = await kit.scheduled();
    const at = new Date();
    const first = await claimWriteLease(m.id, 0, at);
    expect(await claimWriteLease(m.id, 0, new Date(at.getTime() + SECOND))).toBeNull();
    expect((await eventOf(m.id)).writeLeaseUntil?.getTime()).toBe(first!.getTime());
  });

  it("is granted again once the lease has run out (strictly before `at`), not at the very instant", async () => {
    const m = await kit.scheduled();
    const at = new Date();
    const first = await claimWriteLease(m.id, 0, at);
    expect(await claimWriteLease(m.id, 0, first!)).toBeNull();
    const later = new Date(first!.getTime() + 1);
    const second = await claimWriteLease(m.id, 0, later);
    expect(second?.getTime()).toBe(later.getTime() + WRITE_LEASE_MS);
  });

  it("is refused for another version, and for a meeting that is no longer a draft", async () => {
    const m = await kit.scheduled();
    expect(await claimWriteLease(m.id, 1, new Date())).toBeNull();
    await kit.db.meeting.update({ where: { id: m.id }, data: { status: "cancelled", cancelledAt: new Date(), cancelledVia: "creator" } });
    expect(await claimWriteLease(m.id, 0, new Date())).toBeNull();
    expect((await eventOf(m.id)).writeLeaseUntil).toBeNull();
  });

  it("is refused for a meeting with no event", async () => {
    expect(await claimWriteLease("00000000-0000-4000-8000-000000000000", 0, new Date())).toBeNull();
  });
});

describe("releaseWriteLease", () => {
  it("gives back the holder's own lease", async () => {
    const m = await kit.scheduled();
    const lease = (await claimWriteLease(m.id, 0, new Date()))!;
    await releaseWriteLease(m.id, lease);
    expect((await eventOf(m.id)).writeLeaseUntil).toBeNull();
  });

  it("leaves a lease that was taken over meanwhile alone", async () => {
    const m = await kit.scheduled();
    const mine = (await claimWriteLease(m.id, 0, new Date()))!;
    const theirs = new Date(mine.getTime() + 60 * SECOND);
    await kit.db.calendarEvent.update({ where: { meetingId: m.id }, data: { writeLeaseUntil: theirs } });
    await releaseWriteLease(m.id, mine);
    expect((await eventOf(m.id)).writeLeaseUntil?.getTime()).toBe(theirs.getTime());
  });

  it("never throws: a release the database refuses is a warning, the lease expires by itself", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(releaseWriteLease("any", new Date(Number.NaN))).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toBe("[calendar] could not release a write lease, it expires by itself");
    } finally {
      warn.mockRestore();
    }
  });
});

describe("holdsWriteLease", () => {
  const lease = new Date("2026-11-26T10:00:30.000Z");
  const held = { googleEventId: "ev1", lease, scheduleVersion: 3 };
  const current = (over: Partial<{ scheduleVersion: number; calendarEvent: { googleEventId: string; writeLeaseUntil: Date | null } | null }> = {}) => ({
    scheduleVersion: 3,
    calendarEvent: { googleEventId: "ev1", writeLeaseUntil: new Date(lease.getTime()) },
    ...over,
  });

  it("holds when the event, the lease instant and the version are all as they were (an equal instant, not the same object)", () => {
    expect(holdsWriteLease(current(), held)).toBe(true);
  });

  it.each([
    ["the meeting lost its event", current({ calendarEvent: null })],
    ["another event is on the meeting", current({ calendarEvent: { googleEventId: "ev2", writeLeaseUntil: lease } })],
    ["the lease was cleared", current({ calendarEvent: { googleEventId: "ev1", writeLeaseUntil: null } })],
    ["the lease was taken over", current({ calendarEvent: { googleEventId: "ev1", writeLeaseUntil: new Date(lease.getTime() + 1) } })],
    ["the version moved", current({ scheduleVersion: 4 })],
  ])("does not hold when %s", (_why, row) => {
    expect(holdsWriteLease(row, held)).toBe(false);
  });
});

describe("isWriteLeased", () => {
  const at = new Date("2026-11-26T10:00:00.000Z");
  it("is a live lease only when it runs out strictly after `at`", () => {
    expect(isWriteLeased({ writeLeaseUntil: null }, at)).toBe(false);
    expect(isWriteLeased({ writeLeaseUntil: new Date(at.getTime() - 1) }, at)).toBe(false);
    expect(isWriteLeased({ writeLeaseUntil: at }, at)).toBe(false);
    expect(isWriteLeased({ writeLeaseUntil: new Date(at.getTime() + 1) }, at)).toBe(true);
  });
});

describe("the shared pieces", () => {
  it("reads the holder's two fields and clears the one column", () => {
    expect(LEASE_HOLDER_SELECT).toEqual({ googleEventId: true, writeLeaseUntil: true });
    expect(WRITE_LEASE_CLEARED).toEqual({ writeLeaseUntil: null });
    expect(WRITE_LEASE_MS).toBe(30_000);
  });

  it("LeaseLost is told apart by its type and keeps its name and the caller's message", () => {
    const e = new LeaseLost("cancel lease lost");
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe("LeaseLost");
    expect(e.message).toBe("cancel lease lost");
  });

  it("a claim does not move the meeting itself (version and status stay)", async () => {
    const m = await kit.scheduled();
    const before = await meetingOf(m.id);
    await claimWriteLease(m.id, 0, new Date());
    const after = await meetingOf(m.id);
    expect([after.scheduleVersion, after.status]).toEqual([before.scheduleVersion, before.status]);
  });
});
