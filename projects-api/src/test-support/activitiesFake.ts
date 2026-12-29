import { isDeepStrictEqual } from "node:util";

/**
 * A fake activities-api `/system/v1/desk-tickets/*` (specs/20261221-service-desk-portal plan § activities-api), for the
 * service JWT only, answering as activities-api's own routes do (`activities-api/src/system/deskTickets*.ts`):
 *
 *   - `PUT {id}` creates (201, one `task_assigned`), replays (200, nothing written, nobody told) when the same project and
 *     owner send the same trimmed title and normalised description with no other file than the ticket's own, with links
 *     only for the declared files still pending in the first hour; anything else under an id in use is one 409 `id_taken`.
 *     `{ text }` becomes one paragraph per line, and a document with no text and no image is none.
 *   - `GET` (the list, one ticket, a download link) sees only the named project's tickets and stored files, and refuses an
 *     id it cannot read by its shape with 400 `validation_failed`.
 *   - `PATCH` and the file writes: a ticket of the project (404), its owner (403 `owner_only`), open (409
 *     `ticket_not_open`), then the write's own refusals. A file declared at creation is confirmed, or given a new link,
 *     for an hour whatever the state. An object is in the bucket once `arrive` says so.
 *
 * A ticket a colleague opened, another state or a stored file is put there with `seedTicket`.
 *
 * `script` holds what happens to the next requests, one step each: a scripted answer, or an answer that never arrives
 * (`hang` until the caller's deadline, `broken` at once, `cut` after the status line, in the middle of the body), with or
 * without the write having happened.
 */

export type ActivitiesStep =
  | { readonly reply: { readonly status: number; readonly body?: unknown; readonly raw?: string } }
  | { readonly lost: "hang" | "broken" | "cut"; readonly written: boolean };

export interface ActivitiesRequest {
  readonly method: string;
  readonly path: string;
  readonly query: Record<string, string>;
  readonly authorization: string;
  readonly contentType: string;
  readonly redirect: string | undefined;
  readonly rawBody: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly body: any;
}

export interface FakeFile {
  id: string;
  kind: "image" | "attachment";
  name: string;
  type: string;
  size: number;
  uploadedAt: string;
  uploadedByGuest: boolean;
  status: "pending" | "stored";
  declaredAtCreate: boolean;
}

export interface FakeTicket {
  id: string;
  projectId: string;
  ownerGuestId: string;
  title: string;
  description: Record<string, unknown> | null;
  state: "open" | "in_progress" | "done";
  createdAt: string;
  /** When it was written here, which the one-hour window is read from. */
  openedMs: number;
  /** No Operai author: opened through this route. */
  byService: boolean;
  files: FakeFile[];
}

export const activities = {
  requests: [] as ActivitiesRequest[],
  script: [] as ActivitiesStep[],
  tickets: new Map<string, FakeTicket>(),
  /** The ids of the files whose bytes reached the bucket. */
  arrived: new Set<string>(),
  /** The `task_assigned` notifications, one per creation. */
  assigned: [] as { ticketId: string; assigneeUserId: string }[],
};

export function resetActivitiesFake(): void {
  activities.requests = [];
  activities.script = [];
  activities.tickets = new Map();
  activities.arrived = new Set();
  activities.assigned = [];
}

/** The browser's upload: the object is in the bucket. */
export const arrive = (fileId: string): void => void activities.arrived.add(fileId);

/** A ticket as if it had been there already: a colleague's (`byService` false), a started one, one with files. */
export function seedTicket(
  over: Partial<FakeTicket> & Pick<FakeTicket, "projectId" | "ownerGuestId">,
): FakeTicket {
  const ticket: FakeTicket = {
    id: crypto.randomUUID(),
    title: "A ticket",
    description: null,
    state: "open",
    createdAt: "2026-12-23T10:00:00.000Z",
    openedMs: Date.now(),
    byService: false,
    files: [],
    ...over,
  };
  activities.tickets.set(ticket.id, ticket);
  return ticket;
}

/** A file of a seeded ticket: stored and uploaded by a guest, unless said otherwise. */
export const fakeFile = (over: Partial<FakeFile> = {}): FakeFile => ({
  id: crypto.randomUUID(),
  kind: "attachment",
  name: "log.pdf",
  type: "application/pdf",
  size: 3,
  uploadedAt: "2026-12-23T10:00:00.000Z",
  uploadedByGuest: true,
  status: "stored",
  declaredAtCreate: false,
  ...over,
});

