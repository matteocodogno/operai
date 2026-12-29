/**
 * The desk-ticket path (specs/20261221-service-desk-portal; plan § "the desk-ticket path", P5, P9): how a ticket a guest or an
 * application opens reaches activities-api, and how a guest reads one. The portal calls it, and so does the webhook
 * (specs/20261221-service-desk-webhook).
 *
 * projects-api decides WHO (session or key, entry, desk active, project state): the caller has decided it before calling in
 * here. activities-api enforces WHAT on `/system/v1/desk-tickets/*`, reached as `system:projects-api` (scope
 * `desk-tickets.write`) with a 10 s deadline per send.
 *
 *   - `PUT` is sent once more, same id and body, when no complete answer arrived: it creates or replays (R-N2). An answer,
 *     whatever its status, is never retried. A read is sent once: when it fails it is an error, never an empty answer.
 *   - `desk_unconfigured` states that nothing was written; `tickets_unavailable` that the write may have happened, so a
 *     refused token after a lost send is the second, never the first.
 *   - A refusal the plan names passes on with its code and at most `field`, `allowed`, `max`, `maxBytes`: never
 *     activities-api's own words.
 *   - Nothing here logs or repeats a title, a description, a guest id, a token or an answer's body: a log line holds the
 *     ticket or project id, an HTTP status or an error's name.
 */

import { z } from "@hono/zod-openapi";
import { db } from "../lib/db";
import { env } from "../lib/env";
import { ProblemError } from "../lib/problem";
import { ServiceTokenError, serviceTokens, type ServiceTokenProvider } from "../lib/serviceToken";
import { withoutGuestData } from "../lib/withoutGuestData";

export const DESK_TICKET_TIMEOUT_MS = 10_000;

// ─── Shapes (plan § activities-api, § portal API) ────────────────────────────

export interface FileDecl {
  /** UUID v4, chosen by the caller. */
  readonly fileId: string;
  readonly kind: "image" | "attachment";
  readonly name: string;
  readonly type: string;
  readonly size: number;
}

/** A TipTap document (the portal), or the webhook's plain text. */
export type TicketDescription = { readonly type: "doc"; readonly content?: readonly unknown[] } | { readonly text: string };

export interface NewDeskTicket {
  /** The portal's and the webhook's own (UUID v4, already checked), so a retry finds the same ticket; picked when absent. */
  readonly ticketId?: string;
  readonly ownerGuestId: string;
  readonly title: string;
  readonly description?: TicketDescription;
  readonly files?: readonly FileDecl[];
}

/** What is read of the desk's row, which the caller has just read. */
export interface TicketDesk {
  readonly projectId: string;
  /** Sent as it is stored, also when that person has left the project (AC-5.4, P9). */
  readonly defaultAssigneeId: string;
}

// Not strict: a member activities-api adds is dropped here, so nothing outside these shapes reaches a guest (AC-4.4).
const SysFileSchema = z.object({
  id: z.string(),
  kind: z.enum(["image", "attachment"]),
  name: z.string(),
  type: z.string(),
  size: z.number(),
  uploadedAt: z.string(),
  uploadedByGuest: z.boolean(),
});
const SysTicketSchema = z.object({
  id: z.string(),
  title: z.string(),
  state: z.enum(["open", "in_progress", "done"]),
  createdAt: z.string(),
  ownerGuestId: z.string(),
  description: z.record(z.string(), z.unknown()).nullable(),
  files: z.array(SysFileSchema),
});
const UploadSchema = z.object({
  fileId: z.string(),
  url: z.string(),
  fields: z.record(z.string(), z.string()),
  expiresAt: z.string(),
});
const CreatedSchema = z.object({ ticket: SysTicketSchema, uploads: z.array(UploadSchema) });

// A list's row, a page of them and a download link.
const SysSummarySchema = SysTicketSchema.omit({ description: true, files: true });
const PageSchema = z.object({ items: z.array(SysSummarySchema), nextCursor: z.string().nullable() });
const LinkSchema = z.object({ url: z.string(), expiresAt: z.string() });

export type SysTicketSummary = z.infer<typeof SysSummarySchema>;
export type SysPage = z.infer<typeof PageSchema>;
export type DownloadLink = z.infer<typeof LinkSchema>;
export type SysFile = z.infer<typeof SysFileSchema>;
export type SysTicket = z.infer<typeof SysTicketSchema>;
export type Upload = z.infer<typeof UploadSchema>;

export interface TicketEdit {
  readonly title?: string | undefined;
  readonly description?: TicketDescription | undefined;
}

/** Who acts on a ticket: the ticket of this project, for the guest the SESSION names, never one a request names. */
export interface TicketActor {
  readonly projectId: string;
  readonly ticketId: string;
  readonly actingGuestId: string;
}

