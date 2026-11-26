import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createCalendarKit } from "../test-support/calendarKit";

// AC-5.7 (specs/20261126-meeting-scheduling T27; plan § Sync from Google): the `calendar_reconcile` singleton over the real Postgres and the
// real runner, with the fake Google behind the real CalendarAccess. A push that never arrived is `FakeGoogleCalendar.simulate*` with no webhook
// call. Nothing here reaches Google or any network but 127.0.0.1.

const kit = await createCalendarKit();
// The calendar modules pull in the JWT middleware: they load after the kit installed the auth mocks.
const { calendarReconcile, reconcileChannels } = await import("../jobs/handlers/calendarReconcile");
const { calendarSync } = await import("../jobs/handlers/calendarSync");
const { createRunner } = await import("../jobs/runner");
const { SINGLETON_INTERVAL_MS, singletonHandler, startSingletons } = await import("../jobs/singletons");

type Json = Record<string, any>;
const MINUTE = 60_000;
const HOUR = 3_600_000;
const WEBHOOK = "https://meetings-api.test.example/google/calendar/v1/notifications";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const at = (hoursFromNow: number) => new Date(Date.now() + hoursFromNow * HOUR).toISOString();

let logged: string[];
let spies: ReturnType<typeof spyOn>[];
beforeEach(async () => {
  await kit.reset();
  await kit.db.$executeRawUnsafe('TRUNCATE "meeting_job" CASCADE');
  logged = [];
  const capture = (...args: unknown[]) => void logged.push(args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : String(a))).join(" "));
  spies = [spyOn(console, "log").mockImplementation(capture), spyOn(console, "warn").mockImplementation(capture), spyOn(console, "error").mockImplementation(capture)];
});
afterEach(() => spies.forEach((s) => s.mockRestore()));

const deps = () => ({ channels: { webhookUrl: WEBHOOK } });
const eventRow = (id: string) => kit.db.calendarEvent.findUniqueOrThrow({ where: { meetingId: id } });
const meetingRow = (id: string) => kit.db.meeting.findUniqueOrThrow({ where: { id } });
const channelsOf = (sub: string) => kit.db.calendarChannel.findMany({ where: { organiserUserId: sub }, orderBy: { createdAt: "asc" } });
const syncJobs = () => kit.db.meetingJob.findMany({ where: { kind: "calendar_sync" }, orderBy: { createdAt: "asc" } });
const reconcileJobs = () => kit.db.meetingJob.findMany({ where: { kind: "calendar_reconcile" } });

/** Runs the real runner until it is idle, with the given handlers (the claim, the handler, the runner's own bookkeeping). */
async function drain(handlers: Record<string, any>, ticks = 1) {
  const runner = createRunner({ db: kit.db, handlers: handlers as never, listenUrl: null });
  for (let i = 0; i < ticks; i++) {
    await runner.tick();
    await sleep(20);
    while (runner.running() > 0) await sleep(5);
  }
  await runner.stop(1000);
}
const runSyncs = () => drain({ calendar_sync: calendarSync });

/** A scheduled meeting of `sub` (online, tomorrow, an hour) and, with `channel`, their open channel. */
async function world(sub = "ann", channel = true) {
  const view = await kit.scheduled({}, sub);
  const ch = channel ? await kit.openChannel(sub) : null;
  const gid = (await eventRow(view.id)).googleEventId;
  return { id: view.id as string, gid, channel: ch };
}