const HOUR_MS = 60 * 60 * 1000;

const uploadFor = (fileId: string) => ({
  fileId,
  url: "http://bucket.test/activities",
  fields: { key: `tasks/${fileId}` },
  expiresAt: "2026-12-23T10:01:00.000Z",
});

const problemOf = (status: number, code: string, extras: Record<string, unknown> = {}): Response =>
  Response.json({ ...extras, type: `https://httpstatuses.com/${status}`, status, detail: "activities-api's own words", code }, { status });

const invalid = (field: string) => problemOf(400, "validation_failed", { field });
const ticketNotFound = () => problemOf(404, "ticket_not_found");

/** activities-api's `IdParams` and `idText`: 1 to 64 characters, no NUL. */
const readable = (id: string) => id.length >= 1 && id.length <= 64 && !id.includes("\u0000");

/** A document with no text and no image is no description. */
const hasContent = (node: unknown): boolean => {
  const { type, text, content } = (node ?? {}) as { type?: unknown; text?: unknown; content?: unknown };
  if (type === "image" || (typeof text === "string" && text.trim() !== "")) return true;
  return Array.isArray(content) && content.some(hasContent);
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function storedDescription(sent: any): Record<string, unknown> | null {
  if (sent === undefined) return null;
  const doc =
    typeof sent.text === "string"
      ? {
          type: "doc",
          content: (sent.text as string)
            .replace(/\r\n/g, "\n")
            .split("\n")
            .map((line) => (line === "" ? { type: "paragraph" } : { type: "paragraph", content: [{ type: "text", text: line }] })),
        }
      : sent;
  return hasContent(doc) ? doc : null;
}

const stateOfFile = ({ status: _status, declaredAtCreate: _declared, ...file }: FakeFile) => file;

const summaryOf = (ticket: FakeTicket) => ({
  id: ticket.id,
  title: ticket.title,
  state: ticket.state,
  createdAt: ticket.createdAt,
  ownerGuestId: ticket.ownerGuestId,
});

const ticketOf = (ticket: FakeTicket) => ({
  ...summaryOf(ticket),
  description: ticket.description,
  files: ticket.files.filter((file) => file.status === "stored").map(stateOfFile),
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function put(id: string, body: any): Response {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return invalid("id");
  const title = String(body.title).trim();
  if (title.length < 1 || title.length > 200) return invalid("title");
  const description = storedDescription(body.description);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const declared: any[] = body.files ?? [];

  const existing = activities.tickets.get(id);
  if (existing) {
    const own = new Map(existing.files.map((file) => [file.id, file]));
    const same =
      existing.projectId === body.projectId &&
      existing.ownerGuestId === body.ownerGuestId &&
      existing.byService &&
      existing.title === title &&
      isDeepStrictEqual(existing.description, description) &&
      declared.every((file) => own.has(file.fileId));
    if (!same) return problemOf(409, "id_taken");
    const firstHour = Date.now() - existing.openedMs < HOUR_MS;
    const uploads = declared
      .map((file) => own.get(file.fileId)!)
      .filter((file) => firstHour && file.status === "pending" && file.declaredAtCreate)
      .map((file) => uploadFor(file.id));
    return Response.json({ ticket: ticketOf(existing), uploads }, { status: 200 });
  }

  const inUse = new Set([...activities.tickets.values()].flatMap((ticket) => ticket.files.map((file) => file.id)));
  if (declared.some((file) => inUse.has(file.fileId))) return problemOf(409, "id_taken");
  const ticket = seedTicket({
    id,
    projectId: body.projectId,
    ownerGuestId: body.ownerGuestId,
    title,
    description,
    byService: true,
    files: declared.map((file) =>
      fakeFile({ id: file.fileId, kind: file.kind, name: file.name, type: file.type, size: file.size, status: "pending", declaredAtCreate: true }),
    ),
  });
  activities.assigned.push({ ticketId: id, assigneeUserId: body.assigneeUserId });
  return Response.json({ ticket: ticketOf(ticket), uploads: declared.map((file) => uploadFor(file.fileId)) }, { status: 201 });
}

/** Newest first: creation time then id, both descending; the cursor is where a page ended. */
function list(query: URLSearchParams): Response {
  const projectId = query.get("projectId");
  if (!projectId || !readable(projectId)) return invalid("projectId");
  const state = query.get("state");
  if (state !== null && state !== "open" && state !== "done") return invalid("state");
  const limit = Number(query.get("limit") ?? "50");
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) return invalid("limit");
  const cursor = query.get("cursor");
  const after = cursor === null ? null : /^([^|]+)\|(.+)$/.exec(Buffer.from(cursor, "base64url").toString("utf8"));
  if (cursor !== null && !after) return invalid("cursor");

  const key = (ticket: FakeTicket) => `${ticket.createdAt}|${ticket.id}`;
  const rows = [...activities.tickets.values()]
    .filter((ticket) => ticket.projectId === projectId)
    .filter((ticket) => state === null || (ticket.state === "done") === (state === "done"))
    .filter((ticket) => !after || key(ticket) < after[0])
    .sort((a, b) => (key(a) < key(b) ? 1 : -1));
  const page = rows.slice(0, limit);
  const nextCursor = rows.length > limit ? Buffer.from(key(page.at(-1)!), "utf8").toString("base64url") : null;
  return Response.json({ items: page.map(summaryOf), nextCursor });
}

/** The ticket of the named project, or the answer that says there is none. */
function find(id: string, query: URLSearchParams): FakeTicket | Response {
  if (!readable(id)) return invalid("id");
  const projectId = query.get("projectId");
  if (!projectId || !readable(projectId)) return invalid("projectId");
  const ticket = activities.tickets.get(id);
  return ticket && ticket.projectId === projectId ? ticket : ticketNotFound();
}

function download(id: string, fileId: string, query: URLSearchParams): Response {
  if (!readable(fileId)) return invalid("fileId");
  const ticket = find(id, query);
  if (ticket instanceof Response) return ticket;
  if (!ticket.files.some((file) => file.id === fileId && file.status === "stored")) return problemOf(404, "file_not_found");
  return Response.json({
    url: `http://bucket.test/activities/activities/${id}/${fileId}?X-Amz-Signature=fake`,
    expiresAt: "2026-12-23T10:01:00.000Z",
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sent = any;

/** The ticket a write is for, by its owner: the refusals every write shares. */
function owned(id: string, body: Sent): FakeTicket | Response {
  const ticket = activities.tickets.get(id);
  if (!ticket || ticket.projectId !== body.projectId) return ticketNotFound();
  return ticket.ownerGuestId === body.actingGuestId ? ticket : problemOf(403, "owner_only");
}

const notOpen = () => problemOf(409, "ticket_not_open");
const fileNotFound = () => problemOf(404, "file_not_found");

function patch(id: string, body: Sent): Response {
  const ticket = owned(id, body);
  if (ticket instanceof Response) return ticket;
  if (ticket.state !== "open") return notOpen();
  if (body.title !== undefined) {
    const title = String(body.title).trim();
    if (title.length < 1 || title.length > 200) return invalid("title");
    ticket.title = title;
  }
  if (body.description !== undefined) ticket.description = storedDescription(body.description);
  return Response.json(ticketOf(ticket));
}

function addFile(id: string, body: Sent): Response {
  const ticket = owned(id, body);
  if (ticket instanceof Response) return ticket;
  if (ticket.state !== "open") return notOpen();
  if (ticket.files.length >= 20) return problemOf(409, "too_many_files", { max: 20 });
  const { fileId, kind, name, type, size } = body.file;
  if ([...activities.tickets.values()].some((other) => other.files.some((file) => file.id === fileId))) return problemOf(409, "id_taken");
  ticket.files.push(fakeFile({ id: fileId, kind, name, type, size, status: "pending" }));
  return Response.json(uploadFor(fileId), { status: 201 });
}

function fileWrite(method: string, id: string, fileId: string, step: string | undefined, body: Sent): Response {
  const ticket = owned(id, body);
  if (ticket instanceof Response) return ticket;
  const file = ticket.files.find((each) => each.id === fileId);
  const firstHour = Date.now() - ticket.openedMs < HOUR_MS;
  if (method === "DELETE") {
    if (ticket.state !== "open") return notOpen();
    if (!file) return fileNotFound();
    if (!file.uploadedByGuest) return problemOf(403, "not_uploader");
    if (file.kind === "image" && JSON.stringify(ticket.description ?? {}).includes(fileId)) return problemOf(409, "image_in_use");
    ticket.files = ticket.files.filter((each) => each !== file);
    return new Response(null, { status: 204 });
  }
  if (step === "upload") {
    if (!file?.declaredAtCreate) return fileNotFound();
    if (file.status === "stored") return problemOf(409, "already_stored");
    return firstHour ? Response.json(uploadFor(fileId)) : problemOf(409, "upload_expired");
  }
  const declared = file?.declaredAtCreate === true;
  if (declared && file.status === "pending" && !firstHour) return problemOf(409, "upload_expired");
  if (!(declared && firstHour) && ticket.state !== "open") return notOpen();
  if (!file) return fileNotFound();
  if (!file.uploadedByGuest) return problemOf(403, "not_uploader");
  if (file.status !== "stored") {
    if (!activities.arrived.has(fileId)) return problemOf(409, "upload_missing");
    file.status = "stored";
  }
  return Response.json(stateOfFile(file));
}

function write(method: string, path: string, body: Sent): Response | null {
  const match = /^\/system\/v1\/desk-tickets\/([^/]+)(?:\/files(?:\/([^/]+)(?:\/(confirm|upload))?)?)?$/.exec(path);
  if (!match) return null;
  const [id, fileId] = [match[1]!, match[2]].map((part) => (part === undefined ? undefined : decodeURIComponent(part))) as [string, string?];
  const step = match[3];
  const files = path.includes("/files");
  if (method === "PATCH" && !files) return patch(id, body);
  if (method === "POST" && files && fileId === undefined) return addFile(id, body);
  if (method === "POST" && fileId !== undefined && step !== undefined) return fileWrite(method, id, fileId, step, body);
  if (method === "DELETE" && fileId !== undefined && step === undefined) return fileWrite(method, id, fileId, step, body);
  return null;
}

function route(method: string, url: URL, body: unknown): Response {
  if (method === "PATCH" || method === "POST" || method === "DELETE") {
    return write(method, url.pathname, body) ?? Response.json({ status: 404 }, { status: 404 });
  }
  const match = /^\/system\/v1\/desk-tickets(?:\/([^/]+)(?:\/files\/([^/]+)\/url)?)?$/.exec(url.pathname);
  if (match) {
    const [id, fileId] = [match[1], match[2]].map((part) => (part === undefined ? undefined : decodeURIComponent(part)));
    if (method === "PUT" && id !== undefined && fileId === undefined) return put(id, body);
    if (method === "GET") {
      if (id === undefined) return list(url.searchParams);
      if (fileId !== undefined) return download(id, fileId, url.searchParams);
      const ticket = find(id, url.searchParams);
      return ticket instanceof Response ? ticket : Response.json(ticketOf(ticket));
    }
  }
  return Response.json({ status: 404 }, { status: 404 });
}

export async function fakeActivities(url: URL, init: RequestInit | undefined, serviceJwt: string): Promise<Response> {
  const headers = new Headers(init?.headers);
  const rawBody = typeof init?.body === "string" ? init.body : "";
  const request: ActivitiesRequest = {
    method: init?.method ?? "GET",
    path: url.pathname,
    query: Object.fromEntries(url.searchParams),
    authorization: headers.get("Authorization") ?? "",
    contentType: headers.get("Content-Type") ?? "",
    redirect: init?.redirect,
    rawBody,
    body: rawBody ? JSON.parse(rawBody) : undefined,
  };
  activities.requests.push(request);

  const serve = (): Response => {
    if (request.authorization !== `Bearer ${serviceJwt}`) return Response.json({ status: 401 }, { status: 401 });
    return route(request.method, url, request.body);
  };

  const step = activities.script.shift();
  if (!step) return serve();
  if ("reply" in step) {
    const { status, body, raw } = step.reply;
    return raw !== undefined ? new Response(raw, { status }) : Response.json(body ?? { status }, { status });
  }
  if (step.written) serve();
  if (step.lost === "cut") {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"ticket":'));
        controller.error(new TypeError("The socket connection was closed unexpectedly"));
      },
    });
    return new Response(body, { status: 201 });
  }
  if (step.lost === "broken") throw new TypeError("The socket connection was closed unexpectedly");
  return new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal;
    if (!signal) return reject(new Error("the fake activities-api was called without a deadline"));
    signal.addEventListener("abort", () => reject(signal.reason));
  });
}