export interface OpenedDeskTicket {
  readonly ticket: SysTicket;
  readonly uploads: Upload[];
  /** False for a replay: the ticket was there already, the retry of this very call included. */
  readonly created: boolean;
}

// ─── Settings ────────────────────────────────────────────────────────────────

interface Settings {
  readonly baseUrl: string | undefined;
  readonly tokens: ServiceTokenProvider | null;
  readonly timeoutMs: number;
}

const fromEnv = (): Settings => ({
  baseUrl: env.ACTIVITIES_INTERNAL_URL,
  tokens: serviceTokens,
  timeoutMs: DESK_TICKET_TIMEOUT_MS,
});

let settings = fromEnv();

/** Tests only: other settings on top of the environment's, or `null` to go back to it. */
export function setDeskTicketSettingsForTests(over: Partial<Settings> | null): void {
  settings = { ...fromEnv(), ...over };
}

// ─── Refusals ────────────────────────────────────────────────────────────────

const unconfigured = (): ProblemError =>
  new ProblemError({ status: 503, code: "desk_unconfigured", detail: "The service desk is not configured for tickets" });

const unavailable = (): ProblemError =>
  new ProblemError({ status: 503, code: "tickets_unavailable", detail: "The tickets are unavailable; try again" });

const tooLarge = (): ProblemError => new ProblemError({ status: 413, detail: "Request body is too large" });

const storageUnavailable = (): ProblemError =>
  new ProblemError({ status: 503, code: "storage_unavailable", detail: "Files cannot be saved now" });

/** The 4xx codes of activities-api the plan names (§ portal API, "Errors that come from activities-api"). */
const PASSED_ON: ReadonlySet<string> = new Set([
  "validation_failed",
  "owner_only",
  "not_uploader",
  "ticket_not_found",
  "file_not_found",
  "id_taken",
  "ticket_not_open",
  "image_in_use",
  "too_many_files",
  "upload_missing",
  "upload_expired",
  "already_stored",
  "file_type_not_allowed",
  "file_too_large",
  "image_not_found",
]);

/** The only members of a refusal that are passed on, each in its own shape. */
const EXTRAS: Readonly<Record<string, z.ZodTypeAny>> = {
  field: z.string(),
  allowed: z.array(z.string()),
  max: z.number(),
  maxBytes: z.number(),
};

/** One body for every way of not finding a ticket or a file, whoever finds it out (AC-4.5). */
const NOT_FOUND = { ticket_not_found: "Ticket not found", file_not_found: "File not found" } as const;
const notFound = (code: keyof typeof NOT_FOUND): ProblemError =>
  new ProblemError({ status: 404, code, detail: NOT_FOUND[code] });

function passedOn(status: number, code: string, body: Record<string, unknown>): ProblemError {
  const extras: Record<string, unknown> = {};
  for (const [name, shape] of Object.entries(EXTRAS)) {
    const parsed = shape.safeParse(body[name]);
    if (parsed.success) extras[name] = parsed.data;
  }
  return new ProblemError({ status, code, detail: "The ticket could not be saved", extras });
}

// ─── The call ────────────────────────────────────────────────────────────────

interface Answer {
  readonly status: number;
  readonly text: string;
}

const errorName = (error: unknown): string => (error instanceof Error ? error.name : "unknown error");

const jsonOf = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** One send. It rejects only when no complete answer arrived: the deadline passed or the connection broke. */
async function sendOnce(method: "GET" | "PUT" | "PATCH" | "POST" | "DELETE", url: string, token: string, payload?: string): Promise<Answer> {
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(payload === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(payload === undefined ? {} : { body: payload }),
    signal: AbortSignal.timeout(settings.timeoutMs),
    // The request carries the service credential: a redirect would replay it to another host.
    redirect: "manual",
  });
  return { status: res.status, text: await res.text() };
}

interface Peer {
  readonly baseUrl: string;
  readonly tokens: ServiceTokenProvider;
}

function peerOrRefuse(): Peer {
  const { baseUrl, tokens } = settings;
  if (!baseUrl || !tokens) throw unconfigured();
  return { baseUrl, tokens };
}

/** `about` names the call in a log line: an id, never anything typed. */
async function tokenOrRefuse(tokens: ServiceTokenProvider, about: string): Promise<string> {
  try {
    return await tokens.getToken();
  } catch (error) {
    // A `ServiceTokenError` names an HTTP status only; anything else is logged by its name, its message may carry a header.
    const reason = error instanceof ServiceTokenError ? error.message : errorName(error);
    console.error(`[desk] no service token for ${about}: ${reason}`);
    throw unavailable();
  }
}

/**
 * What an answer that is no success is to the caller. `lost` says that an earlier send of the same write got no answer, so
 * that nothing may be stated about what was written.
 */