describe("a change whose push was dropped is applied by the next reconcile run (AC-5.7)", () => {
  it("edit in Google, no push -> reconcile queues one sync for the channel -> the sync applies the move and the title", async () => {
    const { id, gid, channel } = await world();
    const before = await meetingRow(id);
    const start = at(48);
    const end = new Date(Date.parse(start) + 30 * MINUTE).toISOString();
    kit.google.simulateEdit("ann@x.test", gid, { summary: "Moved by a colleague", start: { dateTime: start }, end: { dateTime: end } });
    expect(await syncJobs()).toHaveLength(0); // nobody pushed

    const summary = await reconcileChannels(deps());
    expect(summary).toMatchObject({ organisers: 1, created: 0, failedCreate: 0, queued: 1, failedQueue: 0 });
    const queued = await syncJobs();
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ channelId: channel!.id, state: "queued" });
    expect(queued[0]!.runAfter.getTime()).toBeLessThanOrEqual(Date.now());

    await runSyncs();
    const meeting = await meetingRow(id);
    expect(meeting.startsAt.toISOString()).toBe(start);
    expect(meeting.title).toBe("Moved by a colleague");
    expect(meeting.scheduleVersion).toBe(before.scheduleVersion + 1);
    expect((await syncJobs())[0]).toMatchObject({ state: "done" });
  });

  it("through the real singleton handler and runner: the pass runs, queues the sync, and the same job is queued again <= 20 minutes on", async () => {
    const { id, gid } = await world();
    kit.google.simulateEdit("ann@x.test", gid, { summary: "Renamed in Google" });
    await startSingletons({ kinds: ["calendar_reconcile"] });
    const [job] = await reconcileJobs();
    expect(job).toMatchObject({ state: "queued" });

    const t0 = Date.now();
    await drain({ calendar_reconcile: calendarReconcile, calendar_sync: calendarSync }, 2);

    // The pass queued the sync, and the second tick ran it.
    expect((await syncJobs()).map((j) => j.state)).toEqual(["done"]);
    expect((await meetingRow(id)).title).toBe("Renamed in Google");

    // The job is its own successor: the SAME row, queued, due one interval from the run (not later), and still the only live one.
    const rows = await reconcileJobs();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: job!.id, state: "queued", lastErrorCode: null });
    const cadence = rows[0]!.runAfter.getTime() - t0;
    expect(cadence).toBeGreaterThan(19 * MINUTE);
    expect(cadence).toBeLessThanOrEqual(20 * MINUTE + 5_000);
    // Cadence asserted: <= 20 minutes, so even one lost run leaves AC-5.7's hour (2 x 20 min + run time) with margin.
    expect(SINGLETON_INTERVAL_MS.calendar_reconcile).toBeLessThanOrEqual(20 * MINUTE);
    expect(3 * SINGLETON_INTERVAL_MS.calendar_reconcile).toBeLessThanOrEqual(HOUR);
  });

  it("a sync token Google has invalidated (410) is repaired by the queued sync's resync: the dropped change still lands", async () => {
    const { id, gid } = await world();
    kit.google.simulateEdit("ann@x.test", gid, { summary: "Edited, token then lost" });
    kit.google.invalidateSyncTokens("ann@x.test");
    await reconcileChannels(deps());
    await runSyncs();
    expect((await meetingRow(id)).title).toBe("Edited, token then lost");
  });

  it("a push that is already waiting absorbs the reconcile sync: one queued job per channel, never two", async () => {
    const { channel } = await world();
    await kit.db.meetingJob.create({ data: { kind: "calendar_sync", channelId: channel!.id, maxAttempts: 3, runAfter: new Date(Date.now() + 5_000) } });
    const summary = await reconcileChannels(deps());
    expect(summary).toMatchObject({ queued: 0, alreadyQueued: 1, failedQueue: 0 });
    expect(await syncJobs()).toHaveLength(1);
    // A second pass in a row adds nothing either.
    await reconcileChannels(deps());
    expect(await syncJobs()).toHaveLength(1);
  });
});

describe("every organiser with a followed meeting is reconciled", () => {
  it("each gets a sync of their own channel; an organiser with no followed meeting (cancelled) is left alone", async () => {
    const a = await world("ann");
    const b = await world("bob");
    const c = await world("carl");
    expect((await kit.cancel("carl", c.id)).status).toBe(200);
    // A later cancel wakes the channel job; the reconcile pass must not depend on it.
    await reconcileChannels(deps());
    const queued = await syncJobs();
    expect(queued.map((j) => j.channelId).sort()).toEqual([a.channel!.id, b.channel!.id].sort());
  });

  it("an organiser with several followed meetings is synced once, and a meeting that is not a draft anymore does not count", async () => {
    const first = await world("ann");
    await kit.scheduled({}, "ann");
    await kit.db.meeting.update({ where: { id: first.id }, data: { status: "cancelled", cancelledAt: new Date(), cancelledVia: "creator" } });
    const summary = await reconcileChannels(deps());
    expect(summary).toMatchObject({ organisers: 1, queued: 1 });
    expect(await syncJobs()).toHaveLength(1);
  });

  it("nothing followed: no Google call, no job, no error", async () => {
    await reconcileChannels(deps());
    expect(await syncJobs()).toHaveLength(0);
    expect(kit.google.calls).toHaveLength(0);
  });

  it("the pass never asks Google itself when every channel exists (the sync job does)", async () => {
    await world("ann");
    await world("bob");
    const calls = kit.google.calls.length;
    await reconcileChannels(deps());
    expect(kit.google.calls.length).toBe(calls);
  });
});

