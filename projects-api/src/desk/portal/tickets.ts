/**
 * What a guest is shown of a desk's tickets (specs/20261221-service-desk-portal T11; AC-4.1, AC-4.3, AC-4.4, R-A1, R-G3;
 * plan § "portal API"). Each answer is built member by member from what activities-api said, so that nothing it may add
 * reaches a guest. The owner's name and address are read from the list of THIS desk and from nowhere else.
 */

import { z } from "@hono/zod-openapi";
import { db } from "../../lib/db";
import { withoutGuestData } from "../../lib/withoutGuestData";
import type { SysFile, SysTicket, SysTicketSummary } from "../deskTickets";
import { portalOwner, type PortalOwner } from "../ownerLabel";

const OwnerSchema = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("guest"), name: z.string().nullable(), email: z.string() }),
    z.object({ kind: z.literal("former") }),
    z.object({ kind: z.literal("unknown") }),
  ])
  .openapi("PortalTicketOwner");

export const PortalTicketSummarySchema = z
  .object({
    id: z.string(),
    title: z.string(),
    state: z.enum(["open", "in_progress", "done"]),
    openedAt: z.string(),
    owner: OwnerSchema,
  })
  .openapi("PortalTicketSummary");

export const PortalFileSchema = z
  .object({
    id: z.string(),
    kind: z.enum(["image", "attachment"]),
    name: z.string(),
    type: z.string(),
    size: z.number(),
    uploadedAt: z.string(),
    removable: z.boolean(),
  })
  .openapi("PortalFile");

export const PortalTicketSchema = PortalTicketSummarySchema.extend({
  /** A TipTap document, as it was saved. */
  description: z.record(z.string(), z.unknown()).nullable(),
  files: z.array(PortalFileSchema),
  mine: z.boolean(),
  editable: z.boolean(),
}).openapi("PortalTicket");

export type PortalTicketSummary = z.infer<typeof PortalTicketSummarySchema>;
export type PortalTicket = z.infer<typeof PortalTicketSchema>;
export type PortalFile = z.infer<typeof PortalFileSchema>;

/** Who is looking: the guest, and the desk as the gate read it for this request. */
export interface Viewer {
  readonly guestId: string;
  readonly deskId: string;
  /** The desk is active and its project neither closed nor cancelled. */
  readonly acceptsTickets: boolean;
}

/** The owners of these tickets, by guest id, from the desk's own list, removed entries included. */
async function ownersOnDesk(deskId: string, guestIds: readonly string[]): Promise<(guestId: string) => PortalOwner> {
  const entries = guestIds.length
    ? await withoutGuestData(() =>
        db.serviceDeskEntry.findMany({
          where: { deskId, guestId: { in: [...new Set(guestIds)] } },
          select: { guestId: true, name: true, guest: { select: { email: true, erasedAt: true } } },
        }),
      )
    : [];
  const byGuest = new Map(entries.map((entry) => [entry.guestId, entry]));
  return (guestId) => portalOwner(byGuest.get(guestId));
}

const summaryOf = (ticket: SysTicketSummary, owner: PortalOwner): PortalTicketSummary => ({
  id: ticket.id,
  title: ticket.title,
  state: ticket.state,
  openedAt: ticket.createdAt,
  owner,
});

export async function portalSummaries(viewer: Viewer, tickets: readonly SysTicketSummary[]): Promise<PortalTicketSummary[]> {
  const ownerOf = await ownersOnDesk(
    viewer.deskId,
    tickets.map((ticket) => ticket.ownerGuestId),
  );
  return tickets.map((ticket) => summaryOf(ticket, ownerOf(ticket.ownerGuestId)));
}

/** A file is removable when a guest uploaded it and the ticket is editable (R-G3, R-N9). */
export const portalFile = (file: SysFile, editable: boolean): PortalFile => ({
  id: file.id,
  kind: file.kind,
  name: file.name,
  type: file.type,
  size: file.size,
  uploadedAt: file.uploadedAt,
  removable: editable && file.uploadedByGuest,
});

export async function portalTicket(viewer: Viewer, ticket: SysTicket): Promise<PortalTicket> {
  const ownerOf = await ownersOnDesk(viewer.deskId, [ticket.ownerGuestId]);
  const mine = ticket.ownerGuestId === viewer.guestId;
  const editable = mine && ticket.state === "open" && viewer.acceptsTickets;
  return {
    ...summaryOf(ticket, ownerOf(ticket.ownerGuestId)),
    description: ticket.description,
    files: ticket.files.map((file) => portalFile(file, editable)),
    mine,
    editable,
  };
}