function refusalOf(answer: Answer, peer: Peer, token: string, about: string, lost: boolean): ProblemError {
  const { status } = answer;
  if (status === 401) {
    // The token's scope is not granted (yet): forgotten, so the next request mints one that may hold it.
    peer.tokens.invalidate(token);
    console.error(`[desk] activities-api refused the service token for ${about}`);
    return lost ? unavailable() : unconfigured();
  }
  // activities-api caps a body before it reads it, so there is no code: nothing was written.
  if (status === 413 && !lost) return tooLarge();
  const body = jsonOf(answer.text);
  const refusal = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const { code } = refusal;
  if (status === 503 && (code === "storage_unconfigured" || code === "storage_unavailable")) return storageUnavailable();
  if (status >= 400 && status < 500 && typeof code === "string" && PASSED_ON.has(code)) {
    if (code === "ticket_not_found" || code === "file_not_found") return notFound(code);
    return passedOn(status, code, refusal);
  }
  console.error(`[desk] activities-api answered HTTP ${status} for ${about}`);
  return unavailable();
}

// ─── Reading ─────────────────────────────────────────────────────────────────

/** An id any ticket or file may have. Anything else is not asked about: it could also change the address that is asked. */
const RECORD_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** 404 for an id no record can have, without asking: it could also change the address that is asked. */
export function assertRecordIds(ticketId: string, fileId?: string): void {
  if (!RECORD_ID.test(ticketId)) throw notFound("ticket_not_found");
  if (fileId !== undefined && !RECORD_ID.test(fileId)) throw notFound("file_not_found");
}

/** 503 `desk_unconfigured` now, for a caller that would spend something before it asks. */
export function assertDeskTicketsConfigured(): void {
  peerOrRefuse();
}

/** One GET of `/system/v1/desk-tickets<path>`, in `schema`'s shape, or a refusal. */
async function readFrom<T>(path: string, query: URLSearchParams, schema: z.ZodType<T>, about: string): Promise<T> {
  const peer = peerOrRefuse();
  const token = await tokenOrRefuse(peer.tokens, about);
  let answer: Answer;
  try {
    answer = await sendOnce("GET", `${peer.baseUrl}/system/v1/desk-tickets${path}?${query}`, token);
  } catch (error) {
    console.error(`[desk] no answer from activities-api for ${about} (${errorName(error)})`);
    throw unavailable();
  }
  if (answer.status !== 200) throw refusalOf(answer, peer, token, about, false);
  const parsed = schema.safeParse(jsonOf(answer.text));
  if (parsed.success) return parsed.data;
  console.error(`[desk] activities-api answered HTTP 200 in another shape for ${about}`);
  throw unavailable();
}

export interface DeskTicketPage {
  /** `open` is every ticket that is not done; absent is all of them. */
  readonly state?: "open" | "done" | undefined;
  readonly cursor?: string | undefined;
  readonly limit: number;
}

/** A page of a project's tickets, newest first. */
export async function listDeskTickets(projectId: string, page: DeskTicketPage): Promise<SysPage> {
  const query = new URLSearchParams({ projectId, limit: String(page.limit) });
  if (page.state !== undefined) query.set("state", page.state);
  if (page.cursor !== undefined) query.set("cursor", page.cursor);
  return readFrom("", query, PageSchema, `the tickets of project=${projectId}`);
}

/** One ticket of the project, or 404 `ticket_not_found`. */
export async function readDeskTicket(projectId: string, ticketId: string): Promise<SysTicket> {
  assertRecordIds(ticketId);
  return readFrom(`/${ticketId}`, new URLSearchParams({ projectId }), SysTicketSchema, `ticket=${ticketId}`);
}

/** A short-lived link to a stored file of a ticket of the project. */
export async function deskTicketFileLink(projectId: string, ticketId: string, fileId: string): Promise<DownloadLink> {
  assertRecordIds(ticketId, fileId);
  return readFrom(`/${ticketId}/files/${fileId}/url`, new URLSearchParams({ projectId }), LinkSchema, `ticket=${ticketId}`);
}

// ─── Opening ─────────────────────────────────────────────────────────────────

