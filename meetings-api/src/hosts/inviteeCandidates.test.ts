import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createKit, type Kit } from "../test-support/routeKit";
import type { FakeInvitees } from "../test-support/fakeHost";

// AC-2.2, AC-2.3, AC-6.8, A6 (specs/20261126-meeting-scheduling T11): `GET /hosts/{app}/{type}/{id}/invitee-candidates` through
// the real app, the real client and the fake host: a deal or a company offers the contacts that have an email, a project
// answers `via` its client company (one hop, as the caller, only to a registered host with invitees), and nothing is ever
// sent to the project host but `resolve` and `invitees` (AC-6.8).

const kit: Kit = await createKit();
const { buildRegistry, setRegistryForTests } = await import("./registry");
const { setCalendarSwitchForTests } = await import("../calendar/featureSwitch");

beforeAll(() => {
  setCalendarSwitchForTests(true);
  // The kit's registry plus the project host, on the same fake under its own prefix (so its requests can be told apart).
  setRegistryForTests(
    buildRegistry({
      production: false,
      crmApiUrl: `${kit.fake.url}/testhost`,
      projectsApiUrl: `${kit.fake.url}/projects`,
      testHosts: kit.fake.definitions,
    }),
  );
});
afterAll(() => setCalendarSwitchForTests(null));

let logs: ReturnType<typeof spyOn>[];
beforeEach(async () => {
  await kit.reset();
  for (const user of ["alice", "bob"]) kit.grant(user, "access");
  kit.grant("outsider");
  logs = [spyOn(console, "warn").mockImplementation(() => {}), spyOn(console, "error").mockImplementation(() => {}), spyOn(console, "log").mockImplementation(() => {})];
});
afterEach(() => logs.forEach((s) => s.mockRestore()));

const json = async (res: Response) => (await res.json()) as Record<string, any>;
const candidates = (who: string | null, app: string, type: string, id: string) => kit.call(who, "GET", `/hosts/${app}/${type}/${id}/invitee-candidates`);

const acme = (contacts: { id: string; name: string; email: string | null }[]): FakeInvitees => ({ state: "ok", organisation: "Acme Srl", contacts });
const ada = { id: "k1", name: "Ada Lovelace", email: "ada@acme.test" };
const via = (entityId: string, app = "crm", entityType = "company"): FakeInvitees => ({ state: "via", host: { app, entityType, entityId } });

describe("a deal or a company (AC-2.2)", () => {
  for (const [type, id] of [
    ["deal", "d1"],
    ["company", "c1"],
  ] as const) {
    it(`${type}: ok with only the contacts that have an email, as { key, name, email }`, async () => {
      kit.fake.setEntity(type, id, {
        title: "T",
        href: "/x",
        invitees: acme([
          ada,
          { id: "k2", name: "No Email", email: null },
          { id: "k3", name: "Blank Email", email: "   " },
          { id: "k4", name: "Not An Address", email: "ada at acme" },
          { id: "k5", name: "Bob Builder", email: "bob@acme.test" },
        ]),
      });
      const res = await candidates("alice", "crm", type, id);
      expect(res.status).toBe(200);
      expect(await json(res)).toEqual({
        state: "ok",
        organisation: "Acme Srl",
        contacts: [
          { key: "k1", name: "Ada Lovelace", email: "ada@acme.test" },
          { key: "k5", name: "Bob Builder", email: "bob@acme.test" },
        ],
      });
      // asked as the caller, once, for this entity
      expect(kit.fake.invitees).toEqual([
        { path: "/testhost/meeting-host/v1/invitees", authorization: `Bearer ${await kit.tokenFor("alice")}`, body: { entityType: type, id } },
      ]);
    });
  }

  it("offers a person once whatever the casing, and bounds what the form can submit", async () => {
    const long = "N".repeat(150);
    kit.fake.setEntity("deal", "d1", {
      title: "T",
      href: "/x",
      invitees: acme([
        ada,
        { id: "k2", name: "Ada Again", email: "ADA@acme.test" },
        { id: "k3", name: long, email: "long@acme.test" },
        { id: "k4", name: "   ", email: "noname@acme.test" },
        { id: "k5", name: "Too Long", email: `${"a".repeat(250)}@acme.test` },
      ]),
    });
    const body = await json(await candidates("alice", "crm", "deal", "d1"));
    expect(body["contacts"].map((c: { key: string }) => c.key)).toEqual(["k1", "k3"]);
    expect([...body["contacts"][1].name]).toHaveLength(100);
  });

  it("a company with no contact that has an email is ok with an empty list, distinct from none", async () => {
    kit.fake.setEntity("company", "c1", { title: "T", href: "/x", invitees: acme([{ id: "k2", name: "No Email", email: null }]) });
    expect(await json(await candidates("alice", "crm", "company", "c1"))).toEqual({ state: "ok", organisation: "Acme Srl", contacts: [] });
  });

  it("none passes through", async () => {
    kit.fake.setEntity("deal", "d1", { title: "T", href: "/x", invitees: { state: "none" } });
    const res = await candidates("alice", "crm", "deal", "d1");
    expect([res.status, await json(res)]).toEqual([200, { state: "none" }]);
  });
});

