/**
 * A guest writes (specs/20261221-service-desk-portal T12; AC-5.1..5.8, AC-5.10, R-B4, R-B6, R-G4; plan § "portal API"): open a
 * ticket, edit one's own open ticket, and its files. Every route takes `guestWriteGate` (the gate of the reads, the project
 * still takes changes, one of the guest's 3 places for a write) and then, in order: the body, the ids, the guest's hourly
 * write limits. Who owns a ticket and whether it is open is checked by
 * activities-api in the write's own transaction, for the guest the SESSION names: no member of a request says who acts, on
 * which project or for whom. Mounted by `portal.routes.ts`.
 */

import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { db } from "../../lib/db";
import { commonErrors } from "../../lib/http";
import { problem, ProblemError } from "../../lib/problem";
import { admitGuestWrite, type GuestWrite } from "../../lib/rateLimiter";
import { withoutGuestData } from "../../lib/withoutGuestData";
import {
  addDeskTicketFile,
  assertDeskTicketsConfigured,
  assertRecordIds,
  confirmDeskTicketFile,
  deleteDeskTicketFile,
  editDeskTicket,
  openDeskTicket,
  readDeskTicket,
  renewDeskTicketUpload,
  type TicketActor,
} from "../deskTickets";
import { guestWriteGate } from "./gate";
import { portalFile, portalTicket, PortalFileSchema, PortalTicketSchema } from "./tickets";

/** Far past what activities-api takes (40): only so that a body cannot be nested deeper than it can be sent on. */
const MAX_NESTING = 100;

function nestedWithinBounds(document: unknown): boolean {
  const open: [unknown, number][] = [[document, 0]];
  while (open.length > 0) {
    const [value, depth] = open.pop()!;
    if (typeof value !== "object" || value === null) continue;
    if (depth >= MAX_NESTING) return false;
    for (const child of Object.values(value)) open.push([child, depth + 1]);
  }
  return true;
}

const titleField = z
  .string()
  .trim()
  .min(1)
  .max(200)
  // Neither can be stored as text.
  .refine((title) => title.isWellFormed() && !title.includes("\u0000"));

/** A TipTap document, sent on as it is: activities-api holds the closed list of what it may contain. */
const descriptionField = z.looseObject({ type: z.literal("doc") }).refine(nestedWithinBounds);

const FileDeclSchema = z
  .strictObject({
    fileId: z.uuid({ version: "v4" }),
    kind: z.enum(["image", "attachment"]),
    name: z.string().min(1).max(255),
    type: z.string().min(1).max(200),
    size: z.number().int().min(1),
  })
  .openapi("PortalFileDecl");

const NewTicketSchema = z
  .strictObject({
    ticketId: z.uuid({ version: "v4" }),
    title: titleField,
    description: descriptionField.optional(),
    files: z
      .array(FileDeclSchema)
      .max(10)
      .refine((files) => new Set(files.map((file) => file.fileId)).size === files.length)
      .optional(),
  })
  .openapi("PortalNewTicket");

const EditSchema = z
  .strictObject({ title: titleField.optional(), description: descriptionField.optional() })
  .openapi("PortalTicketEdit");

const UploadSchema = z
  .object({ fileId: z.string(), url: z.string(), fields: z.record(z.string(), z.string()), expiresAt: z.string() })
  .openapi("PortalUpload");

const CreatedSchema = z.object({ ticket: PortalTicketSchema, uploads: z.array(UploadSchema) }).openapi("PortalCreatedTicket");

/**
 * A refused body names the first offending member of the body and nothing else: one line whatever was sent, so a guest's own
 * words are never sent back and a small request cannot ask for a large answer.
 */
const refuseBody = (
  result: { success: boolean; error?: { issues: readonly { path: readonly PropertyKey[] }[] } },
  c: Context,
): Response | undefined => {
  if (result.success) return undefined;
  const field = String(result.error?.issues[0]?.path[0] ?? "");
  const detail = `${field || "body"}: not accepted`;
  return problem({ status: 400, code: "validation_failed", detail, extras: { field } }, c.req.path);
};

export const portalWritesRouter = new OpenAPIHono();

const DeskParams = z.object({ deskId: z.string() });
const TicketParams = DeskParams.extend({ ticketId: z.string() });
const FileParams = TicketParams.extend({ fileId: z.string() });

