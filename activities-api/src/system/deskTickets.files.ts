/**
 * The files of a desk ticket (specs/20261221-service-desk-portal T6; AC-5.1, AC-5.5..5.7; plan § "activities-api:
 * `/system/v1/desk-tickets/*`"): what a guest uploads and removes, through projects-api.
 *
 * Every write runs in one transaction that first locks the ticket's row (R-B3), because no condition on a file's row
 * can see the ticket's state. Under the lock, in this order: a ticket of the project (404), the owner (403), the open
 * state (409), the write's own checks, then the bucket, then the file's row. So a colleague's Start either comes first,
 * and the write is refused with the object untouched, or waits for the write to end. The wait and the bucket call are
 * both bounded: past them the guest gets a 503 and the colleague's write goes on.
 *
 * One exception to the open state (R-B1): a file declared by the request that opened the ticket may be confirmed, or
 * get a new link, for an hour whatever the state. That is read from the file's own row, never from a request.
 */

import { z } from "@hono/zod-openapi";
import { db } from "../lib/db";
import { Prisma } from "../lib/generated/prisma/client";
import { errorFacts } from "../lib/errorFacts";
import { ProblemError } from "../lib/problem";
import { BUCKET_CALL_LIMIT_MS, DOWNLOAD_URL_SECONDS, MAX_FILES_PER_TASK, displayFileName, objectKeyOf, requireStorage } from "../lib/storage";
import { imageIdsOf } from "../files/description";
import { PENDING_ABANDONED_MS, assertFileAllowed, storageUnavailable } from "../files/files";
import {
  idTaken,
  notOpen,
  ownerOnly,
  stateOf,
  sysFileSelect,
  ticketNotFound,
  ticketsOf,
  toSysFile,
  uploadLink,
  type FileDecl,
} from "./deskTickets";

export const DownloadSchema = z.object({ url: z.string(), expiresAt: z.string() });

/** The longest one statement of a file write may take, its wait for the ticket's row included. */
const STATEMENT_LIMIT_MS = 3_000;
/** The whole transaction: the wait, the bucket call (`BUCKET_CALL_LIMIT_MS`) and the row. */
const TRANSACTION_LIMIT_MS = 8_000;
/** What must be left of it after a bucket call for the file's row to be written. */
const ROW_WRITE_MARGIN_MS = 500;

/** The project of the ticket, and the guest projects-api says is acting. */
export type Actor = { projectId: string; actingGuestId: string };

// ─── Refusals ────────────────────────────────────────────────────────────────

const refusal = (status: number, code: string, detail: string, extras?: Record<string, unknown>): ProblemError =>
  new ProblemError({ status, code, detail, ...(extras ? { extras } : {}) });

const fileNotFound = () => refusal(404, "file_not_found", "No such file");
const notUploader = () => refusal(403, "not_uploader", "Only a file a guest uploaded can be changed");
const uploadExpired = () => refusal(409, "upload_expired", "The time to upload this file has passed");
/** The bucket did not answer, or the ticket's row stayed busy. */
const filesUnavailable = () => refusal(503, "storage_unavailable", "Files cannot be saved right now. Try again in a moment.");

/** Prisma's own "transaction expired" and "write conflict", and Postgres's deadlock, lock and statement timeouts. */
const BUSY = /\b(P2028|P2034|40P01|55P03|57014)\b/;

/** A database too busy with this ticket to take the write: nothing was recorded. */
function isBusy(error: unknown): boolean {
  if (!(error instanceof Error) || error instanceof ProblemError) return false;
  const { code, meta, cause } = error as { code?: unknown; meta?: unknown; cause?: unknown };
  return BUSY.test(`${String(code)} ${JSON.stringify(meta ?? null)} ${JSON.stringify(cause ?? null)}`);
}

// ─── The lock ────────────────────────────────────────────────────────────────

type Ticket = { startedAt: Date | null; completedAt: Date | null; createdAt: Date; description: Prisma.JsonValue };

