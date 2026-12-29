/**
 * A desk ticket as projects-api sees it (specs/20261221-service-desk-portal; plan § "activities-api:
 * `/system/v1/desk-tickets/*`"). A ticket is a task of a project that carries its owner's guest id. The shapes here are
 * all that leaves the service for a guest: no assignee, participant, due date, blocker or starter, and of a file's
 * uploader only whether it was a guest (AC-4.4, R-N3). So nothing here is built from `ActivityView` or `FileView`.
 *
 * Also the two writes of a ticket (open, edit); those of its files are in `deskTickets.files.ts`. projects-api has decided who the guest is and that the desk and its
 * project take the write; what is enforced here is ticket only, owner only, open only.
 */

import { isDeepStrictEqual } from "node:util";
import { z } from "@hono/zod-openapi";
import { db } from "../lib/db";
import { Prisma } from "../lib/generated/prisma/client";
import { announceFrom } from "../lib/notify";
import { ProblemError } from "../lib/problem";
import { POST_EXPIRES_SECONDS, displayFileName, objectKeyOf, requireStorage } from "../lib/storage";
import { imageIdsOf, isEmptyDoc, type Doc } from "../files/description";
import {
  FILE_KINDS,
  PENDING_ABANDONED_MS,
  assertFileAllowed,
  assertImagesOf,
  cleanUpAfterDescription,
  maxBytesOf,
} from "../files/files";

export const TICKET_STATES = ["open", "in_progress", "done"] as const;
export type TicketState = (typeof TICKET_STATES)[number];

export const SysTicketSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  state: z.enum(TICKET_STATES),
  createdAt: z.string(),
  ownerGuestId: z.string(),
});

export const SysFileSchema = z.object({
  id: z.string(),
  kind: z.enum(FILE_KINDS),
  name: z.string(),
  type: z.string(),
  size: z.number().int(),
  uploadedAt: z.string(),
  uploadedByGuest: z.boolean(),
});

export const SysTicketSchema = SysTicketSummarySchema.extend({
  /** As it was saved: a TipTap document, or null. */
  description: z.record(z.string(), z.unknown()).nullable(),
  /** Stored files only, oldest first. */
  files: z.array(SysFileSchema),
});

/** Of a file, what `SysFile` is made of: nothing that says which colleague or guest uploaded it. */
export const sysFileSelect = {
  id: true,
  kind: true,
  fileName: true,
  contentType: true,
  sizeBytes: true,
  uploadedByGuestId: true,
  createdAt: true,
  storedAt: true,
} satisfies Prisma.ActivityFileSelect;

export const toSysFile = (file: Prisma.ActivityFileGetPayload<{ select: typeof sysFileSelect }>) => ({
  id: file.id,
  kind: file.kind,
  name: file.fileName,
  type: file.contentType,
  size: file.sizeBytes,
  // A stored file has one (CHECK activity_file_stored_pair).
  uploadedAt: (file.storedAt ?? file.createdAt).toISOString(),
  uploadedByGuest: file.uploadedByGuestId !== null,
});

const summarySelect = {
  id: true,
  subject: true,
  createdAt: true,
  startedAt: true,
  completedAt: true,
  ticketGuestId: true,
} satisfies Prisma.ActivitySelect;

type SummaryRow = Prisma.ActivityGetPayload<{ select: typeof summarySelect }>;

/** The tickets of one project: the filter of every route. Anything it does not match does not exist. */
export const ticketsOf = (projectId: string) =>
  ({
    hostApp: "projects",
    hostType: "project",
    hostId: projectId,
    type: "task",
    ticketGuestId: { not: null },
  }) satisfies Prisma.ActivityWhereInput;

export const ticketNotFound = (): ProblemError => new ProblemError({ status: 404, code: "ticket_not_found", detail: "No such ticket" });

/** Done wins over started. */
export const stateOf = (row: Pick<SummaryRow, "startedAt" | "completedAt">): TicketState =>
  row.completedAt ? "done" : row.startedAt ? "in_progress" : "open";

const toSummary = (row: SummaryRow) => ({
  id: row.id,
  title: row.subject,
  state: stateOf(row),
  createdAt: row.createdAt.toISOString(),
  // `ticketsOf` selects only rows that carry one.
  ownerGuestId: row.ticketGuestId!,
});

/** The ticket with its stored files, or 404 `ticket_not_found`. */
export async function readTicket(projectId: string, id: string) {
  const row = await db.activity.findFirst({
    where: { id, ...ticketsOf(projectId) },
    select: {
      ...summarySelect,
      description: true,
      files: {
        where: { status: "stored" },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: sysFileSelect,
      },
    },
  });
  if (!row) throw ticketNotFound();
  return {
    ...toSummary(row),
    description: (row.description as Record<string, unknown> | null) ?? null,
    files: row.files.map(toSysFile),
  };
}

// ─── The list ────────────────────────────────────────────────────────────────

