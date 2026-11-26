/**
 * Sync from Google (specs/20261126-meeting-scheduling T26; plan.md § Sync from Google; AC-5.1 to AC-5.6, AC-5.9, AC-6.4, AC-9.3, A9).
 *
 * `syncChannel(channelId)` is one `calendar_sync` run for ONE organiser's calendar: it reads what changed since the channel's sync
 * token (`events.list(syncToken, showDeleted)`, every page), drops every item that is not one of this organiser's scheduled meetings,
 * and applies the rest, ONE TRANSACTION PER MEETING under `lockMeeting`, with the decision of the pure `mergeGoogleItem` (T25):
 *
 *   - the id check comes first and reads nothing else of an item: an item whose id is not a `calendar_event.googleEventId` of this
 *     organiser (a personal event, someone else's, a working-location entry) is counted and forgotten: never stored, never logged (R7);
 *   - `ignore` (not a draft, stale, unordered)      -> nothing (AC-5.6, AC-5.9);
 *   - `detach` (made recurring in Google)           -> nothing, ONE closed-code log line (A9);
 *   - `apply` + `cancel`                            -> `status=cancelled`, `cancelledVia=google`, version + 1, the `cancelled` host
 *                                                      notice and task notice (until delivered), the channel wake-up (AC-5.2);
 *   - `apply` of a time and/or title                -> the new values taken as they are (A9), version + 1, a `changed` host notice
 *                                                      (until delivered, only when the host would see another title or start), a
 *                                                      `changed` task notice when the start moved, new reminder jobs (AC-5.1, AC-5.3, AC-9.3);
 *   - `apply` of answers only                       -> the answers, NO notice and NO version bump (AC-5.4); `lastSyncedAt` moves, so the
 *                                                      schedule state's entity tag changes;
 *   - every `apply` stores etag, `googleUpdatedAt` (the ordering guard) and `lastSyncedAt`.
 *
 * Because every item is guarded by `googleUpdatedAt`, a replayed page, two runs at once, and pages seen in any order all end in the
 * state of the latest version of each event, with one notice (AC-5.9). That is also what makes the token rule safe: the new sync token
 * is saved only after EVERY page was applied and NOTHING was skipped or failed. A meeting with a live write lease (a change or a cancel
 * of ours is in flight) is skipped, the token stays where it was, and the handler re-queues the run in 30 s: the next run sees the
 * same item again and applies it once the lease is gone. The token is saved with a compare-and-set on the token this run started
 * from, so a slower run can never move it back.
 *
 * 410 Gone on a sync token (or on a page of one), or no token at all: the token is cleared, a NEW token is minted FIRST (so a change
 * made while the meetings are read is in the next incremental list, never lost), then `events.get` for every followed meeting of the
 * organiser (bounded by their count) goes through the same merge, and the new token is saved last. An event Google no longer knows
 * (404 / 410) is a cancellation.
 *
 * Google is reached ONLY through `getCalendarAccess().forOrganiser(<row>.organiserEmail)`, the address stored on the channel row the
 * organiser created. Logs hold closed codes and counts: never an id, an address, a title, a token or Google's text (AC-5.8, R7).
 */

import { deliverNotices, recordNotice } from "../hosts/notices";
import { PermanentJobError, TransientJobError } from "../jobs/runner";
import { db as defaultDb } from "../lib/db";
import { Prisma, type PrismaClient } from "../lib/generated/prisma/client";
import { ProblemError } from "../lib/problem";
import { lockMeeting } from "../meetings/lock";
import { getCalendarAccess } from "./access";
import { CalendarError, type CalendarEvent, type ListEventsResult } from "./calendarClient";
import { wakeChannels } from "./cancel";
import { mergeGoogleItem, type MergeChange } from "./merge";
import { enqueueReminders } from "./reminders";
import { recordTaskNotice } from "./taskNotices";

/** A skipped (leased) meeting is looked at again this long after. */
export const LEASE_REQUEUE_MS = 30_000;
const PAGE_SIZE = 250;
/** The first-token walk reads no content, so it takes big pages; a calendar longer than this is not walked (the run fails and is retried). */
const TOKEN_PAGE_SIZE = 2500;
const TOKEN_MAX_PAGES = 40;
/** A runaway guard on one incremental list (250 x 400 = 100 000 changed events). */
const MAX_PAGES = 400;
const SYNC_MAX_ATTEMPTS = 3;