const writeResponses = {
  400: commonErrors[400],
  401: { description: "`sign_in_required`" },
  403: { description: "`owner_only` or `not_uploader`" },
  404: { description: "`desk_not_found`, `ticket_not_found` or `file_not_found`" },
  409: {
    description:
      "`project_not_open`, `ticket_not_open`, `id_taken`, `too_many_files`, `image_in_use`, `upload_missing`, `upload_expired` or `already_stored`",
  },
  413: { description: "The body is too large" },
  415: { description: "Not `application/json`" },
  422: { description: "`file_type_not_allowed`, `file_too_large` or `image_not_found`" },
  429: { description: "`too_many_requests`, with `Retry-After` in seconds" },
  503: { description: "`desk_unconfigured`: nothing written. `tickets_unavailable`: it may have been. `storage_unavailable`" },
} as const;

const json = <T extends z.ZodType>(schema: T) => ({ content: { "application/json": { schema } }, required: true as const });
const answers = <T extends z.ZodType>(description: string, schema: T) => ({
  description,
  content: { "application/json": { schema } },
});

/** Spends the write from the guest's two windows, or answers the 429 that says how long to wait. */
function refusedByLimit(c: Context, guestId: string, write: GuestWrite): Response | null {
  const admission = admitGuestWrite(guestId, write);
  if (admission.admitted) return null;
  console.warn(`desk.write_limited scope=${admission.scope}`);
  const res = problem({ status: 429, code: "too_many_requests", detail: "Too many changes; wait and try again" }, c.req.path);
  res.headers.set("Retry-After", String(admission.retryAfterSeconds));
  return res;
}

const createTicketRoute = createRoute({
  method: "post",
  path: "/portal/v1/desks/{deskId}/tickets",
  tags: ["Portal"],
  summary: "Open a ticket; the same `ticketId` with the same content again answers 200",
  security: [],
  middleware: guestWriteGate,
  request: { params: DeskParams, body: json(NewTicketSchema) },
  responses: {
    201: answers("Opened", CreatedSchema),
    200: answers("It was already open: new links for the files still pending", CreatedSchema),
    ...writeResponses,
  },
});

portalWritesRouter.openapi(
  createTicketRoute,
  async (c) => {
    const { ticketId, title, description, files } = c.req.valid("json");
    const guest = c.get("guest");
    const desk = c.get("desk");
    const projectId = c.get("projectId");
    assertDeskTicketsConfigured();
    const row = await withoutGuestData(() =>
      db.serviceDesk.findUnique({ where: { id: desk.id }, select: { defaultAssigneeId: true } }),
    );
    // The gate has just read this desk, and a desk is never deleted.
    if (!row) throw new ProblemError({ status: 404, code: "desk_not_found", detail: "Desk not found" });

    const limited = refusedByLimit(c, guest.id, { creations: 1, files: files?.length ?? 0 });
    if (limited) return limited as never;

    const opened = await openDeskTicket(
      { projectId, defaultAssigneeId: row.defaultAssigneeId },
      {
        ticketId,
        ownerGuestId: guest.id,
        title,
        ...(description === undefined ? {} : { description }),
        ...(files === undefined ? {} : { files }),
      },
    );
    const viewer = { guestId: guest.id, deskId: desk.id, acceptsTickets: desk.acceptsTickets };
    const body = { ticket: await portalTicket(viewer, opened.ticket), uploads: opened.uploads };
    return opened.created ? c.json(body, 201) : c.json(body, 200);
  },
  refuseBody,
);

const editRoute = createRoute({
  method: "patch",
  path: "/portal/v1/desks/{deskId}/tickets/{ticketId}",
  tags: ["Portal"],
  summary: "Change the title or the description of one's own open ticket",
  security: [],
  middleware: guestWriteGate,
  request: { params: TicketParams, body: json(EditSchema) },
  responses: { 200: answers("The ticket", PortalTicketSchema), ...writeResponses },
});

