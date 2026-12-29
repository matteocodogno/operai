/**
 * What guests are told of a desk's title (specs/20261221-service-desk-portal T30; US-10, AC-10.1, AC-10.7, AC-10.9, AC-10.11;
 * plan § The title guests see, "What proves AC-10.11"). Runs the ASSEMBLED app against the `*_test` database; notify-api and
 * activities-api are fakes. The portal's routes are read from the app's own table, so a route with no case below fails the file.
 * Made-up data only; each desk's title is a string found nowhere else.
 */

import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { activities, call, fakeFile, seedTicket } from "../../test-support/world";
import {
  TEST_DESK_PORTAL_URL,
  app,
  askCode,
  db,
  lastCode,
  listGuest,
  notifyEmails,
  portal,
  removeEntry,
  resetPortalWorld,
  seedDesk,
  sessionFor,
  settleDeskEmails,
  verify,
  wrongCode,
} from "../../test-support/portal";

const { env } = await import("../../lib/env");
const { resetSignInLimiters } = await import("../../lib/rateLimiter");

setDefaultTimeout(60_000);

const DEFAULT_TITLE = env.DESK_DEFAULT_TITLE;
beforeEach(resetPortalWorld);
afterEach(() => {
  env.DESK_DEFAULT_TITLE = DEFAULT_TITLE;
});

const TITLES = {
  alpha: "zq-title-alpha-81f3",
  beta: "zq-title-beta-4c0e",
  gamma: "zq-title-gamma-d927",
  delta: "zq-title-delta-6ab5",
} as const;
type DeskKey = keyof typeof TITLES;
const DESKS = Object.keys(TITLES) as DeskKey[];

const GUEST = "anna@client.test";

interface Desk {
  readonly projectId: string;
  readonly deskId: string;
}

/**
 * Four desks. Anna is on `alpha`; on `gamma`, which is deactivated; and was removed from `delta`. `beta` is another guest's
 * alone. With `titled` false the same desks have no title of their own.
 */
async function world(titled = true) {
  const make = async (key: DeskKey, over: { active?: boolean } = {}): Promise<Desk> => {
    const { project, desk } = await seedDesk({ name: `Project ${key}`, ...over });
    if (titled) await db.serviceDesk.update({ where: { id: desk.id }, data: { title: TITLES[key] } });
    return { projectId: project.id, deskId: desk.id };
  };
  const desks = { alpha: await make("alpha"), beta: await make("beta"), gamma: await make("gamma", { active: false }), delta: await make("delta") };
  const anna = await listGuest(desks.alpha.deskId, GUEST);
  await listGuest(desks.gamma.deskId, GUEST);
  await listGuest(desks.delta.deskId, GUEST, { removed: true });
  await listGuest(desks.beta.deskId, "bruno@client.test");
  return { desks, anna };
}
type World = Awaited<ReturnType<typeof world>>;

async function setTitles(w: World) {
  for (const key of DESKS) await db.serviceDesk.update({ where: { id: w.desks[key].deskId }, data: { title: TITLES[key] } });
}

// ─── The routes, one case each ───────────────────────────────────────────────

interface Case {
  /** What a signed-in guest gets on their own desk: proof that the request reached the route and would be served. */
  readonly ok: number;
  /** The answer is one that names the guest's own desks with their titles. */
  readonly namesTitles?: true;
  /** Which of the ticket's files the path's `{fileId}` is. */
  readonly file?: "pending" | "stored";
  readonly body?: (signedInCode: string) => unknown;
}

const decl = () => ({ fileId: crypto.randomUUID(), kind: "attachment", name: "a.pdf", type: "application/pdf", size: 3 });

