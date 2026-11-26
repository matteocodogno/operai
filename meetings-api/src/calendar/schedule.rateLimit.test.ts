import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createCalendarKit } from "../test-support/calendarKit";

// AC-1.4, AC-4.1, AC-4.3 (specs/20261126-meeting-scheduling T77; plan amendment 6, F7): the per-user write budget over `POST /meetings/schedule`,
// `POST /meetings/{id}/schedule`, `PATCH /meetings/{id}/schedule` and `POST /meetings/{id}/cancel` together, through the real app over the real
// Postgres with the fake Google. 10 per minute, 60 per hour, 200 distinct new external addresses per UTC day; checked after validation and
// before any write or Google call, so a refused call changes nothing; 429 `schedule_rate_limited` with `retryAfterSeconds` and `Retry-After`.

const kit = await createCalendarKit();
const { setWriteBudgetForTests, createWriteBudget } = await import("./writeBudget");

type Json = Record<string, any>;
const json = async (res: Response): Promise<Json> => (await res.json()) as Json;

beforeEach(async () => {
  await kit.reset();
  setWriteBudgetForTests(null);
});
afterEach(() => setWriteBudgetForTests(null));

const externals = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => ({ kind: "external", name: `Guest ${from + i}`, email: `guest${from + i}@client.example` }));
const patch = (id: string, body: unknown = {}, sub = "ann") => kit.changeSchedule(sub, id, body);

/** Nothing happened for the refused call: no Google call, no meeting, request or event row more. */
async function snapshot() {
  return {
    google: kit.google.calls.length,
    meetings: await kit.db.meeting.count(),
    requests: await kit.db.scheduleRequest.count(),
    events: await kit.db.calendarEvent.count(),
    participants: await kit.db.meetingParticipant.count(),
  };
}

async function expectLimited(res: Response): Promise<Json> {
  expect(res.status).toBe(429);
  const body = await json(res);
  expect(body["code"]).toBe("schedule_rate_limited");
  expect(body["title"]).toBe("Too Many Requests");
  expect(Number.isInteger(body["retryAfterSeconds"])).toBe(true);
  expect(body["retryAfterSeconds"]).toBeGreaterThanOrEqual(1);
  expect(res.headers.get("Retry-After")).toBe(String(body["retryAfterSeconds"]));
  return body;
}

describe("per minute", () => {
  it("refuses the 11th write in a minute across the four routes, and changes nothing", async () => {
    const a = await kit.scheduled(); // 1 create
    const b = await kit.scheduled(); // 2 create
    const draft = await kit.seedDraft();
    expect((await kit.addToCalendar("ann", draft.id, kit.formBody())).status).toBe(201); // 3 add to calendar
    expect((await patch(a.id, { title: "New title" })).status).toBe(200); // 4 change
    expect((await patch(a.id, {}, "ann")).status).toBe(412); // 5 change (stale: the service's refusal still counts)
    expect((await kit.cancel("ann", b.id)).status).toBe(200); // 6 cancel
    expect((await kit.cancel("ann", b.id)).status).toBe(409); // 7 cancel again
    expect((await kit.addToCalendar("ann", draft.id, kit.formBody())).status).toBe(409); // 8 add again
    expect((await kit.schedule("ann", kit.validBody())).status).toBe(201); // 9 create
    expect((await kit.cancel("ann", a.id)).status).toBe(200); // 10 cancel

    const before = await snapshot();
    await expectLimited(await kit.schedule("ann", kit.validBody())); // 11th: create
    await expectLimited(await kit.addToCalendar("ann", (await kit.seedDraft()).id, kit.formBody()));
    await expectLimited(await patch(a.id, { title: "Other" }));
    await expectLimited(await kit.cancel("ann", a.id));
    const after = await snapshot();
    expect({ ...after, meetings: after.meetings - 1 }).toEqual(before); // only the draft the test seeded itself
  });

  it("is per user: another user is unaffected, and DELETE is never refused", async () => {
    const mine = await kit.scheduled();
    for (let i = 0; i < 9; i++) expect((await patch(mine.id, {})).status).not.toBe(429);
    await expectLimited(await patch(mine.id, {}));
    await kit.scheduled({}, "bob");
    const del = await kit.call("ann", "DELETE", `/meetings/${mine.id}`);
    expect(del.status).not.toBe(429);
    expect(await kit.db.meeting.count({ where: { id: mine.id } })).toBe(0);
  });

  it("counts a replay of the same key like any call", async () => {
    const key = crypto.randomUUID();
    const body = kit.validBody();
    expect((await kit.schedule("ann", body, { key })).status).toBe(201);
    for (let i = 0; i < 9; i++) expect((await kit.schedule("ann", body, { key })).status).toBe(200);
    await expectLimited(await kit.schedule("ann", body, { key }));
  });

  it("does not count a request that is not valid", async () => {
    for (let i = 0; i < 15; i++) expect((await kit.schedule("ann", kit.validBody({ title: "" }))).status).toBe(422);
    expect((await kit.schedule("ann", kit.validBody())).status).toBe(201);
  });
});

describe("per hour", () => {
  it("refuses the 61st write in an hour", async () => {
    let now = Date.parse("2026-12-01T10:00:00Z");
    setWriteBudgetForTests(createWriteBudget({ now: () => now }));
    const m = await kit.scheduled();
    for (let i = 0; i < 59; i++) {
      now += 55_000;
      expect((await patch(m.id, {})).status).toBe(200);
    }
    now += 55_000;
    const before = await snapshot();
    const body = await expectLimited(await patch(m.id, {}));
    expect(body["retryAfterSeconds"]).toBeGreaterThan(60);
    expect(await snapshot()).toEqual(before);
  });
});

describe("distinct new external addresses per UTC day", () => {
  it("refuses a create inviting more than 200 new addresses, and an address already on the meeting does not count", async () => {
    for (let i = 0; i < 6; i++) await kit.scheduled({ participants: externals(30, i * 30) }); // 180
    const last = await kit.scheduled({ participants: externals(20, 180) }); // 200

    // Already on the meeting: the same list again changes nothing and costs nothing of the day's addresses.
    const same = await patch(last.id, { participants: externals(20, 180) });
    expect(same.status).toBe(200);
    // One address more than the day allows.
    const before = await snapshot();
    const body = await expectLimited(await patch(last.id, { participants: externals(21, 180) }));
    expect(body["retryAfterSeconds"]).toBeLessThanOrEqual(86_400);
    expect(await snapshot()).toEqual(before);
    // An address seen today is never counted twice, even on another meeting.
    expect((await kit.scheduled({ participants: externals(5, 0) })).id).toBeDefined();
    // Another user has their own day.
    expect((await kit.schedule("bob", kit.validBody({ participants: externals(30, 500) }))).status).toBe(201);
  });

  it("refuses an add to calendar inviting new addresses past the day", async () => {
    for (let i = 0; i < 6; i++) await kit.scheduled({ participants: externals(30, i * 30) });
    const draft = await kit.seedDraft({}, [{ name: "Guest 900", email: "guest900@client.example" }]);
    const before = await snapshot();
    // 22 addresses, one of them already on the meeting: 21 new, one past the day's 200.
    await expectLimited(await kit.addToCalendar("ann", draft.id, kit.formBody({ participants: externals(22, 900) })));
    expect(await snapshot()).toEqual(before);
    // 21 addresses, one already on the meeting: 20 new fit exactly.
    expect((await kit.addToCalendar("ann", draft.id, kit.formBody({ participants: externals(21, 900) }))).status).toBe(201);
  });
});
