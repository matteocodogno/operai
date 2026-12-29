/**
 * The client's CRM contacts for the add form (specs/20261221-service-desk-portal T10; AC-2.10, AC-2.11, AC-2.12, AC-2.13,
 * AC-2.14; plan P15; ADR 20261105-handoff-take-and-purchase-order-receive-capabilities-…, amended 2026-12-23). Runs the
 * ASSEMBLED app against the `*_test` database; auth and the CRM are the fakes of test-support/world.ts.
 *
 * Every contact here is synthetic. They stand for personal data of a client's people, so the tests hold them to it: who may read
 * them, one answer for every way of not finding one, no address in a list, nothing in a log, an error body or a cache.
 */
import { beforeEach, describe, expect, it, spyOn } from "bun:test";
import { app, bearerFor, call, crm, db, makeContact, resetWorld, SERVICE_JWT, type PersonaName } from "../test-support/world";
import type { Prisma } from "../lib/generated/prisma/client";

beforeEach(async () => {
  await resetWorld();
});

/** A project of Acme with a desk (active unless told otherwise). */
async function seedWithDesk(
  over: Partial<Prisma.ProjectUncheckedCreateInput> = {},
  deskOver: Partial<Prisma.ServiceDeskUncheckedCreateInput> = {},
) {
  const project = await db.project.create({
    data: {
      name: "Client project",
      type: "fixed_price",
      entity: "welld_ch",
      companyId: "co-acme",
      projectManagerId: "user-pm-ch",
      createdById: "user-pm-ch",
      ...over,
    },
  });
  const desk = await db.serviceDesk.create({
    data: { projectId: project.id, defaultAssigneeId: "user-pm-ch", createdById: "user-pm-ch", ...deskOver },
  });
  return { project, desk };
}

const list = (projectId: string, as: PersonaName | null = "pmCh") => call("GET", `/projects/${projectId}/desk/contacts`, { as });
const one = (projectId: string, contactId: string, as: PersonaName | null = "pmCh") =>
  call("GET", `/projects/${projectId}/desk/contacts/${contactId}`, { as });
const listPath = (projectId: string) => `/projects/${projectId}/desk/contacts`;
const onePath = (projectId: string, contactId: string) => `${listPath(projectId)}/${contactId}`;

/** The answer as it goes over the wire: status, headers and the body's very bytes. */
async function raw(path: string, as: PersonaName = "pmCh", method = "GET") {
  const res = await app.request(path, { method, headers: { Authorization: await bearerFor(as) } });
  return { status: res.status, text: await res.text(), headers: res.headers };
}

const ADA = {
  id: "contact-ada",
  firstName: "Ada",
  lastName: "Lovelace",
  jobTitle: "CTO",
  email: "ada@client.test",
  phone: "+41 91 111 11 11",
};

describe("GET /projects/{id}/desk/contacts — the list (AC-2.10)", () => {
  it("lists the project company's non-archived contacts as exactly { id, name, jobTitle }, never an address", async () => {
    const { project } = await seedWithDesk();
    crm.contacts = [
      makeContact(ADA),
      makeContact({ id: "c-bob", firstName: "Bob", lastName: "Archer", jobTitle: null, email: null }),
      makeContact({ id: "c-old", firstName: "Old", lastName: "Hand", archived: true }),
      makeContact({ id: "c-zeta", companyId: "co-zeta" }),
      makeContact({ id: "c-none", companyId: null }),
    ];
    const res = await list(project.id);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      items: [
        { id: "c-bob", name: "Bob Archer", jobTitle: null },
        { id: "contact-ada", name: "Ada Lovelace", jobTitle: "CTO" },
      ],
      truncated: false,
    });
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(crm.lastContactsQuery).toBe("?companyId=co-acme");
    expect(crm.lastAuthorization).toBe(`Bearer ${SERVICE_JWT}`);
  });

  it("drops whatever else the CRM sends and passes `truncated` on", async () => {
    const { project } = await seedWithDesk();
    crm.contactsReply = {
      items: [{ id: "c-1", firstName: "Ann", lastName: "Archer", jobTitle: null, email: "leak@client.test", phone: "1", notes: "x" }],
      truncated: true,
    };
    const res = await list(project.id);
    expect(res.json).toEqual({ items: [{ id: "c-1", name: "Ann Archer", jobTitle: null }], truncated: true });
  });

  it("takes the company from the project's row only: a company named in the request changes nothing", async () => {
    const { project } = await seedWithDesk();
    crm.contacts = [makeContact({ id: "c-acme" }), makeContact({ id: "c-zeta", companyId: "co-zeta" })];
    const res = await call("GET", `${listPath(project.id)}?companyId=co-zeta`, { as: "pmCh" });
    expect(res.json.items.map((item: { id: string }) => item.id)).toEqual(["c-acme"]);
    expect(crm.lastContactsQuery).toBe("?companyId=co-acme");
  });

  it("is read from the CRM every time and writes nothing", async () => {
    const { project, desk } = await seedWithDesk();
    crm.contacts = [makeContact()];
    await list(project.id);
    await list(project.id);
    expect(crm.contactCalls).toBe(2);
    expect(await db.deskGuest.count()).toBe(0);
    expect(await db.serviceDesk.findUniqueOrThrow({ where: { id: desk.id } })).toEqual(desk);
  });

  it("answers an admin of either entity", async () => {
    const { project } = await seedWithDesk({ entity: "welld_it" });
    crm.contacts = [makeContact()];
    expect((await list(project.id, "admin")).status).toBe(200);
  });
});

