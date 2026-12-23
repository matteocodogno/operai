/**
 * The reminder clock (specs/20261006-hardware-inventory US-15): pure, so the asset view (no I/O) and the scheduler
 * share one rule. First reminder 24 h after the offer, then every 7 days after the last one; a forced reminder counts.
 */

const HOUR = 3_600_000;
export const FIRST_REMINDER_AFTER_MS = 24 * HOUR;
export const REMINDER_EVERY_MS = 7 * 24 * HOUR;
export const FORCED_REMINDER_COOLDOWN_MS = HOUR;

export interface ReminderFacts {
  readonly status: string;
  readonly createdAt: Date;
  readonly lastReminderAt: Date | null;
  /** Back-off after failed automatic attempts: no automatic attempt before it (optional; absent = none). */
  readonly reminderRetryAt?: Date | null;
}

/**
 * When the next automatic reminder goes out (null when the assignment is no longer pending): the cadence time, or the
 * end of the back-off when that is later. An expired lease does not move it.
 */
export function nextReminderAt(a: ReminderFacts): Date | null {
  if (a.status !== "pending") return null;
  const cadence =
    a.lastReminderAt === null
      ? new Date(a.createdAt.getTime() + FIRST_REMINDER_AFTER_MS)
      : new Date(a.lastReminderAt.getTime() + REMINDER_EVERY_MS);
  const retry = a.reminderRetryAt ?? null;
  return retry !== null && retry.getTime() > cadence.getTime() ? retry : cadence;
}

export const isDue = (a: ReminderFacts, now: Date): boolean => {
  const next = nextReminderAt(a);
  return next !== null && now.getTime() >= next.getTime();
};

/** How long an attempt in flight holds its lease; a crashed attempt is tried again once it has passed. */
export const REMINDER_LEASE_MS = 5 * 60_000;

/** Delay before the next AUTOMATIC attempt after the n-th consecutive failure (n >= 1): 15 min, 1 h, then every 4 h. */
const BACKOFF_MS = [15 * 60_000, HOUR, 4 * HOUR] as const;
export const retryDelayMs = (failures: number): number => BACKOFF_MS[Math.min(Math.max(failures, 1), BACKOFF_MS.length) - 1]!;

/** Whether an attempt may start now: no live lease and (for an automatic one) the back-off has passed. */
export const mayAttempt = (a: { reminderClaimedAt: Date | null; reminderRetryAt: Date | null }, now: Date, automatic: boolean): boolean =>
  (a.reminderClaimedAt === null || now.getTime() >= a.reminderClaimedAt.getTime() + REMINDER_LEASE_MS) &&
  (!automatic || a.reminderRetryAt === null || now.getTime() >= a.reminderRetryAt.getTime());
