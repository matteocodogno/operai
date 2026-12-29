/**
 * A ticket in the activity view (specs/20261221-service-desk T3; AC-6.1, AC-6.3, AC-1.8, AC-2.7, R-N1, R-D34).
 * Everything runs through the assembled app, the REAL host client and the HTTP host stub: the owner comes from the host's `related`.
 */
import { beforeEach, describe, expect, it } from "bun:test";
import { call, db, hosts, makeCompany, makeProject, resetWorld } from "../test-support/world";
import { useFakeStorage } from "../test-support/storage";

beforeEach(resetWorld);

const GINA_EMAIL = "sentinel.gina@guest-sentinel.example";
const GINA_NAME = "Sentinel Gina Name";

const listed = (parentId: string, name: string | null = GINA_NAME, state: "listed" | "removed" | "erased" = "listed", id = "g1") =>
  hosts.projects.setRelated({
    type: "guest",
    id,
    parentId,
    label: name ?? "Former guest",
    href: null,
    guest: { state, name, email: state === "erased" ? null : GINA_EMAIL },
  });

let n = 0;
const task = (projectId: string, over: { ticketGuestId?: string | null; assignee?: string } = {}) =>
  db.activity.create({
    data: {
      kind: "operational",
      type: "task",
      hostApp: "projects",
      hostType: "project",
      hostId: projectId,
      subject: `Task ${++n}`,
      occurredAt: new Date("2026-12-01T09:00:00Z"),
      authorUserId: "user-manager",
      assigneeUserId: over.assignee ?? "user-alice",
      ticketGuestId: over.ticketGuestId ?? null,
    },
  });

const board = (projectId: string) => call("GET", `/tasks?projectId=${projectId}`);
const askedProjects = () => hosts.projects.resolves.filter((r) => r.body.ids.length > 0);

describe("ticket on the project board and in My tasks (AC-6.1, AC-6.3)", () => {
  it("a ticket carries its owner from the host's related; a plain task and a CRM activity carry null", async () => {
    const project = makeProject();
    listed(project.id);
    const ticket = await task(project.id, { ticketGuestId: "g1" });
    const plain = await task(project.id);
    const res = await board(project.id);
    expect(res.status).toBe(200);
    const byId = new Map<string, { ticket: unknown }>(res.json.items.map((i: { id: string; ticket: unknown }) => [i.id, i]));
    expect(byId.get(ticket.id)!.ticket).toEqual({ owner: { guestId: "g1", state: "listed", name: GINA_NAME, email: GINA_EMAIL } });
    expect(byId.get(plain.id)!.ticket).toBeNull();

    const company = makeCompany();
    const note = await db.activity.create({
      data: { kind: "pre_sales", type: "note", hostApp: "crm", hostType: "company", hostId: company.id, subject: "n", occurredAt: new Date(), authorUserId: "user-alice" },
    });
    const crm = await call("GET", `/activities?companyId=${company.id}`);
    expect(crm.json.items.find((i: { id: string }) => i.id === note.id).ticket).toBeNull();
  });

  it("is on My tasks (`/tasks?kind=all&assignee=me`) too", async () => {
    const project = makeProject();
    listed(project.id);
    await task(project.id, { ticketGuestId: "g1" });
    const res = await call("GET", "/tasks?kind=all&assignee=me");
    expect(res.status).toBe(200);
    expect(res.json.items[0].ticket.owner).toMatchObject({ guestId: "g1", state: "listed", name: GINA_NAME });
  });

  it("one guest on two projects, two tickets, one request: ONE projects call, each ticket its own desk's name (R-N1)", async () => {
    const a = makeProject("A");
    const b = makeProject("B");
    listed(a.id, "Gina on A");
    listed(b.id, "Gina on B");
    const ta = await task(a.id, { ticketGuestId: "g1" });
    const tb = await task(b.id, { ticketGuestId: "g1" });
    const res = await call("GET", "/tasks?kind=operational&assignee=me");
    expect(res.status).toBe(200);
    const named = Object.fromEntries(res.json.items.map((i: { id: string; ticket: { owner: { name: string } } }) => [i.id, i.ticket.owner.name]));
    expect(named).toEqual({ [ta.id]: "Gina on A", [tb.id]: "Gina on B" });
    const asked = askedProjects();
    expect(asked).toHaveLength(1);
    expect([...asked[0]!.body.ids].sort()).toEqual([a.id, b.id].sort());
    expect(asked[0]!.body.related).toEqual({ guest: ["g1"] });
  });

  it("a host that omits the guest answers state `unknown`, with no name and no email", async () => {
    const project = makeProject();
    await task(project.id, { ticketGuestId: "g1" });
    const res = await board(project.id);
    expect(res.json.items[0].ticket).toEqual({ owner: { guestId: "g1", state: "unknown", name: null, email: null } });
  });

  it("an erased guest keeps the ticket, with no name and no email", async () => {
    const project = makeProject();
    listed(project.id, null, "erased");
    await task(project.id, { ticketGuestId: "g1" });
    const res = await board(project.id);
    expect(res.json.items[0].ticket.owner).toEqual({ guestId: "g1", state: "erased", name: null, email: null });
  });
});