describe("GET /projects/{id}/desk/contacts/{contactId} — one contact (AC-2.10)", () => {
  it("answers exactly { name, email }, no-store", async () => {
    const { project } = await seedWithDesk();
    crm.contacts = [makeContact(ADA)];
    const res = await one(project.id, ADA.id);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ name: "Ada Lovelace", email: "ada@client.test" });
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(crm.lastContactsQuery).toBe(`?ids=${ADA.id}`);
  });

  it.each([null, "", "   "])("answers `email: null` for a contact whose address is %j", async (email) => {
    const { project } = await seedWithDesk();
    crm.contacts = [makeContact({ ...ADA, email })];
    expect((await one(project.id, ADA.id)).json).toEqual({ name: "Ada Lovelace", email: null });
  });

  it("gives the CRM's address as it is: the add is what checks it", async () => {
    const { project } = await seedWithDesk();
    crm.contacts = [makeContact({ ...ADA, email: "Ada.L@Client.Test" })];
    expect((await one(project.id, ADA.id)).json.email).toBe("Ada.L@Client.Test");
  });

  it("cuts the name at the entry's 120 characters, so the add takes it, in the list too", async () => {
    const { project } = await seedWithDesk();
    crm.contacts = [makeContact({ ...ADA, firstName: "A".repeat(100), lastName: "B".repeat(100) })];
    const name = `${"A".repeat(100)} ${"B".repeat(19)}`;
    expect((await one(project.id, ADA.id)).json.name).toBe(name);
    expect((await list(project.id)).json.items[0].name).toBe(name);
    const added = await call("POST", `/projects/${project.id}/desk/guests`, { as: "pmCh", body: { name, email: ADA.email } });
    expect(added.status).toBe(201);
  });

  it("never cuts a character in two", async () => {
    const { project } = await seedWithDesk();
    // 100 + 1 + 18 = 119 code units, then a two-unit character that would end at 121.
    crm.contacts = [makeContact({ ...ADA, firstName: "A".repeat(100), lastName: `${"B".repeat(18)}😀tail` })];
    expect((await one(project.id, ADA.id)).json.name).toBe(`${"A".repeat(100)} ${"B".repeat(18)}`);
  });

  it("turns a control character the CRM holds into a space, which the add would otherwise refuse", async () => {
    const { project } = await seedWithDesk();
    crm.contacts = [makeContact({ ...ADA, firstName: "Ada\tMaria", lastName: "Love\nlace" })];
    expect((await one(project.id, ADA.id)).json.name).toBe("Ada Maria Love lace");
  });
});

