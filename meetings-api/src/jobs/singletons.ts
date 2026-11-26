/**
 * Self-rescheduling singleton jobs (specs/20261126-meeting-scheduling T24; ADR candidate C4, plan.md § Sync from Google).
 *
 * The periodic duties of meetings-api (`calendar_channels` hourly, `calendar_reconcile` and `calendar_deactivation` every 20 minutes)
 * are ordinary `meeting_job` rows of the durable runner, with these differences:
 *
 *   - AT MOST ONE LIVE JOB PER KIND. The partial unique index `meeting_job_singleton_key` (kind, where state is queued or running)
 *     makes that a fact of the database, not of the code: two runners, two processes, two boots cannot both hold one.
 *   - THE JOB IS ITS OWN SUCCESSOR. While it runs it is the one live row of its kind, so a second row cannot be inserted. When the work
 *     ends, in the same transaction that re-checks the claim (`ctx.commit`), the SAME row goes back to `queued` with `runAfter` set to
 *     the next time. After success the next time is one interval away; after a failure it is `RETRY_AFTER_FAILURE_MS` (never longer
 *     than the interval). A singleton therefore never ends `done` or `failed` by its own handler, and a process that dies mid-run
 *     leaves a row whose lease expires and which is claimed again.
 *   - `attempts` never goes back. The runner's compare-and-set is on (job id, attempts, running), so a requeued row that is claimed
 *     again at once carries a higher count and the previous claim's late "done" cannot match it. What the requeue refreshes is the
 *     budget: `maxAttempts = attempts + 3`, so crashes of one cycle are not charged to the next. (The runner, finding its claim
 *     already settled, logs "stale result discarded" once per cycle; that line is the normal end of a singleton run.)
 *   - WAKE-UP. `wakeSingleton` makes a queued job due now; on a running one it leaves a mark (`runAfter` later than the run's start)
 *     which the requeue reads and turns into an immediate next run. No wake-up is lost, none starts a second job.
 *   - BOOT. `startSingletons` creates the missing jobs, only with `MEETINGS_CALENDAR=on`. It is idempotent: a live job of the kind
 *     (the unique index) means there is nothing to add.
 *
 * What a singleton does is a deliberate repetition of work somebody asked for ("keep the channels right", "apply what Google said"),
 * derived from the rows each time. It writes no lifecycle state by time (ADR 20260714-invitation-lifecycle-derived-expiry-state).
 */

import { calendarEnabled } from "../calendar/featureSwitch";
import { db as defaultDb } from "../lib/db";
import { Prisma, type PrismaClient } from "../lib/generated/prisma/client";
import { JOBS_CHANNEL, enqueueJob, type JobContext, type JobHandler } from "./runner";

export const SINGLETON_KINDS = ["calendar_channels", "calendar_reconcile", "calendar_deactivation"] as const;
export type SingletonKind = (typeof SINGLETON_KINDS)[number];

const MINUTE = 60_000;

/** How often each singleton runs (plan: channels hourly; reconcile and deactivation 20 minutes, so AC-5.7's hour holds with margin). */
export const SINGLETON_INTERVAL_MS: Readonly<Record<SingletonKind, number>> = {
  calendar_channels: 60 * MINUTE,
  calendar_reconcile: 20 * MINUTE,
  calendar_deactivation: 20 * MINUTE,
};

/** After a failed run the next one comes this soon (or at the interval, if that is shorter). */
export const RETRY_AFTER_FAILURE_MS = 5 * MINUTE;
/** Claims a cycle may use (a crash that loses the lease is claimed again) before the runner fails the row. Refreshed every cycle. */
export const SINGLETON_ATTEMPT_BUDGET = 3;

export const isSingletonKind = (kind: string): kind is SingletonKind => (SINGLETON_KINDS as readonly string[]).includes(kind);

export interface SingletonDeps {
  readonly now?: () => Date;
}

