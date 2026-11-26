import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { setCalendarSwitchForTests } from "../calendar/featureSwitch";
import { db } from "../lib/db";
import { createRunner, type JobContext, type Runner } from "./runner";
import {
  RETRY_AFTER_FAILURE_MS,
  SINGLETON_ATTEMPT_BUDGET,
  SINGLETON_INTERVAL_MS,
  SINGLETON_KINDS,
  singletonHandler,
  startSingletons,
  wakeSingleton,
  type SingletonKind,
} from "./singletons";

// ADR candidate C4 (specs/20261126-meeting-scheduling T24): self-rescheduling singleton jobs, against the real Postgres and runner.

const MINUTE = 60_000;
let clock = Date.parse("2026-12-01T09:00:00Z");
const now = () => new Date(clock);
const runners: Runner[] = [];
let logged: string[];
let spies: ReturnType<typeof spyOn>[];

beforeEach(async () => {
  clock = Date.parse("2026-12-01T09:00:00Z");
  setCalendarSwitchForTests(true);
  await db.$executeRawUnsafe('TRUNCATE "meeting_job" CASCADE');
  logged = [];
  const capture = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
  spies = [spyOn(console, "log").mockImplementation(capture), spyOn(console, "warn").mockImplementation(capture), spyOn(console, "error").mockImplementation(capture)];
});
afterEach(async () => {
  await Promise.all(runners.splice(0).map((r) => r.stop(1_000)));
  spies.forEach((s) => s.mockRestore());
  setCalendarSwitchForTests(null);
});
afterAll(async () => {
  await db.$disconnect();
});

const make = (work: (ctx: JobContext) => Promise<void>, kind: SingletonKind = "calendar_channels", extra: Partial<Parameters<typeof createRunner>[0]> = {}) => {
  const runner = createRunner({ db, handlers: { [kind]: singletonHandler(kind, work, { now }) }, listenUrl: null, idlePollMs: 60_000, now, ...extra });
  runners.push(runner);
  return runner;
};
const settle = async (runner: Runner) => {
  await runner.tick();
  await new Promise((r) => setTimeout(r, 20));
  while (runner.running() > 0) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 20));
};
const jobs = (kind: SingletonKind) => db.meetingJob.findMany({ where: { kind }, orderBy: { createdAt: "asc" } });
const live = (kind: SingletonKind) => db.meetingJob.count({ where: { kind, state: { in: ["queued", "running"] } } });
const deferred = <T = void>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => (resolve = res));
  return { promise, resolve };
};
const until = async (cond: () => boolean | Promise<boolean>, ms = 3_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("condition not met in time");
};

describe("at most one live job per kind", () => {
  it("the database refuses a second live row of each singleton kind, and takes another of a different kind", async () => {
    for (const kind of SINGLETON_KINDS) {
      await db.meetingJob.create({ data: { kind, maxAttempts: 3 } });
      await expect(Promise.resolve().then(() => db.meetingJob.create({ data: { kind, maxAttempts: 3 } }))).rejects.toThrow();
      expect(await live(kind)).toBe(1);
    }
    await db.meetingJob.create({ data: { kind: "meeting_reminder", maxAttempts: 3 } });
    await db.meetingJob.create({ data: { kind: "meeting_reminder", maxAttempts: 3 } });
  });

  it("boot called by several processes at once leaves exactly one live job of each kind", async () => {
    const results = await Promise.all([startSingletons({ now }), startSingletons({ now }), startSingletons({ now })]);
    for (const kind of SINGLETON_KINDS) {
      expect(results.filter((created) => created.includes(kind))).toHaveLength(1);
      expect(await live(kind)).toBe(1);
    }
  });

  it("two runners ticking at once run a due singleton once", async () => {
    await startSingletons({ now });
    let runs = 0;
    const gate = deferred();
    const work = async () => {
      runs += 1;
      await gate.promise;
    };
    const a = make(work);
    const b = make(work);
    await Promise.all([a.tick(), b.tick()]);
    await until(() => runs > 0);
    await new Promise((r) => setTimeout(r, 50));
    expect(runs).toBe(1);
    expect(a.running() + b.running()).toBe(1);
    gate.resolve();
    await until(() => a.running() + b.running() === 0);
    expect(runs).toBe(1);
    expect(await live("calendar_channels")).toBe(1);
  });
});

