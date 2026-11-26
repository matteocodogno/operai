/**
 * POST /google/calendar/v1/notifications (T23) (specs/20261126-meeting-scheduling plan § Sync from Google, § Security 2; AC-5.1, AC-5.8).
 *
 * PUBLIC and unauthenticated by Operai: Google calls it, and every header is hostile until proven otherwise. The stack
 * (`calendarWebhook`: the switch, then a 1 KiB body limit) is T8's and stays; this file is the handler.
 *
 *   - the BODY is never read (not parsed, not logged, not stored);
 *   - rate limited in two steps (amendment 6 F1): the per-source window (120/minute) is consumed by EVERY request, first, before any
 *     database work, and above it the answer is 429 and nothing else happens; the global window (600/minute) is consumed only by a
 *     VERIFIED push, after verification, so unverified traffic from many addresses can never starve Google's real pushes;
 *   - verified only when ALL hold: `X-Goog-Channel-ID` is a lower-case UUID naming an `active` or `stopping` channel, the
 *     SHA-256 of `X-Goog-Channel-Token` equals the stored hash and `X-Goog-Resource-ID` equals the stored `resourceId`, both
 *     compared with `timingSafeEqual` (the token is stored only as a hash, the id is compared as digests so lengths leak nothing);
 *   - verified and `X-Goog-Resource-State` is `exists` or `not_exists` (not `sync`, Google's handshake) -> `lastNotifiedAt` and at
 *     most ONE queued `calendar_sync` for the channel, due in 3 s (`meeting_job_sync_queued_key` is the arbiter: a burst of ten
 *     pushes leaves one job, and a push while a sync is running queues the next one, so no change is missed);
 *   - 204 in EVERY other case, verified or not: no oracle tells a prober which check failed, and Google does not retry a 2xx
 *     (the reconcile job is the safety net for a push lost to an outage, AC-5.7);
 *   - an unverified or ignored push changes nothing and writes at most ONE log line per 10 s carrying a closed reason, never a header
 *     value (not the token, not the channel id, not the resource id, not the address of the caller).
 */

import { OpenAPIHono, createRoute } from "@hono/zod-openapi";
import { createHash, timingSafeEqual } from "node:crypto";
import type { Context } from "hono";
import { db } from "../../lib/db";
import { problem, validationHook } from "../../lib/problem";
import { hashChannelToken } from "../channels";
import { assertJobKindEnabled, calendarWebhook } from "../featureSwitch";
import { createRateWindow, WINDOW_MS, type RateWindow } from "../rateLimit";

// ─── Limits ──────────────────────────────────────────────────────────────────

export const WEBHOOK_PER_SOURCE_PER_MINUTE = 120;
export const WEBHOOK_GLOBAL_PER_MINUTE = 600;
/** A sync is due this long after the first push of a burst: the pushes that follow are coalesced into it. */
export const SYNC_DELAY_MS = 3_000;
const MAX_HEADER_CHARS = 256;
const SYNC_MAX_ATTEMPTS = 3;
/** One 429 log line per this long, so a flood cannot also flood the log. */
const RATE_LOG_EVERY_MS = 60_000;
/** One `ignored` line per this long, so a flood of unverified pushes cannot flood the log either. */
const IGNORED_LOG_EVERY_MS = 10_000;

let clock: () => number = Date.now;
let perSource: RateWindow = createRateWindow({ limit: WEBHOOK_PER_SOURCE_PER_MINUTE, windowMs: WINDOW_MS });
let overall: RateWindow = createRateWindow({ limit: WEBHOOK_GLOBAL_PER_MINUTE, windowMs: WINDOW_MS });
let lastRateLogAt = Number.NEGATIVE_INFINITY;
let lastIgnoredLogAt = Number.NEGATIVE_INFINITY;

