import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createCalendarKit } from "../test-support/calendarKit";

// AC-1.4, AC-1.5, AC-1.6 (specs/20261126-meeting-scheduling T16, plan § Atomicity of create and change; ADR candidate C7): the create is
// idempotent per (caller, Idempotency-Key) and atomic across Google and the database. The same key twice, a concurrent pair and a retry
// after a timeout make ONE meeting and ONE event; a failed transaction takes its event back; a crash between the two leaves a pending
// request and a recovery job (T17 runs it). Real app, real Postgres, fake Google behind the real CalendarAccess.

const kit = await createCalendarKit();
// The calendar modules pull in the JWT middleware: they load after the kit installed the auth mocks.
const { createCalendarAccess, setCalendarAccessForTests } = await import("./access");
const { base32hex, googleEventIdFor, newMeetingId, SCHEDULE_LEASE_MS, RECOVERY_DELAY_MS, REQUEST_TTL_MS } = await import("./scheduleRequests");
const { CalendarError } = await import("./calendarClient");

type Json = Record<string, any>;
const json = async (res: Response): Promise<Json> => (await res.json()) as Json;

let spies: ReturnType<typeof spyOn>[];
beforeEach(async () => {
  await kit.reset();
  spies = [spyOn(console, "warn").mockImplementation(() => {}), spyOn(console, "error").mockImplementation(() => {}), spyOn(console, "log").mockImplementation(() => {})];
});
afterEach(() => spies.forEach((s) => s.mockRestore()));

const KEY = "6f1c9c52-5b1e-4f4e-9b7d-2f6b0f3c1a11";
const eventsOf = (user = "ann") => kit.google.eventsOf(`${user}@x.test`);
const live = (user = "ann") => eventsOf(user).filter((e) => e.status === "confirmed");
// One body for the whole file: a repeat carries exactly what the first request carried (the planned time included), as a real client's does.
const BASE = kit.validBody();
const form = (over: Record<string, unknown> = {}) => ({ ...BASE, ...over });
const send = (body: unknown = BASE, key: string | null = KEY, sub = "ann") => kit.schedule(sub, body, { key });

/** What one create leaves in the database. */
async function counts() {
  return {
    meetings: await kit.db.meeting.count(),
    participants: await kit.db.meetingParticipant.count(),
    events: await kit.db.calendarEvent.count(),
    requests: await kit.db.scheduleRequest.count(),
    reminders: await kit.db.meetingJob.count({ where: { kind: "meeting_reminder" } }),
    recovery: await kit.db.meetingJob.count({ where: { kind: "schedule_recovery" } }),
    notices: kit.fake.notices.length,
  };
}

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};

/** Google wrapped so that a test can hold the insert in flight (or watch it). */
function withInsertHook(hook: () => Promise<void>) {
  const wrapped = {
    ...kit.google,
    insertEvent: async (subject: string, input: Parameters<typeof kit.google.insertEvent>[1]) => {
      await hook();
      return kit.google.insertEvent(subject, input);
    },
  };
  setCalendarAccessForTests(createCalendarAccess({ client: wrapped, domains: ["x.test"] }));
}

