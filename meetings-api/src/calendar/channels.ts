/**
 * Google push channels: one per organiser while they have a followed meeting (specs/20261126-meeting-scheduling T24; plan.md
 * § Sync from Google, § Channel; AC-5.1 to AC-5.4, AC-5.7).
 *
 * A *followed* meeting is a scheduled one (it has a `calendar_event`), still `draft` and not cancelled. An organiser with at least one
 * has exactly one `active` channel (the partial unique index `calendar_channel_active_key`); one with none has none.
 *
 *   create   a random UUID id, a 32-byte random token (base64url) of which ONLY the SHA-256 is stored, ttl 7 days. The first sync
 *            token is read BEFORE the channel is opened (`events.list` without a sync token: the adapter asks for the token only,
 *            so no event content is read), so a change made between the two is never lost: it is in the list after the token and it
 *            pushes once the channel is open.
 *   renew    less than 24 h before `expiresAt`: the NEW channel first, then the old one is marked `stopping` (in the same
 *            transaction that stores the new one) and `channels.stop`ped. A `stopping` channel still verifies at the webhook, so
 *            during the overlap both do. The new channel inherits the old one's sync token: the token belongs to the calendar, not to
 *            a channel, and carrying it over leaves no gap between the two.
 *   stop     an organiser with no followed meeting left: `stopping`, `channels.stop`, row deleted. A stop that fails transiently
 *            leaves the `stopping` row, which the next run retries; Google saying the channel is already gone is success.
 *   retry    a creation or renewal that failed leaves the organiser as they were (no channel, or the old one) and is attempted again
 *            on the next run, hourly or on wake-up; meanwhile the organiser is on reconciliation only (20-minute latency, T27).
 *
 * Google is reached ONLY through `getCalendarAccess().forOrganiser(<row>.organiserEmail)`: the address stored on a row the organiser
 * created, never anything from a request. The token, the resource id and the channel id are never logged; a log line holds a closed
 * code and counts (AC-5.8, R7).
 */

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { db as defaultDb } from "../lib/db";
import { env } from "../lib/env";
import { Prisma, type PrismaClient } from "../lib/generated/prisma/client";
import { getCalendarAccess, type CalendarAccess, type CalendarSession } from "./access";
import { CalendarError } from "./calendarClient";

export const CHANNEL_TTL_SECONDS = 7 * 24 * 60 * 60;
/** A channel with less than this left is renewed. */
export const RENEW_WITHIN_MS = 24 * 60 * 60 * 1000;
const SYNC_TOKEN_PAGE_SIZE = 2500;
/** A calendar with more pages than this is not walked further for a first token: the creation fails and is retried. */
const SYNC_TOKEN_MAX_PAGES = 40;

/** The stored form of a channel token: lower-case hex SHA-256. The webhook compares this with the hash of `X-Goog-Channel-Token`. */
export const hashChannelToken = (token: string): string => createHash("sha256").update(token, "utf8").digest("hex");

export interface ChannelDeps {
  readonly db?: PrismaClient;
  /** Default: `getCalendarAccess()` at call time. */
  readonly access?: () => CalendarAccess;
  readonly now?: () => Date;
  /** Default: `MEETINGS_CALENDAR_WEBHOOK_URL`. */
  readonly webhookUrl?: string | undefined;
  readonly newChannelId?: () => string;
  readonly newToken?: () => string;
}

interface Resolved {
  readonly db: PrismaClient;
  readonly access: () => CalendarAccess;
  readonly now: () => Date;
  readonly webhookUrl: string | undefined;
  readonly newChannelId: () => string;
  readonly newToken: () => string;
}

function resolve(deps: ChannelDeps | undefined): Resolved {
  return {
    db: deps?.db ?? defaultDb,
    access: deps?.access ?? getCalendarAccess,
    now: deps?.now ?? (() => new Date()),
    webhookUrl: deps !== undefined && "webhookUrl" in deps ? deps.webhookUrl : env.MEETINGS_CALENDAR_WEBHOOK_URL,
    newChannelId: deps?.newChannelId ?? randomUUID,
    newToken: deps?.newToken ?? (() => randomBytes(32).toString("base64url")),
  };
}

/** What one pass did, for the log line and the tests. */
export interface ChannelRunSummary {
  created: number;
  renewed: number;
  stopped: number;
  /** An organiser whose creation, renewal, first token or stop failed this pass (closed code logged; retried next run). */
  failed: number;
}

/** The organiser a channel is for, as stored on the `calendar_event` / `calendar_channel` rows (one row shape: `organiserEmail`). */
export interface OrganiserRow {
  readonly organiserUserId: string;
  readonly organiserEmail: string;
}

type ChannelRow = Prisma.CalendarChannelGetPayload<object>;

/** The closed code of a failure: a `CalendarError`'s, `config` for a missing webhook URL, `unexpected` for anything else. */
function codeOf(error: unknown): string {
  if (error instanceof CalendarError) return error.code;
  if (error instanceof ConfigError) return "config";
  return "unexpected";
}