/** Creates the ticket, or replays its creation (R-G4): the same id and content answers the ticket with `created: false`. */
export async function openDeskTicket(desk: TicketDesk, input: NewDeskTicket): Promise<OpenedDeskTicket> {
  const peer = peerOrRefuse();

  const id = input.ticketId ?? crypto.randomUUID();
  const project = await withoutGuestData(() => db.project.findUnique({ where: { id: desk.projectId }, select: { name: true } }));
  // A desk holds a RESTRICT key on its project.
  if (!project) throw new Error("the desk's project is gone");

  const url = `${peer.baseUrl}/system/v1/desk-tickets/${encodeURIComponent(id)}`;
  // Serialized once: the second send is byte for byte the first.
  const payload = JSON.stringify({
    projectId: desk.projectId,
    projectLabel: project.name,
    title: input.title,
    description: input.description,
    ownerGuestId: input.ownerGuestId,
    assigneeUserId: desk.defaultAssigneeId,
    files: input.files?.map(({ fileId, kind, name, type, size }) => ({ fileId, kind, name, type, size })),
  });

  const about = `ticket=${id}`;
  const token = await tokenOrRefuse(peer.tokens, about);

  let answer: Answer;
  let lost = false;
  try {
    answer = await sendOnce("PUT", url, token, payload);
  } catch (error) {
    lost = true;
    console.warn(`[desk] no answer from activities-api for ${about} (${errorName(error)}), sending once more`);
    try {
      answer = await sendOnce("PUT", url, token, payload);
    } catch (again) {
      console.error(`[desk] no answer from activities-api for ${about} (${errorName(again)})`);
      throw unavailable();
    }
  }

  const { status } = answer;
  if (status !== 200 && status !== 201) throw refusalOf(answer, peer, token, about, lost);
  const parsed = CreatedSchema.safeParse(jsonOf(answer.text));
  if (parsed.success) return { ...parsed.data, created: status === 201 };
  console.error(`[desk] activities-api answered HTTP ${status} for ${about}`);
  throw unavailable();
}

// ─── Changing ────────────────────────────────────────────────────────────────

/**
 * One write under a ticket's address, sent ONCE: only the creation is safe to repeat. activities-api checks the ticket's
 * project, its owner and its state in the same transaction as the write. `success` is the one status that says it was done.
 */
async function writeTo(
  method: "PATCH" | "POST" | "DELETE",
  actor: TicketActor,
  path: string,
  members: object,
  success: 200 | 201 | 204,
): Promise<string> {
  const peer = peerOrRefuse();
  const about = `ticket=${actor.ticketId}`;
  const token = await tokenOrRefuse(peer.tokens, about);
  const payload = JSON.stringify({ projectId: actor.projectId, actingGuestId: actor.actingGuestId, ...members });
  let answer: Answer;
  try {
    answer = await sendOnce(method, `${peer.baseUrl}/system/v1/desk-tickets/${actor.ticketId}${path}`, token, payload);
  } catch (error) {
    console.error(`[desk] no answer from activities-api for ${about} (${errorName(error)})`);
    throw unavailable();
  }
  if (answer.status !== success) throw refusalOf(answer, peer, token, about, false);
  return answer.text;
}

function shaped<T>(text: string, schema: z.ZodType<T>, about: string): T {
  const parsed = schema.safeParse(jsonOf(text));
  if (parsed.success) return parsed.data;
  console.error(`[desk] activities-api answered in another shape for ${about}`);
  throw unavailable();
}

/** Changes the title, the description or both of the guest's own open ticket. */
export async function editDeskTicket(actor: TicketActor, edit: TicketEdit): Promise<SysTicket> {
  assertRecordIds(actor.ticketId);
  const text = await writeTo("PATCH", actor, "", { title: edit.title, description: edit.description }, 200);
  return shaped(text, SysTicketSchema, `ticket=${actor.ticketId}`);
}

/** Declares one more file of the guest's own open ticket and answers where to send it. */
export async function addDeskTicketFile(actor: TicketActor, file: FileDecl): Promise<Upload> {
  assertRecordIds(actor.ticketId);
  const { fileId, kind, name, type, size } = file;
  const text = await writeTo("POST", actor, "/files", { file: { fileId, kind, name, type, size } }, 201);
  return shaped(text, UploadSchema, `ticket=${actor.ticketId}`);
}

/** Says that a file's bytes are in the bucket. */
export async function confirmDeskTicketFile(actor: TicketActor, fileId: string): Promise<SysFile> {
  assertRecordIds(actor.ticketId, fileId);
  const text = await writeTo("POST", actor, `/files/${fileId}/confirm`, {}, 200);
  return shaped(text, SysFileSchema, `ticket=${actor.ticketId}`);
}

/** A new upload link for a file declared at creation and still pending (R-B4). */
export async function renewDeskTicketUpload(actor: TicketActor, fileId: string): Promise<Upload> {
  assertRecordIds(actor.ticketId, fileId);
  const text = await writeTo("POST", actor, `/files/${fileId}/upload`, {}, 200);
  return shaped(text, UploadSchema, `ticket=${actor.ticketId}`);
}

export async function deleteDeskTicketFile(actor: TicketActor, fileId: string): Promise<void> {
  assertRecordIds(actor.ticketId, fileId);
  await writeTo("DELETE", actor, `/files/${fileId}`, {}, 204);
}