describe("the ids of a create", () => {
  it("base32hex is RFC 4648's extended hex alphabet in lower case, no padding", () => {
    const enc = (s: string) => base32hex(Buffer.from(s));
    expect([enc(""), enc("f"), enc("fo"), enc("foo"), enc("foob"), enc("fooba"), enc("foobar")]).toEqual([
      "",
      "co",
      "cpng",
      "cpnmu",
      "cpnmuog",
      "cpnmuoj1",
      "cpnmuoj1e8",
    ]);
  });

  it("the event id is `op` + 40 characters of Google's alphabet, a pure function of the caller and the key", () => {
    const id = googleEventIdFor("ann", KEY);
    expect(id).toMatch(/^op[a-v0-9]{40}$/);
    expect(googleEventIdFor("ann", KEY)).toBe(id);
    expect(googleEventIdFor("bob", KEY)).not.toBe(id);
    expect(googleEventIdFor("ann", "6f1c9c52-5b1e-4f4e-9b7d-2f6b0f3c1a12")).not.toBe(id);
    // "a:bc" and "ab:c" must not collide: the separator is part of the hash input.
    expect(googleEventIdFor("a", "bc")).not.toBe(googleEventIdFor("ab", "c"));
  });

  it("a meeting id is a cuid-shaped text of 25 characters, different every time", () => {
    const ids = new Set(Array.from({ length: 200 }, newMeetingId));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(id).toMatch(/^c[a-v0-9]{24}$/);
  });

  it("the claim chooses them: the event carries the chosen meeting id and the chosen event id", async () => {
    const view = await json(await send());
    const request = await kit.db.scheduleRequest.findFirstOrThrow();
    expect(request.meetingId).toBe(view.id);
    expect(request.googleEventId).toBe(googleEventIdFor("ann", KEY));
    expect(live()[0]!.id).toBe(request.googleEventId);
    expect(live()[0]!.extendedProperties?.private?.["operaiMeetingId"]).toBe(view.id);
    expect((await kit.db.calendarEvent.findUniqueOrThrow({ where: { meetingId: view.id } })).googleEventId).toBe(request.googleEventId);
  });
});

describe("the key (AC-1.6)", () => {
  it.each([
    [null, "required"],
    ["", "required"],
    ["not-a-uuid", "invalid"],
    ["6f1c9c52-5b1e-4f4e-9b7d-2f6b0f3c1a1", "invalid"],
  ])("%j is refused as `Idempotency-Key` %s, with nothing asked of anyone", async (key, code) => {
    const res = await send(form(), key as string | null);
    expect(res.status).toBe(422);
    const body = await json(res);
    expect(body.code).toBe("validation");
    expect(body.errors).toEqual([{ field: "Idempotency-Key", code }]);
    expect(kit.google.calls).toHaveLength(0);
    expect(kit.fake.resolves).toHaveLength(0);
    expect(await counts()).toMatchObject({ meetings: 0, requests: 0 });
  });

  it("a missing key and a bad body are both named in one answer", async () => {
    const res = await send(form({ title: "" }), null);
    expect((await json(res)).errors).toEqual([{ field: "Idempotency-Key", code: "required" }, { field: "title", code: "required" }]);
  });
});

