/**
 * `POST /meeting-host/v1/invitees` as projects-api serves it to meetings-api (specs/20261126-meeting-scheduling T37;
 * AC-2.3, AC-6.8; plan § Host contract additions, PA-1). Runs the ASSEMBLED app against the `*_test` database.
 */
import { beforeEach, describe, expect, it } from "bun:test";
import { call, crm, db, resetWorld, type PersonaName } from "../test-support/world";

beforeEach(resetWorld);

const seedClient = () =>
  db.project.create({
    data: { name: "Koordy", type: "fixed_price", entity: "welld_ch", companyId: "co-acme", projectManagerId: "user-pm-ch", createdById: "user-pm-ch" },
  });
const seedInternal = () =>
  db.project.create({
    data: { name: "Intranet", type: "internal", entity: "welld_ch", projectManagerId: "user-pm-ch", createdById: "user-pm-ch" },
  });

const invitees = (id: string, as: PersonaName | null = "viewer", entityType = "project") =>
  call("POST", "/meeting-host/v1/invitees", { as, body: { entityType, id } });

describe("POST /meeting-host/v1/invitees", () => {
  it("is 401 without a token and 400 for another entity type, an empty id or an extra key", async () => {
    expect((await invitees("x", null)).status).toBe(401);
    expect((await invitees("x", "viewer", "deal")).status).toBe(400);
    expect((await invitees("")).status).toBe(400);
    expect((await call("POST", "/meeting-host/v1/invitees", { as: "viewer", body: { entityType: "project", id: "x", extra: 1 } })).status).toBe(400);
    expect((await call("POST", "/meeting-host/v1/invitees", { as: "viewer", body: { entityType: "project", id: "x\u0000" } })).status).toBe(400);
  });

  it("points an open project with a client company at that company on the CRM, with no contact data", async () => {
    const project = await seedClient();
    for (const persona of ["viewer", "colleague", "admin"] as const) {
      const res = await invitees(project.id, persona);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.json).toEqual({ state: "via", host: { app: "crm", entityType: "company", entityId: "co-acme" } });
    }
  });

  it("answers none for an internal project", async () => {
    const project = await seedInternal();
    expect((await invitees(project.id)).json).toEqual({ state: "none" });
  });

  it("answers closed to a caller without projects:access and missing for an unknown project", async () => {
    const client = await seedClient();
    const internal = await seedInternal();
    // closed hides whether there is a client company: the same answer for both.
    expect((await invitees(client.id, "outsider")).json).toEqual({ state: "closed" });
    expect((await invitees(internal.id, "outsider")).json).toEqual({ state: "closed" });
    expect((await invitees("nope", "viewer")).json).toEqual({ state: "missing" });
    expect((await invitees("nope", "outsider")).json).toEqual({ state: "missing" });
  });

  it("reads only the project: no call to the CRM, and nothing is written", async () => {
    const project = await seedClient();
    const before = await db.project.findUnique({ where: { id: project.id } });
    await invitees(project.id);
    await invitees("nope");
    expect(crm.calls).toBe(0);
    expect(await db.project.findUnique({ where: { id: project.id } })).toEqual(before);
    expect(await db.project.count()).toBe(1);
  });
});
