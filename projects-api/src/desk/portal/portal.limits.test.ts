/**
 * What a signed-in guest may write in an hour (specs/20261221-service-desk-portal T12; D46, R-B6; plan § "portal API"):
 * 20 ticket creations, and 60 file declarations and renewed links together, per guest over all their desks; and at most 3
 * writes of one guest at the same time (T35, R-S1). Against the fake activities-api and the real database. Made-up data only.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { activities, fakeFile, seedTicket } from "../../test-support/world";
import { TEST_ACTIVITIES_URL } from "../../test-support/env";
import {
  app,
  TEST_DESK_PORTAL_URL,
  captureLogs,
  db,
  listGuest,
  portal,
  resetPortalWorld,
  seedDesk,
  sessionFor,
} from "../../test-support/portal";

const { advanceGuestWriteLimitersForTests } = await import("../../lib/rateLimiter");
const { setDeskTicketSettingsForTests } = await import("../deskTickets");

const HOUR_MS = 3_600_000;

beforeEach(resetPortalWorld);

async function world() {
  const { project, desk } = await seedDesk();
  const tess = await listGuest(desk.id, "tess@client.test");
  return { project, desk, tess, cookie: await sessionFor(tess.id) };
}

const decl = () => ({ fileId: crypto.randomUUID(), kind: "attachment", name: "a.pdf", type: "application/pdf", size: 3 });
const decls = (n: number) => Array.from({ length: n }, decl);

const tickets = (deskId: string) => `/portal/v1/desks/${deskId}/tickets`;
const create = (deskId: string, cookie: string, files = 0, over: Record<string, unknown> = {}) =>
  portal("POST", tickets(deskId), {
    cookie,
    body: { ticketId: crypto.randomUUID(), title: "t", ...(files > 0 ? { files: decls(files) } : {}), ...over },
  });
const addFile = (deskId: string, ticketId: string, cookie: string) =>
  portal("POST", `${tickets(deskId)}/${ticketId}/files`, { cookie, body: decl() });

/** `n` creations one after the other; their statuses. */
async function createMany(deskId: string, cookie: string, n: number, files = 0): Promise<number[]> {
  const statuses: number[] = [];
  for (let i = 0; i < n; i++) statuses.push((await create(deskId, cookie, files)).status);
  return statuses;
}
const times = (n: number, status: number) => Array.from({ length: n }, () => status);

/** The guest's one open ticket, with a declared file still pending. */
function pendingTicket(projectId: string, ownerGuestId: string) {
  const file = fakeFile({ status: "pending", declaredAtCreate: true });
  const ticket = seedTicket({ projectId, ownerGuestId, files: [file] });
  return { ticket, file };
}