describe("a removed guest or an inactive desk changes nothing on the ticket (AC-1.8, AC-2.7)", () => {
  it("state `removed`: the ticket is still listed, same mark, label and fields", async () => {
    const project = makeProject();
    listed(project.id);
    const ticket = await task(project.id, { ticketGuestId: "g1" });
    const before = (await board(project.id)).json.items[0];
    hosts.projects.reset();
    hosts.projects.setEntity(project.id, {
      label: project.name,
      href: `/projects/${project.id}`,
      assignees: ["user-pm"],
      may: { write: false, manage: false },
      mayFor: { "user-alice": { write: true, manage: true } },
    });
    listed(project.id, GINA_NAME, "removed");
    const res = await board(project.id);
    expect(res.json.items).toHaveLength(1);
    const after = res.json.items[0];
    expect(after.id).toBe(ticket.id);
    expect(after.ticket).toEqual({ owner: { guestId: "g1", state: "removed", name: GINA_NAME, email: GINA_EMAIL } });
    const { ticket: _a, ...beforeRest } = before;
    const { ticket: _b, ...afterRest } = after;
    expect(afterRest).toEqual(beforeRest);
  });
});

describe("the lookup by id withholds the owner's name and email (R-D34)", () => {
  it("answers {guestId, state, name: null, email: null}, no sentinel in the raw body, no extra resolve call", async () => {
    const project = makeProject();
    listed(project.id);
    const ticket = await task(project.id, { ticketGuestId: "g1" });
    const plain = await task(project.id);

    const res = await fetchRaw(`/activities?ids=${ticket.id},${plain.id}`);
    expect(res.status).toBe(200);
    expect(res.text).not.toContain(GINA_NAME);
    expect(res.text).not.toContain(GINA_EMAIL);
    expect(res.text).not.toContain("sentinel");
    const items = new Map<string, { ticket: unknown }>(JSON.parse(res.text).items.map((i: { id: string; ticket: unknown }) => [i.id, i]));
    expect(items.get(ticket.id)!.ticket).toEqual({ owner: { guestId: "g1", state: "listed", name: null, email: null } });
    expect(items.get(plain.id)!.ticket).toBeNull();
    // The same call a lookup of plain tasks makes: one projects resolve, the guest asked inside it.
    expect(askedProjects()).toHaveLength(1);
    expect(askedProjects()[0]!.body.related).toEqual({ guest: ["g1"] });
  });

  it("the state is still the host's: a removed guest reads `removed`, a host that omits it `unknown`", async () => {
    const project = makeProject();
    listed(project.id, GINA_NAME, "removed");
    const removed = await task(project.id, { ticketGuestId: "g1" });
    const absent = await task(project.id, { ticketGuestId: "g2" });
    const res = await call("GET", `/activities?ids=${removed.id},${absent.id}`);
    const byId = new Map<string, { ticket: { owner: unknown } }>(res.json.items.map((i: { id: string; ticket: { owner: unknown } }) => [i.id, i]));
    expect(byId.get(removed.id)!.ticket.owner).toEqual({ guestId: "g1", state: "removed", name: null, email: null });
    expect(byId.get(absent.id)!.ticket.owner).toEqual({ guestId: "g2", state: "unknown", name: null, email: null });
  });

  it("the other reads still carry both: /tasks, /activities?projectId=, and the answer of a write (there is no GET /activities/{id})", async () => {
    const project = makeProject();
    listed(project.id);
    const ticket = await task(project.id, { ticketGuestId: "g1" });
    const full = { owner: { guestId: "g1", state: "listed", name: GINA_NAME, email: GINA_EMAIL } };
    expect((await call("GET", `/tasks?projectId=${project.id}`)).json.items[0].ticket).toEqual(full);
    expect((await call("GET", `/activities?projectId=${project.id}`)).json.items[0].ticket).toEqual(full);
    expect((await call("PATCH", `/activities/${ticket.id}`, { body: { subject: "Renamed" } })).json.ticket).toEqual(full);
  });
});

/** The raw body of a GET, as text, so a leak anywhere in it is seen. */
async function fetchRaw(path: string) {
  const { app } = await import("../test-support/world");
  const { bearerOf } = await import("../test-support/world");
  const res = await app.request(path, { headers: { Authorization: await bearerOf("alice") } });
  return { status: res.status, text: await res.text() };
}

