/**
 * Opening a ticket for a guest (specs/20261221-service-desk T4; AC-6.5, AC-6.6, R-N1, ADR on guest identity).
 * Everything runs through the assembled app, the REAL host client and the HTTP host stub: the guest's standing comes from the host's `related`.
 */
import { beforeEach, describe, expect, it } from "bun:test";
import { RESOLVE_TIMEOUT_MS } from "../hosts/client";
import { call, db, hosts, makeCompany, makeProject, resetWorld } from "../test-support/world";

beforeEach(resetWorld);

const GINA_EMAIL = "sentinel.gina@guest-sentinel.example";
const GINA_NAME = "Sentinel Gina Name";

const guest = (parentId: string, state: "listed" | "removed" | "erased" = "listed", id = "g1", name: string | null = GINA_NAME) =>
  hosts.projects.setRelated({
    type: "guest",
    id,
    parentId,
    label: name ?? "Former guest",
    href: null,
    guest: { state, name, email: state === "erased" ? null : GINA_EMAIL },
  });

const open = (projectId: string, body: Record<string, unknown> = {}, as: "manager" | "pm" | "viewer" = "manager") =>
  call("POST", "/activities", { as, body: { type: "task", subject: "Printer does not print", projectId, ...body } });

describe("a colleague opens a ticket for a listed guest (AC-6.5)", () => {
  it("201 with the mark, the caller as author and as assignee, and the stored guest id", async () => {
    const project = makeProject();
    guest(project.id);
    const res = await open(project.id, { ticketOwnerGuestId: "g1" });
    expect(res.status).toBe(201);
    expect(res.json).toMatchObject({
      type: "task",
      kind: "operational",
      project: { id: project.id },
      author: { id: "user-manager" },
      task: { assignee: { id: "user-manager" } },
      ticket: { owner: { guestId: "g1", state: "listed", name: GINA_NAME, email: GINA_EMAIL } },
    });
    const row = await db.activity.findUniqueOrThrow({ where: { id: res.json.id } });
    expect(row.ticketGuestId).toBe("g1");
    expect(row.authorUserId).toBe("user-manager");
    expect(row.assigneeUserId).toBe("user-manager");
  });

  it("is asked of the host AS THE CALLER, under that project", async () => {
    const project = makeProject();
    guest(project.id);
    await open(project.id, { ticketOwnerGuestId: "g1" });
    const asked = hosts.projects.resolves.filter((r) => r.body.related?.guest?.includes("g1"));
    expect(asked.length).toBeGreaterThan(0);
    expect(asked[0]!.body.ids).toEqual([project.id]);
  });

  it("a ticket without the member is an ordinary task: no mark", async () => {
    const project = makeProject();
    const res = await open(project.id);
    expect(res.status).toBe(201);
    expect(res.json.ticket).toBeNull();
    expect((await db.activity.findUniqueOrThrow({ where: { id: res.json.id } })).ticketGuestId).toBeNull();
  });

  it("an explicit assignee still follows the project's rule", async () => {
    const project = makeProject();
    guest(project.id);
    const ok = await open(project.id, { ticketOwnerGuestId: "g1", assigneeUserId: "user-pm" });
    expect(ok.status).toBe(201);
    expect(ok.json.task.assignee.id).toBe("user-pm");
    const refused = await open(project.id, { ticketOwnerGuestId: "g1", assigneeUserId: "user-viewer" });
    expect(refused.status).toBe(422);
    expect(refused.json.code).toBe("assignee_not_on_project");
    expect(await db.activity.count()).toBe(1);
  });

  it("a caller who may not create tasks is refused as for any task, and learns nothing of the guest", async () => {
    const project = makeProject();
    guest(project.id);
    const res = await open(project.id, { ticketOwnerGuestId: "g1" }, "viewer");
    expect(res.status).toBe(403);
    expect(res.json.code).toBe("forbidden");
    expect(JSON.stringify(res.json)).not.toContain(GINA_EMAIL);
    expect(await db.activity.count()).toBe(0);
  });
});

describe("a guest who is not on the desk is refused, and nothing is written (AC-6.5)", () => {
  for (const state of ["removed", "erased"] as const) {
    it(`${state} → 422 guest_not_on_desk`, async () => {
      const project = makeProject();
      guest(project.id, state);
      const res = await open(project.id, { ticketOwnerGuestId: "g1" });
      expect(res.status).toBe(422);
      expect(res.json).toMatchObject({ code: "guest_not_on_desk", field: "ticketOwnerGuestId" });
      expect(await db.activity.count()).toBe(0);
    });
  }

  it("an id the host does not answer (omitted) → 422 guest_not_on_desk", async () => {
    const project = makeProject();
    const res = await open(project.id, { ticketOwnerGuestId: "nobody" });
    expect(res.status).toBe(422);
    expect(res.json.code).toBe("guest_not_on_desk");
    expect(await db.activity.count()).toBe(0);
  });

  it("R-N1: listed under ANOTHER project is not listed here; the item is picked by its project", async () => {
    const a = makeProject("A");
    const b = makeProject("B");
    guest(a.id, "listed");
    guest(b.id, "removed");
    expect((await open(a.id, { ticketOwnerGuestId: "g1" })).status).toBe(201);
    const refused = await open(b.id, { ticketOwnerGuestId: "g1" });
    expect(refused.status).toBe(422);
    expect(refused.json.code).toBe("guest_not_on_desk");
    // The other way round: listed only on B, asked on A.
    const c = makeProject("C");
    const d = makeProject("D");
    guest(d.id, "listed", "g2");
    const wrong = await open(c.id, { ticketOwnerGuestId: "g2" });
    expect(wrong.status).toBe(422);
    expect(wrong.json.code).toBe("guest_not_on_desk");
  });

  it("no refusal names the guest: no address and no name in the body", async () => {
    const project = makeProject();
    guest(project.id, "removed");
    const res = await open(project.id, { ticketOwnerGuestId: "g1" });
    const text = JSON.stringify(res.json);
    expect(text).not.toContain(GINA_EMAIL);
    expect(text).not.toContain(GINA_NAME);
  });
});