describe("the same key twice (AC-1.6)", () => {
  it("the repeat is 200 with the same meeting and ETag: one meeting, one event, one of everything the first made", async () => {
    const body = form({
      participants: [{ kind: "user", userId: "bob" }, { kind: "external", name: "Cora", email: "cora@client.example" }],
      originTaskId: "t1",
    });
    kit.activities.setTask({ id: "t1", kind: "pre_sales", deal: { id: "d1" } });
    const first = await send(body);
    expect(first.status).toBe(201);
    const before = await counts();
    const insertsBefore = kit.google.callsOf("insertEvent").length;

    const second = await send(body);
    expect(second.status).toBe(200);
    expect(second.headers.get("ETag")).toBe(first.headers.get("ETag"));
    expect((await json(second)).id).toBe((await json(first)).id);

    expect(await counts()).toEqual(before);
    expect(before).toMatchObject({ meetings: 1, participants: 2, events: 1, requests: 1, reminders: 2, recovery: 0, notices: 1 });
    expect(kit.google.callsOf("insertEvent")).toHaveLength(insertsBefore);
    expect(live()).toHaveLength(1);
    expect(await kit.db.taskMeetingNotice.count()).toBe(1);
    expect(await kit.db.meetingJob.count({ where: { kind: "calendar_channels" } })).toBe(1);
    // The repeat made no write in Google, and no other call either.
    expect(kit.google.calls.map((c) => c.method)).toEqual(["insertEvent"]);
  });

  it("the key's spelling does not matter (a UUID in upper case is the same key)", async () => {
    const first = await send(form(), KEY.toUpperCase());
    const second = await send(form(), KEY);
    expect([first.status, second.status]).toEqual([201, 200]);
    expect(await kit.db.meeting.count()).toBe(1);
  });

  it("a repeat is answered even if the host, the directory and the task service are down now", async () => {
    const body = form({ participants: [{ kind: "user", userId: "bob" }], originTaskId: "t1" });
    kit.activities.setTask({ id: "t1", kind: "pre_sales", deal: { id: "d1" } });
    const first = await send(body);
    expect(first.status).toBe(201);
    kit.fake.mode.resolve = { status: 503 };
    kit.directory.mode = "down";
    kit.activities.mode.activity = { status: 503 };
    const second = await send(body);
    expect(second.status).toBe(200);
    expect((await json(second)).id).toBe((await json(first)).id);
  });

  it("the key is the caller's: another user's identical key makes their own meeting", async () => {
    const mine = await send(form(), KEY, "ann");
    const theirs = await send(form(), KEY, "bob");
    expect([mine.status, theirs.status]).toEqual([201, 201]);
    expect((await json(mine)).id).not.toBe((await json(theirs)).id);
    expect(live("ann")).toHaveLength(1);
    expect(live("bob")).toHaveLength(1);
    expect(live("ann")[0]!.id).not.toBe(live("bob")[0]!.id);
  });

  it("a different body under the same key is 422 idempotency_key_reused: nothing is made, nothing asked of Google", async () => {
    const first = await send(form());
    expect(first.status).toBe(201);
    const calls = kit.google.calls.length;
    const before = await counts();

    for (const other of [form({ title: "Another title" }), form({ format: "in_person" }), form({ participants: [{ kind: "user", userId: "bob" }] })]) {
      const res = await send(other);
      expect(res.status).toBe(422);
      expect((await json(res)).code).toBe("idempotency_key_reused");
    }
    expect(kit.google.calls).toHaveLength(calls);
    expect(await counts()).toEqual(before);
  });

  it("the meeting of a finished create is gone (deleted): the key cannot make it again, 422 idempotency_key_reused", async () => {
    const first = await json(await send());
    await kit.db.meeting.delete({ where: { id: first.id } });
    const res = await send();
    expect(res.status).toBe(422);
    expect((await json(res)).code).toBe("idempotency_key_reused");
    expect(await kit.db.meeting.count()).toBe(0);
    expect(kit.google.callsOf("insertEvent")).toHaveLength(1);
  });
});

describe("a concurrent pair (AC-1.6)", () => {
  it("while the first is in flight the second is 409 schedule_in_progress with Retry-After; then both resolve to one meeting", async () => {
    const entered = deferred();
    const release = deferred();
    withInsertHook(async () => {
      entered.resolve();
      await release.promise;
    });

    const first = send();
    await entered.promise;
    const during = await send();
    expect(during.status).toBe(409);
    expect(during.headers.get("Retry-After")).toBe("2");
    expect((await json(during)).code).toBe("schedule_in_progress");
    expect(await kit.db.meeting.count()).toBe(0);

    release.resolve();
    const done = await first;
    expect(done.status).toBe(201);
    const after = await send();
    expect(after.status).toBe(200);
    expect((await json(after)).id).toBe((await json(done)).id);
    expect(await counts()).toMatchObject({ meetings: 1, events: 1, requests: 1 });
    expect(live()).toHaveLength(1);
    expect(kit.google.callsOf("insertEvent")).toHaveLength(1);
  });

  it.each([2, 3, 6])("%i requests fired together with one key: exactly one 201, no second event, no second meeting", async (n) => {
    for (let round = 0; round < 4; round++) {
      await kit.reset();
      const key = crypto.randomUUID();
      const body = form({ participants: [{ kind: "user", userId: "bob" }] });
      const results = await Promise.all(Array.from({ length: n }, () => send(body, key)));
      const statuses = results.map((r) => r.status).sort();
      expect(statuses.filter((s) => s === 201)).toHaveLength(1);
      expect(statuses.every((s) => s === 201 || s === 200 || s === 409)).toBe(true);
      expect(await counts()).toMatchObject({ meetings: 1, participants: 1, events: 1, requests: 1, reminders: 2, notices: 1 });
      expect(live()).toHaveLength(1);
      expect(kit.google.callsOf("insertEvent")).toHaveLength(1);
      // Whoever got a meeting got THE meeting.
      const ids = new Set((await Promise.all(results.filter((r) => r.status !== 409).map(json))).map((b) => b.id));
      expect(ids.size).toBe(1);
    }
  });
});