describe("ticket creations (R-B6)", () => {
  it("20 in an hour; the 21st is 429 with its wait, and nothing is asked of activities-api", async () => {
    const { desk, cookie } = await world();
    expect(await createMany(desk.id, cookie, 20)).toEqual(times(20, 201));
    const asked = activities.requests.length;

    const { result: res, lines } = await captureLogs(() => create(desk.id, cookie));
    expect([res.status, res.json.code]).toEqual([429, "too_many_requests"]);
    const wait = Number(res.headers.get("retry-after"));
    expect(Number.isInteger(wait) && wait > 3500 && wait <= 3600).toBe(true);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(activities.requests).toHaveLength(asked);
    expect(activities.tickets.size).toBe(20);
    expect(lines).toContain("desk.write_limited scope=creations");
  });

  it("lets the portal read how long to wait", async () => {
    const { desk, cookie } = await world();
    await createMany(desk.id, cookie, 20);
    const res = await portal("POST", tickets(desk.id), {
      cookie,
      origin: TEST_DESK_PORTAL_URL,
      body: { ticketId: crypto.randomUUID(), title: "t" },
    });
    expect(res.status).toBe(429);
    expect(res.headers.get("access-control-allow-origin")).toBe(TEST_DESK_PORTAL_URL);
    expect(res.headers.get("access-control-expose-headers")).toContain("Retry-After");
  });

  it("counts a retry of the same ticket too", async () => {
    const { desk, cookie } = await world();
    const ticketId = crypto.randomUUID();
    const answers = [];
    for (let i = 0; i < 21; i++) answers.push((await create(desk.id, cookie, 0, { ticketId })).status);
    expect(answers).toEqual([201, ...times(19, 200), 429]);
  });

  it("holds when they arrive together: with one left, one of three", async () => {
    const { desk, cookie } = await world();
    await createMany(desk.id, cookie, 19);
    const answers = await Promise.all([create(desk.id, cookie), create(desk.id, cookie), create(desk.id, cookie)]);
    expect(answers.map((res) => res.status).sort()).toEqual([201, 429, 429]);
    // Refused by the hour, not by the 3 places (R-S1), which would say one second.
    for (const res of answers.filter((each) => each.status === 429)) {
      expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(3500);
    }
    expect(activities.tickets.size).toBe(20);
  });

  it("is per guest over all their desks, and another guest is not affected", async () => {
    const { desk, tess, cookie } = await world();
    const other = await seedDesk({ name: "Second" });
    await listGuest(other.desk.id, "tess@client.test");
    const ugo = await listGuest(desk.id, "ugo@client.test");

    expect(await createMany(desk.id, cookie, 12)).toEqual(times(12, 201));
    expect(await createMany(other.desk.id, cookie, 9)).toEqual([...times(8, 201), 429]);
    expect((await create(desk.id, await sessionFor(ugo.id))).status).toBe(201);
    // And a second session of the same guest is the same guest.
    expect((await create(desk.id, await sessionFor(tess.id))).status).toBe(429);
  });

  it("opens again as the hour passes", async () => {
    const { desk, cookie } = await world();
    await createMany(desk.id, cookie, 20);
    advanceGuestWriteLimitersForTests(HOUR_MS - 60_000);
    const early = await create(desk.id, cookie);
    expect([early.status, Number(early.headers.get("retry-after")) <= 60]).toEqual([429, true]);
    advanceGuestWriteLimitersForTests(60_000);
    expect((await create(desk.id, cookie)).status).toBe(201);
  });
});

describe("file declarations and renewed links (R-B6)", () => {
  it("6 creations of 10 files, then not one file more, by any route", async () => {
    const { project, desk, tess, cookie } = await world();
    const { ticket, file } = pendingTicket(project.id, tess.id);
    expect(await createMany(desk.id, cookie, 6, 10)).toEqual(times(6, 201));
    const asked = activities.requests.length;

    const added = await addFile(desk.id, ticket.id, cookie);
    const renewed = await portal("POST", `${tickets(desk.id)}/${ticket.id}/files/${file.id}/upload`, { cookie });
    const created = await create(desk.id, cookie, 1);
    for (const res of [added, renewed, created]) {
      expect([res.status, res.json.code]).toEqual([429, "too_many_requests"]);
      expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(3500);
    }
    expect(activities.requests).toHaveLength(asked);
    // A creation with no file is still taken.
    expect((await create(desk.id, cookie)).status).toBe(201);
  });

  it("counts an added file and a renewed link against the same 60", async () => {
    const { project, desk, tess, cookie } = await world();
    const { ticket, file } = pendingTicket(project.id, tess.id);
    await createMany(desk.id, cookie, 5, 10);
    for (let i = 0; i < 5; i++) {
      expect((await portal("POST", `${tickets(desk.id)}/${ticket.id}/files/${file.id}/upload`, { cookie })).status).toBe(200);
    }
    for (let i = 0; i < 5; i++) expect((await addFile(desk.id, ticket.id, cookie)).status).toBe(201);
    expect((await addFile(desk.id, ticket.id, cookie)).status).toBe(429);
  });

  it("a creation that does not fit spends neither window", async () => {
    const { project, desk, tess, cookie } = await world();
    const { ticket } = pendingTicket(project.id, tess.id);
    await createMany(desk.id, cookie, 5, 10);
    await createMany(desk.id, cookie, 1, 5);
    // 55 files and 6 creations: ten more files do not fit.
    for (let i = 0; i < 3; i++) expect((await create(desk.id, cookie, 10)).status).toBe(429);
    // Exactly 14 creations and 5 files are left.
    for (let i = 0; i < 5; i++) expect((await addFile(desk.id, ticket.id, cookie)).status).toBe(201);
    expect(await createMany(desk.id, cookie, 15)).toEqual([...times(14, 201), 429]);
    // Refused by the creations' window: its files are not spent either.
    advanceGuestWriteLimitersForTests(HOUR_MS);
    await createMany(desk.id, cookie, 20);
    for (let i = 0; i < 3; i++) expect((await create(desk.id, cookie, 10)).status).toBe(429);
    const added = [];
    for (let i = 0; i < 61; i++) added.push((await addFile(desk.id, ticket.id, cookie)).status);
    expect(added.filter((status) => status === 429)).toHaveLength(1);
    expect(added.at(-1)).toBe(429);
  });

  it("waits for both windows when both are full", async () => {
    const { desk, cookie } = await world();
    await createMany(desk.id, cookie, 14);
    advanceGuestWriteLimitersForTests(HOUR_MS / 2);
    await createMany(desk.id, cookie, 6, 10);
    // The creations free up in half an hour, the files only in a whole one.
    expect(Number((await create(desk.id, cookie, 1)).headers.get("retry-after"))).toBeGreaterThan(3500);
    expect(Number((await create(desk.id, cookie)).headers.get("retry-after"))).toBeLessThanOrEqual(1800);
  });

  it("does not count editing, confirming, removing or reading", async () => {
    const { project, desk, tess, cookie } = await world();
    const { ticket, file } = pendingTicket(project.id, tess.id);
    await createMany(desk.id, cookie, 6, 10);
    await createMany(desk.id, cookie, 14);
    activities.arrived.add(file.id);
    const base = `${tickets(desk.id)}/${ticket.id}`;
    expect((await portal("PATCH", base, { cookie, body: { title: "x" } })).status).toBe(200);
    expect((await portal("POST", `${base}/files/${file.id}/confirm`, { cookie })).status).toBe(200);
    expect((await portal("DELETE", `${base}/files/${file.id}`, { cookie })).status).toBe(204);
    expect((await portal("GET", base, { cookie })).status).toBe(200);
  });
});