/** Where a page ended: the order is creation time then id, both descending. */
export type Cursor = { createdAt: Date; id: string };

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const encodeCursor = (row: Cursor): string => Buffer.from(`${row.createdAt.toISOString()}|${row.id}`, "utf8").toString("base64url");

/** Null for anything `encodeCursor` did not write. */
export function decodeCursor(text: string): Cursor | null {
  const decoded = Buffer.from(text, "base64url").toString("utf8");
  const bar = decoded.indexOf("|");
  const at = decoded.slice(0, bar);
  const id = decoded.slice(bar + 1);
  if (bar < 0 || !ISO_INSTANT.test(at) || id === "" || id.length > 64 || id.includes("\u0000")) return null;
  const createdAt = new Date(at);
  return !Number.isNaN(createdAt.getTime()) && createdAt.toISOString() === at ? { createdAt, id } : null;
}

export async function listTickets(projectId: string, state: "open" | "done" | undefined, after: Cursor | undefined, limit: number) {
  const rows = await db.activity.findMany({
    where: {
      ...ticketsOf(projectId),
      // `open` is every ticket that is not done, those in progress included (AC-4.2).
      ...(state === undefined ? {} : { completedAt: state === "open" ? null : { not: null } }),
      ...(after ? { OR: [{ createdAt: { lt: after.createdAt } }, { createdAt: after.createdAt, id: { lt: after.id } }] } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    select: summarySelect,
  });
  const page = rows.slice(0, limit);
  return { items: page.map(toSummary), nextCursor: rows.length > limit ? encodeCursor(page[page.length - 1]!) : null };
}

/**
 * The database's own limit on a description counts it as Postgres prints it, with a space after every `:` and `,`, so a
 * document the schema accepted can still be too long for it. That is the request's fault, not a 500.
 */
const refuseOversize = (error: unknown): never => {
  if (error instanceof Error && error.message.includes("activity_description_size")) {
    throw new ProblemError({ status: 400, code: "validation_failed", detail: "The request is not valid", extras: { field: "description" } });
  }
  throw error;
};

// ─── Opening a ticket ────────────────────────────────────────────────────────

export const UploadSchema = z.object({
  fileId: z.string(),
  url: z.string(),
  fields: z.record(z.string(), z.string()),
  expiresAt: z.string(),
});

export type FileDecl = { fileId: string; kind: (typeof FILE_KINDS)[number]; name: string; type: string; size: number };

export type NewTicket = {
  projectId: string;
  /** The project's name, for the assignee's notification only; never stored. */
  projectLabel: string;
  title: string;
  description?: Doc | undefined;
  ownerGuestId: string;
  assigneeUserId: string;
  files: readonly FileDecl[];
};

/** Who the assignee is told did it: nobody did, and a guest is never named (AC-5.4). */
const SERVICE_DESK = { en: "The service desk", it: "Il service desk" } as const;

/** One answer for every id in use that is not this very request: it says nothing of what holds the id (R-G4). */
export const idTaken = (): ProblemError => new ProblemError({ status: 409, code: "id_taken", detail: "That id is already in use" });

/** A document with no text and no image is no description, as on a task. */
const storedDescription = (doc: Doc | undefined): Doc | null => (doc === undefined || isEmptyDoc(doc) ? null : doc);

const jsonOrNull = (doc: Doc | null) => (doc === null ? Prisma.DbNull : (doc as Prisma.InputJsonValue));

/** Signed here, without a call to the bucket. */
export async function uploadLink(file: { id: string; kind: FileDecl["kind"]; contentType: string; objectKey: string }) {
  const { url, fields } = await requireStorage().mintPresignedPost(file.objectKey, file.contentType, maxBytesOf(file.kind));
  return { fileId: file.id, url, fields, expiresAt: new Date(Date.now() + POST_EXPIRES_SECONDS * 1000).toISOString() };
}

/**
 * The same request again (R-N2, R-G4): the row under this id is a ticket of the same project and owner, with no author,
 * the same title and description, and every declared file among its own. It writes nothing and tells nobody; it answers
 * new links for the declared files still pending in the ticket's first hour. Null when no row has the id.
 */
async function replay(id: string, input: NewTicket, description: Doc | null) {
  const row = await db.activity.findUnique({
    where: { id },
    select: {
      hostApp: true,
      hostType: true,
      hostId: true,
      ticketGuestId: true,
      authorUserId: true,
      subject: true,
      description: true,
      createdAt: true,
      files: { select: { id: true, kind: true, status: true, contentType: true, objectKey: true, declaredAtCreate: true } },
    },
  });
  if (!row) return null;
  const own = new Map(row.files.map((file) => [file.id, file]));
  const same =
    row.hostApp === "projects" &&
    row.hostType === "project" &&
    row.hostId === input.projectId &&
    row.ticketGuestId === input.ownerGuestId &&
    row.authorUserId === null &&
    row.subject === input.title &&
    isDeepStrictEqual(row.description, description) &&
    input.files.every((file) => own.has(file.fileId));
  if (!same) throw idTaken();

  const firstHour = Date.now() - row.createdAt.getTime() < PENDING_ABANDONED_MS;
  const pending = input.files
    .map((file) => own.get(file.fileId)!)
    .filter((file) => firstHour && file.status === "pending" && file.declaredAtCreate);
  return { created: false as const, ticket: await readTicket(input.projectId, id), uploads: await Promise.all(pending.map(uploadLink)) };
}

/** Creates the ticket under the caller's id, or replays its creation. */
export async function openTicket(id: string, input: NewTicket) {
  // What the request alone can be refused for, before anything is read or written.
  for (const file of input.files) assertFileAllowed(file.kind, file.type, file.size, { contentType: "type", sizeBytes: "size" });
  const description = storedDescription(input.description);
  // A new ticket has no stored file: its text may show only the pictures declared with it.
  const declared = new Set(input.files.filter((file) => file.kind === "image").map((file) => file.fileId));
  await assertImagesOf(null, imageIdsOf(description).filter((imageId) => !declared.has(imageId)));
  if (input.files.length > 0) requireStorage();

  const existing = await replay(id, input, description);
  if (existing) return existing;

  const now = Date.now();
  const files = input.files.map((file, index) => ({
    id: file.fileId,
    kind: file.kind,
    fileName: displayFileName(file.name),
    contentType: file.type,
    sizeBytes: file.size,
    objectKey: objectKeyOf(id, file.fileId),
    uploadedByGuestId: input.ownerGuestId,
    declaredAtCreate: true,
    // A millisecond apart, so the list keeps the order they were declared in.
    createdAt: new Date(now + index),
  }));
  const uploads = await Promise.all(files.map(uploadLink));
  try {
    // One transaction: the ticket and its declared files, or neither.
    await db.activity.create({
      data: {
        id,
        kind: "operational",
        type: "task",
        hostApp: "projects",
        hostType: "project",
        hostId: input.projectId,
        subject: input.title,
        description: jsonOrNull(description),
        occurredAt: new Date(now),
        authorUserId: null,
        ticketGuestId: input.ownerGuestId,
        assigneeUserId: input.assigneeUserId,
        files: { create: files },
      },
      select: { id: true },
    });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) return refuseOversize(error);
    // Someone else holds the ticket's id (the same request, sent twice at once) or one of the file ids.
    const raced = await replay(id, input, description);
    if (raced) return raced;
    throw idTaken();
  }

  announceFrom(SERVICE_DESK, {
    kind: "task_assigned",
    activityId: id,
    recipientIds: [input.assigneeUserId],
    activity: { id, type: "task", subject: input.title, dueDate: null },
    target: { host: "projects", project: { id: input.projectId, name: input.projectLabel } },
  });
  return { created: true as const, ticket: await readTicket(input.projectId, id), uploads };
}

// ─── Editing ─────────────────────────────────────────────────────────────────

export const ownerOnly = (): ProblemError => new ProblemError({ status: 403, code: "owner_only", detail: "Only the ticket's owner can change it" });
export const notOpen = (): ProblemError => new ProblemError({ status: 409, code: "ticket_not_open", detail: "Only an open ticket can be changed" });

/** The owner's edit of an open ticket. No version: the last save wins (D47). */
export async function editTicket(
  id: string,
  input: { projectId: string; actingGuestId: string; title?: string | undefined; description?: Doc | undefined },
) {
  const where = { id, ...ticketsOf(input.projectId) };
  const current = await db.activity.findFirst({
    where,
    select: { ticketGuestId: true, startedAt: true, completedAt: true, description: true },
  });
  if (!current) throw ticketNotFound();
  if (current.ticketGuestId !== input.actingGuestId) throw ownerOnly();
  if (stateOf(current) !== "open") throw notOpen();
  const description = input.description === undefined ? undefined : storedDescription(input.description);
  if (description) await assertImagesOf(id, imageIdsOf(description));

  // The open state is part of the UPDATE, so a start committed since the read is never written over.
  const { count } = await db.activity
    .updateMany({
      where: { ...where, startedAt: null, completedAt: null },
      data: {
        updatedAt: new Date(),
        ...(input.title !== undefined ? { subject: input.title } : {}),
        ...(description !== undefined ? { description: jsonOrNull(description), body: null } : {}),
      },
    })
    .catch(refuseOversize);
  if (count === 0) {
    // Started or done in between, or deleted.
    throw (await db.activity.count({ where })) > 0 ? notOpen() : ticketNotFound();
  }
  if (description !== undefined) {
    await cleanUpAfterDescription(id, imageIdsOf(current.description), imageIdsOf(description), { guestUploadsOnly: true });
  }
  return readTicket(input.projectId, id);
}