describe("started at boot only with the calendar switch on", () => {
  it("off: no job is created; on: one of each kind; again: nothing more", async () => {
    setCalendarSwitchForTests(false);
    expect(await startSingletons({ now })).toEqual([]);
    expect(await db.meetingJob.count()).toBe(0);

    setCalendarSwitchForTests(true);
    expect([...(await startSingletons({ now }))].sort()).toEqual([...SINGLETON_KINDS].sort());
    expect(await db.meetingJob.count()).toBe(SINGLETON_KINDS.length);
    expect(await startSingletons({ now })).toEqual([]);
    expect(await db.meetingJob.count()).toBe(SINGLETON_KINDS.length);
  });

  it("a singleton that ended failed (a permanent error) is created again at the next boot", async () => {
    await db.meetingJob.create({ data: { kind: "calendar_reconcile", maxAttempts: 3, state: "failed", attempts: 1 } });
    expect(await startSingletons({ now, kinds: ["calendar_reconcile"] })).toEqual(["calendar_reconcile"]);
    expect(await live("calendar_reconcile")).toBe(1);
  });
});

describe("re-enqueued after success", () => {
  it("the same row goes back to queued one interval on, for each kind's own interval", async () => {
    expect(SINGLETON_INTERVAL_MS).toEqual({ calendar_channels: 60 * MINUTE, calendar_reconcile: 20 * MINUTE, calendar_deactivation: 20 * MINUTE });
    for (const kind of SINGLETON_KINDS) {
      await startSingletons({ now, kinds: [kind] });
      const [before] = await jobs(kind);
      let runs = 0;
      await settle(make(async () => void runs++, kind));
      expect(runs).toBe(1);
      const rows = await jobs(kind);
      expect(rows).toHaveLength(1);
      const row = rows[0]!;
      expect(row.id).toBe(before!.id);
      expect(row.state).toBe("queued");
      expect(row.runAfter.getTime()).toBe(clock + SINGLETON_INTERVAL_MS[kind]);
      expect(row.leaseUntil).toBeNull();
      expect(row.lastErrorCode).toBeNull();
      expect(row.attempts).toBe(1);
      expect(row.maxAttempts).toBe(1 + SINGLETON_ATTEMPT_BUDGET);
    }
    // The cadence the plan asks for: reconcile and deactivation at most every 20 minutes (AC-5.7's hour holds with margin).
    expect(SINGLETON_INTERVAL_MS.calendar_reconcile).toBeLessThanOrEqual(20 * MINUTE);
    expect(SINGLETON_INTERVAL_MS.calendar_deactivation).toBeLessThanOrEqual(20 * MINUTE);
  });

  it("is not run again before it is due, and runs again, as a later claim of the same row, when it is", async () => {
    await startSingletons({ now, kinds: ["calendar_reconcile"] });
    let runs = 0;
    const runner = make(async () => void runs++, "calendar_reconcile");
    await settle(runner);
    clock += 19 * MINUTE;
    await settle(runner);
    expect(runs).toBe(1);
    clock += 2 * MINUTE;
    await settle(runner);
    expect(runs).toBe(2);
    clock += 21 * MINUTE;
    await settle(runner);
    expect(runs).toBe(3);
    const rows = await jobs("calendar_reconcile");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.attempts).toBe(3);
    expect(rows[0]!.maxAttempts).toBe(3 + SINGLETON_ATTEMPT_BUDGET);
    expect(rows[0]!.state).toBe("queued");
  });
});

describe("re-enqueued after failure", () => {
  it("a failing run is logged by a closed code, never its message, and retried within five minutes", async () => {
    await startSingletons({ now, kinds: ["calendar_channels"] });
    const runner = make(async () => {
      throw new Error("anna@welld.ch Quarterly roadmap");
    });
    await settle(runner);
    const [row] = await jobs("calendar_channels");
    expect(row!.state).toBe("queued");
    expect(row!.runAfter.getTime()).toBe(clock + RETRY_AFTER_FAILURE_MS);
    expect(row!.lastErrorCode).toBe("Error");
    expect(logged.join("\n")).toContain("[jobs] singleton calendar_channels run failed code=Error");
    expect(logged.join("\n")).not.toContain("anna@welld.ch");
    expect(logged.join("\n")).not.toContain("roadmap");

    // And it does run again, and a good run clears the code.
    clock += RETRY_AFTER_FAILURE_MS + 1;
    let ok = 0;
    await settle(make(async () => void ok++));
    expect(ok).toBe(1);
    const [after] = await jobs("calendar_channels");
    expect(after!.lastErrorCode).toBeNull();
    expect(after!.runAfter.getTime()).toBe(clock + SINGLETON_INTERVAL_MS.calendar_channels);
  });

  it("failing again and again never fails the job for good: the budget is renewed every cycle", async () => {
    await startSingletons({ now, kinds: ["calendar_reconcile"] });
    const runner = make(async () => {
      throw new Error("down");
    }, "calendar_reconcile");
    for (let i = 0; i < SINGLETON_ATTEMPT_BUDGET * 3; i++) {
      await settle(runner);
      clock += RETRY_AFTER_FAILURE_MS + 1;
    }
    const [row] = await jobs("calendar_reconcile");
    expect(row!.state).toBe("queued");
    expect(row!.attempts).toBe(SINGLETON_ATTEMPT_BUDGET * 3);
    expect(await live("calendar_reconcile")).toBe(1);
  });

  it("a process that died mid-run leaves a row that is claimed again once its lease lapses, and carries on", async () => {
    await db.meetingJob.create({
      data: { kind: "calendar_channels", maxAttempts: 3, state: "running", attempts: 1, leaseUntil: new Date(clock - 1_000), runAfter: new Date(clock - HOUR_MS) },
    });
    let runs = 0;
    await settle(make(async () => void runs++));
    expect(runs).toBe(1);
    const [row] = await jobs("calendar_channels");
    expect(row!.state).toBe("queued");
    expect(row!.attempts).toBe(2);
    expect(row!.runAfter.getTime()).toBe(clock + SINGLETON_INTERVAL_MS.calendar_channels);
  });
});

