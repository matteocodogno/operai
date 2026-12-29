/**
 * The portal's routes as a whole (specs/20261221-service-desk-portal T12; AC-5.8, R-B2, plan § "Gate order"): which there
 * are, what every write is refused with before it reaches activities-api, and how large a body each takes, through the real
 * `src/index.ts`. Made-up data only.
 */

import { beforeEach, describe, expect, it } from "bun:test";
import { activities, fakeFile, seedTicket } from "../../test-support/world";
import {
  TEST_DESK_PORTAL_URL,
  app,
  db,
  listGuest,
  portal,
  removeEntry,
  resetPortalWorld,
  seedDesk,
  sessionFor,
} from "../../test-support/portal";

beforeEach(resetPortalWorld);

const KIB = 1024;

async function world() {
  const { project, desk } = await seedDesk();
  const tess = await listGuest(desk.id, "tess@client.test");
  const file = fakeFile();
  const ticket = seedTicket({ projectId: project.id, ownerGuestId: tess.id, files: [file] });
  return { project, desk, tess, ticket, file, cookie: await sessionFor(tess.id) };
}
type World = Awaited<ReturnType<typeof world>>;

const decl = () => ({ fileId: crypto.randomUUID(), kind: "attachment", name: "a.pdf", type: "application/pdf", size: 3 });
const newTicket = () => ({ ticketId: crypto.randomUUID(), title: "t" });

/** Every write of the portal past the sign-in, with a body that would be taken. */
const WRITES: readonly [string, "POST" | "PATCH" | "DELETE", (w: World, deskId: string) => string, () => unknown][] = [
  ["create", "POST", (_w, desk) => `/portal/v1/desks/${desk}/tickets`, newTicket],
  ["edit", "PATCH", (w, desk) => `/portal/v1/desks/${desk}/tickets/${w.ticket.id}`, () => ({ title: "x" })],
  ["add a file", "POST", (w, desk) => `/portal/v1/desks/${desk}/tickets/${w.ticket.id}/files`, decl],
  ["confirm", "POST", (w, desk) => `/portal/v1/desks/${desk}/tickets/${w.ticket.id}/files/${w.file.id}/confirm`, () => undefined],
  ["new link", "POST", (w, desk) => `/portal/v1/desks/${desk}/tickets/${w.ticket.id}/files/${w.file.id}/upload`, () => undefined],
  ["remove", "DELETE", (w, desk) => `/portal/v1/desks/${desk}/tickets/${w.ticket.id}/files/${w.file.id}`, () => undefined],
];

describe("the portal's routes (AC-5.8)", () => {
  it("are these and no other: none changes a ticket's state", () => {
    const routes = new Set(
      app.routes.filter((r) => r.path.startsWith("/portal/") && r.method !== "ALL").map((r) => `${r.method} ${r.path}`),
    );
    expect([...routes].sort()).toEqual([
      "DELETE /portal/v1/desks/:deskId/tickets/:ticketId/files/:fileId",
      "GET /portal/v1/desks/:deskId/tickets",
      "GET /portal/v1/desks/:deskId/tickets/:ticketId",
      "GET /portal/v1/desks/:deskId/tickets/:ticketId/files/:fileId/url",
      "GET /portal/v1/me",
      "GET /portal/v1/title",
      "PATCH /portal/v1/desks/:deskId/tickets/:ticketId",
      "POST /portal/v1/desks/:deskId/tickets",
      "POST /portal/v1/desks/:deskId/tickets/:ticketId/files",
      "POST /portal/v1/desks/:deskId/tickets/:ticketId/files/:fileId/confirm",
      "POST /portal/v1/desks/:deskId/tickets/:ticketId/files/:fileId/upload",
      "POST /portal/v1/sign-in/code",
      "POST /portal/v1/sign-in/verify",
      "POST /portal/v1/sign-out",
    ]);
  });

  it.each(["state", "completed", "startedAt", "completedAt"])("an edit with `%s` is 400 and asks nothing", async (member) => {
    const w = await world();
    const res = await portal("PATCH", `/portal/v1/desks/${w.desk.id}/tickets/${w.ticket.id}`, { cookie: w.cookie, body: { [member]: "done" } });
    expect([res.status, res.json.code]).toEqual([400, "validation_failed"]);
    expect(activities.requests).toHaveLength(0);
  });
});