describe("a contact that cannot be had is one answer (AC-2.13)", () => {
  const seedContacts = () => {
    crm.contacts = [
      makeContact({ id: "c-zeta", companyId: "co-zeta", firstName: "Zoe", email: "zoe@zeta.test" }),
      makeContact({ id: "c-none", companyId: null }),
      makeContact({ id: "c-old", archived: true }),
    ];
  };

  it("answers the same bytes for another company's, a companyless, an archived and an unknown contact", async () => {
    const { project } = await seedWithDesk();
    seedContacts();
    const answers = [];
    for (const id of ["c-zeta", "c-none", "c-old", "c-unknown"]) answers.push(await raw(onePath(project.id, id)));
    expect(answers[0]!.status).toBe(404);
    expect(JSON.parse(answers[0]!.text)).toMatchObject({ status: 404, code: "contact_not_found" });
    for (const answer of answers) {
      expect({ status: answer.status, text: answer.text }).toEqual({ status: 404, text: answers[0]!.text });
    }
    expect(answers[0]!.text).not.toMatch(/c-zeta|c-none|c-old|c-unknown|Zoe|zoe@|co-zeta|co-acme/);
  });

  it.each(["a,b", "c%201", "c%2C1", "%C3%BC", "c1%0A", "c%00", "x".repeat(65), "x".repeat(2000)])(
    "answers the same bytes for an id shaped like %s, without asking the CRM",
    async (id) => {
      const { project } = await seedWithDesk();
      seedContacts();
      const unknown = await raw(onePath(project.id, "c-unknown"));
      const calls = crm.calls;
      const res = await raw(onePath(project.id, id));
      expect({ status: res.status, text: res.text }).toEqual({ status: 404, text: unknown.text });
      expect(crm.calls).toBe(calls);
    },
  );

  it("never matches a companyless contact on a project with no company, and asks the CRM for nothing", async () => {
    const { project } = await seedWithDesk({ type: "internal", companyId: null });
    seedContacts();
    expect((await one(project.id, "c-none")).json.code).toBe("contact_not_found");
    expect((await list(project.id)).json).toEqual({ items: [], truncated: false });
    expect(crm.calls).toBe(0);
  });
});

/** Both routes, for the refusals that are the same on each. */
const ROUTES = [
  ["the list", (projectId: string) => listPath(projectId)],
  ["one contact", (projectId: string) => onePath(projectId, ADA.id)],
] as const;

describe.each(ROUTES)("who may read %s, and when (AC-2.13)", (_name, path) => {
  const get = async (projectId: string, as: PersonaName | null = "pmCh") => {
    crm.contacts = [makeContact(ADA)];
    const res = await call("GET", path(projectId), { as });
    return res;
  };

  it("401 without a token", async () => {
    const { project } = await seedWithDesk();
    expect((await get(project.id, null)).status).toBe(401);
    expect(crm.calls).toBe(0);
  });

  it.each([
    ["viewer", "forbidden"],
    ["accounting", "forbidden"],
    ["outsider", "forbidden"],
    ["salesIt", "out_of_scope"],
  ] as const)("403 for %s (%s), with no CRM call", async (persona, code) => {
    const { project } = await seedWithDesk();
    const res = await get(project.id, persona);
    expect({ status: res.status, code: res.json.code }).toEqual({ status: 403, code });
    expect(crm.calls).toBe(0);
  });

  it("404 project_not_found, and desk_not_found once the entity is the caller's", async () => {
    const unknown = await get("no-such-project");
    expect({ status: unknown.status, code: unknown.json.code }).toEqual({ status: 404, code: "project_not_found" });
    const { project, desk } = await seedWithDesk();
    await db.serviceDesk.delete({ where: { id: desk.id } });
    const res = await get(project.id);
    expect({ status: res.status, code: res.json.code }).toEqual({ status: 404, code: "desk_not_found" });
    expect((await get(project.id, "salesIt")).json.code).toBe("out_of_scope");
    expect(crm.calls).toBe(0);
  });

  it.each(["closed", "cancelled"] as const)("409 project_not_open on a %s project, before the desk's own state", async (state) => {
    const { project } = await seedWithDesk({ state }, { active: false, deactivatedAt: new Date() });
    const res = await get(project.id);
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ code: "project_not_open", state });
    expect(crm.calls).toBe(0);
  });

  it("409 desk_inactive on a deactivated desk", async () => {
    const { project } = await seedWithDesk({}, { active: false, deactivatedAt: new Date() });
    const res = await get(project.id);
    expect({ status: res.status, code: res.json.code }).toEqual({ status: 409, code: "desk_inactive" });
    expect(crm.calls).toBe(0);
  });

  it("503 crm_unavailable when the CRM is down or unreadable (AC-2.12)", async () => {
    const { project } = await seedWithDesk();
    crm.down = true;
    const down = await get(project.id);
    expect({ status: down.status, code: down.json.code }).toEqual({ status: 503, code: "crm_unavailable" });
    crm.down = false;
    crm.contactsReply = { nothing: true };
    expect((await get(project.id)).json.code).toBe("crm_unavailable");
  });
});

