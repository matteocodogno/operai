/**
 * The portal's gate (specs/20261221-service-desk-portal T8; AC-1.7, AC-2.5, AC-2.6, AC-3.9; plan § API contracts, "Gate order",
 * P2): who a request is and which desks it opens are read from the database on every request. CORS and the cross-site defence
 * of `/portal/v1/*` (R-G5), and the e2e's session route.
 *
 * The `{deskId}` routes arrive with the ticket tasks (T11, T12). The desk step of the gate is driven here through the same two
 * middlewares on a route of the test's own.
 */

import { beforeEach, describe, expect, it } from "bun:test";
import { OpenAPIHono } from "@hono/zod-openapi";
import { bearerFor, call } from "../../test-support/world";
import {
  TEST_DESK_PORTAL_URL,
  app,
  db,
  listGuest,
  portal,
  removeEntry,
  resetPortalWorld,
  seedDesk,
  signIn,
} from "../../test-support/portal";

const { handleProblemError } = await import("../../lib/problem");
const { requireDesk, requireGuest } = await import("./gate");
const { testSessionEnabled, testSessionRouter } = await import("./testSession.routes");

beforeEach(resetPortalWorld);

const EMAIL = "tess@client.test";
const SHELL = "http://localhost:5173";

const probe = new OpenAPIHono();
probe.get("/portal/v1/desks/:deskId", requireGuest, requireDesk, (c) =>
  c.json({ guestId: c.get("guest").id, desk: c.get("desk") }, 200),
);
probe.onError((err, c) => handleProblemError(err, c.req.path) ?? c.json({ error: true }, 500));

async function onDesk(deskId: string, cookie: string | null) {
  const res = await probe.request(`/portal/v1/desks/${deskId}`, { headers: cookie ? { Cookie: cookie } : {} });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.status, json: (await res.json()) as any };
}

async function signedIn() {
  const { project, desk } = await seedDesk();
  const guest = await listGuest(desk.id, EMAIL);
  return { project, desk, guest, cookie: await signIn(EMAIL) };
}

const me = (cookie: string | null) => portal("GET", "/portal/v1/me", { cookie });

describe("the desk step", () => {
  it("lets a listed guest of an active desk through, with the guest and the desk", async () => {
    const { desk, guest, cookie } = await signedIn();
    const res = await onDesk(desk.id, cookie);
    expect(res).toEqual({
      status: 200,
      json: { guestId: guest.id, desk: { id: desk.id, name: "Acme portal", title: "Service desk WellD", acceptsTickets: true } },
    });
  });

  it("without a session: 401 `sign_in_required` before the desk is looked at, for any desk id", async () => {
    const { desk } = await signedIn();
    for (const id of [desk.id, "no-such-desk"]) {
      const res = await onDesk(id, null);
      expect({ status: res.status, code: res.json.code }).toEqual({ status: 401, code: "sign_in_required" });
    }
  });

  it("another guest's desk, a removed entry, a deactivated desk and no desk at all are one and the same 404", async () => {
    const { cookie } = await signedIn();
    const other = await seedDesk({ name: "Somebody else's" });
    await listGuest(other.desk.id, "ugo@client.test");
    const removed = await seedDesk({ name: "Removed" });
    await listGuest(removed.desk.id, EMAIL, { removed: true });
    const off = await seedDesk({ name: "Off", active: false });
    await listGuest(off.desk.id, EMAIL);

    const answers = [];
    for (const id of [other.desk.id, removed.desk.id, off.desk.id, "no-such-desk"]) {
      const res = await onDesk(id, cookie);
      answers.push({ status: res.status, code: res.json.code, detail: res.json.detail });
    }
    expect(answers[0]).toEqual({ status: 404, code: "desk_not_found", detail: answers[3]!.detail });
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
  });

  it("a deactivation takes effect on the next request; `/me` is 403 `no_desk` when it was the last (AC-1.7)", async () => {
    const { desk, cookie } = await signedIn();
    expect((await onDesk(desk.id, cookie)).status).toBe(200);
    await db.serviceDesk.update({ where: { id: desk.id }, data: { active: false } });
    expect((await onDesk(desk.id, cookie)).json.code).toBe("desk_not_found");
    const res = await me(cookie);
    expect(res.status).toBe(403);
    expect(res.json.code).toBe("no_desk");
    expect(res.headers.get("cache-control")).toBe("no-store");
    await db.serviceDesk.update({ where: { id: desk.id }, data: { active: true } });
    expect((await onDesk(desk.id, cookie)).status).toBe(200);
  });

  it("a removal takes effect on the next request, in the session that was open (AC-2.5); the other desk stays (AC-2.6)", async () => {
    const { desk, guest, cookie } = await signedIn();
    const other = await seedDesk({ name: "Billing" });
    await listGuest(other.desk.id, EMAIL);
    await removeEntry(desk.id, guest.id);
    expect((await onDesk(desk.id, cookie)).status).toBe(404);
    expect((await onDesk(other.desk.id, cookie)).status).toBe(200);
    expect((await me(cookie)).json.desks.map((d: { id: string }) => d.id)).toEqual([other.desk.id]);
  });

  it("removed and added back: the same guest, so what they own is theirs again, and the open session opens the desk (AC-2.8)", async () => {
    const { project, desk, guest, cookie } = await signedIn();
    expect((await call("DELETE", `/projects/${project.id}/desk/guests/${guest.id}`, { as: "pmCh" })).status).toBe(200);
    expect((await onDesk(desk.id, cookie)).status).toBe(404);
    const back = await call("POST", `/projects/${project.id}/desk/guests`, { as: "pmCh", body: { email: EMAIL.toUpperCase() } });
    expect(back.status).toBe(201);
    // A ticket is owned by the guest's id (`ticketGuestId`): the id is what gives it back.
    expect(back.json.entry.guestId).toBe(guest.id);
    expect((await onDesk(desk.id, cookie)).json.guestId).toBe(guest.id);
    expect(await db.deskGuest.count()).toBe(1);
  });

  it("the last desk removed: `/me` is 403 `no_desk` (AC-3.9)", async () => {
    const { desk, guest, cookie } = await signedIn();
    await removeEntry(desk.id, guest.id);
    const res = await me(cookie);
    expect(res.status).toBe(403);
    expect(res.json.code).toBe("no_desk");
    expect(res.json).not.toHaveProperty("desks");
  });
});

