/**
 * The `schedule_request` claim: the idempotency of a create and the anchor of its compensation (specs/20261126-meeting-scheduling
 * plan.md § Atomicity of create and change, step 2; AC-1.5, AC-1.6; ADR candidate C7).
 *
 * One row per `(creatorUserId, Idempotency-Key)`. It is written BEFORE Google is asked, with the two ids that make the create repeatable:
 *
 *   meetingId      for a create, chosen here (a cuid-shaped text), so the event description (`.../my-meetings/m/<meetingId>`) can name a
 *                  meeting that does not exist yet; for Add to calendar, the REAL id of the draft (the caller passes it). Nothing decides
 *                  ownership or commit from it (plan amendment 5): see `operaiRequestId` below
 *   googleEventId  "op" + base32hex(sha256(creatorUserId ":" key))[0..40]: a pure function of the caller and the key, in Google's
 *                  alphabet (a-v, 0-9), so a repeat inserts the SAME id and Google answers 409 instead of making a second event
 *
 * What names the event as this request's, and the request as committed (plan § Amendments during implementation, 5; no column of its own):
 *
 *   OURS       the event's `extendedProperties.private.operaiRequestId` equals this row's `id` (both paths write it on insert). The id is
 *              unique per claim and stable across resumes of the same key, so it names exactly the insert this request made
 *   COMMITTED  a `calendar_event` row with `googleEventId` = this row's `googleEventId` exists (both paths write it in the commit transaction)
 *
 * Lifecycle: `pending` (leased while a request works on it) -> `done` (the meeting exists; the payload is nulled; the row stays 24 h to
 * answer a repeat with the same meeting). A `pending` row whose lease has expired is up for grabs: a repeat resumes it, or the
 * `schedule_recovery` job (T17) removes the event it may have left. Every state change after the claim is a COMPARE-AND-SET on the lease
 * value this request wrote, so a request whose lease was taken over can neither finish, release nor delete the new owner's work.
 *
 * Nothing here talks to Google. Nothing here is logged: ids, keys and addresses never reach a log line.
 */

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { enqueueJob } from "../jobs/runner";
import { db } from "../lib/db";
import { Prisma, type ScheduleRequest } from "../lib/generated/prisma/client";

/** How long a request works on its claim before another request (or the recovery job) may take it over. Google calls are 8 s each. */
export const SCHEDULE_LEASE_MS = 60_000;
/** The recovery job is due this long after a claim (plan step 2). */
export const RECOVERY_DELAY_MS = 3 * 60_000;
/** "3 attempts then `[calendar] orphan event NOT removed`" (T17). */
export const RECOVERY_MAX_ATTEMPTS = 3;
/**
 * `done` rows older than this are deleted on insert (the `AiRequest` pruning pattern). `pending` rows are kept for the recovery / the
 * operator, but lose their `payload` (title, invitee names and addresses) past it (OWASP F2 follow-up; the recovery never reads it).
 */
export const REQUEST_TTL_MS = 24 * 3_600_000;
/** `Retry-After` of a 409 `schedule_in_progress`. */
export const IN_PROGRESS_RETRY_AFTER_SECONDS = 2;

export type ScheduleRequestRow = ScheduleRequest;

// ─── Ids ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

const BASE32HEX = "0123456789abcdefghijklmnopqrstuv";

/** RFC 4648 base32hex, lower case, no padding: exactly Google's event id alphabet (a-v, 0-9). */
export function base32hex(bytes: Uint8Array): string {
  let out = "";
  let bits = 0;
  let acc = 0;
  for (const byte of bytes) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32HEX[(acc >>> (bits - 5)) & 31];
      bits -= 5;
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out += BASE32HEX[(acc << (5 - bits)) & 31];
  return out;
}

/** A meeting id: "c" and 24 characters of [a-v0-9], the shape of a cuid (the column is plain text, at most 64). */
export const newMeetingId = (): string => `c${base32hex(randomBytes(15))}`;

/** The Google event id of a create: `"op" + base32hex(sha256(creatorUserId + ":" + key))[0..40]`, 42 characters of [a-v0-9]. */
export function googleEventIdFor(creatorUserId: string, idempotencyKey: string): string {
  const digest = createHash("sha256").update(`${creatorUserId}:${idempotencyKey}`).digest();
  return `op${base32hex(digest).slice(0, 40)}`;
}

/** sha256 (hex) of a canonical string: the `requestHash` of a validated body. */
export const sha256Hex = (canonical: string): string => createHash("sha256").update(canonical).digest("hex");