const CASES: Record<string, Case> = {
  "GET /portal/v1/title": { ok: 200 },
  "GET /portal/v1/me": { ok: 200, namesTitles: true },
  "POST /portal/v1/sign-in/code": { ok: 202, body: () => ({ email: GUEST }) },
  "POST /portal/v1/sign-in/verify": { ok: 200, namesTitles: true, body: (code) => ({ email: GUEST, code }) },
  "POST /portal/v1/sign-out": { ok: 204 },
  "GET /portal/v1/desks/:deskId/tickets": { ok: 200 },
  "GET /portal/v1/desks/:deskId/tickets/:ticketId": { ok: 200 },
  "GET /portal/v1/desks/:deskId/tickets/:ticketId/files/:fileId/url": { ok: 200, file: "stored" },
  "POST /portal/v1/desks/:deskId/tickets": { ok: 201, body: () => ({ ticketId: crypto.randomUUID(), title: "t", files: [decl()] }) },
  "PATCH /portal/v1/desks/:deskId/tickets/:ticketId": { ok: 200, body: () => ({ title: "x" }) },
  "POST /portal/v1/desks/:deskId/tickets/:ticketId/files": { ok: 201, body: decl },
  "POST /portal/v1/desks/:deskId/tickets/:ticketId/files/:fileId/confirm": { ok: 200, file: "pending" },
  "POST /portal/v1/desks/:deskId/tickets/:ticketId/files/:fileId/upload": { ok: 200, file: "pending" },
  "DELETE /portal/v1/desks/:deskId/tickets/:ticketId/files/:fileId": { ok: 204, file: "stored" },
};

/** The portal's routes as the assembled app has them. */
const served = (): string[] => [
  ...new Set(app.routes.filter((r) => r.path.startsWith("/portal") && r.method !== "ALL").map((r) => `${r.method} ${r.path}`)),
];

/** A ticket of the desk's project that the guest owns, with one file of each kind, the pending one already in the bucket. */
function ticketOn(desk: Desk, ownerGuestId: string) {
  const pending = fakeFile({ status: "pending", declaredAtCreate: true });
  const stored = fakeFile();
  const ticket = seedTicket({ projectId: desk.projectId, ownerGuestId, files: [pending, stored] });
  activities.arrived.add(pending.id);
  return { ticket, pending, stored };
}

/** One request of the route `key` for `desk`, with a ticket that would be served to its owner there. */
async function request(key: string, desk: Desk, ownerGuestId: string, cookie: string | null, code = "00000000", ticketDesk = desk) {
  const [method, path] = key.split(" ") as [string, string];
  const the = CASES[key]!;
  const { ticket, pending, stored } = ticketOn(ticketDesk, ownerGuestId);
  const url = path
    .replace(":deskId", desk.deskId)
    .replace(":ticketId", ticket.id)
    .replace(":fileId", the.file === "pending" ? pending.id : stored.id);
  return portal(method, url, { cookie, ...(the.body ? { body: the.body(code) } : {}) });
}
type Answer = Awaited<ReturnType<typeof portal>>;

/** Which of the desks' own titles the status, the headers or the body hold. */
function titlesIn(res: Answer): DeskKey[] {
  const all = `${res.status}\n${[...res.headers].join("\n")}\n${res.text}`.toLowerCase();
  return DESKS.filter((key) => all.includes(TITLES[key]));
}

const perDesk = (key: string) => key.includes(":deskId");

describe("every portal route has a case (AC-10.11)", () => {
  it("the cases are the routes of the assembled app, and nothing else is mounted under the portal", () => {
    expect(served().sort()).toEqual(Object.keys(CASES).sort());
    // A handler mounted with `all` would not show as a route above: only the router-wide middleware may.
    const unnamed = app.routes.filter((r) => r.path.startsWith("/portal") && r.method === "ALL").map((r) => r.path);
    expect([...new Set(unnamed)]).toEqual(["/portal/v1/*"]);
  });
});

// ─── Without a session ───────────────────────────────────────────────────────

/** A guest listed on `alpha` alone, and their session. */
async function guestOfAlpha(w: World, email: string) {
  const guest = (await db.deskGuest.findFirst({ where: { email } })) ?? (await listGuest(w.desks.alpha.deskId, email));
  return { guest, cookie: await sessionFor(guest.id) };
}