describe("no other site may send a request that changes something", () => {
  const NON_GET: [string, string][] = [
    ["POST", "/portal/v1/sign-in/code"],
    ["POST", "/portal/v1/sign-in/verify"],
    ["POST", "/portal/v1/sign-out"],
    ["POST", "/portal/v1/anything"],
    ["PATCH", "/portal/v1/anything"],
    ["DELETE", "/portal/v1/anything"],
    ["PUT", "/portal/v1/anything"],
  ];
  const TYPES = [null, "text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x", "application/jsonp", "text/plain; application/json"];

  it.each(NON_GET)("%s %s without `Content-Type: application/json` is 415 and nothing happens", async (method, path) => {
    const { cookie } = await signedIn();
    const codes = await db.guestSignInCode.count();
    for (const contentType of TYPES) {
      const res = await portal(method, path, { contentType, cookie, raw: JSON.stringify({ email: EMAIL }) });
      expect({ contentType, status: res.status, code: res.json?.code }).toEqual({ contentType, status: 415, code: "unsupported_media_type" });
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
    expect(await db.guestSession.count()).toBe(1);
    expect(await db.guestSignInCode.count()).toBe(codes);
  });

  it("parameters and case on the JSON type are fine", async () => {
    const res = await portal("POST", "/portal/v1/sign-out", { contentType: "Application/JSON; charset=utf-8" });
    expect(res.status).toBe(204);
  });
});

describe("CORS (R-G5)", () => {
  const preflight = (path: string, origin: string, method = "POST") =>
    portal("OPTIONS", path, {
      origin,
      headers: { "Access-Control-Request-Method": method, "Access-Control-Request-Headers": "content-type" },
    });

  it("the portal's origin gets credentials, the methods of the portal and `Content-Type` alone", async () => {
    const res = await preflight("/portal/v1/sign-in/code", TEST_DESK_PORTAL_URL);
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe(TEST_DESK_PORTAL_URL);
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
    expect(res.headers.get("access-control-allow-headers")).toBe("Content-Type");
    expect(res.headers.get("access-control-allow-methods")).toBe("GET,POST,PATCH,DELETE");
  });

  it("`Retry-After` is exposed to it, on the refusal that carries it too", async () => {
    for (const path of ["/portal/v1/me", "/portal/v1/sign-out"]) {
      const res = await portal(path.endsWith("me") ? "GET" : "POST", path, { origin: TEST_DESK_PORTAL_URL });
      expect(res.headers.get("access-control-allow-origin")).toBe(TEST_DESK_PORTAL_URL);
      expect(res.headers.get("access-control-expose-headers")).toBe("Retry-After");
    }
    const attempt = () =>
      portal("POST", "/portal/v1/sign-in/verify", { body: { email: "x@client.test", code: "00000000" }, origin: TEST_DESK_PORTAL_URL, ip: "192.0.2.5" });
    await Promise.all(Array.from({ length: 30 }, attempt));
    const res = await attempt();
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).not.toBeNull();
    expect(res.headers.get("access-control-allow-origin")).toBe(TEST_DESK_PORTAL_URL);
    expect(res.headers.get("access-control-expose-headers")).toBe("Retry-After");
  });

  it.each([SHELL, "https://evil.test", "null", `${TEST_DESK_PORTAL_URL}.evil.test`, TEST_DESK_PORTAL_URL.replace("https", "http")])(
    "no other origin is named on a portal route: %s",
    async (origin) => {
      for (const res of [await preflight("/portal/v1/sign-in/code", origin), await portal("GET", "/portal/v1/me", { origin })]) {
        expect(res.headers.get("access-control-allow-origin")).toBeNull();
      }
    },
  );

  it("the portal's origin gets no CORS header on the suite's routes, and the shell keeps its own", async () => {
    for (const res of [await preflight("/projects", TEST_DESK_PORTAL_URL, "GET"), await portal("GET", "/projects", { origin: TEST_DESK_PORTAL_URL })]) {
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
    }
    const shell = await preflight("/projects", SHELL, "GET");
    expect(shell.headers.get("access-control-allow-origin")).toBe(SHELL);
    expect(shell.headers.get("access-control-allow-headers")).toBe("Content-Type,Authorization,If-Match");
  });
});

