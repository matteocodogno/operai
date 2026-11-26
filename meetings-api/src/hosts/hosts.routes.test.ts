import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createKit, type Kit } from "../test-support/routeKit";

// AC-1.1, AC-1.7, AC-5.5, AC-5.6, AC-11.2, AC-11.3, AC-11.4 (specs/20261104-meetings T21): the registry,
// the entity lookup, a host entity's meetings and the linkable meetings (G2), with the
// `testhost` fake and a CRM-shaped `crm/deal` on the same fake.

const kit: Kit = await createKit();

let logs: ReturnType<typeof spyOn>[];
beforeEach(async () => {
  await kit.reset();
  for (const user of ["alice", "bob", "carol", "dave"]) kit.grant(user, "access");
  kit.grant("outsider");
  kit.fake.setEntity("widget", "w1", { title: "Widget one", href: "/testhost/widgets/w1" });
  kit.fake.setEntity("widget", "w2", { title: "Widget two", href: "/testhost/widgets/w2" });
  kit.fake.setEntity("deal", "d1", { title: "Big deal", href: "/crm/deals/d1" });
  logs = [spyOn(console, "warn").mockImplementation(() => {}), spyOn(console, "error").mockImplementation(() => {}), spyOn(console, "log").mockImplementation(() => {})];
});
afterEach(() => logs.forEach((s) => s.mockRestore()));

const json = async (res: Response) => (await res.json()) as Record<string, any>;
let n = 0;
async function seed(over: Record<string, unknown> = {}) {
  n += 1;
  return kit.db.meeting.create({
    data: {
      title: `Meeting ${n}`,
      format: "online",
      startsAt: new Date(Date.UTC(2026, 10, 1, 9, 0, n)),
      language: "en",
      source: "recorded",
      creatorUserId: "alice",
      ...over,
    } as never,
  });
}
const onW1 = { hostApp: "testhost", hostEntityType: "widget", hostEntityId: "w1" };
const titles = (body: Record<string, any>) => body["items"].map((i: { title: string }) => i.title);

describe("GET /hosts", () => {
  it("serves the public part of every registered host to any signed-in user, never a base URL", async () => {
    const res = await kit.call("outsider", "GET", "/hosts");
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body["items"].map((h: { app: string; entityType: string }) => `${h.app}/${h.entityType}`).sort()).toEqual(["crm/company", "crm/deal", "quiethost/gadget", "testhost/widget"]);
    for (const host of body["items"]) {
      expect(Object.keys(host).sort()).toEqual(["app", "entityType", "labels", "offersHostVisible", "recommendedTemplates"]);
      for (const lang of ["en", "it"]) expect(Object.keys(host.labels[lang]).sort()).toEqual(["app", "entity", "noticeFailed", "visibilityHint"]);
    }
    expect(JSON.stringify(body)).not.toContain(kit.fake.url);
    const crm = body["items"].find((h: { app: string }) => h.app === "crm");
    expect(crm).toMatchObject({ offersHostVisible: true, recommendedTemplates: ["builtin:sales-discovery"], labels: { en: { noticeFailed: "The deal's activity could not be added" } } });
  });

  it("lists the company host with both languages' labels and the host-visible offer (AC-6.2, AC-6.3)", async () => {
    const body = await json(await kit.call("outsider", "GET", "/hosts"));
    const company = body["items"].find((h: { entityType: string }) => h.entityType === "company");
    expect(company).toEqual({
      app: "crm",
      entityType: "company",
      labels: {
        en: { app: "CRM", entity: "Company", visibilityHint: "and can see deal financials", noticeFailed: "The company's activity could not be added" },
        it: { app: "CRM", entity: "Azienda", visibilityHint: "e possono vedere i dati economici delle opportunità", noticeFailed: "Non è stato possibile aggiungere l'attività all'azienda" },
      },
      offersHostVisible: true,
      recommendedTemplates: [],
    });
  });

  it("is 401 without a token", async () => {
    expect((await kit.call(null, "GET", "/hosts")).status).toBe(401);
  });
});