describe("a retry after a failure makes one meeting and one event (AC-1.5, AC-1.6)", () => {
  it("after a timeout that landed the event, and a get that failed too: the retry finds the event (409) and adopts it", async () => {
    kit.google.inject("insertEvent", "committed-then-timeout");
    kit.google.inject("getEvent", "unavailable");
    const first = await send();
    expect(first.status).toBe(503);
    expect((await json(first)).code).toBe("calendar_unavailable");
    expect(await kit.db.meeting.count()).toBe(0);
    expect(live()).toHaveLength(1);
    const pending = await kit.db.scheduleRequest.findFirstOrThrow();
    expect(pending).toMatchObject({ state: "pending", leaseUntil: null });

    const retry = await send();
    expect(retry.status).toBe(201);
    const view = await json(retry);
    expect(view.id).toBe(pending.meetingId);
    expect(await counts()).toMatchObject({ meetings: 1, events: 1, requests: 1, recovery: 0, reminders: 2, notices: 1 });
    expect(live()).toHaveLength(1);
    expect(live()[0]!.extendedProperties?.private?.["operaiMeetingId"]).toBe(view.id);
    // Both attempts used the one id; the second insert met a 409 and read the event it had made.
    const inserts = kit.google.callsOf("insertEvent");
    expect(inserts).toHaveLength(2);
    expect(inserts[1]!.eventId).toBe(inserts[0]!.eventId);
    expect(kit.google.calls.map((c) => c.method)).toEqual(["insertEvent", "getEvent", "insertEvent", "getEvent"]);
  });

  it("after a transient failure that landed nothing: the retry inserts again, one event", async () => {
    kit.google.inject("insertEvent", "unavailable");
    expect((await send()).status).toBe(503);
    expect(live()).toHaveLength(0);
    const retry = await send();
    expect(retry.status).toBe(201);
    expect(await counts()).toMatchObject({ meetings: 1, events: 1, requests: 1, recovery: 0 });
    expect(live()).toHaveLength(1);
  });

  it("after a refusal the claim is gone, so the same key may be tried again", async () => {
    kit.google.inject("insertEvent", "refused");
    expect((await send()).status).toBe(502);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
    expect((await send()).status).toBe(201);
    expect(await counts()).toMatchObject({ meetings: 1, events: 1, requests: 1 });
  });

  it("after a refusal of the account likewise", async () => {
    kit.google.inject("insertEvent", "not_available");
    expect((await send()).status).toBe(422);
    expect((await send()).status).toBe(201);
    expect(live()).toHaveLength(1);
  });

  it("a request whose own timeout landed the event and whose get finds it is the success, with no second event on the repeat", async () => {
    kit.google.inject("insertEvent", "committed-then-timeout");
    const first = await send();
    expect(first.status).toBe(201);
    const second = await send();
    expect(second.status).toBe(200);
    expect(live()).toHaveLength(1);
    expect(await counts()).toMatchObject({ meetings: 1, events: 1, requests: 1 });
  });

  it("the retry keeps the ids of the first claim", async () => {
    kit.google.inject("insertEvent", "unavailable");
    await send();
    const first = await kit.db.scheduleRequest.findFirstOrThrow();
    await send();
    const second = await kit.db.scheduleRequest.findFirstOrThrow();
    expect([second.id, second.meetingId, second.googleEventId]).toEqual([first.id, first.meetingId, first.googleEventId]);
  });
});

