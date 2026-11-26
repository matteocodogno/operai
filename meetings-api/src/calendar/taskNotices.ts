/**
 * The origin-task outbox (specs/20261126-meeting-scheduling plan.md § Tasks; AC-6.6, AC-6.7, AC-10.2, A1).
 *
 * A meeting planned from a task shows on that task as "Scheduled meeting: <date-time>". The line lives in activities-api (where tasks
 * are read and access is already decided) and is mirrored there by this outbox, the same shape as the host-notice outbox
 * (`hosts/notices.ts`) with these differences:
 *
 *   - the receiver is activities-api's `PUT /system/v1/task-meetings/{meetingId}` and `DELETE …?seq=<n>`, scope `task-meetings.write`
 *     (a service JWT, sub `system:meetings-api`), not a host's notice endpoint;
 *   - there is NO title anywhere: the body is `{ seq, taskId, plannedStart, cancelled }` and nothing else (A1: the title reaches
 *     only those who can open the meeting, through `POST /meetings/lookup`);
 *   - the policy is until-delivered for EVERY event (no creator is there to press "Try again": a deletion or a deactivation
 *     must still take the line down), so the row's retry job is queued in the SAME transaction as the change;
 *   - its own per-meeting counter `meeting.taskNoticeSeq`, independent of `hostNoticeSeq`.
 *
 * `recordTaskNotice(tx, meetingId, input)` is called inside the change's transaction by every flow that creates, moves, cancels or
 * deletes a scheduled meeting: it writes nothing for a meeting that has no origin task (and spends no seq). For `deleted`, call it
 * BEFORE the meeting row is deleted (the seq is taken from that row); the outbox row and its job carry no foreign key and outlive it.
 *
 * Delivery (`attemptTaskNoticeDelivery`, run by the `deliver_task_notice` job): `linked`/`changed` → `PUT {seq, taskId, plannedStart,
 * cancelled:false}`, `cancelled` → the same with `cancelled:true`, `deleted` → `DELETE ?seq=`. activities-api applies by seq (a lower
 * or equal one answers `{ applied: false }`, and a deleted line is tombstoned so a late `PUT` cannot bring it back), fixes the line's
 * task at the first `PUT`, and answers `{ applied: false }` for a task deleted meanwhile: every 200 is therefore final, and settles
 * the row (deleted). Anything else is retried without limit (5 m… 6 h), loudly, except a 422 (the body itself is refused: an
 * operator has to look; the row stays with its last error code).
 *
 * Logs name the event and a closed code; never an id, a date or a token (AC-4.10).
 */

import { db } from "../lib/db";
import { env } from "../lib/env";
import type { Prisma } from "../lib/generated/prisma/client";
import { enqueueJob } from "../jobs/runner";
import { serviceTokens, type ServiceTokenProvider } from "../lib/serviceToken";

/** "Until delivered": the runner's attempt cap must never be what stops it. */
export const TASK_NOTICE_MAX_ATTEMPTS = 1_000_000;
const REQUEST_TIMEOUT_MS = 5_000;
/** After claim n fails: 1 m, 5 m, 30 m, 2 h, then every 6 h. */
const RETRY_SCHEDULE_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000, 6 * 3_600_000] as const;

/** How long to wait after claim number `claim` (1-based) failed. */
export function taskNoticeRetryDelayMs(claim: number): number {
  return RETRY_SCHEDULE_MS[Math.min(Math.max(claim, 1) - 1, RETRY_SCHEDULE_MS.length - 1)]!;
}

// ─── Seams for tests ─────────────────────────────────────────────────────────

export interface TaskNoticeDeps {
  /** Default: `ACTIVITIES_API_URL`. */
  readonly baseUrl?: string;
  /** `null` = no credential configured (nothing can be sent). Default: the environment's. */
  readonly tokens?: ServiceTokenProvider | null;
  /** Default: the global `fetch`, looked up per call so a spied global is honoured. */
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}

let testDeps: TaskNoticeDeps = {};
/** Tests only. */
export function setTaskNoticeDepsForTests(deps: TaskNoticeDeps | null): void {
  testDeps = deps ?? {};
}

// ─── Recording ───────────────────────────────────────────────────────────────

/** `deleted` has no planned start (the table's CHECK): the line is gone, not moved. */
export type TaskNoticeInput =
  | { readonly event: "linked" | "changed" | "cancelled"; readonly plannedStart: Date }
  | { readonly event: "deleted" };

/**
 * Writes the outbox row and its delivery job inside `tx`; returns the row's id, or `null` for a meeting with no origin task (no row,
 * no job, no seq spent) or one that is not there. Taking the seq locks the meeting row for the rest of the transaction, so two
 * changes cannot share a number. The line's task is the meeting's `originTaskId`, which never changes: it is the same in every row.
 */