describe("a company as host (AC-6.2, AC-6.3: no host-specific branch)", () => {
  const onC1 = { hostApp: "crm", hostEntityType: "company", hostEntityId: "c1" };
  const onD1 = { hostApp: "crm", hostEntityType: "deal", hostEntityId: "d1" };
  beforeEach(() => {
    // `bob` holds deal:financials, `dave` does not (the host answers per caller).
    kit.fake.setEntity("company", "c1", { title: "Acme Srl", href: "/crm/companies/c1", hostVisibleFor: { bob: true, alice: true, dave: false } });
  });

  it("GET /hosts/crm/company/:id resolves the company as the caller", async () => {
    const res = await kit.call("alice", "GET", "/hosts/crm/company/c1");
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ host: { app: "crm", entityType: "company", entityId: "c1", state: "open", title: "Acme Srl", href: "/crm/companies/c1" } });
    expect(kit.fake.resolves[0]!.body).toEqual({ entityType: "company", ids: ["c1"] });
  });

  it("a host-visible company meeting opens for a reader with meetings:access and deal:financials, and is 404 without deal:financials", async () => {
    const m = await seed({ ...onC1, title: "Company talk", creatorUserId: "carol", hostVisible: true });
    const allowed = await kit.call("alice", "GET", `/meetings/${m.id}`);
    expect(allowed.status).toBe(200);
    expect(await json(allowed)).toMatchObject({ title: "Company talk", role: "host_reader", host: { app: "crm", entityType: "company", entityId: "c1", state: "open", title: "Acme Srl" } });
    // dave holds meetings:access but the CRM does not grant him deal:financials: indistinguishable from a meeting that does not exist
    const denied = await kit.call("dave", "GET", `/meetings/${m.id}`);
    expect(denied.status).toBe(404);
    expect(await denied.text()).toBe((await (await kit.call("dave", "GET", "/meetings/00000000-0000-4000-8000-000000000000")).text()).replace("00000000-0000-4000-8000-000000000000", m.id));
    // and one without meetings:access at all
    expect((await kit.call("outsider", "GET", `/meetings/${m.id}`)).status).toBe(404);
  });

  it("a private company meeting stays private to its creator and participants", async () => {
    const m = await seed({ ...onC1, title: "Private", creatorUserId: "carol" });
    expect((await kit.call("alice", "GET", `/meetings/${m.id}`)).status).toBe(404);
    expect((await kit.call("carol", "GET", `/meetings/${m.id}`)).status).toBe(200);
  });

  it("GET /hosts/crm/company/:id/meetings lists the company's meetings and not its deals'", async () => {
    await seed({ ...onC1, title: "On the company", hostVisible: true });
    await seed({ ...onD1, title: "On a deal of the company", hostVisible: true });
    await seed({ ...onC1, title: "Other company", hostEntityId: "c2", hostVisible: true });
    const body = await json(await kit.call("alice", "GET", "/hosts/crm/company/c1/meetings"));
    expect(titles(body)).toEqual(["On the company"]);
    expect(body).toMatchObject({ total: 1, hostReadersUnavailable: false });
    expect(body["items"][0]).toMatchObject({ role: "creator", host: { app: "crm", entityType: "company", entityId: "c1", title: "Acme Srl" } });
    // the deal's own list does not carry the company's meeting either
    kit.fake.setEntity("deal", "d1", { title: "Big deal", href: "/crm/deals/d1" });
    expect(titles(await json(await kit.call("alice", "GET", "/hosts/crm/deal/d1/meetings")))).toEqual(["On a deal of the company"]);
  });

  it("a viewer without deal:financials sees only their own and invited rows of the company", async () => {
    await seed({ ...onC1, title: "Shared by bob", creatorUserId: "bob", hostVisible: true });
    await seed({ ...onC1, title: "Dave's own", creatorUserId: "dave" });
    expect(titles(await json(await kit.call("dave", "GET", "/hosts/crm/company/c1/meetings")))).toEqual(["Dave's own"]);
    expect(titles(await json(await kit.call("alice", "GET", "/hosts/crm/company/c1/meetings")))).toEqual(["Shared by bob"]);
  });
});