portalWritesRouter.openapi(
  editRoute,
  async (c) => {
    const guest = c.get("guest");
    const desk = c.get("desk");
    const actor = { projectId: c.get("projectId"), ticketId: c.req.valid("param").ticketId, actingGuestId: guest.id };
    const ticket = await editDeskTicket(actor, c.req.valid("json"));
    const viewer = { guestId: guest.id, deskId: desk.id, acceptsTickets: desk.acceptsTickets };
    return c.json(await portalTicket(viewer, ticket), 200);
  },
  refuseBody,
);

const addFileRoute = createRoute({
  method: "post",
  path: "/portal/v1/desks/{deskId}/tickets/{ticketId}/files",
  tags: ["Portal"],
  summary: "Declare a file of one's own open ticket and get where to send it",
  security: [],
  middleware: guestWriteGate,
  request: { params: TicketParams, body: json(FileDeclSchema) },
  responses: { 201: answers("Where to send it", UploadSchema), ...writeResponses },
});

portalWritesRouter.openapi(
  addFileRoute,
  async (c) => {
    const { ticketId } = c.req.valid("param");
    const guestId = c.get("guest").id;
    assertRecordIds(ticketId);
    assertDeskTicketsConfigured();
    const limited = refusedByLimit(c, guestId, { creations: 0, files: 1 });
    if (limited) return limited as never;
    const actor = { projectId: c.get("projectId"), ticketId, actingGuestId: guestId };
    return c.json(await addDeskTicketFile(actor, c.req.valid("json")), 201);
  },
  refuseBody,
);

/**
 * Whether the ticket still takes changes, to say if a just confirmed file may be removed: a declared file is confirmed
 * whatever the state (R-B1). The file has arrived either way, so a ticket that cannot be read offers no removal.
 */
async function isOpen(actor: TicketActor): Promise<boolean> {
  try {
    return (await readDeskTicket(actor.projectId, actor.ticketId)).state === "open";
  } catch (error) {
    if (error instanceof ProblemError) return false;
    throw error;
  }
}

const confirmRoute = createRoute({
  method: "post",
  path: "/portal/v1/desks/{deskId}/tickets/{ticketId}/files/{fileId}/confirm",
  tags: ["Portal"],
  summary: "Say that a file's bytes have been sent",
  security: [],
  middleware: guestWriteGate,
  request: { params: FileParams },
  responses: { 200: answers("The file", PortalFileSchema), ...writeResponses },
});

portalWritesRouter.openapi(confirmRoute, async (c) => {
  const { ticketId, fileId } = c.req.valid("param");
  const actor = { projectId: c.get("projectId"), ticketId, actingGuestId: c.get("guest").id };
  const file = await confirmDeskTicketFile(actor, fileId);
  return c.json(portalFile(file, await isOpen(actor)), 200);
});

const renewRoute = createRoute({
  method: "post",
  path: "/portal/v1/desks/{deskId}/tickets/{ticketId}/files/{fileId}/upload",
  tags: ["Portal"],
  summary: "A new upload link for a file declared with the ticket and still not sent",
  security: [],
  middleware: guestWriteGate,
  request: { params: FileParams },
  responses: { 200: answers("Where to send it", UploadSchema), ...writeResponses },
});

portalWritesRouter.openapi(renewRoute, async (c) => {
  const { ticketId, fileId } = c.req.valid("param");
  const guestId = c.get("guest").id;
  assertRecordIds(ticketId, fileId);
  assertDeskTicketsConfigured();
  const limited = refusedByLimit(c, guestId, { creations: 0, files: 1 });
  if (limited) return limited as never;
  const actor = { projectId: c.get("projectId"), ticketId, actingGuestId: guestId };
  return c.json(await renewDeskTicketUpload(actor, fileId), 200);
});

const removeRoute = createRoute({
  method: "delete",
  path: "/portal/v1/desks/{deskId}/tickets/{ticketId}/files/{fileId}",
  tags: ["Portal"],
  summary: "Remove a file a guest added to one's own open ticket",
  security: [],
  middleware: guestWriteGate,
  request: { params: FileParams },
  responses: { 204: { description: "Removed" }, ...writeResponses },
});

portalWritesRouter.openapi(removeRoute, async (c) => {
  const { ticketId, fileId } = c.req.valid("param");
  const actor = { projectId: c.get("projectId"), ticketId, actingGuestId: c.get("guest").id };
  await deleteDeskTicketFile(actor, fileId);
  return c.body(null, 204);
});
