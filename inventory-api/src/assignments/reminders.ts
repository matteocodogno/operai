/**
 * Reminders to confirm a pending assignment (specs/20261006-hardware-inventory US-15,
 * ADR 20261118-assignment-reminders-in-process-scheduler-claimed-by-cas).
 *
 * WHEN. An assignment still `pending` 24 hours after the offer gets its first reminder, then one every 7 days until
 * the employee confirms or declines (or the manager cancels). The clock is `lastReminderAt`: a reminder an inventory
 * manager forces from the UI counts as one and restarts the week. Being due is DERIVED from the row on every tick,
 * never stored.
 *
 * HOW. In-process: `startReminderScheduler` ticks every 15 minutes and sends what is due. Delivery is AT-LEAST-ONCE
 * UNDER AN IDEMPOTENCY KEY, which is what AC-15.4 ("nothing records it as sent and it is tried again; never sent twice
 * for the same turn") needs, in three parts:
 *
 *  1. LEASE, not claim-and-count. An attempt first takes a lease with a compare-and-set on the row
 *     (`reminderClaimedAt`, valid `REMINDER_LEASE_MS`), so two ticks, two replicas, or a tick and a forced send never
 *     push at once. `lastReminderAt` / `reminderCount` do NOT move at claim time: they move, together with the history
 *     event and in ONE transaction, only after notify-api took the push. A crash (or kill) between claim and push
 *     therefore records nothing; the lease runs out and the next tick tries the turn again.
 *  2. TURN KEY. The push carries `idempotencyKey = reminder:<assignmentId>:<turn>`, `turn` being the `reminderCount` the
 *     reminder will have once recorded. It is the same on every attempt of that turn, automatic or forced, so when the
 *     first attempt did reach notify-api (stored, emailed, answered late or never; or the history write failed after a
 *     good push) the retry is a repeat that notify-api answers 200 without sending again.
 *  3. BACK-OFF. A failed attempt (refused, timed out, history write failed) releases the lease, counts
 *     `reminderFailures` and sets `reminderRetryAt`: automatic retries wait 15 min, 1 h, then 4 h (`retryDelayMs`),
 *     reset on success, so a permanent refusal (a missing `emails.send` scope) is not hammered every tick. A forced
 *     send ignores the back-off and, if refused, only releases its lease (nothing changes).
 *
 * Forced: `remindNow` (the route) refuses an assignment that is not pending (409 `assignment_not_pending`) or was
 * reminded less than an hour ago (409 `reminder_too_soon`, with `retryAfterSeconds`), and answers 502
 * `reminder_not_sent` when notify-api did not take it (nothing changed).
 */

import { db } from "../lib/db";
import { env } from "../lib/env";
import { ProblemError, conflict, notFound } from "../lib/problem";
import { notifier } from "../lib/notify";
import { recordEvent } from "../history/record";
import { FIRST_REMINDER_AFTER_MS, FORCED_REMINDER_COOLDOWN_MS, REMINDER_EVERY_MS, REMINDER_LEASE_MS, isDue, retryDelayMs, type ReminderFacts } from "./reminderClock";

export { FIRST_REMINDER_AFTER_MS, FORCED_REMINDER_COOLDOWN_MS, REMINDER_EVERY_MS, REMINDER_LEASE_MS, isDue, nextReminderAt, retryDelayMs } from "./reminderClock";
export const REMINDER_TICK_MS = 15 * 60_000;
/** At most this many reminders per tick; the rest are due on the next one. */
const TICK_BATCH = 200;

/** The actor recorded for an automatic reminder. */
export const REMINDER_ACTOR = { userId: "system:reminders", email: "system:reminders" } as const;

type Actor = { readonly userId: string; readonly email: string };

/** The seams a test replaces. */
export const reminderDeps = {
  send: (event: Parameters<typeof notifier.notifyReminder>[0]) => notifier.notifyReminder(event),
};

type Outcome = "sent" | "not_due" | "lost_race" | "not_sent";

