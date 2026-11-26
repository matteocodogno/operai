/**
 * The write lease on a `calendar_event` (specs/20261126-meeting-scheduling plan.md § Atomicity of create and change; T70 made this the one
 * definition). A change (`scheduleChange.ts`), a cancel (`cancel.ts`) and the deactivation pass (`deactivation.ts`) each hold the event
 * while they ask Google and write the meeting; the sync (`sync.ts`) skips a leased meeting instead of applying half of a change of ours.
 *
 *   claim     ONE statement (a compare-and-set): the meeting is still a `draft` at the version that was read, and nobody else holds the
 *             event (no lease, or an expired one). 0 rows: somebody changed, cancelled or is changing it since.
 *   check     inside the writer's transaction, under the meeting's lock: the event is still the one that was written to, the lease is
 *             still this writer's (not taken over after it ran out) and the version is the one that was read (`holdsWriteLease`).
 *   release   inside that transaction (`WRITE_LEASE_CLEARED`), or after a failure (`releaseWriteLease`: only this holder's own lease,
 *             never throws, it expires by itself anyway).
 *
 * This is the only module that spells the lease column out.
 */

import { db } from "../lib/db";
import { Prisma } from "../lib/generated/prisma/client";

/** How long a writer holds the event (plan step 2). Google calls are 8 s each. */
export const WRITE_LEASE_MS = 30_000;

/** The fields of a `calendar_event` the holder check reads (spread into a `select`). */
export const LEASE_HOLDER_SELECT = { googleEventId: true, writeLeaseUntil: true } as const;

/** The data that gives the event back, inside a transaction's `calendarEvent.update`. */
export const WRITE_LEASE_CLEARED = { writeLeaseUntil: null } as const;

/** The lease is not this writer's any more (it outlived it, or the meeting moved on): another writer has been at the event. Nothing was written. */
export class LeaseLost extends Error {
  constructor(message = "write lease lost") {
    super(message);
    this.name = "LeaseLost";
  }
}

/** A `timestamp(3)` (UTC) value from an instant, independent of the session's time zone. */
const ts = (d: Date) => Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

/**
 * Takes the lease at `at`: the instant it runs out, or `null` when it was not granted (the meeting is not a `draft` at `version` any
 * more, or another writer holds the event).
 */
export async function claimWriteLease(meetingId: string, version: number, at: Date): Promise<Date | null> {
  const lease = new Date(at.getTime() + WRITE_LEASE_MS);
  const rows = await db.$executeRaw`
    UPDATE "calendar_event" ce SET "writeLeaseUntil" = ${ts(lease)}
    FROM "meeting" m
    WHERE ce."meetingId" = ${meetingId} AND m."id" = ce."meetingId"
      AND m."scheduleVersion" = ${version} AND m."status" = 'draft'
      AND (ce."writeLeaseUntil" IS NULL OR ce."writeLeaseUntil" < ${ts(at)})`;
  return rows === 1 ? lease : null;
}

/** Gives the event back. Only this holder's own lease: one taken over meanwhile is left alone. Never throws (the lease expires by itself). */
export async function releaseWriteLease(meetingId: string, lease: Date): Promise<void> {
  try {
    await db.calendarEvent.updateMany({ where: { meetingId, writeLeaseUntil: lease }, data: WRITE_LEASE_CLEARED });
  } catch {
    console.warn("[calendar] could not release a write lease, it expires by itself");
  }
}

/** What a transaction reads of the meeting to know whether the lease is still its own. */
export interface LeaseHolderRow {
  readonly scheduleVersion: number;
  readonly calendarEvent: { readonly googleEventId: string; readonly writeLeaseUntil: Date | null } | null;
}

/** Under the meeting's lock: the event is the one written to, the lease is still `lease`, and the version is still the one that was read. */
export function holdsWriteLease(current: LeaseHolderRow, held: { readonly googleEventId: string; readonly lease: Date; readonly scheduleVersion: number }): boolean {
  const holder = current.calendarEvent;
  return (
    holder !== null &&
    holder.googleEventId === held.googleEventId &&
    holder.writeLeaseUntil?.getTime() === held.lease.getTime() &&
    current.scheduleVersion === held.scheduleVersion
  );
}

/** Does a writer hold the event at `at`? (The sync skips such a meeting.) */
export const isWriteLeased = (event: { readonly writeLeaseUntil: Date | null }, at: Date): boolean =>
  event.writeLeaseUntil !== null && event.writeLeaseUntil.getTime() > at.getTime();
