/**
 * `HostSession` over the REAL client and the HTTP host stub (specs/20261221-service-desk T2, AC-6.3, R-N1, R3): a related item is
 * remembered, and an id counted as asked, per (type, parent, id), so one guest listed on two projects keeps two labels in one request.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { startTestHosts, bearerFor, type TestHosts } from "../test-support/hosts";
import { HostSession } from "./access";
import { relatedIdsOf } from "./view";

let hosts: TestHosts;
beforeAll(() => {
  hosts = startTestHosts();
});
afterAll(() => hosts.stop());
afterEach(() => hosts.reset());

const guest = (parentId: string, name: string, state: "listed" | "removed" = "listed") => ({
  type: "guest" as const,
  id: "g1",
  parentId,
  label: name,
  href: null,
  guest: { state, name, email: "g@example.com" },
});

function twoProjects() {
  hosts.projects.setEntity("pA", { label: "A", href: "/projects/pA" });
  hosts.projects.setEntity("pB", { label: "B", href: "/projects/pB" });
  hosts.projects.setRelated(guest("pA", "Gina on A"));
  hosts.projects.setRelated(guest("pB", "Gina on B", "removed"));
}

const session = () => new HostSession(bearerFor("user-alice"), hosts.registry);
const projectsHost = () => hosts.registry.get("projects", "project")!;

describe("a guest under two projects in one session", () => {
  it("a second load re-asks the guest under the new project, and relatedOf returns that project's item", async () => {
    twoProjects();
    const s = session();
    await s.load(projectsHost(), ["pA"], { guest: ["g1"] });
    await s.load(projectsHost(), ["pB"], { guest: ["g1"] });
    expect(hosts.projects.resolves.map((r) => r.body.ids)).toEqual([["pA"], ["pB"]]);
    expect(hosts.projects.resolves[1]!.body.related).toEqual({ guest: ["g1"] });
    expect(s.relatedOf("guest", "g1", "pA")?.label).toBe("Gina on A");
    const b = s.relatedOf("guest", "g1", "pB");
    expect(b?.label).toBe("Gina on B");
    expect(b?.type === "guest" && b.guest.state).toBe("removed");
  });

  it("one load with both projects keeps both items", async () => {
    twoProjects();
    const s = session();
    await s.load(projectsHost(), ["pA", "pB"], { guest: ["g1"] });
    expect(hosts.projects.resolves).toHaveLength(1);
    expect(s.relatedOf("guest", "g1", "pA")?.label).toBe("Gina on A");
    expect(s.relatedOf("guest", "g1", "pB")?.label).toBe("Gina on B");
  });

  it("does not ask again for a guest already asked under the same project", async () => {
    twoProjects();
    const s = session();
    await s.load(projectsHost(), ["pA"], { guest: ["g1"] });
    await s.load(projectsHost(), ["pA"], { guest: ["g1"] });
    expect(hosts.projects.resolves).toHaveLength(1);
  });

  it("answers undefined for a project that has no entry for the guest (unknown, never another project's item)", async () => {
    twoProjects();
    hosts.projects.setEntity("pC", { label: "C", href: "/projects/pC" });
    const s = session();
    await s.load(projectsHost(), ["pA", "pC"], { guest: ["g1"] });
    expect(s.relatedOf("guest", "g1", "pC")).toBeUndefined();
  });
});

describe("a CRM contact keeps its single ask", () => {
  it("is not asked again under the same company", async () => {
    hosts.crm.setEntity("c1", { label: "Acme", href: "/crm/companies/c1" });
    hosts.crm.setRelated({ type: "contact", id: "k1", parentId: "c1", label: "Ada", href: "/crm/contacts/k1" });
    const s = session();
    const crm = hosts.registry.get("crm", "company")!;
    await s.load(crm, ["c1"], { contact: ["k1"] });
    await s.load(crm, ["c1"], { contact: ["k1"] });
    expect(hosts.crm.resolves).toHaveLength(1);
    expect(s.relatedOf("contact", "k1", "c1")?.label).toBe("Ada");
    expect(s.relatedOf("contact", "k1", "c2")).toBeUndefined();
  });
});

describe("relatedIdsOf (view.ts)", () => {
  it("returns an empty guest list, so the ids a row refers to type-check until the ticket owner fills it", () => {
    expect(relatedIdsOf([{ contactId: "k1", dealId: null }])).toEqual({ contact: ["k1"], deal: [], guest: [] });
  });
});
