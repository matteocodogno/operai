import { ensureChannel, followedOrganisers, type ChannelDeps } from "../../calendar/channels";
import { queueSync } from "../../calendar/sync";
import { db as defaultDb } from "../../lib/db";
import type { PrismaClient } from "../../lib/generated/prisma/client";
import { singletonHandler } from "../singletons";

/**
 * `calendar_reconcile` (specs/20261126-meeting-scheduling T27; plan.md § Sync from Google; AC-5.7): a singleton, every 20 minutes.
 * It is the net under the push channels: a push that Google never sent, or the webhook never received, loses nothing, because
 * every pass asks for one `calendar_sync` per organiser that has a followed meeting (a scheduled one, still `draft`, not
 * cancelled). A change Operai was not told about is therefore applied within 20 minutes plus the run time; AC-5.7 allows 1 hour.
 *
 * One pass, per organiser with a followed meeting:
 *   1. no `active` channel (its creation failed, or it was lost): `ensureChannel` (T24) creates it. A creation that fails is logged
 *      as a closed code by `ensureChannel`, counted here, and does NOT stop the pass: the organiser is still synced below when they
 *      have a channel, and is on reconciliation (and the hourly `calendar_channels` retry) until one exists;
 *   2. an `active` channel: one `calendar_sync` is queued, due now (`queueSync`, T26: at most one queued per channel, so a push
 *      that is already waiting absorbs it). The sync does the listing, the token, the 410 resync and the notices; none of that is
 *      repeated here, and this job never calls Google except through `ensureChannel`.
 *
 * Organisers whose last followed meeting is gone are not synced (nothing to apply; `calendar_channels` stops their channel).
 * One organiser's failure never stops the others. The singleton wrapper puts the job back in the queue 20 minutes on (5 minutes on
 * a failure), whatever the pass did. Logs hold counts only (AC-5.8): never an id, an address or a token.
 */

export interface ReconcileDeps {
  readonly db?: PrismaClient;
  readonly now?: () => Date;
  /** Passed to `ensureChannel` (tests give the webhook URL and the clock). */
  readonly channels?: ChannelDeps;
}

/** What one pass did. Counts only. */
export interface ReconcileSummary {
  /** Organisers with a followed meeting. */
  organisers: number;
  /** Missing channels created this pass. */
  created: number;
  /** Organisers whose channel could not be created (they stay on reconciliation; logged by `ensureChannel`). */
  failedCreate: number;
  /** `calendar_sync` jobs added. */
  queued: number;
  /** Channels that already had a sync queued (nothing added). */
  alreadyQueued: number;
  /** Channels whose sync could not be queued (the database refused; retried next pass). */
  failedQueue: number;
}

/** One reconcile pass. Throws only when the database cannot be read at all (the singleton then retries in 5 minutes). */
export async function reconcileChannels(deps: ReconcileDeps = {}): Promise<ReconcileSummary> {
  const db = deps.db ?? defaultDb;
  const now = deps.now ?? (() => new Date());
  const summary: ReconcileSummary = { organisers: 0, created: 0, failedCreate: 0, queued: 0, alreadyQueued: 0, failedQueue: 0 };

  const organisers = await followedOrganisers(db);
  summary.organisers = organisers.length;

  for (const organiser of organisers) {
    let answer: "created" | "exists" | "failed" = "failed";
    try {
      answer = await ensureChannel(organiser, { db, ...deps.channels });
    } catch {
      answer = "failed"; // ensureChannel reports instead of throwing; this is the belt to its braces
    }
    if (answer === "created") summary.created++;
    else if (answer === "failed") summary.failedCreate++;

    try {
      const channel = await db.calendarChannel.findFirst({ where: { organiserUserId: organiser.organiserUserId, state: "active" }, select: { id: true } });
      if (channel === null) continue; // no channel could be made: nothing to sync through, retried next pass
      const added = await db.$transaction((tx) => queueSync(tx, channel.id, now()));
      if (added) summary.queued++;
      else summary.alreadyQueued++;
    } catch {
      summary.failedQueue++;
    }
  }

  console.log(
    `[calendar] reconcile: organisers=${summary.organisers} created=${summary.created} createFailed=${summary.failedCreate} ` +
      `queued=${summary.queued} alreadyQueued=${summary.alreadyQueued} queueFailed=${summary.failedQueue}`,
  );
  return summary;
}

/** Raised after the pass when a sync could not be queued: the singleton logs its name and runs again in 5 minutes, not 20. */
class ReconcileIncomplete extends Error {
  constructor() {
    super("a sync could not be queued");
    this.name = "ReconcileIncomplete";
  }
}

export const calendarReconcile = singletonHandler("calendar_reconcile", async () => {
  const summary = await reconcileChannels();
  if (summary.failedQueue > 0) throw new ReconcileIncomplete();
});