export interface SyncDeps {
  readonly db?: PrismaClient;
  readonly now?: () => Date;
  /** Items per page (default 250, the plan's). Tests use a small one to page. */
  readonly pageSize?: number;
  /** Aborted when the job lost its lease: the run stops between items. */
  readonly signal?: AbortSignal;
}

/** What one run did. Counts only (the log line carries these and nothing else). */
export interface SyncSummary {
  /** `no_channel`: the channel is gone (or has no active successor); nothing was asked of Google. */
  readonly outcome: "synced" | "resynced" | "no_channel";
  /** Items Google listed. */
  readonly listed: number;
  /** Items dropped on the id check: not one of this organiser's scheduled meetings. */
  readonly dropped: number;
  /** Meetings changed (time, title, answers, bookkeeping). */
  readonly applied: number;
  readonly cancelled: number;
  readonly detached: number;
  /** Items that changed nothing (not a draft, stale, unordered). */
  readonly ignored: number;
  /** Meetings skipped because a write lease was held: the run must be repeated in `LEASE_REQUEUE_MS`. */
  readonly leased: number;
  /** Meetings whose transaction or Google read failed: the run must be retried. */
  readonly failed: number;
  /** The sync token was advanced (false when anything was skipped or failed). */
  readonly tokenSaved: boolean;
}

type Outcome = "applied" | "cancelled" | "detached" | "ignored" | "leased" | "gone";

interface Resolved {
  readonly db: PrismaClient;
  readonly now: () => Date;
  readonly pageSize: number;
  readonly signal: AbortSignal | undefined;
}

type ChannelRow = Prisma.CalendarChannelGetPayload<object>;

const FOLLOWED = { meeting: { status: "draft", cancelledAt: null } } as const satisfies Prisma.CalendarEventWhereInput;

const logLine = (text: string): void => console.log(`[calendar] sync ${text}`);

// ─── Google failures ─────────────────────────────────────────────────────────────────────────────────────────────────

/** The job error a Google failure of the whole run is: not worth retrying (permanent) or retried with the runner's backoff. */
function jobErrorOf(error: unknown): Error {
  if (error instanceof CalendarError) {
    if (error.code === "not_available") return new PermanentJobError("not_available");
    if (error.code === "refused") return new PermanentJobError("refused");
    return new TransientJobError("unavailable");
  }
  return error instanceof Error ? error : new TransientJobError("unexpected");
}

const isGoneToken = (error: unknown): boolean => error instanceof CalendarError && error.status === 410;

// ─── One meeting, one transaction ────────────────────────────────────────────────────────────────────────────────────

interface Applied {
  readonly outcome: Outcome;
  readonly noticeId: string | null;
}

const none = (outcome: Outcome): Applied => ({ outcome, noticeId: null });