describe.each(WRITES)("%s: the gate, in order", (_name, method, path, body) => {
  const send = (w: World, over: { desk?: string; cookie?: string | null; body?: unknown; contentType?: string | null } = {}) =>
    portal(method, path(w, over.desk ?? w.desk.id), {
      cookie: over.cookie === undefined ? w.cookie : over.cookie,
      body: "body" in over ? over.body : body(),
      ...(over.contentType === undefined ? {} : { contentType: over.contentType }),
    });
  const refused = (res: { status: number; json: { code?: string } }) => [res.status, res.json.code];

  it("no session is 401, whatever the body, and nothing is asked", async () => {
    const w = await world();
    expect(refused(await send(w, { cookie: null, body: { nonsense: true } }))).toEqual([401, "sign_in_required"]);
    expect(refused(await send(w, { cookie: "__Host-desk_session=forged" }))).toEqual([401, "sign_in_required"]);
    expect(activities.requests).toHaveLength(0);
  });

  it("removed from the desk or the desk deactivated: 404 `desk_not_found` from the next request", async () => {
    const w = await world();
    await removeEntry(w.desk.id, w.tess.id);
    // Another desk keeps the session alive.
    const other = await seedDesk({ name: "Second" });
    await listGuest(other.desk.id, "tess@client.test");
    expect(refused(await send(w))).toEqual([404, "desk_not_found"]);
    await db.serviceDeskEntry.update({ where: { deskId_guestId: { deskId: w.desk.id, guestId: w.tess.id } }, data: { removedAt: null } });
    await db.serviceDesk.update({ where: { id: w.desk.id }, data: { active: false } });
    expect(refused(await send(w))).toEqual([404, "desk_not_found"]);
    expect(refused(await send(w, { desk: "no-such-desk" }))).toEqual([404, "desk_not_found"]);
    expect(activities.requests).toHaveLength(0);
  });

  it("an erased guest is 401", async () => {
    const w = await world();
    await db.deskGuest.update({ where: { id: w.tess.id }, data: { email: null, erasedAt: new Date() } });
    expect(refused(await send(w))).toEqual([401, "sign_in_required"]);
    expect(activities.requests).toHaveLength(0);
  });

  it("a request that does not say JSON is 415, and nothing is asked (cross-site)", async () => {
    const w = await world();
    for (const contentType of [null, "text/plain", "multipart/form-data"]) {
      expect((await send(w, { contentType })).status).toBe(415);
    }
    expect(activities.requests).toHaveLength(0);
  });
});

describe("a body that is not an object", () => {
  it.each([undefined, "null", "[]", '"text"', "7", "{", '{"__proto__": {"title": "x"}}'])(
    "%p is 400 on create and edit, as Problem JSON, and nothing is asked",
    async (raw) => {
      const w = await world();
      const base = `/portal/v1/desks/${w.desk.id}/tickets`;
      for (const [method, path] of [["POST", base], ["PATCH", `${base}/${w.ticket.id}`]] as const) {
        // An edit of nothing is taken as it is.
        if (method === "PATCH" && raw?.startsWith('{"__proto__"')) continue;
        const res = await portal(method, path, { cookie: w.cookie, ...(raw === undefined ? {} : { raw }) });
        expect([res.status, res.json?.status]).toEqual([400, 400]);
      }
      expect(activities.requests).toHaveLength(0);
    },
  );
});

describe("cross-origin (R-G5)", () => {
  it.each(["PATCH", "DELETE", "POST"])("a preflight for %s passes for the portal's origin alone", async (method) => {
    const ask = (origin: string) =>
      portal("OPTIONS", "/portal/v1/desks/d/tickets/t", { origin, headers: { "Access-Control-Request-Method": method } });
    const ours = await ask(TEST_DESK_PORTAL_URL);
    expect(ours.headers.get("access-control-allow-origin")).toBe(TEST_DESK_PORTAL_URL);
    expect(ours.headers.get("access-control-allow-methods")).toContain(method);
    expect((await ask("https://elsewhere.test")).headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("how large a body is (R-B2)", () => {
  /** A description of `bytes` of JSON, as one paragraph. */
  const described = (bytes: number) => {
    const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "" }] }] };
    doc.content[0]!.content[0]!.text = "x".repeat(bytes - JSON.stringify(doc).length);
    return doc;
  };
  const NEARLY = 128 * KIB - 1;

  it("a description just under 128 KiB is saved by create and by edit", async () => {
    const w = await world();
    const description = described(NEARLY);
    const created = await portal("POST", `/portal/v1/desks/${w.desk.id}/tickets`, { cookie: w.cookie, body: { ...newTicket(), description } });
    expect(created.status).toBe(201);
    expect(created.json.ticket.description).toEqual(description);
    const edited = await portal("PATCH", `/portal/v1/desks/${w.desk.id}/tickets/${w.ticket.id}`, { cookie: w.cookie, body: { description } });
    expect(edited.status).toBe(200);
    expect(edited.json.description).toEqual(description);
  });

  it("over 192 KiB is 413 on create and edit, and nothing is asked", async () => {
    const w = await world();
    const description = described(192 * KIB);
    for (const res of [
      await portal("POST", `/portal/v1/desks/${w.desk.id}/tickets`, { cookie: w.cookie, body: { ...newTicket(), description } }),
      await portal("PATCH", `/portal/v1/desks/${w.desk.id}/tickets/${w.ticket.id}`, { cookie: w.cookie, body: { description } }),
    ]) {
      expect(res.status).toBe(413);
    }
    expect(activities.requests).toHaveLength(0);
  });

  it("every other route keeps 64 KiB", async () => {
    const w = await world();
    const big = JSON.stringify({ email: `${"a".repeat(64 * KIB)}@client.test` });
    const base = `/portal/v1/desks/${w.desk.id}/tickets`;
    for (const [method, path] of [
      ["POST", `${base}/${w.ticket.id}/files`],
      ["POST", `${base}/${w.ticket.id}/files/${w.file.id}/confirm`],
      ["DELETE", `${base}/${w.ticket.id}/files/${w.file.id}`],
      ["POST", `${base}/${w.ticket.id}`],
      ["PATCH", base],
      ["POST", "/portal/v1/sign-in/code"],
      ["POST", "/portal/v1/sign-in/verify"],
    ] as const) {
      expect((await portal(method, path, { cookie: w.cookie, raw: big })).status).toBe(413);
    }
    expect(activities.requests).toHaveLength(0);
  });
});