/**
 * The handler of a singleton kind: runs `work`, then (success or failure) puts this very job back in the queue for the next run.
 * A failure of `work` is logged as a closed code, never its message, and does not stop the cycle.
 */
export function singletonHandler(kind: SingletonKind, work: (ctx: JobContext) => Promise<void>, deps: SingletonDeps = {}): JobHandler {
  const now = deps.now ?? (() => new Date());
  const interval = SINGLETON_INTERVAL_MS[kind];

  return async (ctx) => {
    const startedAt = now();
    let failure: string | null = null;
    try {
      await work(ctx);
    } catch (error) {
      failure = error instanceof Error ? error.name : "unexpected";
      console.warn(`[jobs] singleton ${kind} run failed code=${failure}`);
    }

    // The requeue is the one thing that must not be lost: if the database refuses it the error leaves the handler, the runner retries
    // the job with its own backoff, and the row is still live either way.
    await ctx.commit(async (tx) => {
      const row = await tx.meetingJob.findUniqueOrThrow({ where: { id: ctx.job.id }, select: { runAfter: true, attempts: true } });
      // A wake-up that arrived during the run set `runAfter` to its own time, after this run began.
      const woken = failure === null && row.runAfter.getTime() > startedAt.getTime();
      const delay = failure === null ? (woken ? 0 : interval) : Math.min(interval, RETRY_AFTER_FAILURE_MS);
      await tx.meetingJob.update({
        where: { id: ctx.job.id },
        data: {
          state: "queued",
          leaseUntil: null,
          runAfter: new Date(now().getTime() + delay),
          maxAttempts: row.attempts + SINGLETON_ATTEMPT_BUDGET,
          lastErrorCode: failure,
        },
      });
      if (woken) await tx.$executeRaw`SELECT pg_notify(${JOBS_CHANNEL}, ${ctx.job.id})`;
    });
  };
}

/**
 * Asks a singleton to run now ("woken on demand"). A queued job is made due and the worker is notified; a running one is marked, so
 * it runs again right after; with none live one is created. Does nothing with the calendar switched off.
 */
export async function wakeSingleton(kind: SingletonKind, deps: { db?: PrismaClient; now?: () => Date } = {}): Promise<void> {
  if (!calendarEnabled()) return;
  const db = deps.db ?? defaultDb;
  const at = (deps.now ?? (() => new Date()))();
  try {
    await db.$transaction(async (tx) => {
      const live = await tx.meetingJob.updateMany({ where: { kind, state: { in: ["queued", "running"] } }, data: { runAfter: at } });
      if (live.count === 0) {
        await enqueueJob(tx, { kind, maxAttempts: SINGLETON_ATTEMPT_BUDGET, runAfter: at });
      } else {
        const row = await tx.meetingJob.findFirst({ where: { kind, state: { in: ["queued", "running"] } }, select: { id: true } });
        if (row) await tx.$executeRaw`SELECT pg_notify(${JOBS_CHANNEL}, ${row.id})`;
      }
    });
  } catch (error) {
    // Two wake-ups racing to create the job: the loser finds one live, which is what it wanted.
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
  }
}

/**
 * Boot: creates the singleton jobs that have no live row. Only with `MEETINGS_CALENDAR=on` (with it off no scheduling job is ever
 * enqueued). Returns the kinds it created.
 */
export async function startSingletons(
  deps: { db?: PrismaClient; now?: () => Date; kinds?: readonly SingletonKind[] } = {},
): Promise<SingletonKind[]> {
  if (!calendarEnabled()) return [];
  const db = deps.db ?? defaultDb;
  const at = (deps.now ?? (() => new Date()))();
  const created: SingletonKind[] = [];
  for (const kind of deps.kinds ?? SINGLETON_KINDS) {
    try {
      await db.$transaction((tx) => enqueueJob(tx, { kind, maxAttempts: SINGLETON_ATTEMPT_BUDGET, runAfter: at }));
      created.push(kind);
    } catch (error) {
      // A live job of this kind exists already (the partial unique index): nothing to add.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
    }
  }
  return created;
}