/**
 * Leases, sends and records one reminder. `check` decides whether it may go now (due for the automatic one, outside
 * the cooldown for a forced one); it sees the row as read, and the lease holds only if the row is still that.
 * `clock` is read again at each step, so a long tick never works from a stale `now`.
 */
async function remind(assignmentId: string, clock: () => Date, actor: Actor, automatic: boolean, check: (a: ReminderFacts) => boolean): Promise<Outcome> {
  const row = await db.assignment.findUnique({
    where: { id: assignmentId },
    select: {
      id: true, assetId: true, assigneeUserId: true, status: true, createdAt: true, lastReminderAt: true, reminderCount: true,
      reminderClaimedAt: true, reminderFailures: true, reminderRetryAt: true,
    },
  });
  if (!row || row.status !== "pending") return "not_due";
  if (!check(row)) return "not_due";
  const leaseAt = clock();
  if (row.reminderClaimedAt !== null && leaseAt.getTime() < row.reminderClaimedAt.getTime() + REMINDER_LEASE_MS) return "lost_race";
  if (automatic && row.reminderRetryAt !== null && leaseAt.getTime() < row.reminderRetryAt.getTime()) return "not_due";

  // The lease: a CAS on everything the decision read. Whoever wins pushes; the others see count 0.
  const claimed = await db.assignment.updateMany({
    where: { id: row.id, status: "pending", lastReminderAt: row.lastReminderAt, reminderCount: row.reminderCount, reminderClaimedAt: row.reminderClaimedAt },
    data: { reminderClaimedAt: leaseAt },
  });
  if (claimed.count !== 1) return "lost_race";

  // Failure: release the lease (only if still ours), count it and back off. `lastReminderAt`/`reminderCount` stay put.
  // A forced send only releases the lease: the back-off schedules AUTOMATIC retries, and a refused forced send leaves
  // the row exactly as it was (502 `reminder_not_sent`, "nothing was changed").
  const fail = () =>
    db.assignment.updateMany({
      where: { id: row.id, reminderClaimedAt: leaseAt },
      data: automatic
        ? { reminderClaimedAt: null, reminderFailures: { increment: 1 }, reminderRetryAt: new Date(clock().getTime() + retryDelayMs(row.reminderFailures + 1)) }
        : { reminderClaimedAt: null },
    });

  const asset = await db.asset.findUnique({ where: { id: row.assetId }, select: { description: true, entity: true } });
  const sent =
    asset !== null &&
    (await Promise.resolve(
      reminderDeps.send({ assignmentId: row.id, assetDescription: asset.description, assigneeUserId: row.assigneeUserId, offeredAt: row.createdAt, turn: row.reminderCount + 1 }),
    ).catch(() => false));
  if (!sent) {
    await fail();
    return "not_sent";
  }

  try {
    const recorded = await db.$transaction(async (tx) => {
      const moved = await tx.assignment.updateMany({
        where: { id: row.id, reminderClaimedAt: leaseAt },
        data: { lastReminderAt: clock(), reminderCount: { increment: 1 }, reminderClaimedAt: null, reminderFailures: 0, reminderRetryAt: null },
      });
      if (moved.count !== 1) return false;
      await recordEvent(tx, {
        assetId: row.assetId,
        entity: asset.entity,
        action: "assignment_reminded",
        actor,
        changes: [{ field: "reminder", from: row.reminderCount, to: row.reminderCount + 1 }],
      });
      return true;
    });
    // The lease expired under a slow push and another attempt took the turn: its send was deduplicated by the key.
    return recorded ? "sent" : "lost_race";
  } catch (error) {
    // The push went out; the history write failed, so the clock did not move (one transaction). The retry of this turn
    // carries the same key, notify-api answers it without sending again, and the history is written then.
    await fail();
    throw error;
  }
}