describe("the claim and its lease", () => {
  it("a claim is written before Google is asked, with the recovery job due 3 minutes on, naming the request", async () => {
    const seen = deferred();
    let during: { request: any; jobs: any[] } | null = null;
    withInsertHook(async () => {
      during = {
        request: await kit.db.scheduleRequest.findFirst(),
        jobs: await kit.db.meetingJob.findMany({ where: { kind: "schedule_recovery" } }),
      };
      seen.resolve();
    });
    const before = Date.now();
    const res = await send();
    await seen.promise;
    expect(res.status).toBe(201);

    const { request, jobs } = during!;
    expect(request).toMatchObject({ state: "pending", creatorUserId: "ann", idempotencyKey: KEY, organiserEmail: "ann@x.test" });
    expect(request.leaseUntil.getTime()).toBeGreaterThanOrEqual(before + SCHEDULE_LEASE_MS - 1_000);
    expect(request.payload).not.toBeNull();
    expect(request.requestHash).toMatch(/^[0-9a-f]{64}$/);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ kind: "schedule_recovery", attemptId: request.id, meetingId: null, maxAttempts: 3, state: "queued" });
    expect(jobs[0].runAfter.getTime()).toBeGreaterThanOrEqual(before + RECOVERY_DELAY_MS - 1_000);
    expect(jobs[0].runAfter.getTime()).toBeLessThanOrEqual(Date.now() + RECOVERY_DELAY_MS + 1_000);
  });

  it("a request whose lease is still held is 409 schedule_in_progress with Retry-After, and Google is not called", async () => {
    kit.google.inject("insertEvent", "unavailable");
    await send();
    await kit.db.scheduleRequest.updateMany({ data: { leaseUntil: new Date(Date.now() + 30_000) } });
    const calls = kit.google.calls.length;
    const res = await send();
    expect(res.status).toBe(409);
    expect(res.headers.get("Retry-After")).toBe("2");
    expect((await json(res)).code).toBe("schedule_in_progress");
    expect(kit.google.calls).toHaveLength(calls);
  });

  it("a pending request whose lease ran out is resumed: same ids, a fresh lease, ONE recovery job", async () => {
    kit.google.inject("insertEvent", "unavailable");
    await send();
    const before = await kit.db.scheduleRequest.findFirstOrThrow();
    await kit.db.scheduleRequest.update({ where: { id: before.id }, data: { leaseUntil: new Date(Date.now() - 5_000) } });
    // The job armed by the first claim is waiting; the resume replaces it rather than adding a second.
    expect(await kit.db.meetingJob.count({ where: { kind: "schedule_recovery", state: "queued" } })).toBe(1);

    const res = await send();
    expect(res.status).toBe(201);
    expect((await json(res)).id).toBe(before.meetingId);
    expect(await counts()).toMatchObject({ meetings: 1, events: 1, requests: 1, recovery: 0 });
  });

  it("two resumers of one expired claim: one wins the lease, the other is told it is in progress", async () => {
    kit.google.inject("insertEvent", "unavailable");
    await send();
    await kit.db.scheduleRequest.updateMany({ data: { leaseUntil: new Date(Date.now() - 5_000) } });
    const results = await Promise.all([send(), send(), send()]);
    expect(results.map((r) => r.status).filter((s) => s === 201)).toHaveLength(1);
    expect(results.every((r) => [200, 201, 409].includes(r.status))).toBe(true);
    expect(await counts()).toMatchObject({ meetings: 1, events: 1, requests: 1 });
    expect(live()).toHaveLength(1);
  });

  it("done requests older than a day are deleted when a new one is claimed; younger and pending ones stay", async () => {
    const mk = (key: string, ageMs: number, state: "done" | "pending" = "done") =>
      kit.db.scheduleRequest.create({
        data: {
          creatorUserId: "zoe",
          idempotencyKey: key,
          requestHash: "0".repeat(64),
          meetingId: newMeetingId(),
          googleEventId: googleEventIdFor("zoe", key),
          organiserEmail: "zoe@x.test",
          state,
          ...(state === "pending" ? { payload: { title: "Secret", invitees: [{ name: "Bo", email: "bo@y.test" }] } } : {}),
          createdAt: new Date(Date.now() - ageMs),
        },
      });
    await mk("old", REQUEST_TTL_MS + 60_000);
    await mk("young", REQUEST_TTL_MS - 3_600_000);
    await mk("old-pending", REQUEST_TTL_MS + 60_000, "pending");
    expect((await send()).status).toBe(201);
    const keys = (await kit.db.scheduleRequest.findMany({ select: { idempotencyKey: true } })).map((r) => r.idempotencyKey).sort();
    // a done row past 24 h goes; a pending one stays for the recovery / operator (OWASP F2)
    expect(keys).toEqual([KEY, "old-pending", "young"].sort());
  });

  describe("a stale pending request keeps its trace, not its personal data (OWASP F2 follow-up)", () => {
    const H = 3_600_000;
    const pendingRow = (key: string, ageMs: number) =>
      kit.db.scheduleRequest.create({
        data: {
          creatorUserId: "zoe",
          idempotencyKey: key,
          requestHash: "a".repeat(64),
          meetingId: newMeetingId(),
          googleEventId: googleEventIdFor("zoe", key),
          organiserEmail: "zoe@x.test",
          state: "pending",
          payload: { title: "Secret", invitees: [{ name: "Bo", email: "bo@y.test" }] },
          createdAt: new Date(Date.now() - ageMs),
        },
      });

    it("a pending row 25 h old loses only its payload on the next insert; one 23 h old keeps it; a done row 25 h old is gone", async () => {
      const old = await pendingRow("p25", 25 * H);
      const young = await pendingRow("p23", 23 * H);
      await kit.db.scheduleRequest.create({
        data: {
          creatorUserId: "zoe",
          idempotencyKey: "d25",
          requestHash: "b".repeat(64),
          meetingId: newMeetingId(),
          googleEventId: googleEventIdFor("zoe", "d25"),
          organiserEmail: "zoe@x.test",
          state: "done",
          createdAt: new Date(Date.now() - 25 * H),
        },
      });
      expect((await send()).status).toBe(201);
      const after = await kit.db.scheduleRequest.findUniqueOrThrow({ where: { id: old.id } });
      expect(after).toEqual({ ...old, payload: null });
      const kept = await kit.db.scheduleRequest.findUniqueOrThrow({ where: { id: young.id } });
      expect(kept).toEqual(young);
      expect(kept.payload).not.toBeNull();
      expect(await kit.db.scheduleRequest.count({ where: { idempotencyKey: "d25" } })).toBe(0);
    });

    it("a repeat of the same key on a payload-cleared pending row resumes it with the body it carries, without a crash", async () => {
      kit.google.inject("insertEvent", "committed-then-timeout");
      kit.google.inject("getEvent", "unavailable");
      expect((await send()).status).toBe(503);
      const request = await kit.db.scheduleRequest.findFirstOrThrow({ where: { idempotencyKey: KEY } });
      await kit.db.scheduleRequest.update({ where: { id: request.id }, data: { createdAt: new Date(Date.now() - 25 * H) } });
      expect((await send(BASE, "33333333-2222-4333-8444-555555555555")).status).toBe(201);
      expect((await kit.db.scheduleRequest.findUniqueOrThrow({ where: { id: request.id } })).payload).toBeNull();
      // The repeat finds the row (payload null), takes it over and carries on: the meeting exists once.
      const again = await send();
      expect([200, 201]).toContain(again.status);
      expect(await kit.db.meeting.count()).toBe(2);
    });

    it("the recovery job still takes back the orphan of a payload-cleared pending row, with sendUpdates=all", async () => {
      kit.google.inject("insertEvent", "committed-then-timeout");
      kit.google.inject("getEvent", "unavailable");
      expect((await send()).status).toBe(503);
      const request = await kit.db.scheduleRequest.findFirstOrThrow({ where: { idempotencyKey: KEY } });
      await kit.db.scheduleRequest.update({ where: { id: request.id }, data: { createdAt: new Date(Date.now() - 25 * H) } });
      expect((await send(BASE, "22222222-2222-4333-8444-555555555555")).status).toBe(201);
      const cleared = await kit.db.scheduleRequest.findUniqueOrThrow({ where: { id: request.id } });
      expect(cleared.payload).toBeNull();
      expect(cleared).toMatchObject({ state: "pending", googleEventId: request.googleEventId, organiserEmail: "ann@x.test" });

      const { createRunner } = await import("../jobs/runner");
      const { createScheduleRecovery } = await import("../jobs/handlers/scheduleRecovery");
      const at = new Date(Date.now() + RECOVERY_DELAY_MS + 1_000);
      const runner = createRunner({
        db: kit.db,
        handlers: { schedule_recovery: createScheduleRecovery({ now: () => at }) },
        now: () => at,
        concurrency: 4,
        listenUrl: null,
        backoffMs: [0, 0, 0],
      });
      await runner.tick();
      for (let i = 0; i < 300 && (runner.running() > 0 || (await kit.db.meetingJob.count({ where: { kind: "schedule_recovery", attemptId: request.id, state: { in: ["queued", "running"] } } })) > 0); i++) {
        await new Promise((r) => setTimeout(r, 10));
        if (runner.running() === 0) await runner.tick();
      }
      await runner.stop(1000);
      const del = kit.google.calls.filter((c) => c.method === "deleteEvent" && c.eventId === request.googleEventId);
      expect(del).toHaveLength(1);
      expect(del[0]!.sendUpdates).toBe("all");
      expect(live().some((e) => e.id === request.googleEventId)).toBe(false);
    });
  });
});