/**
 * Runs `work` with the ticket's row locked, for its owner. READ COMMITTED is stated: what is read after the lock is
 * what the write that held the row before has committed.
 */
async function underTicketLock<T>(
  id: string,
  actor: Actor,
  work: (tx: Prisma.TransactionClient, ticket: Ticket, since: number) => Promise<T>,
): Promise<T> {
  try {
    return await db.$transaction(
      async (tx) => {
        const since = Date.now();
        await tx.$executeRaw`SELECT set_config('statement_timeout', ${String(STATEMENT_LIMIT_MS)}, true)`;
        await tx.$executeRaw`SELECT 1 FROM activity WHERE id = ${id} FOR UPDATE`;
        const ticket = await tx.activity.findFirst({
          where: { id, ...ticketsOf(actor.projectId) },
          select: { ticketGuestId: true, startedAt: true, completedAt: true, createdAt: true, description: true },
        });
        if (!ticket) throw ticketNotFound();
        if (ticket.ticketGuestId !== actor.actingGuestId) throw ownerOnly();
        return work(tx, ticket, since);
      },
      { isolationLevel: "ReadCommitted", timeout: TRANSACTION_LIMIT_MS },
    );
  } catch (error) {
    if (!isBusy(error)) throw error;
    console.warn("[desk-files] the ticket's row or the database was busy", { activityId: id, error: errorFacts(error) });
    throw filesUnavailable();
  }
}

const assertOpen = (ticket: Ticket): void => {
  if (stateOf(ticket) !== "open") throw notOpen();
};

/** Within the hour in which the files declared with a ticket may still arrive (R-B1). */
const inFirstHour = (ticket: Ticket): boolean => Date.now() - ticket.createdAt.getTime() < PENDING_ABANDONED_MS;

/** A file of this ticket, or null: another ticket's file does not exist here. */
const fileOf = (tx: Prisma.TransactionClient, activityId: string, fileId: string) =>
  tx.activityFile.findFirst({
    where: { id: fileId, activityId },
    select: { ...sysFileSelect, status: true, objectKey: true, declaredAtCreate: true },
  });

// ─── The writes ──────────────────────────────────────────────────────────────

/** A pending file of the guest on an open ticket, and the link to upload it with. */
export async function addFile(id: string, actor: Actor, decl: FileDecl) {
  return underTicketLock(id, actor, async (tx, ticket) => {
    assertOpen(ticket);
    assertFileAllowed(decl.kind, decl.type, decl.size, { contentType: "type", sizeBytes: "size" });
    requireStorage();
    // The count is of this ticket's files, which nothing of ours adds to while the row is held. An abandoned upload
    // does not count, and cannot be confirmed any more either.
    const recent = new Date(Date.now() - PENDING_ABANDONED_MS);
    const count = await tx.activityFile.count({
      where: { activityId: id, OR: [{ status: "stored" }, { status: "pending", createdAt: { gt: recent } }] },
    });
    if (count >= MAX_FILES_PER_TASK) {
      throw refusal(409, "too_many_files", `A ticket has at most ${MAX_FILES_PER_TASK} files`, { max: MAX_FILES_PER_TASK });
    }
    const file = { id: decl.fileId, kind: decl.kind, contentType: decl.type, objectKey: objectKeyOf(id, decl.fileId) };
    try {
      await tx.activityFile.create({
        data: { ...file, activityId: id, fileName: displayFileName(decl.name), sizeBytes: decl.size, uploadedByGuestId: actor.actingGuestId },
        select: { id: true },
      });
    } catch (error) {
      // The id is in use, here or on another activity: one answer (R-G4).
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw idTaken();
      throw error;
    }
    return uploadLink(file);
  });
}

/**
 * Marks an uploaded file stored, with the size that arrived. Again on a stored file answers the same. A pending file
 * older than an hour is abandoned and is not revived: the limit of files no longer counts it.
 */