/** One tick: every pending assignment that is due gets its reminder. Never throws. */
export async function runDueReminders(nowArg?: Date): Promise<{ sent: number; failed: number }> {
  const clock = () => nowArg ?? new Date();
  const now = clock();
  let sent = 0;
  let failed = 0;
  try {
    const firstDue = new Date(now.getTime() - FIRST_REMINDER_AFTER_MS);
    const weekAgo = new Date(now.getTime() - REMINDER_EVERY_MS);
    const due = await db.assignment.findMany({
      where: {
        status: "pending",
        createdAt: { lte: firstDue },
        AND: [
          { OR: [{ lastReminderAt: null }, { lastReminderAt: { lte: weekAgo } }] },
          { OR: [{ reminderRetryAt: null }, { reminderRetryAt: { lte: now } }] },
          { OR: [{ reminderClaimedAt: null }, { reminderClaimedAt: { lte: new Date(now.getTime() - REMINDER_LEASE_MS) } }] },
        ],
      },
      select: { id: true },
      orderBy: { createdAt: "asc" },
      take: TICK_BATCH,
    });
    for (const { id } of due) {
      // One assignment's failure never stops the others.
      const outcome = await remind(id, clock, REMINDER_ACTOR, true, (a) => isDue(a, clock())).catch((error: unknown) => {
        console.error("[reminders] one reminder failed:", error instanceof Error ? error.name : "unknown error");
        return "not_sent" as const;
      });
      if (outcome === "sent") sent++;
      if (outcome === "not_sent") failed++;
    }
  } catch (error) {
    console.error("[reminders] tick failed:", error instanceof Error ? error.name : "unknown error");
  }
  // Counts only: never an id, a person or a description.
  if (sent > 0 || failed > 0) console.log(`[reminders] sent=${sent} failed=${failed}`);
  return { sent, failed };
}

/** A reminder forced by an inventory manager (the route has checked capability and scope). */
export async function remindNow(assignmentId: string, actor: Actor, nowArg?: Date): Promise<void> {
  const clock = () => nowArg ?? new Date();
  const now = clock();
  const row = await db.assignment.findUnique({ where: { id: assignmentId }, select: { status: true, lastReminderAt: true } });
  if (!row) throw notFound("Assignment not found");
  if (row.status !== "pending") throw conflict("assignment_not_pending", "This assignment is no longer pending");
  const cooldownEnds = row.lastReminderAt ? row.lastReminderAt.getTime() + FORCED_REMINDER_COOLDOWN_MS : 0;
  if (now.getTime() < cooldownEnds) {
    throw conflict("reminder_too_soon", "A reminder was sent less than an hour ago", {
      retryAfterSeconds: Math.ceil((cooldownEnds - now.getTime()) / 1000),
    });
  }
  const outcome = await remind(assignmentId, clock, actor, false, (a) => a.lastReminderAt === null || now.getTime() >= a.lastReminderAt.getTime() + FORCED_REMINDER_COOLDOWN_MS);
  if (outcome === "sent") return;
  if (outcome === "not_sent") {
    throw new ProblemError({ status: 502, code: "reminder_not_sent", detail: "The reminder could not be sent. Nothing was changed; try again later." });
  }
  // The row changed between the checks and the claim (answered, cancelled, or reminded by someone else).
  throw conflict("reminder_too_soon", "Someone else just sent a reminder or the assignment changed", { retryAfterSeconds: 0 });
}

let timer: ReturnType<typeof setInterval> | null = null;
let running = false;

/**
 * Starts the tick (the server entry calls it). Off under `NODE_ENV=test` and when `ASSIGNMENT_REMINDERS=off`. One tick
 * at a time per process; the CAS claim makes concurrent processes safe.
 */
export function startReminderScheduler(intervalMs: number = REMINDER_TICK_MS): void {
  if (timer !== null || env.NODE_ENV === "test" || process.env["ASSIGNMENT_REMINDERS"] === "off") return;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runDueReminders();
    } finally {
      running = false;
    }
  };
  timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  void tick();
}