class ConfigError extends Error {
  constructor() {
    super("webhook url not configured");
    this.name = "ConfigError";
  }
}

const logFailure = (what: string, error: unknown): void => {
  console.warn(`[calendar] channels: ${what} failed code=${codeOf(error)}`);
};

const isUniqueViolation = (error: unknown): boolean => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

// ─── Who is followed ─────────────────────────────────────────────────────────────────────────────────────────────────

const FOLLOWED = { meeting: { status: "draft", cancelledAt: null } } as const satisfies Prisma.CalendarEventWhereInput;

/** The organisers with at least one followed meeting (one entry per organiser; the address of their newest event). */
export async function followedOrganisers(db: PrismaClient): Promise<OrganiserRow[]> {
  return db.calendarEvent.findMany({
    where: FOLLOWED,
    select: { organiserUserId: true, organiserEmail: true },
    distinct: ["organiserUserId"],
    orderBy: [{ organiserUserId: "asc" }, { createdAt: "desc" }],
  });
}

const hasFollowed = async (db: PrismaClient, organiserUserId: string): Promise<boolean> =>
  (await db.calendarEvent.count({ where: { organiserUserId, ...FOLLOWED } })) > 0;

// ─── Google, as the organiser ────────────────────────────────────────────────────────────────────────────────────────

/**
 * The first sync token of an organiser's calendar: walk `events.list` (no sync token, so token only: the adapter reads no event content)
 * to its last page. The walk is big pages (no content), and a calendar longer than the page cap is not walked: the caller fails and
 * retries. Shared with the sync's full resync, which mints its new token the same way.
 */
export async function firstSyncToken(session: CalendarSession): Promise<string> {
  let pageToken: string | undefined;
  for (let page = 0; page < SYNC_TOKEN_MAX_PAGES; page++) {
    const result = await session.listEvents({ maxResults: SYNC_TOKEN_PAGE_SIZE, ...(pageToken !== undefined ? { pageToken } : {}) });
    if (result.nextSyncToken !== undefined) return result.nextSyncToken;
    if (result.nextPageToken === undefined) throw new CalendarError("unavailable");
    pageToken = result.nextPageToken;
  }
  throw new CalendarError("unavailable");
}

/** Stops a channel at Google. `true`: it is gone (stopped, or Google no longer knew it, or the organiser can no longer be reached). */
async function stopAtGoogle(r: Resolved, channel: ChannelRow): Promise<boolean> {
  try {
    await r.access().forOrganiser(channel.organiserEmail).stopChannel({ id: channel.id, resourceId: channel.resourceId });
    return true;
  } catch (error) {
    if (error instanceof CalendarError && (error.code === "refused" || error.code === "not_available")) {
      // 404 (already expired or stopped) is the usual case; anything else Google refuses repeating will not fix, and a channel left
      // alone only runs out its ttl. Not retried forever.
      return true;
    }
    logFailure("stop", error);
    return false;
  }
}

/** Best effort: a channel opened at Google that we could not record. It would only push to an id the webhook ignores until it expires. */
async function discardOrphan(r: Resolved, organiser: OrganiserRow, id: string, resourceId: string): Promise<void> {
  try {
    await r.access().forOrganiser(organiser.organiserEmail).stopChannel({ id, resourceId });
  } catch {
    // It expires on its own within the ttl.
  }
}

// ─── Create and renew ────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Opens a channel for the organiser and records it. `replacing`: the organiser's current `active` channel, which is marked `stopping`
 * in the same transaction (the new one takes the active slot) and whose sync token is inherited. Returns the channel that is now
 * `active`, or `null` when another runner got there first (the unique index) and ours was stopped again.
 */
async function openChannel(r: Resolved, organiser: OrganiserRow, replacing: ChannelRow | null): Promise<ChannelRow | null> {
  if (r.webhookUrl === undefined || r.webhookUrl === "") throw new ConfigError();
  const syncToken = replacing?.syncToken ?? (await firstSyncToken(r.access().forOrganiser(organiser.organiserEmail)));

  const id = r.newChannelId();
  const token = r.newToken();
  const opened = await r.access().forOrganiser(organiser.organiserEmail).watchEvents({
    id,
    address: r.webhookUrl,
    token,
    ttlSeconds: CHANNEL_TTL_SECONDS,
  });

  try {
    return await r.db.$transaction(async (tx) => {
      if (replacing) {
        const moved = await tx.calendarChannel.updateMany({ where: { id: replacing.id, state: "active" }, data: { state: "stopping" } });
        // Someone else already stopped or replaced it: this one is not needed.
        if (moved.count === 0) throw new SupersededError();
      }
      return tx.calendarChannel.create({
        data: {
          id: opened.id,
          organiserUserId: organiser.organiserUserId,
          organiserEmail: organiser.organiserEmail,
          resourceId: opened.resourceId,
          tokenHash: hashChannelToken(token),
          expiresAt: new Date(opened.expiration),
          syncToken,
          state: "active",
        },
      });
    });
  } catch (error) {
    // Opened at Google but not recorded: close it again rather than leave it pushing at nothing.
    await discardOrphan(r, organiser, opened.id, opened.resourceId);
    if (error instanceof SupersededError || isUniqueViolation(error)) return null;
    throw error;
  }
}