/** Tests only: fresh windows (on `now`, default the real clock). */
export function resetWebhookLimitsForTests(now?: () => number): void {
  clock = now ?? Date.now;
  perSource = createRateWindow({ limit: WEBHOOK_PER_SOURCE_PER_MINUTE, windowMs: WINDOW_MS, now: clock });
  overall = createRateWindow({ limit: WEBHOOK_GLOBAL_PER_MINUTE, windowMs: WINDOW_MS, now: clock });
  lastRateLogAt = Number.NEGATIVE_INFINITY;
  lastIgnoredLogAt = Number.NEGATIVE_INFINITY;
}

// ─── The token's hash ────────────────────────────────────────────────────────

// Defined once, in `channels.ts` (the channel creator stores exactly this and the webhook compares to it); re-exported for the tests.
export { hashChannelToken };

const sha256 = (value: string): Buffer => createHash("sha256").update(value, "utf8").digest();

/** A hash that matches nothing a client can send: compared against when there is no channel, so every path does the same work. */
const NO_HASH = Buffer.alloc(32);

// ─── Reading the request ─────────────────────────────────────────────────────

/** The closed vocabulary of the one log line. Nothing a client sent is ever interpolated. */
type Reason = "headers_missing" | "channel_id_malformed" | "channel_unknown" | "token_mismatch" | "resource_mismatch" | "state_not_actionable" | "rate_limited" | "internal";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEX_SHA256 = /^[0-9a-f]{64}$/;
const IP_SHAPE = /^[0-9a-fA-F:.]{2,45}$/;

const logIgnored = (reason: Reason): void => console.warn(`[calendar] webhook ignored reason=${reason}`);

/** The `ignored` line, at most one per 10 s (on the webhook's clock). The 429 line has its own throttle. */
function ignored(reason: Reason): void {
  const now = clock();
  if (now - lastIgnoredLogAt < IGNORED_LOG_EVERY_MS) return;
  lastIgnoredLogAt = now;
  logIgnored(reason);
}

/** A header value, or null when absent, empty or longer than a legitimate one. Never logged. */
function header(c: Context, name: string): string | null {
  const value = c.req.header(name);
  if (value === undefined || value.length === 0 || value.length > MAX_HEADER_CHARS) return null;
  return value;
}

/**
 * The key of the per-source window. Behind Railway's proxy the TRUSTED address is the LAST `X-Forwarded-For` entry (the one the
 * proxy appended; everything to its left is whatever the client chose to send, so a prober cannot pick its own bucket by
 * stuffing the header). Without the header, the socket's peer. Only the shape of an address is accepted, so a hostile header
 * cannot grow the key space with text. A key is used in memory only, never logged.
 */
function sourceKey(c: Context): string {
  const forwarded = c.req.header("x-forwarded-for");
  if (forwarded !== undefined) {
    const last = forwarded.split(",").at(-1)?.trim() ?? "";
    if (IP_SHAPE.test(last)) return last;
  }
  const server = (c.env as { requestIP?: (request: Request) => { address?: string } | null } | undefined) ?? undefined;
  try {
    const address = server?.requestIP?.(c.req.raw)?.address;
    if (typeof address === "string" && IP_SHAPE.test(address)) return address;
  } catch {
    // No peer address (a test, a closed socket): the shared bucket.
  }
  return "unknown";
}

// ─── Verification and enqueue ────────────────────────────────────────────────

type Verdict = { readonly ok: true; readonly channelId: string; readonly state: string | null } | { readonly ok: false; readonly reason: Reason };