describe("typing an address does not depend on the CRM (AC-2.12)", () => {
  it("adds a guest while the contacts answer 503, with no CRM call", async () => {
    const { project } = await seedWithDesk();
    crm.down = true;
    expect((await list(project.id)).status).toBe(503);
    const calls = crm.calls;
    const added = await call("POST", `/projects/${project.id}/desk/guests`, { as: "pmCh", body: { email: "typed@client.test" } });
    expect(added.status).toBe(201);
    expect(crm.calls).toBe(calls);
  });
});

describe("a later change in the CRM does not reach the desk (AC-2.14)", () => {
  it("leaves the list as it was when the contact is changed, archived, then erased, and asks the CRM nothing", async () => {
    const { project } = await seedWithDesk();
    crm.contacts = [makeContact(ADA)];
    const contact = (await one(project.id, ADA.id)).json as { name: string; email: string };
    await call("POST", `/projects/${project.id}/desk/guests`, { as: "pmCh", body: contact });
    const read = async () => (await call("GET", `/projects/${project.id}/desk`, { as: "pmCh" })).json;
    const before = await read();
    expect(before.guests).toMatchObject([{ name: "Ada Lovelace", email: "ada@client.test" }]);
    const calls = crm.calls;

    crm.contacts = [makeContact({ ...ADA, firstName: "Augusta", email: "augusta@client.test", archived: true })];
    expect(await read()).toEqual(before);
    crm.contacts = [];
    expect(await read()).toEqual(before);
    expect(crm.calls).toBe(calls);
  });
});

describe("no contact in a log line or an error body", () => {
  const PERSONAL = /contact-ada|Ada|Lovelace|ada@client\.test|111 11 11/;

  it("writes the request's line with the id left out, and nothing of the contact, whatever the outcome", async () => {
    const { project } = await seedWithDesk();
    crm.contacts = [makeContact(ADA)];
    const spies = (["log", "error", "warn", "info", "debug"] as const).map((level) => spyOn(console, level));
    const bodies: string[] = [];
    try {
      const refused = async (path: string, as: PersonaName = "pmCh", method = "GET") => {
        const res = await raw(path, as, method);
        expect(res.status).toBeGreaterThanOrEqual(400);
        bodies.push(res.text);
      };
      await raw(listPath(project.id));
      await raw(onePath(project.id, ADA.id));
      const anonymous = await app.request(onePath(project.id, ADA.id));
      expect(anonymous.status).toBe(401);
      bodies.push(await anonymous.text());
      await refused(onePath(project.id, ADA.id), "viewer");
      await refused(onePath(project.id, ADA.id), "salesIt");
      await refused(onePath("no-such-project", ADA.id));
      await refused(onePath(project.id, ADA.id), "pmCh", "DELETE"); // no such route
      await refused(`${onePath(project.id, ADA.id)}/more`);
      await refused(`${listPath(project.id)}/%0Acontact-ada`);
      crm.down = true;
      await refused(onePath(project.id, ADA.id));
      await refused(listPath(project.id));

      const logged = spies.flatMap((spy) => spy.mock.calls.map((args) => args.map(String).join(" ")));
      expect(logged.join("\n")).not.toMatch(PERSONAL);
      expect(logged).toContainEqual(expect.stringMatching(new RegExp(`^GET /projects/${project.id}/desk/contacts/:contactId 200 \\d+ms$`)));
      expect(logged).toContainEqual(expect.stringMatching(new RegExp(`^GET /projects/${project.id}/desk/contacts 200 \\d+ms$`)));
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(bodies.join("\n")).not.toMatch(PERSONAL);
  });

  it("keeps the suite's CORS headers on a refusal whose path was rewritten", async () => {
    const { project } = await seedWithDesk();
    const res = await app.request(onePath(project.id, "c-unknown"), {
      headers: { Authorization: await bearerFor("pmCh"), Origin: "http://localhost:5173" },
    });
    expect(res.status).toBe(404);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:5173");
    expect(res.headers.get("Content-Type")).toContain("application/json");
  });
});
