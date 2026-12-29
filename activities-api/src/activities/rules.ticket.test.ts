/**
 * AC-6.4 (specs/20261221-service-desk T4): who may read, edit, reassign, start, stop, mark done, reopen or delete a ticket is exactly who may do so
 * for any project task (specs/20261110-activities US-3, US-10). The same actions run on a plain task and on a ticket, for every persona, and the
 * two answers must be equal; the matrix must also contain both allowed and refused outcomes, so it cannot pass by refusing everything.
 *
 * specs/20261221-service-desk-portal T3: the matrix runs twice, on a ticket a colleague opened and on one with a NULL AUTHOR (opened by a
 * guest or an application). The null author is written to the row directly: no user route can produce one.
 */
import { beforeEach, describe, expect, it } from "bun:test";
import { call, db, hosts, makeProject, resetWorld, type PersonaName } from "../test-support/world";

beforeEach(resetWorld);

const PERSONAS: PersonaName[] = ["manager", "alice", "pm", "member", "viewer", "outsider"];

async function pair(projectId: string) {
  hosts.projects.setRelated({
    type: "guest",
    id: "g1",
    parentId: projectId,
    label: "Gina",
    href: null,
    guest: { state: "listed", name: "Gina", email: "gina@guest.example" },
  });
  const make = async (extra: Record<string, unknown>) => {
    const res = await call("POST", "/activities", {
      as: "manager",
      body: { type: "task", subject: "Printer", projectId, assigneeUserId: "user-pm", ...extra },
    });
    expect(res.status).toBe(201);
    return res.json.id as string;
  };
  const ids = { task: await make({}), ticket: await make({ ticketOwnerGuestId: "g1" }) };
  if (opener === "guest") await db.activity.update({ where: { id: ids.ticket }, data: { authorUserId: null } });
  return ids;
}

/** Who opened the ticket of the pair: set by the running `describe`. */
let opener: "colleague" | "guest" = "colleague";

type Step = { name: string; run: (id: string, as: PersonaName) => Promise<{ status: number; json: { code?: string } | undefined }> };

const steps: Step[] = [
  { name: "read", run: (id, as) => call("GET", `/tasks?kind=operational&assignee=all`, { as }).then((r) => ({ status: r.status, json: r.json })) },
  { name: "edit", run: (id, as) => call("PATCH", `/activities/${id}`, { as, body: { subject: "Renamed" } }) },
  { name: "reassign", run: (id, as) => call("PATCH", `/activities/${id}`, { as, body: { assigneeUserId: "user-member" } }) },
  { name: "start", run: (id, as) => call("POST", `/activities/${id}/start`, { as }) },
  { name: "stop", run: (id, as) => call("POST", `/activities/${id}/stop`, { as }) },
  { name: "complete", run: (id, as) => call("POST", `/activities/${id}/complete`, { as }) },
  { name: "reopen", run: (id, as) => call("POST", `/activities/${id}/reopen`, { as }) },
  { name: "delete", run: (id, as) => call("DELETE", `/activities/${id}`, { as }) },
];

describe.each(["colleague", "guest"] as const)("a ticket opened by a %s answers as a project task, action by action (AC-6.4)", (by) => {
  beforeEach(() => {
    opener = by;
  });

  for (const step of steps.filter((s) => s.name !== "read" && s.name !== "delete")) {
    it(`${step.name}: the same status and code for every persona`, async () => {
      const project = makeProject();
      const outcomes: Array<{ as: PersonaName; task: number; ticket: number }> = [];
      for (const as of PERSONAS) {
        const { task, ticket } = await pair(project.id);
        const a = await step.run(task, as);
        const b = await step.run(ticket, as);
        expect({ as, status: b.status, code: b.json?.code }).toEqual({ as, status: a.status, code: a.json?.code });
        outcomes.push({ as, task: a.status, ticket: b.status });
      }
      // Not vacuous: some persona may, some may not.
      expect(outcomes.some((o) => o.ticket >= 200 && o.ticket < 300)).toBe(true);
      expect(outcomes.some((o) => o.ticket === 403 || o.ticket === 404)).toBe(true);
    });
  }

  it("delete: the same status for every persona, and only an allowed one removes the row", async () => {
    const project = makeProject();
    const outcomes: number[] = [];
    for (const as of PERSONAS) {
      const { task, ticket } = await pair(project.id);
      const a = await step_delete(task, as);
      const b = await step_delete(ticket, as);
      expect(b).toBe(a);
      outcomes.push(b);
      expect(await db.activity.count({ where: { id: ticket } })).toBe(b === 204 ? 0 : 1);
    }
    expect(outcomes).toContain(204);
    expect(outcomes.some((s) => s === 403 || s === 404)).toBe(true);
  });

  it("read: every persona sees a ticket exactly when they see a task, with the same `may` flags", async () => {
    const project = makeProject();
    const { task, ticket } = await pair(project.id);
    for (const as of PERSONAS) {
      const res = await call("GET", `/activities?projectId=${project.id}`, { as });
      if (res.status !== 200) {
        expect(res.status).toBe(404);
        continue;
      }
      const byId = new Map<string, { may: unknown; task: { assignee: unknown } }>(res.json.items.map((i: { id: string; may: unknown; task: { assignee: unknown } }) => [i.id, i]));
      expect(byId.get(ticket)?.may).toEqual(byId.get(task)?.may);
      expect(byId.has(ticket)).toBe(byId.has(task));
    }
    expect((await db.activity.findUniqueOrThrow({ where: { id: ticket } })).authorUserId).toBe(by === "guest" ? null : "user-manager");
  });

  it("start then complete then reopen by the assignee: a ticket follows the task's lifecycle", async () => {
    const project = makeProject();
    const { ticket } = await pair(project.id);
    expect((await call("POST", `/activities/${ticket}/start`, { as: "pm" })).status).toBe(200);
    const done = await call("POST", `/activities/${ticket}/complete`, { as: "pm" });
    expect(done.status).toBe(200);
    expect(done.json.task.completedAt).not.toBeNull();
    expect(done.json.ticket.owner.guestId).toBe("g1");
    const reopened = await call("POST", `/activities/${ticket}/reopen`, { as: "pm" });
    expect(reopened.status).toBe(200);
    expect(reopened.json.task.completedAt).toBeNull();
    expect(reopened.json.ticket.owner.guestId).toBe("g1");
  });
});

const step_delete = async (id: string, as: PersonaName) => (await call("DELETE", `/activities/${id}`, { as })).status;