class SupersededError extends Error {
  constructor() {
    super("channel superseded");
    this.name = "SupersededError";
  }
}

/** Stops the channels that are `stopping` for this organiser and deletes their rows once Google has let go of them. */
async function finishStopping(r: Resolved, channels: readonly ChannelRow[]): Promise<{ stopped: number; failed: number }> {
  let stopped = 0;
  let failed = 0;
  for (const channel of channels) {
    if (await stopAtGoogle(r, channel)) {
      await r.db.calendarChannel.deleteMany({ where: { id: channel.id, state: "stopping" } });
      stopped++;
    } else {
      failed++;
    }
  }
  return { stopped, failed };
}

/**
 * Makes sure `organiser` has an `active` channel with a sync token, creating it when there is none. Used by the maintenance pass
 * and by reconciliation (T27). Never throws for a Google failure: it reports it.
 */
export async function ensureChannel(organiser: OrganiserRow, deps?: ChannelDeps): Promise<"created" | "exists" | "failed"> {
  const r = resolve(deps);
  try {
    const active = await r.db.calendarChannel.findFirst({ where: { organiserUserId: organiser.organiserUserId, state: "active" } });
    if (active) return "exists";
    const opened = await openChannel(r, organiser, null);
    return opened ? "created" : "exists";
  } catch (error) {
    logFailure("create", error);
    return "failed";
  }
}

// ─── The pass ────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * One maintenance pass over every organiser: create what is missing, renew what is about to lapse, stop what is no longer wanted,
 * retry what failed before. One organiser's failure never stops the pass. Throws only when the database itself cannot be read.
 */
export async function maintainChannels(deps?: ChannelDeps): Promise<ChannelRunSummary> {
  const r = resolve(deps);
  const summary: ChannelRunSummary = { created: 0, renewed: 0, stopped: 0, failed: 0 };
  const at = r.now();

  const followed = await followedOrganisers(r.db);
  const followedIds = new Set(followed.map((o) => o.organiserUserId));
  const all = await r.db.calendarChannel.findMany({ orderBy: { createdAt: "asc" } });
  const byOrganiser = new Map<string, ChannelRow[]>();
  for (const channel of all) byOrganiser.set(channel.organiserUserId, [...(byOrganiser.get(channel.organiserUserId) ?? []), channel]);

  // Followed organisers: create, renew, complete a first token, finish stops left over from a renewal.
  for (const organiser of followed) {
    const rows = byOrganiser.get(organiser.organiserUserId) ?? [];
    try {
      const active = rows.find((c) => c.state === "active");
      if (!active) {
        const opened = await openChannel(r, organiser, null);
        if (opened) summary.created++;
      } else if (active.expiresAt.getTime() - at.getTime() < RENEW_WITHIN_MS) {
        const opened = await openChannel(r, organiser, active);
        if (opened) summary.renewed++;
      } else if (active.syncToken === null) {
        // Opened earlier but the first token could not be read: only the token is missing.
        const syncToken = await firstSyncToken(r.access().forOrganiser(organiser.organiserEmail));
        await r.db.calendarChannel.updateMany({ where: { id: active.id, syncToken: null }, data: { syncToken } });
      }
    } catch (error) {
      logFailure(rows.some((c) => c.state === "active") ? "renewal" : "creation", error);
      summary.failed++;
    }
    // After the renewal (or by itself): any channel of theirs that is `stopping`, including the one just replaced.
    const stopping = await r.db.calendarChannel.findMany({ where: { organiserUserId: organiser.organiserUserId, state: "stopping" } });
    const done = await finishStopping(r, stopping);
    summary.stopped += done.stopped;
    summary.failed += done.failed;
  }

  // Organisers with no followed meeting left: stop every channel they still have.
  for (const organiserUserId of byOrganiser.keys()) {
    if (followedIds.has(organiserUserId)) continue;
    try {
      // Re-read: a meeting scheduled since the list above keeps its channel (the next pass or wake-up creates it if it was lost).
      if (await hasFollowed(r.db, organiserUserId)) continue;
      await r.db.calendarChannel.updateMany({ where: { organiserUserId, state: "active" }, data: { state: "stopping" } });
      const stopping = await r.db.calendarChannel.findMany({ where: { organiserUserId, state: "stopping" } });
      const done = await finishStopping(r, stopping);
      summary.stopped += done.stopped;
      summary.failed += done.failed;
    } catch (error) {
      logFailure("stop", error);
      summary.failed++;
    }
  }

  console.log(
    `[calendar] channels: created=${summary.created} renewed=${summary.renewed} stopped=${summary.stopped} failed=${summary.failed}`,
  );
  return summary;
}