describe("a project (AC-2.3, A6, AC-6.8)", () => {
  beforeEach(() => {
    kit.fake.setEntity("project", "p1", { title: "Project", href: "/projects/p1", invitees: via("c1") });
    kit.fake.setEntity("company", "c1", { title: "Acme", href: "/crm/companies/c1", invitees: acme([ada]) });
  });

  it("via crm/company: the company's contacts, asked of the CRM as the same caller", async () => {
    const res = await candidates("alice", "projects", "project", "p1");
    expect(await json(res)).toEqual({ state: "ok", organisation: "Acme Srl", contacts: [{ key: "k1", name: "Ada Lovelace", email: "ada@acme.test" }] });
    const bearer = `Bearer ${await kit.tokenFor("alice")}`;
    expect(kit.fake.invitees.map((i) => [i.path, i.authorization, i.body])).toEqual([
      ["/projects/meeting-host/v1/invitees", bearer, { entityType: "project", id: "p1" }],
      ["/testhost/meeting-host/v1/invitees", bearer, { entityType: "company", id: "c1" }],
    ]);
  });

  it("the project host records only invitees (and resolve) calls, never a notice (AC-6.8)", async () => {
    await candidates("alice", "projects", "project", "p1");
    await kit.call("alice", "GET", "/hosts/projects/project/p1");
    const projectCalls = kit.fake.requests.filter((r) => r.includes(" /projects/"));
    expect([...new Set(projectCalls)].sort()).toEqual(["POST /projects/meeting-host/v1/invitees", "POST /projects/meeting-host/v1/resolve"]);
    expect(kit.fake.notices).toHaveLength(0);
  });

  it("a caller who cannot read the CRM gets none, not an error (A6)", async () => {
    kit.fake.setEntity("company", "c1", { title: "Acme", href: "/x", invitees: acme([ada]), inviteesFor: { bob: { state: "closed" } } });
    expect(await json(await candidates("bob", "projects", "project", "p1"))).toEqual({ state: "none" });
    expect(await json(await candidates("alice", "projects", "project", "p1"))).toMatchObject({ state: "ok" });
  });

  it("a company the CRM no longer knows is none for a project that is open", async () => {
    kit.fake.setEntity("project", "p2", { title: "Project", href: "/x", invitees: via("gone") });
    expect(await json(await candidates("alice", "projects", "project", "p2"))).toEqual({ state: "none" });
  });

  it("a project without a client company is none, after one call", async () => {
    kit.fake.setEntity("project", "p3", { title: "Internal", href: "/x", invitees: { state: "none" } });
    expect(await json(await candidates("alice", "projects", "project", "p3"))).toEqual({ state: "none" });
    expect(kit.fake.invitees).toHaveLength(1);
  });

  it("a second via is none (one hop at most)", async () => {
    kit.fake.setEntity("company", "c1", { title: "Acme", href: "/x", invitees: via("c2") });
    expect(await json(await candidates("alice", "projects", "project", "p1"))).toEqual({ state: "none" });
    expect(kit.fake.invitees).toHaveLength(2);
  });

  it("a via to an unregistered host, or to one registered without invitees, is none and calls nothing", async () => {
    kit.fake.setEntity("project", "p4", { title: "P", href: "/x", invitees: via("x1", "elsewhere", "company") });
    kit.fake.setEntity("project", "p5", { title: "P", href: "/x", invitees: via("g1", "quiethost", "gadget") });
    for (const id of ["p4", "p5"]) {
      kit.fake.invitees.length = 0;
      expect(await json(await candidates("alice", "projects", "project", id))).toEqual({ state: "none" });
      expect(kit.fake.invitees).toHaveLength(1);
    }
    expect(kit.fake.requests.filter((r) => r.includes("/quiethost/"))).toEqual([]);
  });
});