describe("where the member does not apply", () => {
  it("a CRM activity (company) → 422 field_not_allowed, and the host is not asked for a guest", async () => {
    const company = makeCompany();
    const res = await call("POST", "/activities", {
      as: "consultant",
      body: { type: "task", subject: "Call back", companyId: company.id, ticketOwnerGuestId: "g1" },
    });
    expect(res.status).toBe(422);
    expect(res.json).toMatchObject({ code: "field_not_allowed", field: "ticketOwnerGuestId" });
    expect(await db.activity.count()).toBe(0);
    expect(hosts.crm.resolves.length + hosts.projects.resolves.length).toBe(0);
  });

  it("a project activity that is not a task → 422 field_not_allowed, no host call", async () => {
    const project = makeProject();
    guest(project.id);
    const res = await open(project.id, { type: "note", ticketOwnerGuestId: "g1" });
    expect(res.status).toBe(422);
    // A project takes tasks only, so the type itself may be the first refusal; either way nothing is written and no guest is asked.
    expect(["field_not_allowed", "type_not_allowed"]).toContain(res.json.code);
    expect(await db.activity.count()).toBe(0);
    expect(hosts.projects.resolves.some((r) => r.body.related?.guest)).toBe(false);
  });

  it("an empty or over-long id is a validation failure", async () => {
    const project = makeProject();
    expect((await open(project.id, { ticketOwnerGuestId: "" })).status).toBe(422);
    expect((await open(project.id, { ticketOwnerGuestId: "x".repeat(65) })).status).toBe(422);
    expect(await db.activity.count()).toBe(0);
  });
});

describe("the host cannot answer", () => {
  it("down → 503 host_unavailable, nothing written", async () => {
    const project = makeProject();
    guest(project.id);
    hosts.projects.mode = { status: 500 };
    const res = await open(project.id, { ticketOwnerGuestId: "g1" });
    expect(res.status).toBe(503);
    expect(res.json.code).toBe("host_unavailable");
    expect(await db.activity.count()).toBe(0);
  });

  it("a timeout → 503 host_unavailable", async () => {
    const project = makeProject();
    guest(project.id);
    hosts.projects.mode = { delayMs: RESOLVE_TIMEOUT_MS + 300 };
    const res = await open(project.id, { ticketOwnerGuestId: "g1" });
    expect(res.status).toBe(503);
    expect(res.json.code).toBe("host_unavailable");
    expect(await db.activity.count()).toBe(0);
  });
});

describe("the mark never changes (AC-6.6)", () => {
  it("PATCH with ticketOwnerGuestId → 422, on a ticket and on a plain task, and nothing changes", async () => {
    const project = makeProject();
    guest(project.id);
    guest(project.id, "listed", "g2", "Other");
    const ticket = (await open(project.id, { ticketOwnerGuestId: "g1" })).json;
    const plain = (await open(project.id)).json;
    for (const id of [ticket.id, plain.id]) {
      const res = await call("PATCH", `/activities/${id}`, { as: "manager", body: { ticketOwnerGuestId: "g2" } });
      expect(res.status).toBe(422);
    }
    const nulling = await call("PATCH", `/activities/${ticket.id}`, { as: "manager", body: { ticketOwnerGuestId: null } });
    expect(nulling.status).toBe(422);
    expect((await db.activity.findUniqueOrThrow({ where: { id: ticket.id } })).ticketGuestId).toBe("g1");
    expect((await db.activity.findUniqueOrThrow({ where: { id: plain.id } })).ticketGuestId).toBeNull();
  });

  it("the database refuses both directions (the second wall)", async () => {
    const project = makeProject();
    guest(project.id);
    const ticket = (await open(project.id, { ticketOwnerGuestId: "g1" })).json;
    const plain = (await open(project.id)).json;
    await expect((async () => { await db.activity.update({ where: { id: ticket.id }, data: { ticketGuestId: null } }); })()).rejects.toThrow(/activity_ticket_mark_immutable/);
    await expect((async () => { await db.activity.update({ where: { id: ticket.id }, data: { ticketGuestId: "g2" } }); })()).rejects.toThrow(/activity_ticket_mark_immutable/);
    await expect((async () => { await db.activity.update({ where: { id: plain.id }, data: { ticketGuestId: "g1" } }); })()).rejects.toThrow(/activity_ticket_mark_immutable/);
  });
});