describe("an Operai token is not a guest session", () => {
  it("`/portal/v1/me` with a user JWT is 401", async () => {
    await signedIn();
    const res = await app.request("/portal/v1/me", { headers: { Authorization: await bearerFor("admin") } });
    expect(res.status).toBe(401);
  });
});

describe("POST /test/desk-session, the e2e's way in", () => {
  const env = (over: Partial<{ NODE_ENV: string; ENABLE_TEST_AUTH: boolean }>) => ({ NODE_ENV: "development", ENABLE_TEST_AUTH: false, ...over });

  it("exists only with `ENABLE_TEST_AUTH` outside production", () => {
    expect(testSessionEnabled(env({}))).toBe(false);
    expect(testSessionEnabled(env({ ENABLE_TEST_AUTH: true }))).toBe(true);
    expect(testSessionEnabled(env({ ENABLE_TEST_AUTH: true, NODE_ENV: "test" }))).toBe(true);
    expect(testSessionEnabled(env({ ENABLE_TEST_AUTH: true, NODE_ENV: "production" }))).toBe(false);
  });

  it("is absent from the app when it is off", async () => {
    const { desk } = await seedDesk();
    await listGuest(desk.id, EMAIL);
    const res = await portal("POST", "/test/desk-session", { body: { email: EMAIL } });
    expect(res.status).toBe(404);
    expect(res.setCookie).toBeNull();
    expect(app.routes.some((r) => r.path.startsWith("/test"))).toBe(false);
  });

  it("when on: mints the same session a code would, for a listed guest only", async () => {
    const { desk } = await seedDesk();
    const guest = await listGuest(desk.id, EMAIL);
    const post = (body: unknown) =>
      testSessionRouter.request("/test/desk-session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

    const res = await post({ email: ` ${EMAIL.toUpperCase()} ` });
    expect(res.status).toBe(200);
    const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
    expect((await me(cookie)).json.email).toBe(EMAIL);
    expect((await db.guestSession.findFirst())!.guestId).toBe(guest.id);

    const unknown = await post({ email: "nobody@client.test" });
    expect(unknown.status).toBe(404);
    expect(unknown.headers.get("set-cookie")).toBeNull();
    expect(await db.deskGuest.count()).toBe(1);
  });

  it("when on, it still refuses a body that is not JSON (no form post from another site)", async () => {
    const res = await testSessionRouter.request("/test/desk-session", { method: "POST", headers: { "Content-Type": "text/plain" }, body: "{}" });
    expect(res.status).toBe(415);
  });
});
