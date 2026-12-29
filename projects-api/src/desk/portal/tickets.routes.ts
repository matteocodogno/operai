/**
 * A guest reads the tickets of a desk they are on (specs/20261221-service-desk-portal T11; AC-4.1..4.5, AC-5.9, AC-6.8;
 * plan § "portal API"). Every route takes `requireGuest` then `requireDesk`, which read the database on every request; the
 * project whose tickets are asked for is the desk's, never one the request names. A closed or cancelled project's desk is
 * read like any other. Mounted by `portal.routes.ts`.
 */

import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { commonErrors } from "../../lib/http";
import { validationHook } from "../../lib/problem";
import { deskTicketFileLink, listDeskTickets, readDeskTicket } from "../deskTickets";
import { requireDesk, requireGuest } from "./gate";
import { portalSummaries, portalTicket, PortalTicketSchema, PortalTicketSummarySchema, type Viewer } from "./tickets";

export const portalTicketsRouter = new OpenAPIHono({ defaultHook: validationHook });

const readResponses = {
  400: commonErrors[400],
  401: { description: "`sign_in_required`" },
  404: { description: "`desk_not_found`, `ticket_not_found` or `file_not_found`" },
  503: { description: "`tickets_unavailable`, `desk_unconfigured` or `storage_unavailable`: nothing is shown as absent" },
} as const;

const DeskParams = z.object({ deskId: z.string() });
const TicketParams = DeskParams.extend({ ticketId: z.string() });
const FileParams = TicketParams.extend({ fileId: z.string() });

/** The guest and the desk the gate has just read. */
const viewerOf = (guest: { id: string }, desk: { id: string; acceptsTickets: boolean }): Viewer => ({
  guestId: guest.id,
  deskId: desk.id,
  acceptsTickets: desk.acceptsTickets,
});

const listRoute = createRoute({
  method: "get",
  path: "/portal/v1/desks/{deskId}/tickets",
  tags: ["Portal"],
  summary: "A desk's tickets, newest first; `state=open` is every ticket not done",
  security: [],
  middleware: [requireGuest, requireDesk] as const,
  request: {
    params: DeskParams,
    query: z.object({
      state: z.enum(["open", "done"]).optional(),
      cursor: z.string().min(1).max(200).optional(),
      limit: z.coerce.number().int().min(1).max(50).default(50),
    }),
  },
  responses: {
    200: {
      description: "A page",
      content: {
        "application/json": { schema: z.object({ items: z.array(PortalTicketSummarySchema), nextCursor: z.string().nullable() }) },
      },
    },
    ...readResponses,
  },
});

portalTicketsRouter.openapi(listRoute, async (c) => {
  const page = await listDeskTickets(c.get("projectId"), c.req.valid("query"));
  const items = await portalSummaries(viewerOf(c.get("guest"), c.get("desk")), page.items);
  return c.json({ items, nextCursor: page.nextCursor }, 200);
});

const getRoute = createRoute({
  method: "get",
  path: "/portal/v1/desks/{deskId}/tickets/{ticketId}",
  tags: ["Portal"],
  summary: "One ticket of a desk, with its description and files",
  security: [],
  middleware: [requireGuest, requireDesk] as const,
  request: { params: TicketParams },
  responses: { 200: { description: "The ticket", content: { "application/json": { schema: PortalTicketSchema } } }, ...readResponses },
});

portalTicketsRouter.openapi(getRoute, async (c) => {
  const ticket = await readDeskTicket(c.get("projectId"), c.req.valid("param").ticketId);
  return c.json(await portalTicket(viewerOf(c.get("guest"), c.get("desk")), ticket), 200);
});

const fileUrlRoute = createRoute({
  method: "get",
  path: "/portal/v1/desks/{deskId}/tickets/{ticketId}/files/{fileId}/url",
  tags: ["Portal"],
  summary: "A short-lived link to show or download a file of a ticket",
  security: [],
  middleware: [requireGuest, requireDesk] as const,
  request: { params: FileParams },
  responses: {
    200: {
      description: "The link",
      content: { "application/json": { schema: z.object({ url: z.string(), expiresAt: z.string() }) } },
    },
    ...readResponses,
  },
});

portalTicketsRouter.openapi(fileUrlRoute, async (c) => {
  const { ticketId, fileId } = c.req.valid("param");
  return c.json(await deskTicketFileLink(c.get("projectId"), ticketId, fileId), 200);
});