const HOUR_MS = 60 * MINUTE;

describe("wake-up", () => {
  it("makes a queued job due now and the runner runs it", async () => {
    await startSingletons({ now, kinds: ["calendar_channels"] });
    let runs = 0;
    const runner = make(async () => void runs++);
    await settle(runner);
    expect(runs).toBe(1);
    await wakeSingleton("calendar_channels", { now });
    const [woken] = await jobs("calendar_channels");
    expect(woken!.runAfter.getTime()).toBe(clock);
    await settle(runner);
    expect(runs).toBe(2);
  });

  it("creates the job when none is live, and never a second one", async () => {
    await wakeSingleton("calendar_channels", { now });
    await wakeSingleton("calendar_channels", { now });
    await Promise.all([wakeSingleton("calendar_channels", { now }), wakeSingleton("calendar_channels", { now })]);
    expect(await live("calendar_channels")).toBe(1);
  });

  it("during a run, leaves a mark: the job runs again at once after it, instead of an interval later", async () => {
    await startSingletons({ now, kinds: ["calendar_channels"] });
    const gate = deferred();
    let runs = 0;
    const runner = make(async () => {
      runs += 1;
      if (runs === 1) await gate.promise;
    });
    await runner.tick();
    await until(() => runs === 1);
    clock += 1_000;
    await wakeSingleton("calendar_channels", { now });
    expect(await live("calendar_channels")).toBe(1);
    
    gate.resolve();
    // The woken job is due the moment it is requeued, so the runner that just finished it claims it again at once.
    await until(() => runs === 2);
    await until(async () => runner.running() === 0 && (await jobs("calendar_channels"))[0]?.state === "queued");
    const [row] = await jobs("calendar_channels");
    expect(row!.attempts).toBe(2);
    expect(row!.runAfter.getTime()).toBe(clock + SINGLETON_INTERVAL_MS.calendar_channels);
    expect(runs).toBe(2);
  });

  it("a job that wakes itself and is claimed again at once is not marked done by the claim before it", async () => {
    await startSingletons({ kinds: ["calendar_channels"] });
    let runs = 0;
    const real = () => new Date();
    const runner = createRunner({
      db,
      handlers: {
        calendar_channels: singletonHandler("calendar_channels", async () => {
          runs += 1;
          if (runs === 1) {
            await new Promise((r) => setTimeout(r, 5));
            await wakeSingleton("calendar_channels");
          }
        }),
      },
      listenUrl: null,
      idlePollMs: 20,
      now: real,
    });
    runners.push(runner);
    await runner.start();
    await until(() => runs >= 2);
    await until(() => runner.running() === 0);
    const [row] = await jobs("calendar_channels");
    expect(["queued", "running"]).toContain(row!.state);
    expect(await live("calendar_channels")).toBe(1);
    expect(runs).toBe(2);
  });

  it("does nothing with the switch off", async () => {
    setCalendarSwitchForTests(false);
    await wakeSingleton("calendar_channels", { now });
    expect(await db.meetingJob.count()).toBe(0);
  });
});

describe("startWorker", () => {
  const boot = async () => {
    const before = process.listeners("SIGTERM");
    const { startWorker } = await import("./handlers");
    const runner = await startWorker();
    for (const l of process.listeners("SIGTERM")) if (!before.includes(l)) process.off("SIGTERM", l);
    if (runner) runners.push(runner);
    return runner;
  };

  it("starts the singletons with MEETINGS_CALENDAR=on", async () => {
    expect(await boot()).not.toBeNull();
    for (const kind of SINGLETON_KINDS) expect(await db.meetingJob.count({ where: { kind } })).toBe(1);
  });

  it("starts none with MEETINGS_CALENDAR=off", async () => {
    setCalendarSwitchForTests(false);
    expect(await boot()).not.toBeNull();
    expect(await db.meetingJob.count({ where: { kind: { in: [...SINGLETON_KINDS] } } })).toBe(0);
  });
});