async function verify(c: Context): Promise<Verdict> {
  const channelId = header(c, "x-goog-channel-id");
  const token = header(c, "x-goog-channel-token");
  const resourceId = header(c, "x-goog-resource-id");
  if (channelId === null || token === null || resourceId === null) return { ok: false, reason: "headers_missing" };
  if (!UUID.test(channelId)) return { ok: false, reason: "channel_id_malformed" };

  const channel = await db.calendarChannel.findFirst({
    where: { id: channelId, state: { in: ["active", "stopping"] } },
    select: { tokenHash: true, resourceId: true },
  });
  if (channel === null) {
    // Do the same work as a known channel, so the answer's timing says nothing about which ids exist.
    timingSafeEqual(sha256(token), NO_HASH);
    timingSafeEqual(sha256(resourceId), NO_HASH);
    return { ok: false, reason: "channel_unknown" };
  }

  const storedHash = HEX_SHA256.test(channel.tokenHash) ? Buffer.from(channel.tokenHash, "hex") : NO_HASH;
  const tokenOk = timingSafeEqual(sha256(token), storedHash) && storedHash !== NO_HASH;
  const resourceOk = timingSafeEqual(sha256(resourceId), sha256(channel.resourceId));
  // Both are always evaluated: which one failed is not a timing signal either.
  if (!tokenOk) return { ok: false, reason: "token_mismatch" };
  if (!resourceOk) return { ok: false, reason: "resource_mismatch" };
  return { ok: true, channelId, state: c.req.header("x-goog-resource-state") ?? null };
}

/** Records the push and queues at most one sync for the channel. The unique index, not a read-then-write, decides "at most one". */
async function recordPush(channelId: string): Promise<void> {
  assertJobKindEnabled("calendar_sync");
  const at = new Date(clock());
  await db.$transaction(async (tx) => {
    await tx.calendarChannel.updateMany({ where: { id: channelId, state: { in: ["active", "stopping"] } }, data: { lastNotifiedAt: at } });
    // ON CONFLICT DO NOTHING: a sync already queued for this channel absorbs this push.
    await tx.meetingJob.createMany({
      data: [{ kind: "calendar_sync", channelId, maxAttempts: SYNC_MAX_ATTEMPTS, runAfter: new Date(at.getTime() + SYNC_DELAY_MS) }],
      skipDuplicates: true,
    });
  });
}

// ─── The route ───────────────────────────────────────────────────────────────

const notifications = createRoute({
  method: "post",
  path: "/google/calendar/v1/notifications",
  tags: ["Calendar"],
  summary: "Google Calendar push notification (no Operai authentication; the channel token is verified)",
  middleware: calendarWebhook,
  responses: {
    204: { description: "Always, verified or not: nothing tells a caller which check failed" },
    404: { description: "Calendar switched off" },
    413: { description: "Body above 1 KiB" },
    429: { description: "Above 120 requests a minute from one source or 600 overall" },
  },
});

export const webhookRouter = new OpenAPIHono({ defaultHook: validationHook });

webhookRouter.openapi(notifications, (async (c: Context) => {
  const noContent = c.body(null, 204);

  const tooMany = (retryAfter: number): Response => {
    if (clock() - lastRateLogAt >= RATE_LOG_EVERY_MS) {
      lastRateLogAt = clock();
      logIgnored("rate_limited");
    }
    const res = problem({ status: 429, detail: "Too many requests", code: "rate_limited" }, c.req.path);
    res.headers.set("Retry-After", String(retryAfter));
    return res;
  };

  // (1) The source window first, by every request: above it, 429 and nothing else (no database read).
  const source = perSource.consume(sourceKey(c));
  if (!source.allowed) return tooMany(source.retryAfter);

  try {
    const verdict = await verify(c);
    if (!verdict.ok) {
      ignored(verdict.reason);
      return noContent;
    }
    // (4) Only a verified push spends the global window; the 20-minute reconcile covers a push refused here (Google redelivers).
    const total = overall.consume("all");
    if (!total.allowed) return tooMany(total.retryAfter);
    // `sync` is Google's handshake right after `watch`: it says nothing changed, and it is not a reason to queue work.
    if (verdict.state !== "exists" && verdict.state !== "not_exists") {
      if (verdict.state !== "sync") ignored("state_not_actionable");
      return noContent;
    }
    await recordPush(verdict.channelId);
  } catch {
    // Whatever went wrong (the database, the switch flipped under us), the answer is the same; reconciliation covers a lost push (AC-5.7).
    ignored("internal");
  }
  return noContent;
}) as never);