describe("GET /hosts/:app/:type/:id", () => {
  for (const [app, type, id, title, href] of [
    ["testhost", "widget", "w1", "Widget one", "/testhost/widgets/w1"],
    ["crm", "deal", "d1", "Big deal", "/crm/deals/d1"],
  ] as const) {
    it(`returns the host's title for ${app}/${type}, resolved as the caller (AC-1.1)`, async () => {
      const res = await kit.call("alice", "GET", `/hosts/${app}/${type}/${id}`);
      expect(res.status).toBe(200);
      expect(await json(res)).toEqual({ host: { app, entityType: type, entityId: id, state: "open", title, href } });
      expect(kit.fake.resolves[0]!.authorization).toBe(`Bearer ${await kit.tokenFor("alice")}`);
    });
  }

  it("422 host_not_registered, and missing and closed are byte-identical 422 host_entity_not_found", async () => {
    const unregistered = await kit.call("alice", "GET", "/hosts/nohost/widget/w1");
    expect(unregistered.status).toBe(422);
    expect((await json(unregistered))["code"]).toBe("host_not_registered");

    kit.fake.setEntity("widget", "shut", { title: "Secret", href: "/x", state: "closed" });
    const closed = await kit.call("alice", "GET", "/hosts/testhost/widget/shut");
    const missing = await kit.call("alice", "GET", "/hosts/testhost/widget/ghost");
    expect(closed.status).toBe(422);
    expect(await closed.text()).toBe((await missing.text()).replace("ghost", "shut"));
  });

  it("503 host_unavailable when the host cannot answer; 403 without meetings:access", async () => {
    kit.fake.mode.resolve = { status: 500 };
    const down = await kit.call("alice", "GET", "/hosts/testhost/widget/w1");
    expect(down.status).toBe(503);
    expect((await json(down))["code"]).toBe("host_unavailable");
    expect((await kit.call("outsider", "GET", "/hosts/testhost/widget/w1")).status).toBe(403);
  });
});