/** Under the meeting's lock: read it as it is now, ask the merge, and write what it says. */
async function applyItem(r: Resolved, meetingId: string, item: CalendarEvent): Promise<Applied> {
  const at = r.now();
  return r.db.$transaction(async (tx) => {
    try {
      await lockMeeting(tx, meetingId);
    } catch (error) {
      // Deleted since the id check: nothing to apply to.
      if (error instanceof ProblemError) return none("gone");
      throw error;
    }
    const row = await tx.meeting.findUnique({
      where: { id: meetingId },
      select: {
        status: true,
        title: true,
        startsAt: true,
        plannedEndsAt: true,
        creatorUserId: true,
        hostApp: true,
        hostEntityType: true,
        hostEntityId: true,
        calendarEvent: { select: { googleEventId: true, googleUpdatedAt: true, organiserEmail: true, writeLeaseUntil: true } },
        participants: { select: { id: true, email: true, answer: true } },
      },
    });
    const event = row?.calendarEvent;
    if (!row || !event || event.googleEventId !== item.id) return none("gone");

    const merged = mergeGoogleItem(
      {
        meeting: { status: row.status, title: row.title, startsAt: row.startsAt, plannedEndsAt: row.plannedEndsAt },
        googleUpdatedAt: event.googleUpdatedAt,
        organiserEmail: event.organiserEmail,
        participants: row.participants,
      },
      item,
    );
    if (merged.kind === "ignore") return none("ignored");
    if (merged.kind === "detach") {
      // The event is a series now: nothing of it is taken, and this is all that is said about it (A9).
      logLine("detached code=recurring_event");
      return none("detached");
    }
    // A change or a cancel of ours is in flight: it writes the meeting and the event itself, so a half of it must not be applied now.
    if (event.writeLeaseUntil !== null && event.writeLeaseUntil.getTime() > at.getTime()) return none("leased");

    const change: MergeChange = merged.change;
    const host =
      row.hostApp !== null && row.hostEntityType !== null && row.hostEntityId !== null
        ? { app: row.hostApp, entityType: row.hostEntityType, entityId: row.hostEntityId }
        : null;

    // The ordering guard and the schedule state's tag move on EVERY apply (an answer alone moves `lastSyncedAt`, not the version).
    await tx.calendarEvent.update({
      where: { meetingId },
      data: {
        ...(change.etag !== "" ? { etag: change.etag } : {}),
        ...(change.googleUpdatedAt !== null ? { googleUpdatedAt: change.googleUpdatedAt } : {}),
        lastSyncedAt: at,
      },
    });

    if (change.cancel) {
      await tx.meeting.update({
        where: { id: meetingId },
        data: { status: "cancelled", cancelledAt: at, cancelledVia: "google", scheduleVersion: { increment: 1 } },
      });
      // The host keeps its activity and marks it Cancelled (AC-6.5); the task's line shows Cancelled (AC-6.6). Neither carries a title.
      const noticeId = host === null ? null : await recordNotice(tx, { id: meetingId, creatorUserId: row.creatorUserId }, host, { event: "cancelled" }, at);
      await recordTaskNotice(tx, meetingId, { event: "cancelled", plannedStart: row.startsAt }, at);
      return { outcome: "cancelled", noticeId };
    }

    const visible = change.timeChanged || change.titleChanged;
    if (visible) {
      await tx.meeting.update({
        where: { id: meetingId },
        data: {
          ...(change.startsAt ? { startsAt: change.startsAt } : {}),
          ...(change.plannedEndsAt ? { plannedEndsAt: change.plannedEndsAt } : {}),
          ...(change.title !== undefined ? { title: change.title } : {}),
          scheduleVersion: { increment: 1 },
        },
      });
    }
    for (const answer of change.answers) {
      await tx.meetingParticipant.update({ where: { id: answer.participantId }, data: { answer: answer.answer, answeredAt: answer.answeredAt } });
    }
    if (!visible) return none("applied");

    const startsAt = change.startsAt ?? row.startsAt;
    const plannedEndsAt = change.plannedEndsAt ?? row.plannedEndsAt;
    // Nobody is there to press "Try again" for a change made in Google: until delivered. `recordNotice` writes nothing when the host's
    // title and start are both what it was last told (an end-only move, a replayed change: AC-5.9).
    const noticeId =
      host === null
        ? null
        : await recordNotice(
            tx,
            { id: meetingId, creatorUserId: row.creatorUserId },
            host,
            {
              event: "changed",
              title: change.title ?? row.title,
              startsAt,
              scheduled: true,
              policy: "until_delivered",
              was: { title: row.title, startsAt: row.startsAt },
            },
            at,
          );
    // The task's line shows the planned start only.
    if (change.startsAt !== undefined) await recordTaskNotice(tx, meetingId, { event: "changed", plannedStart: change.startsAt }, at);
    // The old jobs find another planned time in the meeting and do nothing (AC-9.3).
    if (change.timeChanged) await enqueueReminders(tx, { id: meetingId, startsAt, plannedEndsAt });
    return { outcome: "applied", noticeId };
  });
}

// ─── Pages ───────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Tally {
  listed: number;
  dropped: number;
  applied: number;
  cancelled: number;
  detached: number;
  ignored: number;
  leased: number;
  failed: number;
  noticeIds: string[];
  cancelledSome: boolean;
}

const newTally = (): Tally => ({ listed: 0, dropped: 0, applied: 0, cancelled: 0, detached: 0, ignored: 0, leased: 0, failed: 0, noticeIds: [], cancelledSome: false });

async function applyOne(r: Resolved, tally: Tally, meetingId: string, item: CalendarEvent): Promise<void> {
  try {
    const result = await applyItem(r, meetingId, item);
    if (result.noticeId !== null) tally.noticeIds.push(result.noticeId);
    switch (result.outcome) {
      case "applied":
        tally.applied++;
        break;
      case "cancelled":
        tally.cancelled++;
        tally.cancelledSome = true;
        break;
      case "detached":
        tally.detached++;
        break;
      case "leased":
        tally.leased++;
        break;
      default:
        tally.ignored++;
    }
  } catch (error) {
    tally.failed++;
    logLine(`meeting failed code=${error instanceof Error ? error.name : "unexpected"}`);
  }
}

