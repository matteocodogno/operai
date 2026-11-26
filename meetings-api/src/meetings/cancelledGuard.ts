/**
 * The write refusal of a `cancelled` meeting (specs/20261126-meeting-scheduling plan.md § Existing routes, changed rules;
 * AC-4.7): a cancelled meeting can be read, and deleted by its creator, and NOTHING else. Every capture, upload, text,
 * agenda, attachment, transcript, summary, conversation, notes, title, participants and consent write answers
 * 409 `meeting_cancelled` before it changes a row.
 *
 * Where a route sits it matters: the guard runs AFTER visibility and the creator / editor gate, so a stranger still gets the
 * identical 404 (AC-5.3) and a non-creator still gets the 403 that names why, and BEFORE anything that reads the request's
 * own state (an `If-Match`, a body's referents, a source or a status), so the answer for a cancelled meeting is the same
 * whatever else is wrong with the request.
 *
 * `cancelled` is terminal (nothing un-cancels, AC-10.3), so a read that says "not cancelled" can only go stale by the
 * cancellation landing in between. Routes that already hold the meeting row lock (`lockMeeting`) call the guard again once
 * they hold it, which closes that window exactly provided every cancel transition (T20, sync, deactivation) takes the same lock; the others are
 * compare-and-set on a status that excludes `cancelled`, or have a single-row write whose worst case is a row on a
 * cancelled meeting that only its deletion ever removes.
 */

import type { Prisma } from "../lib/generated/prisma/client";
import { conflict, type ProblemError } from "../lib/problem";
import { meetingNotFound } from "./visibility";

export const meetingCancelled = (): ProblemError => conflict("meeting_cancelled", "This meeting was cancelled: it can no longer be changed");

/**
 * Throws 409 `meeting_cancelled` when meeting `id` is cancelled, the identical 404 when it is gone. `client` is `db`, or the
 * transaction the caller already holds the meeting lock in.
 */
export async function assertNotCancelled(client: Pick<Prisma.TransactionClient, "meeting">, id: string): Promise<void> {
  const row = await client.meeting.findUnique({ where: { id }, select: { status: true } });
  if (!row) throw meetingNotFound();
  if (row.status === "cancelled") throw meetingCancelled();
}