export async function recordTaskNotice(
  tx: Prisma.TransactionClient,
  meetingId: string,
  input: TaskNoticeInput,
  now: Date = new Date(),
): Promise<string | null> {
  const meeting = await tx.meeting.findUnique({ where: { id: meetingId }, select: { originTaskId: true } });
  if (!meeting?.originTaskId) return null;

  const { taskNoticeSeq } = await tx.meeting.update({
    where: { id: meetingId },
    data: { taskNoticeSeq: { increment: 1 } },
    select: { taskNoticeSeq: true },
  });

  const row = await tx.taskMeetingNotice.create({
    data: {
      meetingId,
      taskId: meeting.originTaskId,
      seq: taskNoticeSeq,
      event: input.event,
      plannedStart: input.event === "deleted" ? null : input.plannedStart,
      cancelled: input.event === "cancelled",
    },
    select: { id: true },
  });

  // The job names the notice, never the meeting: the meeting's row may be deleted in this very transaction and a foreign key would take the job with it.
  await enqueueJob(tx, {
    kind: "deliver_task_notice",
    noticeId: row.id,
    maxAttempts: TASK_NOTICE_MAX_ATTEMPTS,
    runAfter: now,
  });
  return row.id;
}

// ─── Delivering ──────────────────────────────────────────────────────────────

export type TaskNoticeFailureCode = "unavailable" | "timeout" | "unauthorized" | "rejected" | "malformed" | "no_credential" | "not_configured";

export type TaskNoticeResult =
  | { readonly state: "delivered"; readonly applied: boolean }
  | { readonly state: "failed"; readonly permanent: boolean; readonly code: TaskNoticeFailureCode };

export type TaskNoticeRow = Prisma.TaskMeetingNoticeGetPayload<object>;

const failed = (code: TaskNoticeFailureCode, permanent = false): TaskNoticeResult => ({ state: "failed", permanent, code });

/** The request for one row: exactly the contract's keys, no title. */
export function wireOf(row: TaskNoticeRow): { method: "PUT" | "DELETE"; path: string; body: string | null } {
  const path = `/system/v1/task-meetings/${encodeURIComponent(row.meetingId)}`;
  if (row.event === "deleted") return { method: "DELETE", path: `${path}?seq=${row.seq}`, body: null };
  return {
    method: "PUT",
    path,
    body: JSON.stringify({
      seq: row.seq,
      taskId: row.taskId,
      plannedStart: row.plannedStart ? row.plannedStart.toISOString() : null,
      cancelled: row.cancelled,
    }),
  };
}

/** One request, no bookkeeping. NEVER throws. */
export async function sendTaskNotice(row: TaskNoticeRow, deps: TaskNoticeDeps = testDeps): Promise<TaskNoticeResult> {
  const tokens = deps.tokens !== undefined ? deps.tokens : serviceTokens;
  if (!tokens) return failed("no_credential");
  const baseUrl = (deps.baseUrl ?? env.ACTIVITIES_API_URL)?.replace(/\/+$/, "");
  if (!baseUrl) return failed("not_configured");

  const wire = wireOf(row);
  const doFetch = deps.fetchImpl ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
  try {
    for (let attempt = 0; ; attempt++) {
      const token = await tokens.getToken();
      const res = await doFetch(`${baseUrl}${wire.path}`, {
        method: wire.method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          ...(wire.body !== null ? { "Content-Type": "application/json" } : {}),
        },
        ...(wire.body !== null ? { body: wire.body } : {}),
        signal: AbortSignal.timeout(deps.timeoutMs ?? REQUEST_TIMEOUT_MS),
        // The service token travels with this request: never let a redirect carry it elsewhere.
        redirect: "error",
      });

      if (res.status === 401) {
        await res.body?.cancel().catch(() => {});
        if (attempt === 0) {
          // The cached token may have been revoked or rotated: one fresh one, then give up for this attempt.
          tokens.invalidate(token);
          continue;
        }
        return failed("unauthorized");
      }

      if (res.ok) {
        const answer = (await res.json().catch(() => null)) as { applied?: unknown } | null;
        return typeof answer?.applied === "boolean" ? { state: "delivered", applied: answer.applied } : failed("malformed");
      }

      await res.body?.cancel().catch(() => {});
      // 422: the body itself is refused and will be again. 5xx is an outage; any other refusal (403 scope, 404 route not deployed
      // yet, 429) is one an operator can fix, so it stays retryable.
      if (res.status === 422) return failed("rejected", true);
      return failed(res.status >= 500 ? "unavailable" : "rejected");
    }
  } catch (error) {
    // Our own ServiceTokenError (status only) or the runtime's fetch error: neither holds a secret or a token.
    return failed(error instanceof Error && error.name === "TimeoutError" ? "timeout" : "unavailable");
  }
}

/**
 * One attempt at one row and the bookkeeping that follows: a 200 (applied or not) settles it, anything else records the attempt
 * and its closed code on the row. Throws only on a database fault.
 */
export async function attemptTaskNoticeDelivery(row: TaskNoticeRow, deps: TaskNoticeDeps = testDeps): Promise<TaskNoticeResult> {
  const result = await sendTaskNotice(row, deps);
  if (result.state === "delivered") {
    await db.taskMeetingNotice.deleteMany({ where: { id: row.id } });
    return result;
  }

  const attempts = row.attempts + 1;
  if (result.permanent) {
    console.error(`[tasks] notice REFUSED for good event=${row.event} code=${result.code} attempts=${attempts}`);
  } else {
    console.error(`[tasks] notice NOT delivered, will be retried event=${row.event} code=${result.code} attempts=${attempts}`);
  }
  await db.taskMeetingNotice.updateMany({ where: { id: row.id }, data: { attempts, lastErrorCode: result.code } });
  return result;
}