describe("a failed transaction takes the event back (AC-1.5)", () => {
  /** A real database fault inside the creating transaction: the calendar_event insert raises. */
  async function breakCalendarEvent() {
    await kit.db.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION t16_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected for T16'; END $$`);
    await kit.db.$executeRawUnsafe('CREATE TRIGGER t16_fail_trg BEFORE INSERT ON "calendar_event" FOR EACH ROW EXECUTE FUNCTION t16_fail()');
  }
  const repair = async () => {
    await kit.db.$executeRawUnsafe('DROP TRIGGER IF EXISTS t16_fail_trg ON "calendar_event"');
    await kit.db.$executeRawUnsafe("DROP FUNCTION IF EXISTS t16_fail()");
  };
  afterEach(repair);

  it("a database fault after the insert: events.delete(sendUpdates=all), 503, nothing left, the claim removed", async () => {
    await breakCalendarEvent();
    kit.activities.setTask({ id: "t1", kind: "pre_sales", deal: { id: "d1" } });
    const res = await send(form({ participants: [{ kind: "user", userId: "bob" }, { kind: "external", name: "Cora", email: "cora@client.example" }], originTaskId: "t1" }));
    expect(res.status).toBe(503);
    expect((await json(res)).code).toBe("calendar_unavailable");

    const deletes = kit.google.callsOf("deleteEvent");
    expect(deletes).toHaveLength(1);
    expect(deletes[0]).toMatchObject({ subject: "ann@x.test", sendUpdates: "all", eventId: googleEventIdFor("ann", KEY) });
    expect(live()).toHaveLength(0);
    expect(eventsOf()).toHaveLength(1);
    expect(eventsOf()[0]!.status).toBe("cancelled");

    // The whole transaction rolled back: no meeting, participants, notice, reminders or task line; and no request, no recovery job.
    expect(await counts()).toEqual({ meetings: 0, participants: 0, events: 0, requests: 0, reminders: 0, recovery: 0, notices: 0 });
    expect(await kit.db.taskMeetingNotice.count()).toBe(0);
    expect(await kit.db.hostNotice.count()).toBe(0);
    expect(await kit.db.meetingJob.count({ where: { kind: { in: ["calendar_channels", "deliver_task_notice"] } } })).toBe(0);
  });

  it("Google refuses ids twice, so the key that failed this way is used up: 422 idempotency_key_reused, and a new key works", async () => {
    await breakCalendarEvent();
    expect((await send()).status).toBe(503);
    await repair();

    const again = await send();
    expect(again.status).toBe(422);
    expect((await json(again)).code).toBe("idempotency_key_reused");
    expect(await counts()).toMatchObject({ meetings: 0, requests: 0 });
    expect(live()).toHaveLength(0);

    const fresh = await send(form(), crypto.randomUUID());
    expect(fresh.status).toBe(201);
    expect(live()).toHaveLength(1);
  });

  it("when taking the event back fails too, the request stays pending with its recovery job, and the event is the job's to remove", async () => {
    await breakCalendarEvent();
    kit.google.inject("deleteEvent", "unavailable");
    const res = await send();
    expect(res.status).toBe(503);
    expect(live()).toHaveLength(1);
    expect(await kit.db.meeting.count()).toBe(0);
    const request = await kit.db.scheduleRequest.findFirstOrThrow();
    expect(request).toMatchObject({ state: "pending", leaseUntil: null });
    expect(await kit.db.meetingJob.count({ where: { kind: "schedule_recovery", state: "queued", attemptId: request.id } })).toBe(1);
  });

  it("an event that is already gone when it is taken back counts as taken back", async () => {
    await breakCalendarEvent();
    const wrapped = {
      ...kit.google,
      deleteEvent: async () => {
        throw new CalendarError("refused", 410);
      },
    };
    setCalendarAccessForTests(createCalendarAccess({ client: wrapped, domains: ["x.test"] }));
    const res = await send();
    expect(res.status).toBe(503);
    expect(await kit.db.scheduleRequest.count()).toBe(0);
  });
});

