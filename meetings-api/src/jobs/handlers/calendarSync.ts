import { db } from "../../lib/db";
import { LEASE_REQUEUE_MS, queueSync, syncChannel } from "../../calendar/sync";
import { PermanentJobError, TransientJobError, type JobHandler } from "../runner";

/**
 * `calendar_sync` (specs/20261126-meeting-scheduling T26; plan.md § Sync from Google): one organiser's changes since their sync token,
 * applied to their followed meetings (`calendar/sync.ts` does the work and explains the rules).
 *
 * The job names its channel in `meeting_job.channelId` (the push webhook, T23, and the reconcile job, T27, enqueue it that way); the
 * runner's claim does not carry it, so it is read from the job's own row. A channel that is gone ends the job quietly: the organiser
 * has no followed meeting left, or the channel was replaced and its successor does the work.
 *
 * A meeting with a live write lease (one of our own changes or cancels is in flight) is skipped and the sync token is NOT advanced, so
 * the same item is listed again; this run then queues the next one 30 s on (`queueSync`: at most one queued job per channel, so a push
 * that arrived meanwhile absorbs it). A meeting that failed to apply, or a Google failure, retries with the runner's backoff.
 */
export const calendarSync: JobHandler = async (ctx) => {
  const job = await db.meetingJob.findUnique({ where: { id: ctx.job.id }, select: { channelId: true } });
  if (job === null || job.channelId === null) throw new PermanentJobError("no_channel");

  const summary = await syncChannel(job.channelId, { signal: ctx.signal });
  if (summary.failed > 0) throw new TransientJobError("sync_incomplete");
  if (summary.leased > 0) {
    // Only this claim may queue the follow-up: a claim the runner already gave up on writes nothing.
    await ctx.commit((tx) => queueSync(tx, job.channelId as string, new Date(Date.now() + LEASE_REQUEUE_MS)));
  }
};
