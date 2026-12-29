/**
 * `ticket=only` on the task lists (specs/20261221-service-desk T3; AC-6.1, AC-6.2).
 */
import { beforeEach, describe, expect, it } from "bun:test";
import { call, db, hosts, makeProject, resetWorld } from "../test-support/world";

beforeEach(resetWorld);

let n = 0;
const task = (projectId: string, ticketGuestId: string | null = null, subject = `Task ${++n}`) =>
  db.activity.create({
    data: {
      kind: "operational",
      type: "task",
      hostApp: "projects",
      hostType: "project",
      hostId: projectId,
      subject,
      occurredAt: new Date("2026-12-01T09:00:00Z"),
      authorUserId: "user-manager",
      assigneeUserId: "user-alice",
      ticketGuestId,
    },
  });

function seed() {
  const project = makeProject();
  hosts.projects.setRelated({
    type: "guest",
    id: "g1",
    parentId: project.id,
    label: "Gina",
    href: null,
    guest: { state: "listed", name: "Gina", email: "gina@guest.example" },
  });
  return project;
}

describe("GET /tasks?ticket=only (AC-6.2)", () => {
  it("lists the project's tickets only; without it, tasks and tickets together (AC-6.1)", async () => {
    const project = seed();
    const t1 = await task(project.id, "g1");
    const plain = await task(project.id);
    const all = await call("GET", `/tasks?projectId=${project.id}`);
    expect(all.json.items.map((i: { id: string }) => i.id).sort()).toEqual([t1.id, plain.id].sort());
    const only = await call("GET", `/tasks?projectId=${project.id}&ticket=only`);
    expect(only.status).toBe(200);
    expect(only.json.items.map((i: { id: string }) => i.id)).toEqual([t1.id]);
    expect(only.json.total).toBe(1);
  });

  it("narrows My tasks too", async () => {
    const project = seed();
    const t1 = await task(project.id, "g1");
    await task(project.id);
    const only = await call("GET", "/tasks?kind=all&assignee=me&ticket=only");
    expect(only.json.items.map((i: { id: string }) => i.id)).toEqual([t1.id]);
  });

  it("refuses any value but `only`", async () => {
    const project = seed();
    expect((await call("GET", `/tasks?projectId=${project.id}&ticket=yes`)).status).toBe(422);
  });
});

describe("GET /activities?projectId=&ticket=only (AC-6.2)", () => {
  it("lists the project's tickets only", async () => {
    const project = seed();
    const t1 = await task(project.id, "g1");
    const plain = await task(project.id);
    const all = await call("GET", `/activities?projectId=${project.id}`);
    expect(all.json.items.map((i: { id: string }) => i.id).sort()).toEqual([t1.id, plain.id].sort());
    const only = await call("GET", `/activities?projectId=${project.id}&ticket=only`);
    expect(only.status).toBe(200);
    expect(only.json.items.map((i: { id: string }) => i.id)).toEqual([t1.id]);
    expect(only.json.total).toBe(1);
  });
});