// ─── The claim ───────────────────────────────────────────────────────────────────────────────────────────────────────

export type ClaimOutcome =
  /** This request owns the row until `lease`; it must work on `request` and finish, release or delete it with that lease. */
  | { readonly kind: "claimed"; readonly request: ScheduleRequestRow; readonly lease: Date }
  /** The create already finished: the answer is the meeting it made (200). */
  | { readonly kind: "done"; readonly meetingId: string }
  /** Another request holds the lease: 409 `schedule_in_progress`. */
  | { readonly kind: "in_progress" }
  /** The key was used with a different body: 422 `idempotency_key_reused`. */
  | { readonly kind: "reused" };

export type PeekOutcome = Exclude<ClaimOutcome, { readonly kind: "claimed" }>;

const byKey = (creatorUserId: string, idempotencyKey: string) => ({ creatorUserId_idempotencyKey: { creatorUserId, idempotencyKey } });

/** What an existing row says to a request with `hash` at `at`; `null` when the row is pending and free to take. */
function judge(row: ScheduleRequestRow, hash: string, at: number): PeekOutcome | null {
  if (row.requestHash !== hash) return { kind: "reused" };
  if (row.state === "done") return { kind: "done", meetingId: row.meetingId };
  if (row.leaseUntil !== null && row.leaseUntil.getTime() > at) return { kind: "in_progress" };
  return null;
}

/**
 * A look at the row, before any network call is made on the request's behalf: a repeat of a finished create (or one in progress, or a
 * reused key) is answered at once, whatever state the host, the directory and the task service are in. `null` means "go on and claim".
 */
export async function peekRequest(creatorUserId: string, idempotencyKey: string, hash: string, now: Date): Promise<PeekOutcome | null> {
  const row = await db.scheduleRequest.findUnique({ where: byKey(creatorUserId, idempotencyKey) });
  return row ? judge(row, hash, now.getTime()) : null;
}

/** Drops the recovery job(s) of a request that are still waiting (a running one is the handler's own claim). */
export const dropRecoveryJob = (tx: Prisma.TransactionClient, requestId: string) =>
  tx.meetingJob.deleteMany({ where: { kind: "schedule_recovery", attemptId: requestId, state: "queued" } });

/**
 * One recovery job per live claim, due `RECOVERY_DELAY_MS` after it. A resumed claim replaces the waiting job, so the compensation of
 * what THIS attempt may leave behind is never earlier than the attempt's own lease. The job names its request by `attemptId` (the
 * meeting does not exist yet, so there is nothing to put in `meetingId`).
 */
async function armRecovery(tx: Prisma.TransactionClient, requestId: string, now: Date): Promise<void> {
  await dropRecoveryJob(tx, requestId);
  await enqueueJob(tx, {
    kind: "schedule_recovery",
    attemptId: requestId,
    maxAttempts: RECOVERY_MAX_ATTEMPTS,
    runAfter: new Date(now.getTime() + RECOVERY_DELAY_MS),
  });
}

export interface ClaimInput {
  readonly creatorUserId: string;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  /** The lower-cased JWT email: the only subject the recovery job may act as for this request. */
  readonly organiserEmail: string;
  /**
   * The meeting the event is for, when it already exists (Add to calendar: its real id is stored in the request). Omitted by a create,
   * which chooses a fresh id. Only used when the row is inserted: a resumed row keeps the id it was made with.
   */
  readonly meetingId?: string;
  /** The validated body and the resolved addresses (nulled when the request is done). */
  readonly payload: Prisma.InputJsonValue;
  readonly now: Date;
}

/**
 * Claims the request of `(creator, key)`: inserts it (choosing the two ids and arming the recovery job in the same transaction), or
 * resumes a pending one whose lease ran out, or reports why it cannot (done, in progress, key reused). Two requests racing for a new
 * key meet at the unique index: the loser re-reads and finds the winner's leased row.
 */