/** One page: the id check (the only thing of an item read before it), then every item of ours in the page's order. */
async function applyPage(r: Resolved, channel: ChannelRow, items: readonly CalendarEvent[], tally: Tally): Promise<void> {
  tally.listed += items.length;
  const ids = [...new Set(items.map((i) => (typeof i?.id === "string" ? i.id : "")).filter((id) => id !== ""))];
  const ours = new Map<string, string>();
  if (ids.length > 0) {
    const rows = await r.db.calendarEvent.findMany({
      where: { organiserUserId: channel.organiserUserId, googleEventId: { in: ids } },
      select: { googleEventId: true, meetingId: true },
    });
    for (const row of rows) ours.set(row.googleEventId, row.meetingId);
  }
  for (const item of items) {
    const meetingId = typeof item?.id === "string" ? ours.get(item.id) : undefined;
    if (meetingId === undefined) {
      tally.dropped++;
      continue;
    }
    if (r.signal?.aborted) throw new TransientJobError("aborted");
    await applyOne(r, tally, meetingId, item);
  }
}

// ─── Tokens ──────────────────────────────────────────────────────────────────────────────────────────────────────────

type Session = ReturnType<ReturnType<typeof getCalendarAccess>["forOrganiser"]>;

/** A new sync token of the calendar: walk `events.list` (no sync token: the adapter reads no event content) to its last page. Items are never looked at. */
async function mintToken(session: Session): Promise<string> {
  let pageToken: string | undefined;
  for (let page = 0; page < TOKEN_MAX_PAGES; page++) {
    const result = await session.listEvents({ maxResults: TOKEN_PAGE_SIZE, ...(pageToken !== undefined ? { pageToken } : {}) });
    if (result.nextSyncToken !== undefined) return result.nextSyncToken;
    if (result.nextPageToken === undefined) throw new CalendarError("unavailable");
    pageToken = result.nextPageToken;
  }
  throw new CalendarError("unavailable");
}

/** Saves a token, only if the row still holds the one this run started from (a slower run never moves it back). */
async function saveToken(r: Resolved, channel: ChannelRow, from: string | null, to: string): Promise<boolean> {
  const done = await r.db.calendarChannel.updateMany({ where: { id: channel.id, syncToken: from }, data: { syncToken: to, lastSyncedAt: r.now() } });
  return done.count === 1;
}

// ─── The two runs ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Incremental: every page since the token. Returns the new token, or `null` when Google says the token is gone (410). */
async function incremental(r: Resolved, session: Session, channel: ChannelRow, token: string, tally: Tally): Promise<string | null> {
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    let result: ListEventsResult;
    try {
      result = await session.listEvents({ syncToken: token, showDeleted: true, maxResults: r.pageSize, ...(pageToken !== undefined ? { pageToken } : {}) });
    } catch (error) {
      if (isGoneToken(error)) return null;
      throw jobErrorOf(error);
    }
    await applyPage(r, channel, result.items, tally);
    if (result.nextPageToken === undefined) {
      if (result.nextSyncToken === undefined) throw new TransientJobError("no_sync_token");
      return result.nextSyncToken;
    }
    pageToken = result.nextPageToken;
  }
  throw new TransientJobError("too_many_pages");
}

/**
 * A full resync (the token is gone or never was): clear the token, mint a NEW one first, read every followed meeting of the organiser
 * with `events.get`, merge each, and hand back the new token to be saved last.
 */
