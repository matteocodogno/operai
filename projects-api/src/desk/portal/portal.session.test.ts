/**
 * A guest's session (specs/20261221-service-desk-portal T8; AC-3.6, AC-3.7, AC-3.8; plan P2): 24 hours from sign-in, never
 * extended, ended by sign-out; `/me` names the guest and every desk the address is on.
 */

import { beforeEach, describe, expect, it } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import "../../test-support/world";
import {
  askCode,
  captureLogs,
  cookieOf,
  db,
  lastCode,
  listGuest,
  portal,
  resetPortalWorld,
  seedDesk,
  signIn,
  verify,
} from "../../test-support/portal";
import { advanceTime } from "../../test-support/world";

beforeEach(resetPortalWorld);

const EMAIL = "tess@client.test";
const HOUR = 3_600_000;

async function signedIn() {
  const { project, desk } = await seedDesk();
  const guest = await listGuest(desk.id, EMAIL);
  return { project, desk, guest, cookie: await signIn(EMAIL) };
}

const me = (cookie: string | null) => portal("GET", "/portal/v1/me", { cookie });

describe("GET /portal/v1/me (AC-3.8)", () => {
  it("names the guest and the desk, no-store", async () => {
    const { desk, cookie } = await signedIn();
    const res = await me(cookie);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ email: EMAIL, desks: [{ id: desk.id, name: "Acme portal", title: "Service desk WellD", acceptsTickets: true }] });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.setCookie).toBeNull();
  });

  it("lists every desk the address is on, one deactivated and reactivated included; not a removed or an inactive one", async () => {
    const { desk, cookie } = await signedIn();
    const other = await seedDesk({ name: "Billing", state: "on_hold" });
    const off = await seedDesk({ name: "Off", active: false });
    const gone = await seedDesk({ name: "Gone" });
    const stranger = await seedDesk({ name: "Somebody else's" });
    await listGuest(other.desk.id, EMAIL);
    await listGuest(off.desk.id, EMAIL);
    await listGuest(gone.desk.id, EMAIL, { removed: true });
    await listGuest(stranger.desk.id, "ugo@client.test");
    await db.serviceDesk.update({ where: { id: other.desk.id }, data: { active: false } });
    await db.serviceDesk.update({ where: { id: other.desk.id }, data: { active: true } });

    expect((await me(cookie)).json.desks).toEqual([
      { id: desk.id, name: "Acme portal", title: "Service desk WellD", acceptsTickets: true },
      { id: other.desk.id, name: "Billing", title: "Service desk WellD", acceptsTickets: true },
    ]);
  });

  it.each(["closed", "cancelled"] as const)("a desk of a %s project is listed and takes no new ticket (R-G2)", async (state) => {
    const { desk } = await seedDesk({ state });
    await listGuest(desk.id, EMAIL);
    const res = await me(await signIn(EMAIL));
    expect(res.json.desks).toEqual([{ id: desk.id, name: "Acme portal", title: "Service desk WellD", acceptsTickets: false }]);
  });

  it.each([
    ["no cookie", null],
    ["an unknown token", `__Host-desk_session=${randomBytes(32).toString("base64url")}`],
    ["an empty cookie", "__Host-desk_session="],
    ["a huge cookie", `__Host-desk_session=${"a".repeat(3000)}`],
  ])("%s: 401 `sign_in_required`", async (_label, cookie) => {
    await signedIn();
    const res = await me(cookie);
    expect(res.status).toBe(401);
    expect(res.json.code).toBe("sign_in_required");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("the value under another cookie name, without the `__Host-` prefix, signs nobody in", async () => {
    const { cookie } = await signedIn();
    const token = cookie.split("=")[1]!;
    for (const forged of [`desk_session=${token}`, `__Secure-desk_session=${token}`]) {
      expect((await me(forged)).status).toBe(401);
    }
  });

  it("the stored hash is not a cookie", async () => {
    await signedIn();
    const { tokenHash } = (await db.guestSession.findFirst())!;
    expect((await me(`__Host-desk_session=${tokenHash}`)).status).toBe(401);
  });

  it("an erased guest: 401 `sign_in_required`, though the session row is still there", async () => {
    const { guest, cookie } = await signedIn();
    await db.deskGuest.update({ where: { id: guest.id }, data: { email: null, erasedAt: new Date() } });
    const res = await me(cookie);
    expect(res.status).toBe(401);
    expect(res.json.code).toBe("sign_in_required");
  });
});