export async function claimRequest(input: ClaimInput): Promise<ClaimOutcome> {
  const at = input.now.getTime();
  for (let attempt = 0; attempt < 3; attempt++) {
    const lease = new Date(at + SCHEDULE_LEASE_MS);
    const existing = await db.scheduleRequest.findUnique({ where: byKey(input.creatorUserId, input.idempotencyKey) });

    if (existing) {
      const verdict = judge(existing, input.requestHash, at);
      if (verdict) return verdict;
      // Pending and free (never leased, released, or expired): take it over, or lose to whoever got there first.
      const won = await db.$transaction(async (tx) => {
        const taken = await tx.scheduleRequest.updateMany({
          where: { id: existing.id, state: "pending", OR: [{ leaseUntil: null }, { leaseUntil: { lte: input.now } }] },
          data: { leaseUntil: lease, payload: input.payload, organiserEmail: input.organiserEmail },
        });
        if (taken.count !== 1) return false;
        await armRecovery(tx, existing.id, input.now);
        return true;
      });
      if (won) return { kind: "claimed", request: { ...existing, leaseUntil: lease, organiserEmail: input.organiserEmail }, lease };
      continue;
    }

    // `skipDuplicates` is `INSERT ... ON CONFLICT DO NOTHING`: losing the race for a new key is a count of 0, not an error that aborts the
    // transaction (and is logged by the database client).
    const created = await db.$transaction(async (tx) => {
      const stale = { lt: new Date(at - REQUEST_TTL_MS) };
      await tx.scheduleRequest.deleteMany({ where: { state: "done", createdAt: stale } });
      await tx.scheduleRequest.updateMany({ where: { state: "pending", createdAt: stale, payload: { not: Prisma.DbNull } }, data: { payload: Prisma.DbNull } });
      const id = randomUUID();
      const made = await tx.scheduleRequest.createMany({
        data: [
          {
            id,
            creatorUserId: input.creatorUserId,
            idempotencyKey: input.idempotencyKey,
            requestHash: input.requestHash,
            meetingId: input.meetingId ?? newMeetingId(),
            googleEventId: googleEventIdFor(input.creatorUserId, input.idempotencyKey),
            organiserEmail: input.organiserEmail,
            state: "pending",
            leaseUntil: lease,
            payload: input.payload,
          },
        ],
        skipDuplicates: true,
      });
      if (made.count !== 1) return null;
      await armRecovery(tx, id, input.now);
      return tx.scheduleRequest.findUniqueOrThrow({ where: { id } });
    });
    // Lost the race for a new key: the winner's row is there now, read it again.
    if (created) return { kind: "claimed", request: created, lease };
  }
  // Three races lost in a row: somebody else is plainly on it.
  return { kind: "in_progress" };
}

// ─── What the owner of a claim may do with it ────────────────────────────────────────────────────────────────────────

const mine = (requestId: string, lease: Date) => ({ id: requestId, state: "pending" as const, leaseUntil: lease });

/**
 * Inside the creating transaction: marks the request done (payload nulled) and drops the waiting recovery job, but ONLY if the lease is
 * still this request's. `false` = the claim was taken over (or the row is gone): the caller must roll back and touch nothing in Google.
 */
export async function finishRequest(tx: Prisma.TransactionClient, requestId: string, lease: Date): Promise<boolean> {
  const done = await tx.scheduleRequest.updateMany({
    where: mine(requestId, lease),
    data: { state: "done", leaseUntil: null, payload: Prisma.DbNull },
  });
  if (done.count !== 1) return false;
  await dropRecoveryJob(tx, requestId);
  return true;
}

/**
 * Extends the lease by a fresh `SCHEDULE_LEASE_MS` and returns the new value, or `null` when the claim is no longer this request's.
 * The one thing to do before a write that must not race a takeover (taking the event back).
 */
export async function renewRequest(requestId: string, lease: Date, now: Date): Promise<Date | null> {
  const next = new Date(now.getTime() + SCHEDULE_LEASE_MS);
  const renewed = await db.scheduleRequest.updateMany({ where: mine(requestId, lease), data: { leaseUntil: next } });
  return renewed.count === 1 ? next : null;
}

/** Gives the lease back (the request is still pending, so a repeat may resume it at once). A taken-over claim is left alone. */
export async function releaseRequest(requestId: string, lease: Date): Promise<void> {
  await db.scheduleRequest.updateMany({ where: mine(requestId, lease), data: { leaseUntil: null } });
}

/** Nothing exists in Google for this request: its row and its waiting recovery job go. A taken-over claim is left alone. */
export async function deleteRequest(requestId: string, lease: Date): Promise<void> {
  await db.$transaction(async (tx) => {
    const gone = await tx.scheduleRequest.deleteMany({ where: mine(requestId, lease) });
    if (gone.count === 1) await dropRecoveryJob(tx, requestId);
  });
}

/** The row as it is now, for the request that lost its claim to find out what happened. */
export const reloadRequest = (requestId: string) => db.scheduleRequest.findUnique({ where: { id: requestId } });