describe("a refusal before the limits spends nothing", () => {
  it("a bad body, an unreadable id, another desk and a closed project", async () => {
    const { project, desk, tess, cookie } = await world();
    const { ticket } = pendingTicket(project.id, tess.id);
    const other = await seedDesk({ name: "Somebody else's" });
    for (let i = 0; i < 25; i++) {
      expect((await create(desk.id, cookie, 0, { title: "" })).status).toBe(400);
      expect((await create(other.desk.id, cookie)).status).toBe(404);
      expect((await portal("POST", `${tickets(desk.id)}/a.b/files`, { cookie, body: decl() })).status).toBe(404);
      expect((await portal("POST", `${tickets(desk.id)}/${ticket.id}/files/a.b/upload`, { cookie })).status).toBe(404);
    }
    await db.project.update({ where: { id: project.id }, data: { state: "closed" } });
    for (let i = 0; i < 25; i++) {
      expect((await create(desk.id, cookie, 10)).status).toBe(409);
      expect((await addFile(desk.id, ticket.id, cookie)).status).toBe(409);
    }
    await db.project.update({ where: { id: project.id }, data: { state: "active" } });
    expect(await createMany(desk.id, cookie, 6, 10)).toEqual(times(6, 201));
    expect(await createMany(desk.id, cookie, 14)).toEqual(times(14, 201));
  });

  it("a service that cannot be asked for want of a setting", async () => {
    const { desk, cookie } = await world();
    const { setDeskTicketSettingsForTests } = await import("../deskTickets");
    setDeskTicketSettingsForTests({ baseUrl: undefined });
    for (let i = 0; i < 25; i++) expect((await create(desk.id, cookie, 10)).json.code).toBe("desk_unconfigured");
    setDeskTicketSettingsForTests(null);
    expect(await createMany(desk.id, cookie, 6, 10)).toEqual(times(6, 201));
  });
});

// ─── Writes at the same time (R-S1) ──────────────────────────────────────────

/**
 * Keeps every write to activities-api unanswered until `release`, as a busy ticket row or a slow bucket would. Assigned, not
 * `spyOn`: the world's `fetch` is a spy already, and it is the one that goes back.
 */