describe("an organiser without a channel gets one (AC-5.7, T24 reuse)", () => {
  it("a followed meeting and no channel (creation failed earlier) -> the pass creates it and queues its sync", async () => {
    await world("ann", false);
    expect(await channelsOf("ann")).toHaveLength(0);
    const summary = await reconcileChannels(deps());
    expect(summary).toMatchObject({ organisers: 1, created: 1, failedCreate: 0, queued: 1 });
    const channels = await channelsOf("ann");
    expect(channels).toHaveLength(1);
    expect(channels[0]).toMatchObject({ state: "active", organiserEmail: "ann@x.test" });
    expect(channels[0]!.syncToken).not.toBeNull();
    expect(kit.google.channels("ann@x.test")).toHaveLength(1);
    expect(await syncJobs()).toMatchObject([{ channelId: channels[0]!.id }]);
  });

  it("a channel that cannot be created leaves the organiser on reconciliation: logged with a closed code, no crash, no job, the next pass tries again", async () => {
    await world("ann", false);
    await world("bob");
    kit.google.inject("listEvents", "unavailable", "ann@x.test");
    const summary = await reconcileChannels(deps());
    expect(summary).toMatchObject({ organisers: 2, created: 0, failedCreate: 1, queued: 1, failedQueue: 0 });
    expect(await channelsOf("ann")).toHaveLength(0);
    expect(await syncJobs()).toHaveLength(1); // bob's, undisturbed by ann's failure
    const lines = logged.filter((l) => l.includes("[calendar]"));
    expect(lines.some((l) => l.includes("create failed code=unavailable"))).toBe(true);
    expect(lines.join("\n")).not.toMatch(/ann@|bob@|x\.test/);

    const again = await reconcileChannels(deps());
    expect(again).toMatchObject({ created: 1, failedCreate: 0 });
    expect(await channelsOf("ann")).toHaveLength(1);
  });

  it("no webhook URL configured: the creation fails as `config`, the pass completes and the singleton job still goes back in the queue", async () => {
    await world("ann", false);
    await startSingletons({ kinds: ["calendar_reconcile"] });
    const [job] = await reconcileJobs();
    // The same wrapper the real handler uses, with the webhook URL unset (the test environment may have one).
    await drain({ calendar_reconcile: singletonHandler("calendar_reconcile", async () => void (await reconcileChannels({ channels: { webhookUrl: undefined } }))) });
    expect(await channelsOf("ann")).toHaveLength(0);
    expect(logged.some((l) => l.includes("create failed code=config"))).toBe(true);
    const rows = await reconcileJobs();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: job!.id, state: "queued" });
    expect(rows[0]!.runAfter.getTime() - Date.now()).toBeLessThanOrEqual(20 * MINUTE);
  });

  it("an organiser that already has a channel is never given a second one", async () => {
    await world("ann");
    await reconcileChannels(deps());
    await reconcileChannels(deps());
    expect(await channelsOf("ann")).toHaveLength(1);
    expect(kit.google.channels("ann@x.test")).toHaveLength(1);
  });
});

describe("failure modes of the pass itself", () => {
  it("a sync that cannot be queued is counted and the others are still queued (the handler then fails the run, so the singleton retries in 5 minutes)", async () => {
    await world("ann");
    await world("bob");
    // The database refuses one organiser's queue insert: a database whose transaction fails for the first channel only.
    let first = true;
    const flaky = new Proxy(kit.db, {
      get(target, prop, receiver) {
        if (prop === "$transaction") {
          return (fn: unknown, ...rest: unknown[]) => {
            if (first) {
              first = false;
              return Promise.reject(new Error("db hiccup"));
            }
            return (target.$transaction as any)(fn, ...rest);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as typeof kit.db;
    const summary = await reconcileChannels({ ...deps(), db: flaky });
    expect(summary).toMatchObject({ organisers: 2, queued: 1, failedQueue: 1 });
    expect(await syncJobs()).toHaveLength(1);
    expect(logged.join("\n")).not.toContain("db hiccup");
  });

  it("the log line holds counts only", async () => {
    await world("ann");
    await reconcileChannels(deps());
    const line = logged.find((l) => l.startsWith("[calendar] reconcile:"));
    expect(line).toBe("[calendar] reconcile: organisers=1 created=0 createFailed=0 queued=1 alreadyQueued=0 queueFailed=0");
  });

  it("the handler's cadence: a failed pass is retried within 5 minutes", async () => {
    await world("ann");
    await startSingletons({ kinds: ["calendar_reconcile"] });
    // A database that cannot be read: follow-up of the singleton contract through THIS handler (the table is gone for the pass only).
    await kit.db.$executeRawUnsafe('ALTER TABLE "calendar_event" RENAME TO "calendar_event_gone"');
    try {
      await drain({ calendar_reconcile: calendarReconcile });
    } finally {
      await kit.db.$executeRawUnsafe('ALTER TABLE "calendar_event_gone" RENAME TO "calendar_event"');
    }
    const [row] = await reconcileJobs();
    expect(row).toMatchObject({ state: "queued" });
    expect(row!.lastErrorCode).not.toBeNull();
    expect(row!.runAfter.getTime() - Date.now()).toBeLessThanOrEqual(5 * MINUTE + 5_000);
  });
});