export async function confirmFile(id: string, fileId: string, actor: Actor) {
  return underTicketLock(id, actor, async (tx, ticket) => {
    const file = await fileOf(tx, id, fileId);
    const declared = file?.declaredAtCreate === true;
    if (declared && file.status === "pending" && !inFirstHour(ticket)) throw uploadExpired();
    if (!(declared && inFirstHour(ticket))) assertOpen(ticket);
    if (!file) throw fileNotFound();
    if (file.uploadedByGuestId === null) throw notUploader();
    if (file.status === "stored") return toSysFile(file);
    if (!declared && Date.now() - file.createdAt.getTime() >= PENDING_ABANDONED_MS) throw uploadExpired();

    const storage = requireStorage();
    const head = await storage.headObject(file.objectKey).catch(() => {
      throw filesUnavailable();
    });
    if (!head) throw refusal(409, "upload_missing", "The file has not reached storage yet");
    const storedAt = new Date();
    // Not `update`: the clean-up of abandoned uploads takes no lock, and may have removed the row since it was read.
    const { count } = await tx.activityFile.updateMany({
      where: { id: fileId, status: "pending" },
      data: { status: "stored", storedAt, sizeBytes: head.sizeBytes },
    });
    if (count === 0) throw fileNotFound();
    return toSysFile({ ...file, storedAt, sizeBytes: head.sizeBytes });
  });
}

/**
 * A new link for a pending file declared at creation, within the hour, whatever the ticket's state (R-B4): the same
 * key, type and size limit. It is taken under the lock too, so no link is signed for a file being deleted.
 */
export async function renewUpload(id: string, fileId: string, actor: Actor) {
  return underTicketLock(id, actor, async (tx, ticket) => {
    const file = await fileOf(tx, id, fileId);
    if (!file?.declaredAtCreate) throw fileNotFound();
    if (file.status === "stored") throw refusal(409, "already_stored", "The file has already arrived");
    if (!inFirstHour(ticket)) throw uploadExpired();
    return uploadLink(file);
  });
}

/** Removes a guest's file from an open ticket: the object first, then the row (ADR 20261113). */
export async function deleteFile(id: string, fileId: string, actor: Actor): Promise<void> {
  await underTicketLock(id, actor, async (tx, ticket, since) => {
    assertOpen(ticket);
    const file = await fileOf(tx, id, fileId);
    if (!file) throw fileNotFound();
    if (file.uploadedByGuestId === null) throw notUploader();
    if (file.kind === "image" && imageIdsOf(ticket.description).includes(fileId)) {
      throw refusal(409, "image_in_use", "The description still shows this image: remove it from the text and save");
    }
    const storage = requireStorage();
    // A transaction that ran out releases the row while the delete is still on its way, and a delete cannot be undone:
    // it starts only when it is sure to end while the row is held.
    if (Date.now() - since > TRANSACTION_LIMIT_MS - BUCKET_CALL_LIMIT_MS - ROW_WRITE_MARGIN_MS) throw filesUnavailable();
    await storage.deleteObject(file.objectKey).catch(() => {
      throw storageUnavailable();
    });
    await tx.activityFile.deleteMany({ where: { id: fileId } });
  });
}

// ─── Reading ─────────────────────────────────────────────────────────────────

/** A short-lived link to a stored file of the ticket, a colleague's included: the ticket's files are its readers'. */
export async function downloadFile(projectId: string, id: string, fileId: string) {
  const ticket = await db.activity.findFirst({ where: { id, ...ticketsOf(projectId) }, select: { id: true } });
  if (!ticket) throw ticketNotFound();
  const file = await db.activityFile.findFirst({
    where: { id: fileId, activityId: id, status: "stored" },
    select: { objectKey: true, contentType: true, fileName: true, kind: true },
  });
  if (!file) throw fileNotFound();
  const url = await requireStorage().mintPresignedGet(file.objectKey, {
    contentType: file.contentType,
    fileName: file.fileName,
    disposition: file.kind === "image" ? "inline" : "attachment",
  });
  return { url, expiresAt: new Date(Date.now() + DOWNLOAD_URL_SECONDS * 1000).toISOString() };
}