function holdActivities() {
  const behind = globalThis.fetch;
  let open = () => {};
  const gate = new Promise<void>((done) => void (open = done));
  const held = { count: 0 };
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (String(url).startsWith(TEST_ACTIVITIES_URL) && (init?.method ?? "GET") !== "GET") {
      held.count++;
      await gate;
    }
    return behind(url as string, init);
  }) as typeof fetch;
  return {
    held,
    release() {
      globalThis.fetch = behind;
      open();
    },
  };
}

async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 500 && !condition(); i++) await Bun.sleep(2);
  if (!condition()) throw new Error("the writes never reached activities-api");
}

/** The guest's open ticket with a declared file, and every write route of it. */
function writesOn(deskId: string, projectId: string, guestId: string, cookie: string) {
  const { ticket, file } = pendingTicket(projectId, guestId);
  const one = `${tickets(deskId)}/${ticket.id}`;
  return {
    creation: () => create(deskId, cookie),
    edit: () => portal("PATCH", one, { cookie, body: { title: "new" } }),
    declaration: () => addFile(deskId, ticket.id, cookie),
    link: () => portal("POST", `${one}/files/${file.id}/upload`, { cookie }),
    confirm: () => portal("POST", `${one}/files/${file.id}/confirm`, { cookie }),
    removal: () => portal("DELETE", `${one}/files/${file.id}`, { cookie }),
  };
}

type Write = () => ReturnType<typeof portal>;

/** The guest's three places taken by writes waiting on activities-api; `release` lets them answer. */
async function occupy(write: Write) {
  const hold = holdActivities();
  const answers = [write(), write(), write()];
  await until(() => hold.held.count === 3).catch((error) => {
    hold.release();
    throw error;
  });
  return {
    held: hold.held,
    async release() {
      hold.release();
      return (await Promise.all(answers)).map((answer) => answer.status);
    },
  };
}

/** All three places are free: three writes wait on activities-api together, and none is refused. */
async function expectThreeFreePlaces(write: Write): Promise<void> {
  const places = await occupy(write);
  expect(await places.release()).not.toContain(429);
}