describe("GET /hosts/:app/:type/:id/meetings", () => {
  async function arrange() {
    const mine = await seed({ ...onW1, title: "Mine" });
    const shared = await seed({ ...onW1, title: "Shared by bob", creatorUserId: "bob", hostVisible: true });
    const invited = await seed({ ...onW1, title: "Invited", creatorUserId: "carol", participants: { create: [{ userId: "alice", addedBy: "carol" }] } });
    const hidden = await seed({ ...onW1, title: "Private of bob", creatorUserId: "bob" });
    const elsewhere = await seed({ hostApp: "testhost", hostEntityType: "widget", hostEntityId: "w2", title: "Other widget", hostVisible: true });
    const standalone = await seed({ title: "Standalone" });
    return { mine, shared, invited, hidden, elsewhere, standalone };
  }

  it("lists exactly what the viewer may open, newest first, with roles (AC-11.2, AC-11.3)", async () => {
    await arrange();
    const res = await kit.call("alice", "GET", "/hosts/testhost/widget/w1/meetings");
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(titles(body)).toEqual(["Invited", "Shared by bob", "Mine"]);
    expect(body["items"].map((i: { role: string }) => i.role)).toEqual(["participant", "host_reader", "creator"]);
    expect(body).toMatchObject({ total: 3, page: 1, pageSize: 25, hostReadersUnavailable: false });
    expect(Object.keys(body["items"][0]).sort()).toEqual(["creator", "format", "host", "id", "plannedEnd", "plannedStart", "role", "scheduled", "startsAt", "status", "summaryCount", "title"]);
    expect(body["items"][0]).toMatchObject({
      status: "draft",
      summaryCount: 0,
      creator: { id: "carol", status: "active" },
      host: { app: "testhost", entityType: "widget", entityId: "w1", state: "open", title: "Widget one" },
    });
    // the entity is resolved once for the whole page
    expect(kit.fake.resolves).toHaveLength(1);
  });

  it("a scheduled meeting is a row with its planned start and end and the scheduled mark, under the same visibility (AC-6.1)", async () => {
    const shared = await kit.seedScheduled({ creatorUserId: "bob", title: "Scheduled and shared", hostVisible: true });
    await kit.seedScheduled({ creatorUserId: "bob", title: "Scheduled and private" });
    const mine = await kit.seedScheduled({ creatorUserId: "alice", title: "Scheduled by me", startsAt: new Date(Date.now() + 2 * 24 * 3_600_000), plannedEndsAt: new Date(Date.now() + 2 * 24 * 3_600_000 + 1_800_000) });
    await seed({ ...onW1, title: "Recorded" });

    const body = await json(await kit.call("alice", "GET", "/hosts/testhost/widget/w1/meetings"));
    const byTitle = Object.fromEntries(body["items"].map((i: { title: string }) => [i.title, i]));
    expect(Object.keys(byTitle).sort()).toEqual(["Recorded", "Scheduled and shared", "Scheduled by me"]);
    expect(byTitle["Scheduled by me"]).toMatchObject({ scheduled: true, status: "draft", role: "creator", plannedStart: mine.startsAt.toISOString(), plannedEnd: mine.plannedEndsAt!.toISOString() });
    expect(byTitle["Scheduled and shared"]).toMatchObject({ scheduled: true, role: "host_reader", plannedStart: shared.startsAt.toISOString(), plannedEnd: shared.plannedEndsAt!.toISOString() });
    expect(byTitle["Recorded"]).toMatchObject({ scheduled: false, plannedStart: null, plannedEnd: null });

    // a caller who cannot read through the host (no meetings:access) and is no participant sees nothing, scheduled or not
    const outsider = await json(await kit.call("outsider", "GET", "/hosts/testhost/widget/w1/meetings"));
    expect(outsider).toMatchObject({ items: [], total: 0 });
    // a cancelled scheduled meeting stays a row and says so
    await kit.db.meeting.update({ where: { id: mine.id }, data: { status: "cancelled", cancelledAt: new Date(), cancelledVia: "creator" } });
    const after = await json(await kit.call("alice", "GET", "/hosts/testhost/widget/w1/meetings"));
    expect(after["items"].find((i: { title: string }) => i.title === "Scheduled by me")).toMatchObject({ status: "cancelled", scheduled: true });
  });

  it("works the same for a CRM-shaped host (AC-11.4)", async () => {
    const m = await seed({ hostApp: "crm", hostEntityType: "deal", hostEntityId: "d1", title: "Deal talk" });
    const res = await kit.call("alice", "GET", "/hosts/crm/deal/d1/meetings");
    expect(titles(await json(res))).toEqual(["Deal talk"]);
    expect(m.id).toBeTruthy();
  });

  it("a host reader needs meetings:access: without it only creator and participant rows remain, and nothing says more", async () => {
    await arrange();
    await seed({ ...onW1, title: "Bob's too", creatorUserId: "bob", hostVisible: true, participants: { create: [{ userId: "outsider", addedBy: "bob" }] } });
    const res = await kit.call("outsider", "GET", "/hosts/testhost/widget/w1/meetings");
    const body = await json(res);
    expect(titles(body)).toEqual(["Bob's too"]);
    expect(body).toMatchObject({ total: 1, hostReadersUnavailable: false });
  });

  it("a viewer the host does not let open the entity, or who lacks what the host requires, sees no host-visible meeting (AC-5.6, AC-5.7)", async () => {
    await arrange();
    kit.fake.setEntity("widget", "w1", { title: "Widget one", href: "/x", stateFor: { dave: "closed" } });
    expect(titles(await json(await kit.call("dave", "GET", "/hosts/testhost/widget/w1/meetings")))).toEqual([]);

    // open, but without the host's extra requirement (the CRM's deal:financials)
    kit.fake.setEntity("widget", "w1", { title: "Widget one", href: "/x", hostVisible: false });
    const body = await json(await kit.call("dave", "GET", "/hosts/testhost/widget/w1/meetings"));
    expect(titles(body)).toEqual([]);
    expect(body["total"]).toBe(0);
  });

  it("reveals nothing about meetings the viewer may not open: the answer is the same with or without them", async () => {
    kit.fake.setEntity("widget", "w1", { title: "Widget one", href: "/x", hostVisible: false });
    const before = await (await kit.call("dave", "GET", "/hosts/testhost/widget/w1/meetings")).text();
    await arrange();
    const after = await (await kit.call("dave", "GET", "/hosts/testhost/widget/w1/meetings")).text();
    expect(after).toBe(before);
    expect(JSON.parse(after)).toEqual({ items: [], total: 0, page: 1, pageSize: 25, hostReadersUnavailable: false });
  });

  it("host unreachable: only creator and participant rows, flagged hostReadersUnavailable", async () => {
    await arrange();
    kit.fake.mode.resolve = { status: 503 };
    const body = await json(await kit.call("alice", "GET", "/hosts/testhost/widget/w1/meetings"));
    expect(titles(body)).toEqual(["Invited", "Mine"]);
    expect(body["hostReadersUnavailable"]).toBe(true);
    expect(body["items"][0]["host"]).toMatchObject({ state: "unavailable", title: null });
  });

  it("pages 25 at a time", async () => {
    for (let i = 0; i < 27; i++) await seed({ ...onW1 });
    const first = await json(await kit.call("alice", "GET", "/hosts/testhost/widget/w1/meetings"));
    const second = await json(await kit.call("alice", "GET", "/hosts/testhost/widget/w1/meetings?page=2"));
    expect([first["items"].length, second["items"].length, first["total"]]).toEqual([25, 2, 27]);
    expect(new Set([...first["items"], ...second["items"]].map((i: { id: string }) => i.id)).size).toBe(27);
  });

  it("422 for an unregistered host; 401 without a token", async () => {
    expect((await kit.call("alice", "GET", "/hosts/nohost/widget/w1/meetings")).status).toBe(422);
    expect((await kit.call(null, "GET", "/hosts/testhost/widget/w1/meetings")).status).toBe(401);
  });
});