describe("errors", () => {
  it("closed and missing are the identical 422 host_entity_not_found", async () => {
    kit.fake.setEntity("deal", "shut", { title: "S", href: "/x", state: "closed" });
    kit.fake.setEntity("project", "shutp", { title: "S", href: "/x", state: "closed" });
    const closed = await candidates("alice", "crm", "deal", "shut");
    const missing = await candidates("alice", "crm", "deal", "ghost");
    expect(closed.status).toBe(422);
    const closedText = await closed.text();
    expect(JSON.parse(closedText).code).toBe("host_entity_not_found");
    expect(closedText).toBe((await missing.text()).replace("ghost", "shut"));
    const closedProject = await candidates("alice", "projects", "project", "shutp");
    expect([closedProject.status, (await json(closedProject))["code"]]).toEqual([422, "host_entity_not_found"]);
  });

  it("an unregistered host is 422 host_not_registered with no call", async () => {
    const res = await candidates("alice", "nohost", "deal", "d1");
    expect([res.status, (await json(res))["code"]]).toEqual([422, "host_not_registered"]);
    expect(kit.fake.requests).toEqual([]);
  });

  it("a registered host without invitees is none, with no call", async () => {
    const res = await candidates("alice", "quiethost", "gadget", "g1");
    expect([res.status, await json(res)]).toEqual([200, { state: "none" }]);
    expect(kit.fake.requests).toEqual([]);
  });

  it("the host being down is 503 host_unavailable, never none (also a malformed answer, and the second hop)", async () => {
    kit.fake.setEntity("deal", "d1", { title: "T", href: "/x", invitees: acme([ada]) });
    for (const mode of [{ status: 500 }, { malformed: true }]) {
      kit.fake.mode.invitees = mode;
      const res = await candidates("alice", "crm", "deal", "d1");
      expect([res.status, (await json(res))["code"]]).toEqual([503, "host_unavailable"]);
    }
    kit.fake.mode.invitees = {};
    kit.fake.setEntity("project", "p1", { title: "P", href: "/x", invitees: via("c1") });
    // the company host answers 5xx on the second hop only (the registry points crm/* at the fake's /testhost prefix)
    const original = globalThis.fetch;
    const spy = spyOn(globalThis, "fetch").mockImplementation(((input: unknown, init?: RequestInit) =>
      String(input).includes("/testhost/meeting-host/v1/invitees") ? Promise.resolve(new Response("{}", { status: 502 })) : original(input as never, init)) as typeof fetch);
    try {
      const res = await candidates("alice", "projects", "project", "p1");
      expect([res.status, (await json(res))["code"]]).toEqual([503, "host_unavailable"]);
    } finally {
      spy.mockRestore();
    }
  });

  it("403 without meetings:access with no call; 401 without a token; 503 when auth is down", async () => {
    expect((await candidates("outsider", "crm", "deal", "d1")).status).toBe(403);
    expect((await candidates(null, "crm", "deal", "d1")).status).toBe(401);
    expect(kit.fake.requests).toEqual([]);
    kit.setAuthDown(true);
    expect((await candidates("alice", "crm", "deal", "d1")).status).toBe(503);
  });

  it("with the calendar switched off it is the 404 of a path that does not exist, before authentication", async () => {
    setCalendarSwitchForTests(false);
    try {
      const anonymous = await candidates(null, "crm", "deal", "d1");
      const signedIn = await candidates("alice", "crm", "deal", "d1");
      expect([anonymous.status, signedIn.status]).toEqual([404, 404]);
      expect(kit.fake.requests).toEqual([]);
    } finally {
      setCalendarSwitchForTests(true);
    }
  });

  it("logs no contact, email or entity id", async () => {
    kit.fake.setEntity("deal", "CANARY-DEAL", { title: "T", href: "/x", invitees: acme([{ id: "CANARY-K", name: "Canary Name", email: "canary@acme.test" }]) });
    kit.fake.mode.invitees = { status: 500 };
    await candidates("alice", "crm", "deal", "CANARY-DEAL");
    // (the app's request line carries the path, as for every route; what this module logs is the `[hosts]` line)
    const lines = logs.flatMap((s) => s.mock.calls.map((c: unknown[]) => c.join(" "))).filter((l) => l.includes("[hosts]"));
    expect(lines.length).toBeGreaterThan(0);
    const text = lines.join("\n");
    for (const canary of ["CANARY", "canary@"]) expect(text).not.toContain(canary);
  });
});