interface Caller {
  /** The session cookie of one request: made anew each time, since a sign-out ends it. */
  readonly cookie: (w: World) => Promise<string | null>;
  readonly me: number;
  readonly desk: number;
}

const OUTSIDERS: Record<string, Caller> = {
  "no cookie": { cookie: async () => null, me: 401, desk: 401 },
  "a made-up cookie": { cookie: async () => "__Host-desk_session=made-up", me: 401, desk: 401 },
  "an expired session": {
    cookie: async (w) => {
      const { guest, cookie } = await guestOfAlpha(w, "expired@client.test");
      await db.guestSession.updateMany({ where: { guestId: guest.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
      return cookie;
    },
    me: 401,
    desk: 401,
  },
  "a signed-out session": {
    cookie: async (w) => {
      const { cookie } = await guestOfAlpha(w, "left@client.test");
      expect((await portal("POST", "/portal/v1/sign-out", { cookie })).status).toBe(204);
      return cookie;
    },
    me: 401,
    desk: 401,
  },
  "the session of an erased guest": {
    cookie: async (w) => {
      const { guest, cookie } = await guestOfAlpha(w, `erased-${crypto.randomUUID()}@client.test`);
      await db.deskGuest.update({ where: { id: guest.id }, data: { email: null, erasedAt: new Date() } });
      return cookie;
    },
    me: 401,
    desk: 401,
  },
  "the session of a guest removed from their only desk": {
    cookie: async (w) => {
      const { guest, cookie } = await guestOfAlpha(w, `cut-${crypto.randomUUID()}@client.test`);
      await removeEntry(w.desks.alpha.deskId, guest.id);
      return cookie;
    },
    me: 403,
    desk: 404,
  },
  "the session of a guest whose only desk is deactivated": {
    cookie: async (w) => {
      const email = "asleep@client.test";
      const guest = (await db.deskGuest.findFirst({ where: { email } })) ?? (await listGuest(w.desks.gamma.deskId, email));
      return sessionFor(guest.id);
    },
    me: 403,
    desk: 404,
  },
};

describe("without a session no route gives a desk's own title (AC-10.11)", () => {
  it.each(Object.entries(OUTSIDERS))("%s", async (_name, caller) => {
    const w = await world();
    const expected = (key: string): number => {
      if (perDesk(key)) return caller.desk;
      if (key === "GET /portal/v1/me") return caller.me;
      // The code is checked, not the cookie: a wrong one is refused.
      if (key === "POST /portal/v1/sign-in/verify") return 401;
      return CASES[key]!.ok;
    };
    for (const key of served()) {
      for (const target of perDesk(key) ? DESKS : (["alpha"] as const)) {
        resetSignInLimiters();
        const cookie = await caller.cookie(w);
        const res = await request(key, w.desks[target], w.anna.id, cookie);
        await settleDeskEmails();
        expect({ key, target, status: res.status, titles: titlesIn(res) }).toEqual({ key, target, status: expected(key), titles: [] });
      }
    }
  });
});

describe("the sign-in routes answer the same bytes as before a desk had a title (AC-10.11)", () => {
  const bytes = (res: Answer) => JSON.stringify([res.status, [...res.headers].filter(([name]) => name !== "date").sort(), res.text]);

  async function answers() {
    resetSignInLimiters();
    const seen: Record<string, string> = {};
    seen["code, listed"] = bytes(await askCode(GUEST));
    seen["code, unlisted"] = bytes(await askCode("nobody@client.test"));
    await askCode(GUEST);
    await askCode(GUEST);
    await settleDeskEmails();
    const sent = notifyEmails.sent.length;
    seen["code, over the limit"] = bytes(await askCode(GUEST));
    await settleDeskEmails();
    expect(notifyEmails.sent).toHaveLength(sent);
    seen["verify, wrong code"] = bytes(await verify(GUEST, wrongCode(await lastCode())));
    seen["verify, unlisted"] = bytes(await verify("nobody@client.test", "00000000"));
    seen["title"] = bytes(await portal("GET", "/portal/v1/title"));
    return seen;
  }

  it("for a listed, an unlisted and an over-limit address, a wrong code, and `/title`", async () => {
    const w = await world(false);
    const before = await answers();
    await setTitles(w);
    expect(await answers()).toEqual(before);
  });
});

// ─── Signed in ───────────────────────────────────────────────────────────────

describe("a signed-in guest learns the titles of the active desks that list them, and no other (AC-10.11)", () => {
  it("every route, with the id of each desk: only `/me` and `verify` name a title, and it is their own desk's", async () => {
    const w = await world();
    for (const key of served()) {
      for (const target of perDesk(key) ? DESKS : (["alpha"] as const)) {
        resetSignInLimiters();
        let code: string | undefined;
        if (key === "POST /portal/v1/sign-in/verify") {
          await askCode(GUEST);
          code = await lastCode();
        }
        const res = await request(key, w.desks[target], w.anna.id, await sessionFor(w.anna.id), code);
        await settleDeskEmails();
        expect({ key, target, status: res.status, titles: titlesIn(res) }).toEqual({
          key,
          target,
          status: target === "alpha" ? CASES[key]!.ok : 404,
          titles: CASES[key]!.namesTitles ? ["alpha"] : [],
        });
      }
    }
  });

  it("their own desk's id with a ticket of another desk gives no title", async () => {
    const w = await world();
    for (const key of served().filter((each) => each.includes(":ticketId"))) {
      const res = await request(key, w.desks.alpha, w.anna.id, await sessionFor(w.anna.id), undefined, w.desks.beta);
      expect({ key, status: res.status, titles: titlesIn(res) }).toEqual({ key, status: 404, titles: [] });
    }
  });
});

// ─── The emails ──────────────────────────────────────────────────────────────

const addGuest = (desk: Desk, email: string) => call("POST", `/projects/${desk.projectId}/desk/guests`, { as: "pmCh", body: { email } });

describe("the emails (AC-10.8, AC-10.9, AC-10.11)", () => {
  it("the code email carries the default, also for a guest whose only desk has a title", async () => {
    await world();
    await askCode("bruno@client.test");
    const code = await lastCode();
    expect(notifyEmails.sent.map((mail) => mail.data)).toEqual([{ code, validMinutes: 10, title: DEFAULT_TITLE }]);
    expect(JSON.stringify(notifyEmails.sent)).not.toContain("zq-title");
  });

  it("a desk's access email carries that desk's title and no other, also to a guest of another titled desk", async () => {
    const w = await world();
    expect((await addGuest(w.desks.alpha, "bruno@client.test")).status).toBe(201);
    expect(notifyEmails.access.map((mail) => mail.data)).toEqual([{ deskName: "Project alpha", title: TITLES.alpha }]);
    expect(DESKS.filter((key) => JSON.stringify(notifyEmails.access).includes(TITLES[key]))).toEqual(["alpha"]);
  });
});

// ─── What a guest is told (AC-10.1, AC-10.7) ─────────────────────────────────

describe("GET /portal/v1/title (AC-10.1, AC-10.9)", () => {
  it("answers the default to anyone, no-store, with the portal's CORS alone", async () => {
    const { anna } = await world();
    for (const cookie of [null, "__Host-desk_session=made-up", await sessionFor(anna.id)]) {
      const res = await portal("GET", "/portal/v1/title", { cookie, origin: TEST_DESK_PORTAL_URL });
      expect([res.status, res.json]).toEqual([200, { title: "Service desk WellD" }]);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("access-control-allow-origin")).toBe(TEST_DESK_PORTAL_URL);
      expect(res.setCookie).toBeNull();
    }
    const elsewhere = await portal("GET", "/portal/v1/title", { origin: "http://localhost:5173" });
    expect(elsewhere.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("reads no database: it answers while every table is locked", async () => {
    const { anna } = await world();
    const cookie = await sessionFor(anna.id);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let taken!: () => void;
    const locked = new Promise<void>((resolve) => (taken = resolve));
    const holder = db.$transaction(
      async (tx) => {
        const tables = await tx.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`;
        await tx.$executeRawUnsafe(`LOCK TABLE ${tables.map((t) => `"${t.tablename}"`).join(", ")} IN ACCESS EXCLUSIVE MODE`);
        taken();
        await held;
      },
      { timeout: 30_000 },
    );
    const within = <T>(ms: number, work: Promise<T>) => Promise.race([work, Bun.sleep(ms).then(() => "still waiting" as const)]);
    let control: Promise<Answer> | undefined;
    try {
      await locked;
      for (const each of [null, cookie]) {
        expect(await within(5_000, portal("GET", "/portal/v1/title", { cookie: each }))).toMatchObject({ status: 200 });
      }
      // The control: a route that reads waits for the lock, so the lock is real.
      control = portal("GET", "/portal/v1/me", { cookie });
      expect(await within(500, control)).toBe("still waiting");
    } finally {
      release();
      await holder;
      await control;
    }
  });
});

describe("`/me` and `verify` name each desk by its title and its project (AC-10.7)", () => {
  it("the desk's own title, else the default, and the change is there at the next request (AC-10.10)", async () => {
    const own = await seedDesk({ name: "Project one" });
    const plain = await seedDesk({ name: "Project two" });
    await db.serviceDesk.update({ where: { id: own.desk.id }, data: { title: "Aiuto Acme" } });
    const guest = await listGuest(own.desk.id, GUEST);
    await listGuest(plain.desk.id, GUEST);
    const expected = (first: string) => [
      { id: own.desk.id, name: "Project one", title: first, acceptsTickets: true },
      { id: plain.desk.id, name: "Project two", title: "Service desk WellD", acceptsTickets: true },
    ];

    await askCode(GUEST);
    expect((await verify(GUEST, await lastCode())).json).toEqual({ desks: expected("Aiuto Acme") });
    const cookie = await sessionFor(guest.id);
    expect((await portal("GET", "/portal/v1/me", { cookie })).json).toEqual({ email: GUEST, desks: expected("Aiuto Acme") });

    await db.serviceDesk.update({ where: { id: own.desk.id }, data: { title: "Acme help" } });
    expect((await portal("GET", "/portal/v1/me", { cookie })).json.desks).toEqual(expected("Acme help"));
    await db.serviceDesk.update({ where: { id: own.desk.id }, data: { title: null } });
    expect((await portal("GET", "/portal/v1/me", { cookie })).json.desks).toEqual(expected("Service desk WellD"));
  });
});

describe("another default set for the deployment (AC-10.1)", () => {
  it("is what `/title`, `/me`, `DeskView.defaultTitle` and both emails carry", async () => {
    const { project, desk } = await seedDesk();
    const guest = await listGuest(desk.id, GUEST);
    env.DESK_DEFAULT_TITLE = "Another deployment's desk";

    expect((await portal("GET", "/portal/v1/title")).json).toEqual({ title: "Another deployment's desk" });
    const me = await portal("GET", "/portal/v1/me", { cookie: await sessionFor(guest.id) });
    expect(me.json.desks[0].title).toBe("Another deployment's desk");
    expect((await call("GET", `/projects/${project.id}/desk`, { as: "viewer" })).json.defaultTitle).toBe("Another deployment's desk");
    await askCode(GUEST);
    await settleDeskEmails();
    expect(notifyEmails.sent.at(-1)!.data.title).toBe("Another deployment's desk");
    expect((await addGuest({ projectId: project.id, deskId: desk.id }, "new@client.test")).status).toBe(201);
    expect(notifyEmails.access.at(-1)!.data.title).toBe("Another deployment's desk");
  });
});