// specs/20261221-service-desk-portal T3 (AC-5.1, AC-4.4): a ticket a guest or an application opened has no author, and a
// file a guest uploaded has no uploading colleague. The user routes say so; every other row reads as before.
describe("a ticket without an author and a file from a guest, on the user routes", () => {
  const guestTicket = async (projectId: string) => {
    const row = await db.activity.create({
      data: {
        kind: "operational",
        type: "task",
        hostApp: "projects",
        hostType: "project",
        hostId: projectId,
        subject: "Opened by the guest",
        occurredAt: new Date("2026-12-01T09:00:00Z"),
        authorUserId: null,
        assigneeUserId: "user-pm",
        ticketGuestId: "g1",
      },
    });
    return row.id;
  };

  const file = (activityId: string, uploader: { user: string } | { guest: string }, status: "stored" | "pending" = "stored") => {
    const id = crypto.randomUUID();
    return db.activityFile.create({
      data: {
        id,
        activityId,
        kind: "attachment",
        status,
        fileName: "log.pdf",
        contentType: "application/pdf",
        sizeBytes: 10,
        objectKey: `activities/${activityId}/${id}`,
        uploadedByUserId: "user" in uploader ? uploader.user : null,
        uploadedByGuestId: "guest" in uploader ? uploader.guest : null,
        storedAt: status === "stored" ? new Date() : null,
        createdAt: new Date("guest" in uploader ? "2026-12-01T10:00:00Z" : "2026-12-01T11:00:00Z"),
      },
    });
  };

  const fromGuest = { uploadedBy: null, uploadedByGuest: true };
  const fromColleague = { uploadedBy: { id: "user-manager", name: "Name of user-manager", status: "active" }, uploadedByGuest: false };

  it("every read answers `author: null`, `uploadedBy: null` and `uploadedByGuest: true`; the others are as before", async () => {
    const project = makeProject();
    listed(project.id);
    const id = await guestTicket(project.id);
    const guests = await file(id, { guest: "g1" });
    const colleagues = await file(id, { user: "user-manager" });
    const plain = await task(project.id);

    for (const path of [`/tasks?projectId=${project.id}`, `/activities?projectId=${project.id}`, `/activities?ids=${id},${plain.id}`]) {
      const res = await call("GET", path);
      expect(res.status).toBe(200);
      const byId = new Map<string, { author: unknown; task: { files: Record<string, unknown>[] } }>(res.json.items.map((i: { id: string }) => [i.id, i]));
      expect(byId.get(id)!.author).toBeNull();
      const files = new Map(byId.get(id)!.task.files.map((f) => [f["id"], f]));
      expect(files.get(guests.id)).toMatchObject(fromGuest);
      expect(files.get(colleagues.id)).toMatchObject(fromColleague);
      // The guest's opaque id is never sent as an uploader.
      expect(files.get(guests.id)).not.toHaveProperty("uploadedByGuestId");
      expect(byId.get(plain.id)!.author).toEqual({ id: "user-manager", name: "Name of user-manager", status: "active" });
    }
  });

  it("a write on such a ticket answers with `author: null` too", async () => {
    const project = makeProject();
    listed(project.id);
    const id = await guestTicket(project.id);
    const res = await call("PATCH", `/activities/${id}`, { as: "manager", body: { subject: "Renamed" } });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ subject: "Renamed", author: null });
    const started = await call("POST", `/activities/${id}/start`, { as: "pm" });
    expect(started.status).toBe(200);
    expect(started.json.author).toBeNull();
  });

  it("a colleague cannot confirm a guest's pending upload, and can download and delete a guest's file as any other", async () => {
    const storage = useFakeStorage();
    const project = makeProject();
    listed(project.id);
    const id = await guestTicket(project.id);
    const pending = await file(id, { guest: "g1" }, "pending");
    storage.upload(pending.objectKey, 10);
    const confirm = await call("POST", `/activities/${id}/files/${pending.id}/confirm`, { as: "manager" });
    expect(confirm.status).toBe(403);
    expect(confirm.json.code).toBe("uploader_only");
    expect((await db.activityFile.findUniqueOrThrow({ where: { id: pending.id } })).status).toBe("pending");

    const stored = await file(id, { guest: "g1" });
    expect((await call("GET", `/activities/${id}/files/${stored.id}/url`, { as: "manager" })).status).toBe(200);
    expect((await call("DELETE", `/activities/${id}/files/${stored.id}`, { as: "manager" })).status).toBe(204);
    expect(storage.deletes).toEqual([stored.objectKey]);
  });

  it("a colleague's own upload on a guest's ticket is confirmed as theirs", async () => {
    const storage = useFakeStorage();
    const project = makeProject();
    listed(project.id);
    const id = await guestTicket(project.id);
    const pending = await file(id, { user: "user-manager" }, "pending");
    storage.upload(pending.objectKey, 10);
    const confirm = await call("POST", `/activities/${id}/files/${pending.id}/confirm`, { as: "manager" });
    expect(confirm.status).toBe(200);
    expect(confirm.json).toMatchObject(fromColleague);
  });
});
