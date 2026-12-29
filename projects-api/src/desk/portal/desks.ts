/**
 * Who a guest is allowed to be, read from the database each time (specs/20261221-service-desk-portal T8; plan "Gate order"
 * steps 3 and 4): a current list entry on an ACTIVE desk, of a guest that is not erased.
 *
 * This is the one place that reads a desk for a guest, and so the one place a desk's own title reaches the portal (US-10,
 * AC-10.11): it is read with the current entries on active desks only.
 */

import { z } from "@hono/zod-openapi";
import { db } from "../../lib/db";
import { env } from "../../lib/env";
import { withoutGuestData } from "../../lib/withoutGuestData";

export const PortalDeskSchema = z
  // `name` is the project's; `title` what the portal calls itself on this desk: the desk's own, else the default.
  .object({ id: z.string(), name: z.string(), title: z.string(), acceptsTickets: z.boolean() })
  .openapi("PortalDesk");

export type PortalDesk = z.infer<typeof PortalDeskSchema>;

const CURRENT = { removedAt: null, desk: { active: true } } as const;

/** The guest of a normalised address, if that guest may sign in now. */
export async function eligibleGuest(email: string): Promise<{ id: string } | null> {
  const guest = await withoutGuestData(() =>
    db.deskGuest.findFirst({
      where: { email },
      select: { id: true, erasedAt: true, entries: { where: CURRENT, take: 1, select: { deskId: true } } },
    }),
  );
  return guest && guest.erasedAt === null && guest.entries.length > 0 ? { id: guest.id } : null;
}

export interface GuestDesk {
  /** What the portal is told of the desk. */
  readonly desk: PortalDesk;
  /** Never told to the portal: what its tickets are asked for by. */
  readonly projectId: string;
}

/** The guest's desks, by project name. A closed or cancelled project's desk is read but takes no new ticket (R-G2). */
export async function guestDeskRows(guestId: string): Promise<GuestDesk[]> {
  const entries = await withoutGuestData(() =>
    db.serviceDeskEntry.findMany({
      where: { guestId, ...CURRENT },
      select: {
        desk: { select: { id: true, active: true, title: true, projectId: true, project: { select: { name: true, state: true } } } },
      },
    }),
  );
  return entries
    .map(({ desk }) => ({
      projectId: desk.projectId,
      desk: {
        id: desk.id,
        name: desk.project.name,
        title: desk.title ?? env.DESK_DEFAULT_TITLE,
        acceptsTickets: desk.active && desk.project.state !== "closed" && desk.project.state !== "cancelled",
      },
    }))
    .sort((a, b) => a.desk.name.localeCompare(b.desk.name) || a.desk.id.localeCompare(b.desk.id));
}

export const guestDesks = async (guestId: string): Promise<PortalDesk[]> =>
  (await guestDeskRows(guestId)).map((row) => row.desk);