async function resync(r: Resolved, session: Session, channel: ChannelRow, tally: Tally): Promise<string> {
  await r.db.calendarChannel.updateMany({ where: { id: channel.id }, data: { syncToken: null } });
  let fresh: string;
  try {
    fresh = await mintToken(session);
  } catch (error) {
    throw jobErrorOf(error);
  }
  const followed = await r.db.calendarEvent.findMany({
    where: { organiserUserId: channel.organiserUserId, ...FOLLOWED },
    select: { meetingId: true, googleEventId: true },
    orderBy: { createdAt: "asc" },
  });
  for (const { meetingId, googleEventId } of followed) {
    if (r.signal?.aborted) throw new TransientJobError("aborted");
    tally.listed++;
    let item: CalendarEvent;
    try {
      item = await session.getEvent(googleEventId);
    } catch (error) {
      if (error instanceof CalendarError && error.isGone) {
        // Google no longer has it: it was deleted (a bare tombstone cannot be ordered, so it is applied as the cancellation it is).
        item = { id: googleEventId, etag: "", updated: "", status: "cancelled" };
      } else if (error instanceof CalendarError && error.code === "not_available") {
        throw jobErrorOf(error);
      } else if (error instanceof CalendarError && error.code === "refused") {
        // Google will refuse the same read again: this meeting is left as it is and does not hold the others back.
        logLine("resync read refused code=refused");
        tally.ignored++;
        continue;
      } else {
        tally.failed++;
        logLine(`resync read failed code=${error instanceof CalendarError ? error.code : "unexpected"}`);
        continue;
      }
    }
    await applyOne(r, tally, meetingId, item);
  }
  return fresh;
}

/**
 * One `calendar_sync` run for the organiser of `channelId`. Throws `TransientJobError` / `PermanentJobError` for a Google failure of the
 * whole run (the runner retries or fails the job); a skipped or failed meeting is reported in the summary instead.
 */
export async function syncChannel(channelId: string, deps: SyncDeps = {}): Promise<SyncSummary> {
  const r: Resolved = { db: deps.db ?? defaultDb, now: deps.now ?? (() => new Date()), pageSize: deps.pageSize ?? PAGE_SIZE, signal: deps.signal };

  let channel = await r.db.calendarChannel.findUnique({ where: { id: channelId } });
  // A push on a channel being replaced: the organiser's calendar is the same, so their live channel (and its token) does the work.
  if (channel !== null && channel.state !== "active") {
    channel = await r.db.calendarChannel.findFirst({ where: { organiserUserId: channel.organiserUserId, state: "active" } });
  }
  const tally = newTally();
  if (channel === null) return summaryOf("no_channel", tally, false);

  const session = getCalendarAccess().forOrganiser(channel.organiserEmail);
  const started = channel.syncToken;

  let outcome: SyncSummary["outcome"] = "synced";
  let tokenSaved = false;
  try {
    let next: string | null = started === null ? null : await incremental(r, session, channel, started, tally);
    let from = started;
    if (next === null) {
      // 410 (or no token): the delta is lost, so every followed meeting is read once. What the incremental pass applied before the 410 stays.
      outcome = "resynced";
      next = await resync(r, session, channel, tally);
      from = null;
    }
    // The token moves only when every page was applied and nothing was skipped or failed: a skipped item would never be listed again.
    if (tally.leased === 0 && tally.failed === 0) tokenSaved = await saveToken(r, channel, from, next);
  } finally {
    // What was applied before a failure is committed and its notices are queued: they are attempted now whatever happened later (never throws).
    await deliverNotices(tally.noticeIds);
    if (tally.cancelledSome) await wakeChannels();
  }

  const summary = summaryOf(outcome, tally, tokenSaved);
  logLine(
    `${outcome} listed=${summary.listed} dropped=${summary.dropped} applied=${summary.applied} cancelled=${summary.cancelled} detached=${summary.detached} ` +
      `ignored=${summary.ignored} leased=${summary.leased} failed=${summary.failed} token=${tokenSaved ? "saved" : "kept"}`,
  );
  return summary;
}

function summaryOf(outcome: SyncSummary["outcome"], t: Tally, tokenSaved: boolean): SyncSummary {
  return {
    outcome,
    listed: t.listed,
    dropped: t.dropped,
    applied: t.applied,
    cancelled: t.cancelled,
    detached: t.detached,
    ignored: t.ignored,
    leased: t.leased,
    failed: t.failed,
    tokenSaved,
  };
}

// ─── Queueing ────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Queues one `calendar_sync` for the channel, due at `runAfter`, unless one is already queued (`meeting_job_sync_queued_key`: at most
 * one per channel, so a push and a re-queue never pile up). Returns whether a job was added.
 */
export async function queueSync(tx: Prisma.TransactionClient, channelId: string, runAfter: Date): Promise<boolean> {
  const made = await tx.meetingJob.createMany({
    data: [{ kind: "calendar_sync", channelId, maxAttempts: SYNC_MAX_ATTEMPTS, runAfter }],
    skipDuplicates: true,
  });
  return made.count === 1;
}