describe("writes at the same time (R-S1)", () => {
  let places: Awaited<ReturnType<typeof occupy>> | null = null;
  afterEach(async () => {
    await places?.release();
    places = null;
    setDeskTicketSettingsForTests(null);
  });

  it("with three waiting, the fourth on any write route and any desk is 429 for one second, and nothing is asked", async () => {
    const { project, desk, tess, cookie } = await world();
    const writes = writesOn(desk.id, project.id, tess.id, cookie);
    const other = await seedDesk({ name: "Second" });
    await listGuest(other.desk.id, "tess@client.test");
    const elsewhere = writesOn(other.desk.id, other.project.id, tess.id, cookie);
    const taken = await occupy(writes.edit);
    places = taken;
    const asked = activities.requests.length;

    for (const [name, write] of [...Object.entries(writes), ...Object.entries(elsewhere)]) {
      const { result: res, lines } = await captureLogs(write);
      expect([name, res.status, res.json?.code]).toEqual([name, 429, "too_many_requests"]);
      expect(res.headers.get("retry-after")).toBe("1");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(lines).toContain("desk.write_limited scope=concurrent");
    }
    expect(taken.held.count).toBe(3);
    expect(activities.requests).toHaveLength(asked);
    expect(await taken.release()).toEqual(times(3, 200));
    places = null;
    expect((await writes.creation()).status).toBe(201);
  });

  it("lets the portal read how long to wait", async () => {
    const { project, desk, tess, cookie } = await world();
    places = await occupy(writesOn(desk.id, project.id, tess.id, cookie).edit);
    const res = await portal("POST", tickets(desk.id), {
      cookie,
      origin: TEST_DESK_PORTAL_URL,
      body: { ticketId: crypto.randomUUID(), title: "t" },
    });
    expect(res.status).toBe(429);
    expect(res.headers.get("access-control-allow-origin")).toBe(TEST_DESK_PORTAL_URL);
    expect(res.headers.get("access-control-expose-headers")).toContain("Retry-After");
  });

  it("is per guest, not per session, and another guest is not affected", async () => {
    const { project, desk, tess, cookie } = await world();
    const ugo = await listGuest(desk.id, "ugo@client.test");
    places = await occupy(writesOn(desk.id, project.id, tess.id, cookie).edit);
    expect((await create(desk.id, await sessionFor(tess.id))).status).toBe(429);
    // Seen to reach activities-api while her three places are still taken.
    const reached = places.held;
    const theirs = create(desk.id, await sessionFor(ugo.id));
    await until(() => reached.count === 4);
    await places.release();
    places = null;
    expect((await theirs).status).toBe(201);
  });

  it("leaves reads and the gate's other refusals as they were", async () => {
    const { project, desk, tess, cookie } = await world();
    const writes = writesOn(desk.id, project.id, tess.id, cookie);
    const elsewhere = await seedDesk({ name: "Somebody else's" });
    const closed = await seedDesk({ name: "Closed", state: "closed" });
    await listGuest(closed.desk.id, "tess@client.test");
    places = await occupy(writes.edit);

    expect((await portal("GET", tickets(desk.id), { cookie })).status).toBe(200);
    expect((await portal("GET", "/portal/v1/me", { cookie })).status).toBe(200);
    expect((await create(desk.id, "")).status).toBe(401);
    expect((await create(elsewhere.desk.id, cookie)).json.code).toBe("desk_not_found");
    expect((await create(closed.desk.id, cookie)).json.code).toBe("project_not_open");
  });

  it("spends no hourly window when it refuses", async () => {
    const { project, desk, tess, cookie } = await world();
    const writes = writesOn(desk.id, project.id, tess.id, cookie);
    places = await occupy(writes.edit);
    for (let i = 0; i < 25; i++) {
      expect((await create(desk.id, cookie, 10)).status).toBe(429);
      expect((await writes.declaration()).status).toBe(429);
      expect((await writes.link()).status).toBe(429);
    }
    await places.release();
    places = null;
    expect(await createMany(desk.id, cookie, 6, 10)).toEqual(times(6, 201));
    expect(await createMany(desk.id, cookie, 14)).toEqual(times(14, 201));
  });

  it("gives the place back after an answer and after a refusal of any kind", async () => {
    const { project, desk, tess, cookie } = await world();
    const writes = writesOn(desk.id, project.id, tess.id, cookie);
    const one = `${tickets(desk.id)}/${crypto.randomUUID()}`;
    for (let i = 0; i < 4; i++) {
      expect((await writes.edit()).status).toBe(200);
      // Refused by the body, by the id, by projects-api's own setting and by activities-api.
      expect((await create(desk.id, cookie, 0, { title: "" })).status).toBe(400);
      expect((await portal("POST", `${tickets(desk.id)}/a.b/files`, { cookie, body: decl() })).status).toBe(404);
      setDeskTicketSettingsForTests({ baseUrl: undefined });
      expect((await create(desk.id, cookie)).json.code).toBe("desk_unconfigured");
      setDeskTicketSettingsForTests(null);
      expect((await portal("PATCH", one, { cookie, body: { title: "x" } })).json.code).toBe("ticket_not_found");
    }
    await expectThreeFreePlaces(writes.edit);
  });

  it("gives the place back after the hourly limit refuses", async () => {
    const { project, desk, tess, cookie } = await world();
    const writes = writesOn(desk.id, project.id, tess.id, cookie);
    await createMany(desk.id, cookie, 20);
    for (let i = 0; i < 4; i++) expect((await create(desk.id, cookie)).status).toBe(429);
    await expectThreeFreePlaces(writes.edit);
  });

  it("gives the place back after an error nobody expected", async () => {
    const { project, desk, tess, cookie } = await world();
    const writes = writesOn(desk.id, project.id, tess.id, cookie);
    // The creation's own read of the desk fails: nothing catches it before the global handler. The gate does not read this.
    const delegate = db.serviceDesk;
    Object.defineProperty(db, "serviceDesk", {
      configurable: true,
      get: () => {
        throw new Error("the database is gone");
      },
    });
    try {
      const { result } = await captureLogs(async () => [
        (await writes.creation()).status,
        (await writes.creation()).status,
        (await writes.creation()).status,
      ]);
      expect(result).toEqual([500, 500, 500]);
    } finally {
      Object.defineProperty(db, "serviceDesk", { configurable: true, writable: true, value: delegate });
    }
    await expectThreeFreePlaces(writes.edit);
  });

  it("gives the place back when activities-api breaks off or passes its deadline, and holds it until then", async () => {
    const { project, desk, tess, cookie } = await world();
    const writes = writesOn(desk.id, project.id, tess.id, cookie);
    activities.script.push({ lost: "broken", written: false });
    expect((await writes.edit()).json.code).toBe("tickets_unavailable");

    setDeskTicketSettingsForTests({ timeoutMs: 300 });
    activities.script.push(...Array.from({ length: 3 }, () => ({ lost: "hang" as const, written: false })));
    const asked = activities.requests.length;
    const waiting = [writes.edit(), writes.confirm(), writes.removal()];
    await until(() => activities.requests.length === asked + 3);
    expect((await writes.edit()).status).toBe(429);
    const { result } = await captureLogs(() => Promise.all(waiting));
    expect(result.map((res) => res.json.code)).toEqual(["tickets_unavailable", "tickets_unavailable", "tickets_unavailable"]);
    setDeskTicketSettingsForTests(null);
    await expectThreeFreePlaces(writes.edit);
  });

  it("gives no place to a request whose body never ends", async () => {
    const { project, desk, tess, cookie } = await world();
    const writes = writesOn(desk.id, project.id, tess.id, cookie);
    const open: ReadableStreamDefaultController<Uint8Array>[] = [];
    const silent = (method: string, path: string) =>
      app.request(path, {
        method,
        // With a length declared the global cap lets the request through unread, as for a client that sends nothing.
        headers: { "Content-Type": "application/json", "Content-Length": "2", Cookie: cookie },
        body: new ReadableStream<Uint8Array>({ start: (controller) => void open.push(controller) }),
        duplex: "half",
      } as RequestInit);
    const waiting = [1, 2, 3].map(() => silent("POST", tickets(desk.id)));
    await Bun.sleep(30);
    await expectThreeFreePlaces(writes.edit);
    for (const controller of open) {
      controller.enqueue(new TextEncoder().encode("{}"));
      controller.close();
    }
    // Once the body arrives each is judged like any other: here, a ticket with no title.
    expect((await Promise.all(waiting)).map((res) => res.status)).toEqual([400, 400, 400]);
  });

  it("lets through the portal's own flow of one ticket with 10 files", async () => {
    const { desk, cookie } = await world();
    const files = decls(10);
    const ticketId = crypto.randomUUID();
    const opened = await create(desk.id, cookie, 0, { ticketId, files });
    const statuses = [opened.status];
    for (const { fileId } of files) {
      const one = `${tickets(desk.id)}/${ticketId}/files/${fileId}`;
      statuses.push((await portal("POST", `${one}/upload`, { cookie })).status);
      activities.arrived.add(fileId);
      statuses.push((await portal("POST", `${one}/confirm`, { cookie })).status);
    }
    expect(statuses).toEqual([201, ...times(20, 200)]);
  });

  // A write route added without the limit shows up here: the list is the assembled app's own.
  it("holds every route of the portal that writes, the sign-in's three apart", async () => {
    const SIGN_IN = ["POST /portal/v1/sign-in/code", "POST /portal/v1/sign-in/verify", "POST /portal/v1/sign-out"];
    const routes = [
      ...new Set(
        app.routes
          .filter(({ method, path }) => !["GET", "HEAD", "OPTIONS", "ALL"].includes(method) && path.startsWith("/portal/"))
          .map(({ method, path }) => `${method} ${path}`),
      ),
    ].filter((route) => !SIGN_IN.includes(route));
    expect(routes.length).toBeGreaterThanOrEqual(6);

    const { project, desk, tess, cookie } = await world();
    const { ticket, file } = pendingTicket(project.id, tess.id);
    places = await occupy(writesOn(desk.id, project.id, tess.id, cookie).edit);
    const params: Record<string, string> = { deskId: desk.id, ticketId: ticket.id, fileId: file.id };
    for (const route of routes) {
      const [method, pattern] = route.split(" ") as [string, string];
      const path = pattern.replace(/:(\w+)/g, (_, name: string) => params[name] ?? "x");
      const res = await portal(method, path, { cookie, body: {} });
      expect([route, res.status, res.headers.get("retry-after")]).toEqual([route, 429, "1"]);
    }
  });
});