describe("a claim taken over while this request was working (AC-1.6)", () => {
  /** After the real insert, another owner takes the lease (as a resumed request would once ours ran out). */
  function takeOverAfterInsert(action: () => Promise<unknown>) {
    const wrapped = {
      ...kit.google,
      insertEvent: async (subject: string, input: Parameters<typeof kit.google.insertEvent>[1]) => {
        const written = await kit.google.insertEvent(subject, input);
        await action();
        return written;
      },
    };
    setCalendarAccessForTests(createCalendarAccess({ client: wrapped, domains: ["x.test"] }));
  }

  it("it makes no meeting and does NOT delete the event the new owner is about to adopt: 409 schedule_in_progress", async () => {
    takeOverAfterInsert(() => kit.db.scheduleRequest.updateMany({ data: { leaseUntil: new Date(Date.now() + 3_600_000) } }));
    const res = await send();
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe("schedule_in_progress");
    expect(await kit.db.meeting.count()).toBe(0);
    expect(kit.google.callsOf("deleteEvent")).toHaveLength(0);
    expect(live()).toHaveLength(1);
    // The meeting rolled back with everything else of the transaction.
    expect(await counts()).toMatchObject({ meetings: 0, participants: 0, events: 0, reminders: 0, notices: 0 });
  });

  it("the claim is gone (the recovery job removed the request): 503, nothing made, and no second delete", async () => {
    takeOverAfterInsert(() => kit.db.scheduleRequest.deleteMany());
    const res = await send();
    expect(res.status).toBe(503);
    expect(await kit.db.meeting.count()).toBe(0);
    expect(kit.google.callsOf("deleteEvent")).toHaveLength(0);
  });
});

describe("what the repeat does not repeat", () => {
  it("one host notice, one task notice, two reminders and one channel job over any number of repeats", async () => {
    kit.activities.setTask({ id: "t1", kind: "pre_sales", deal: { id: "d1" } });
    const body = form({ originTaskId: "t1" });
    for (let i = 0; i < 4; i++) await send(body);
    expect(kit.fake.notices).toHaveLength(1);
    expect(await kit.db.taskMeetingNotice.count()).toBe(1);
    expect(await kit.db.meetingJob.count({ where: { kind: "meeting_reminder" } })).toBe(2);
    expect(await kit.db.meetingJob.count({ where: { kind: "calendar_channels" } })).toBe(1);
    expect((await kit.db.meeting.findFirstOrThrow()).taskNoticeSeq).toBe(1);
    expect((await kit.db.meeting.findFirstOrThrow()).hostNoticeSeq).toBe(1);
  });
});