describe("GET /hosts/:app/:type/:id/linkable-meetings (G2)", () => {
  it("lists the caller's own meetings that are not on this entity, newest first", async () => {
    await seed({ title: "Standalone" });
    await seed({ ...onW1, title: "Already here" });
    await seed({ hostApp: "testhost", hostEntityType: "widget", hostEntityId: "w2", title: "Linked elsewhere" });
    await seed({ title: "Participant only", creatorUserId: "bob", participants: { create: [{ userId: "alice", addedBy: "bob" }] } });
    await seed({ title: "Bob's shared", creatorUserId: "bob", ...onW1, hostVisible: true });
    await seed({ hostApp: "crm", hostEntityType: "deal", hostEntityId: "d1", title: "On a deal" });

    const res = await kit.call("alice", "GET", "/hosts/testhost/widget/w1/linkable-meetings");
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(titles(body)).toEqual(["On a deal", "Linked elsewhere", "Standalone"]);
    expect(body).toMatchObject({ total: 3, page: 1, pageSize: 25 });
    expect(body["items"].every((i: { role: string }) => i.role === "creator")).toBe(true);
  });

  it("never offers a scheduled meeting, whichever host it is on and whatever its status (AC-4.8)", async () => {
    await seed({ title: "Standalone" });
    await kit.seedScheduled({ creatorUserId: "alice", title: "Scheduled here", startsAt: new Date(Date.now() + 3_600_000) });
    await kit.seedScheduled({ creatorUserId: "alice", title: "Scheduled elsewhere", hostEntityId: "w2" });
    await kit.seedScheduled({ creatorUserId: "alice", title: "Scheduled, cancelled", status: "cancelled", cancelledAt: new Date(), cancelledVia: "creator" });
    await kit.seedScheduled({ creatorUserId: "alice", title: "Scheduled, past draft", status: "ready" });
    const body = await json(await kit.call("alice", "GET", "/hosts/testhost/widget/w1/linkable-meetings"));
    expect(titles(body)).toEqual(["Standalone"]);
    expect(body).toMatchObject({ total: 1 });
    const searched = await json(await kit.call("alice", "GET", "/hosts/testhost/widget/w2/linkable-meetings?q=Scheduled"));
    expect(searched).toMatchObject({ items: [], total: 0 });
  });

  it("filters by title and pages", async () => {
    await seed({ title: "Alpha budget" });
    await seed({ title: "Beta" });
    const body = await json(await kit.call("alice", "GET", "/hosts/testhost/widget/w1/linkable-meetings?q=BUDG"));
    expect(titles(body)).toEqual(["Alpha budget"]);
  });

  it("is empty for a creator whose account is deactivated (frozen meetings cannot be linked)", async () => {
    await seed({ title: "Standalone" });
    kit.deactivate("alice");
    const body = await json(await kit.call("alice", "GET", "/hosts/testhost/widget/w1/linkable-meetings"));
    expect(body).toMatchObject({ items: [], total: 0 });
  });

  it("422 for an unregistered host, 403 without meetings:access, 503 when auth is down", async () => {
    expect((await kit.call("alice", "GET", "/hosts/nohost/widget/w1/linkable-meetings")).status).toBe(422);
    expect((await kit.call("outsider", "GET", "/hosts/testhost/widget/w1/linkable-meetings")).status).toBe(403);
    kit.setAuthDown(true);
    expect((await kit.call("alice", "GET", "/hosts/testhost/widget/w1/linkable-meetings")).status).toBe(503);
  });
});