describe("24 hours from sign-in (AC-3.6)", () => {
  it("still works just before, and is over just after: 401 `sign_in_required`", async () => {
    const { cookie } = await signedIn();
    advanceTime(24 * HOUR - 60_000);
    expect((await me(cookie)).status).toBe(200);
    advanceTime(61_000);
    const res = await me(cookie);
    expect(res.status).toBe(401);
    expect(res.json.code).toBe("sign_in_required");
  });

  it("using it does not extend it", async () => {
    const { cookie } = await signedIn();
    const before = (await db.guestSession.findFirst())!.expiresAt;
    for (let hour = 0; hour < 23; hour++) {
      advanceTime(HOUR);
      expect((await me(cookie)).status).toBe(200);
    }
    expect((await db.guestSession.findFirst())!.expiresAt).toEqual(before);
    advanceTime(HOUR + 1000);
    expect((await me(cookie)).status).toBe(401);
  });

  it("signing in again deletes the guest's expired sessions and leaves the live ones", async () => {
    const { guest } = await signedIn();
    await db.guestSession.create({ data: { tokenHash: "old", guestId: guest.id, expiresAt: new Date(Date.now() - 1000) } });
    await signIn(EMAIL);
    const hashes = (await db.guestSession.findMany()).map((s) => s.tokenHash);
    expect(hashes).toHaveLength(2);
    expect(hashes).not.toContain("old");
  });

  it("a sign-in never takes the token the browser brings (no fixation)", async () => {
    const { cookie } = await signedIn();
    await askCode(EMAIL);
    const res = await verify(EMAIL, await lastCode(), { cookie });
    expect(cookieOf(res.setCookie)).not.toBe(cookie);
  });
});

describe("sign-out (AC-3.7)", () => {
  const signOut = (cookie: string | null) => portal("POST", "/portal/v1/sign-out", { cookie });

  it("204, the row gone, the cookie expired; the same cookie is refused after", async () => {
    const { cookie } = await signedIn();
    const res = await signOut(cookie);
    expect(res.status).toBe(204);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const [pair, ...attributes] = res.setCookie!.split("; ");
    expect(pair).toBe("__Host-desk_session=");
    expect(attributes.sort()).toEqual(["HttpOnly", "Max-Age=0", "Path=/", "SameSite=Strict", "Secure"]);
    expect(await db.guestSession.count()).toBe(0);
    expect((await me(cookie)).status).toBe(401);
  });

  it("ends that session only", async () => {
    const { cookie } = await signedIn();
    const second = await signIn(EMAIL);
    await signOut(cookie);
    expect((await me(cookie)).status).toBe(401);
    expect((await me(second)).status).toBe(200);
  });

  it("without a session: still 204 with the expired cookie", async () => {
    for (const cookie of [null, "__Host-desk_session=nothing"]) {
      const res = await signOut(cookie);
      expect(res.status).toBe(204);
      expect(res.setCookie).toStartWith("__Host-desk_session=;");
    }
  });
});

describe("a failed database call leaves no guest data in a log line (R-N10)", () => {
  const SENTINEL = "sentinel-guest@client.test";
  const boom = () => Promise.reject(Object.assign(new Error(`row contains ${SENTINEL} and Sentinel Name`), { code: "P2000" }));

  /**
   * Makes `db[model][method]` (or `db.$transaction`) reject. The delegate is replaced on `db`: Prisma builds it on every read of
   * a method, so a spy on the delegate itself would not be called.
   */
  async function failing(model: string, method: string | null, request: () => ReturnType<typeof portal>) {
    const original = (db as unknown as Record<string, unknown>)[model];
    let calls = 0;
    const reject = () => {
      calls++;
      return boom();
    };
    Object.defineProperty(db, model, { configurable: true, writable: true, value: method === null ? reject : { [method]: reject } });
    try {
      const out = await captureLogs(request);
      expect(calls).toBeGreaterThan(0);
      return out;
    } finally {
      Object.defineProperty(db, model, { configurable: true, writable: true, value: original });
    }
  }

  const check = ({ result, lines }: Awaited<ReturnType<typeof failing>>, status: number) => {
    expect(result.status).toBe(status);
    expect(lines).not.toContain("sentinel");
    expect(lines).not.toContain("Sentinel Name");
    expect(result.text).not.toContain("sentinel");
  };

  it("code: the lookup fails", async () => {
    const out = await failing("deskGuest", "findFirst", () => askCode(SENTINEL));
    check(out, 500);
    expect(out.lines).toContain("A guest read or write failed (P2000)");
  });

  it("code: the write fails for a listed address: 202", async () => {
    const { desk } = await seedDesk();
    await listGuest(desk.id, SENTINEL);
    check(await failing("$transaction", null, () => askCode(SENTINEL)), 202);
  });

  it("verify: the lookup, then the write", async () => {
    const { desk } = await seedDesk();
    await listGuest(desk.id, SENTINEL);
    await askCode(SENTINEL);
    const code = await lastCode();
    check(await failing("deskGuest", "findFirst", () => verify(SENTINEL, code)), 500);
    check(await failing("$transaction", null, () => verify(SENTINEL, code)), 500);
  });

  it("sign-out and /me", async () => {
    const { desk } = await seedDesk();
    await listGuest(desk.id, SENTINEL);
    const cookie = await signIn(SENTINEL);
    check(await failing("guestSession", "deleteMany", () => portal("POST", "/portal/v1/sign-out", { cookie })), 500);
    check(await failing("guestSession", "findUnique", () => me(cookie)), 500);
    check(await failing("serviceDeskEntry", "findMany", () => me(cookie)), 500);
  });

  it("the database works again afterwards", async () => {
    await signedIn();
    expect(await db.deskGuest.count()).toBe(1);
  });

  it("the stored hash of a token is the only trace of it", async () => {
    const { cookie } = await signedIn();
    const token = cookie.split("=")[1]!;
    const { lines } = await captureLogs(() => me(cookie));
    expect(lines).not.toContain(token);
    expect(lines).not.toContain(createHash("sha256").update(token).digest("hex"));
  });
});
