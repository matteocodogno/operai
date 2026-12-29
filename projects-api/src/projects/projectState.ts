/**
 * What a project's state allows (specs/20261103-projects AC-5.2 for terms; specs/20261221-service-desk R-D32, P10 for the desk).
 *
 * A `closed` or `cancelled` project takes no new terms and no desk write except a deactivation and the removal of a guest
 * (specs/20261221-service-desk-portal D39), until it is reopened.
 * One rule, one code, one `state` member: the terms routes and the desk routes answer the same 409 `project_not_open`.
 */

import type { Prisma } from "../lib/generated/prisma/client";
import { conflict, notFound } from "../lib/problem";

/** The project states in which a project takes no new terms and no desk write but a deactivation or a guest's removal (D39). */
export const CLOSED_STATES: readonly string[] = ["closed", "cancelled"];

/**
 * 409 `project_not_open` for a `closed` or `cancelled` project, which takes no new terms (or desk changes) until it is
 * reopened. The answer carries `state`. Checked once before the work and again on the row locked for the write (no TOCTOU).
 * `what` completes the `detail`, which is shown to the user.
 */
export function assertProjectOpen(state: string, what = "new terms"): void {
  if (CLOSED_STATES.includes(state)) {
    throw conflict("project_not_open", `A ${state} project takes no ${what}`, { state });
  }
}

/**
 * Inside a transaction: locks the project row (`FOR UPDATE`) and re-checks its state under the lock, so a close or cancel
 * that committed meanwhile refuses the write and one that comes later waits for it. Take it BEFORE the desk row is touched
 * (the lock order of plan P10, P12: project row first, then desk row).
 */
export async function lockProjectOpen(tx: Prisma.TransactionClient, projectId: string, what: string): Promise<void> {
  const [locked] = await tx.$queryRaw<{ state: string }[]>`
    SELECT "state"::text AS "state" FROM "project" WHERE "id" = ${projectId} FOR UPDATE`;
  if (!locked) throw notFound("Project not found");
  assertProjectOpen(locked.state, what);
}
