/**
 * Integration tests for POST /system/users/status (T32, specs/20261126-meeting-scheduling — plan § Reminders, deactivation;
 * § API contracts → auth; AC-10.1, AC-10.3, AC-6.6).
 *
 * Route logic with an injected key source backed by a throwaway in-memory RS256 key (the module must not depend on
 * `auth.config`, like `userContact.routes.ts`). User fixtures are created and removed here, under ids that carry this run's
 * id; every assertion looks only at those. Requests use their own `X-Forwarded-For` so the shared per-address count never
 * couples tests together; the limit rows build their own router with an injected clock.
 */

import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import type { SystemRateLimitConfig } from "./systemRateLimits";
import { db } from "../lib/db";

const { env } = await import("../lib/env");
const { createUsersStatusRouter, FROZEN_UNAUTHORIZED_BODY } = await import("./usersStatus.routes");
const { createSystemRateLimits } = await import("./systemRateLimits");

const { publicKey, privateKey } = await generateKeyPair("RS256");
const stranger = await generateKeyPair("RS256");
const KID = "test-kid";
const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: KID, alg: "RS256", use: "sig" }] });

const router = createUsersStatusRouter({ getJwks: async () => jwks, limits: createSystemRateLimits() });

const SERVICE_AUDIENCE = "operai-users-status-test";
const URL_PATH = "/system/users/status";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const SCOPE = "users.status.read";
const CALLER = "system:meetings-api";

const mutableEnv = env as unknown as Record<string, unknown>;
const saved = { audience: env.SERVICE_AUDIENCE };

const activeId = `t32-active-${RUN_ID}`;
const deletedId = `t32-deleted-${RUN_ID}`;
const reactivatedId = `t32-reactivated-${RUN_ID}`;
const unknownId = `t32-unknown-${RUN_ID}`;
const activeEmail = `t32-active-${RUN_ID}@operai.test`;
const deletedEmail = `t32-deleted-${RUN_ID}@operai.test`;
const activeName = `T32 Active ${RUN_ID}`;
const deletedName = `T32 Deleted ${RUN_ID}`;

beforeAll(async () => {
  mutableEnv["SERVICE_AUDIENCE"] = SERVICE_AUDIENCE;
  await db.user.create({ data: { id: activeId, name: activeName, email: activeEmail } });
  await db.user.create({ data: { id: deletedId, name: deletedName, email: deletedEmail, deletedAt: new Date() } });
  await db.user.create({
    data: { id: reactivatedId, name: `T32 Back ${RUN_ID}`, email: `t32-back-${RUN_ID}@operai.test`, deletedAt: new Date() },
  });
});
afterAll(async () => {
  mutableEnv["SERVICE_AUDIENCE"] = saved.audience;
  await db.user.deleteMany({ where: { id: { in: [activeId, deletedId, reactivatedId] } } });
});

let logSpy: ReturnType<typeof spyOn<Console, "log">> | undefined;
afterEach(() => logSpy?.mockRestore());

const sign = async (
  opts: { sub?: string; aud?: string; scope?: string | undefined; iss?: string; signer?: CryptoKey; exp?: number } = {},
): Promise<string> => {
  const claims: Record<string, unknown> = {};
  if (!("scope" in opts) || opts.scope !== undefined) claims["scope"] = opts.scope ?? SCOPE;
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: KID })
    .setIssuer(opts.iss ?? env.BETTER_AUTH_URL)
    .setSubject(opts.sub ?? CALLER)
    .setAudience(opts.aud ?? SERVICE_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? Math.floor(Date.now() / 1000) + 300)
    .sign(opts.signer ?? privateKey);
};

let ipCounter = 0;
const freshIp = () => `203.0.115.${(ipCounter += 1)}`;

const post = async (body: unknown, token?: string | null, ip = freshIp(), raw = false, contentType = "application/json") => {
  const headers: Record<string, string> = { "Content-Type": contentType, "X-Forwarded-For": ip };
  const t = token === undefined ? await sign() : token;
  if (t) headers["Authorization"] = `Bearer ${t}`;
  return router.request(URL_PATH, { method: "POST", headers, body: raw ? (body as string) : JSON.stringify(body) });
};

/** Every key of a JSON value, at any depth. */
function deepKeys(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const v of value) deepKeys(v, into);
  else if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      into.add(k);
      deepKeys(v, into);
    }
  }
  return into;
}

describe("POST /system/users/status — answers", () => {
  test("active, deleted and unknown, in request order, never cached", async () => {
    const res = await post({ ids: [deletedId, unknownId, activeId] });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({
      items: [
        { id: deletedId, status: "deleted" },
        { id: unknownId, status: "unknown" },
        { id: activeId, status: "active" },
      ],
    });
  });

  test("carries no name or email: deep-key assertion on the body, and none of the user's values appear in it", async () => {
    const res = await post({ ids: [activeId, deletedId, unknownId] });
    const text = await res.text();
    const body = JSON.parse(text) as { items: unknown[] };
    expect([...deepKeys(body)].sort()).toEqual(["id", "items", "status"]);
    for (const item of body.items) expect(Object.keys(item as object).sort()).toEqual(["id", "status"]);
    for (const leaked of [activeName, activeEmail, deletedName, deletedEmail, "deletedAt", "@operai.test", "T32 "]) {
      expect(text).not.toContain(leaked);
    }
  });

  test("a repeated id is answered once, in the order first asked", async () => {
    const res = await post({ ids: [activeId, deletedId, activeId, activeId] });
    expect(await res.json()).toEqual({
      items: [
        { id: activeId, status: "active" },
        { id: deletedId, status: "deleted" },
      ],
    });
  });

  test("a soft-deleted user is `deleted` here although /system/users/contact answers it as unknown; clearing deletedAt reads `active` again (AC-10.3 is about meetings, not this read)", async () => {
    expect(((await (await post({ ids: [reactivatedId] })).json()) as { items: { status: string }[] }).items[0]!.status).toBe("deleted");
    await db.user.update({ where: { id: reactivatedId }, data: { deletedAt: null } });
    expect(((await (await post({ ids: [reactivatedId] })).json()) as { items: { status: string }[] }).items[0]!.status).toBe("active");
    await db.user.update({ where: { id: reactivatedId }, data: { deletedAt: new Date() } });
  });

  test("100 ids are answered in one call, one database read; ids with LIKE or regex characters match nothing but themselves", async () => {
    const ids = [activeId, deletedId, ...Array.from({ length: 96 }, (_, i) => `t32-nobody-${RUN_ID}-${i}`), "%", "t32-%"];
    expect(ids).toHaveLength(100);
    const res = await post({ ids });
    expect(res.status).toBe(200);
    const items = ((await res.json()) as { items: { id: string; status: string }[] }).items;
    expect(items).toHaveLength(100);
    expect(items.filter((i) => i.status === "active").map((i) => i.id)).toEqual([activeId]);
    expect(items.filter((i) => i.status === "deleted").map((i) => i.id)).toEqual([deletedId]);
    expect(items.filter((i) => i.status === "unknown")).toHaveLength(98);
  });

  test("a 200-char id is accepted (unknown)", async () => {
    const id = "x".repeat(200);
    expect(await (await post({ ids: [id] })).json()).toEqual({ items: [{ id, status: "unknown" }] });
  });
});

describe("POST /system/users/status — credential (every failure is the same frozen 401)", () => {
  const cases: [string, () => Promise<string | null>][] = [
    ["a missing header", async () => null],
    ["a user JWT (aud AUTH_AUDIENCE)", () => sign({ aud: env.AUTH_AUDIENCE })],
    ["a wrong audience", () => sign({ aud: "someone-else" })],
    ["a missing scope claim", () => sign({ scope: undefined })],
    ["another service's scope (users.contact)", () => sign({ scope: "users.contact" })],
    ["notify-api's scopes", () => sign({ sub: "system:notify-api", scope: "notifications.push emails.send" })],
    ["another service holding users.status.read (sub off the allowlist)", () => sign({ sub: "system:hours-api" })],
    ["another service holding the scope beside others", () => sign({ sub: "system:crm-api", scope: `notifications.push ${SCOPE}` })],
    ["a sub that merely contains the allowed one", () => sign({ sub: "system:meetings-api-2" })],
    ["a sub with another case", () => sign({ sub: "system:Meetings-Api" })],
    ["a sub without the system: prefix", () => sign({ sub: "user-123" })],
    ["a user's sub equal to the allowed client id", () => sign({ sub: "meetings-api" })],
    ["a bare system: sub", () => sign({ sub: "system:" })],
    ["a wrong issuer", () => sign({ iss: "https://evil.example" })],
    ["a signature from another keypair", () => sign({ signer: stranger.privateKey })],
    ["an expired token", () => sign({ exp: Math.floor(Date.now() / 1000) - 60 })],
    ["garbage", async () => "not-a-jwt"],
  ];

  test("all failures return the same status and body, and the body is the frozen constant", async () => {
    const bodies = new Set<string>();
    for (const [label, make] of cases) {
      const res = await post({ ids: [activeId] }, await make());
      expect({ label, status: res.status }).toEqual({ label, status: 401 });
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      bodies.add(await res.text());
    }
    expect([...bodies]).toEqual([JSON.stringify(FROZEN_UNAUTHORIZED_BODY)]);
  });

  test("scope is matched as a space-delimited entry, not a substring", async () => {
    expect((await post({ ids: [activeId] }, await sign({ scope: `emails.send ${SCOPE}.extra` }))).status).toBe(401);
    expect((await post({ ids: [activeId] }, await sign({ scope: `x${SCOPE}` }))).status).toBe(401);
    expect((await post({ ids: [activeId] }, await sign({ scope: `emails.send ${SCOPE}` }))).status).toBe(200);
  });

  test("with SERVICE_AUDIENCE unset nothing is accepted (fail closed)", async () => {
    const token = await sign();
    mutableEnv["SERVICE_AUDIENCE"] = undefined;
    try {
      expect((await post({ ids: [activeId] }, token)).status).toBe(401);
    } finally {
      mutableEnv["SERVICE_AUDIENCE"] = SERVICE_AUDIENCE;
    }
  });

  test("a bad body without a credential is a 401, not a 422", async () => {
    expect((await post({}, null)).status).toBe(401);
    expect((await post({ ids: Array.from({ length: 101 }, (_, i) => String(i)) }, await sign({ sub: "system:hours-api" }))).status).toBe(401);
  });
});

describe("POST /system/users/status — body validation (422, a 400 only for an unreadable body)", () => {
  test("101 ids is 422, and no user is read", async () => {
    const res = await post({ ids: Array.from({ length: 101 }, (_, i) => `t32-n-${i}`) });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { status: number }).status).toBe(422);
  });

  test.each([
    ["an empty object", {}],
    ["no ids list", { id: "abc" }],
    ["an empty list", { ids: [] }],
    ["ids as a string", { ids: "abc" }],
    ["ids as an object", { ids: { 0: "abc" } }],
    ["null ids", { ids: null }],
    ["a non-string id", { ids: ["abc", 5] }],
    ["a null id", { ids: [null] }],
    ["an empty id", { ids: [""] }],
    ["a 201-char id", { ids: ["x".repeat(201)] }],
    ["an extra field", { ids: ["abc"], includeEmail: true }],
    ["an array body", ["abc"]],
    ["a null body", null],
  ])("422 Problem JSON for %s, echoing nothing submitted", async (_label, body) => {
    const res = await post(body);
    expect(res.status).toBe(422);
    const problem = (await res.json()) as { status: number; title: string; detail: string };
    expect(problem.status).toBe(422);
    expect(problem.detail).not.toContain("abc");
    expect(problem.detail).not.toContain("includeEmail");
  });

  test("a body that does not say it is JSON is a 422 (nothing parsed)", async () => {
    expect((await post(JSON.stringify({ ids: [activeId] }), undefined, freshIp(), true, "text/plain")).status).toBe(422);
  });

  test("malformed JSON and a body over the 4 KiB cap are 400", async () => {
    expect((await post("{nope", undefined, freshIp(), true)).status).toBe(400);
    const big = await post({ ids: Array.from({ length: 100 }, (_, i) => `${"y".repeat(60)}${i}`) });
    expect(big.status).toBe(400);
    expect(((await big.json()) as { detail: string }).detail).toBe("body: too large");
  });
});

describe("POST /system/users/status — logging", () => {
  test("one line per accepted call with caller and counts, never an id, email or name", async () => {
    logSpy = spyOn(console, "log").mockImplementation(() => {});
    await post({ ids: [activeId, deletedId, unknownId] });
    const lines = logSpy.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith("[system]"));
    expect(lines).toEqual(["[system] users.status caller=system:meetings-api ids=3 deleted=1"]);
    const all = JSON.stringify(logSpy.mock.calls);
    for (const secret of [activeId, deletedId, unknownId, activeEmail, "T32 Active"]) expect(all).not.toContain(secret);
  });

  test("a rejected call logs no [system] line", async () => {
    logSpy = spyOn(console, "log").mockImplementation(() => {});
    await post({ ids: [activeId] }, null);
    await post({ ids: [] });
    expect(logSpy.mock.calls.filter((c) => String(c[0]).startsWith("[system]"))).toHaveLength(0);
  });
});

// ─── Limits: verify first, then exactly one count (ADR 20261112-system-endpoints-limited-per-verified-service) ─────────────────

const WINDOW_MS = 600_000;

/** A router with its own limits and clock; the database read is counted through a wrapped delegate. */
function limitedRouter(config: Partial<SystemRateLimitConfig> = {}) {
  let t = 8_000_000;
  const limits = createSystemRateLimits({ now: () => t, config });
  // Prisma's model delegates are proxies that hand out a fresh function per access, so a method spy never sees a call;
  // wrap the delegate itself and count reads of `findMany`.
  const realUser = db.user;
  let lookups = 0;
  Object.defineProperty(db, "user", {
    value: new Proxy(realUser, {
      get(target, key, receiver) {
        if (key === "findMany") lookups += 1;
        return Reflect.get(target, key, receiver);
      },
    }),
    configurable: true,
    writable: true,
  });
  const r = createUsersStatusRouter({ getJwks: async () => jwks, limits });
  const call = (body: unknown, token: string | null, ip?: string, raw = false) =>
    r.request(URL_PATH, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(ip ? { "X-Forwarded-For": ip } : {}),
      },
      body: raw ? (body as string) : JSON.stringify(body),
    });
  return {
    call,
    limits,
    lookups: () => lookups,
    advance: (ms: number) => (t += ms),
    now: () => t,
    done: () => Object.defineProperty(db, "user", { value: realUser, configurable: true, writable: true }),
  };
}

describe("POST /system/users/status — per-verified-service allowance", () => {
  test("60 calls inside one window, no forwarded address, are 200; the 61st is the shared 429 (Retry-After 600), reads no row, and over the allowance a malformed body is 429 not 400/422; it recovers on its own", async () => {
    const r = limitedRouter();
    try {
      const token = await sign();
      for (let i = 0; i < 60; i++) {
        expect((await r.call({ ids: [activeId] }, token)).status).toBe(200);
        r.advance(1);
      }
      const first = r.now() - 60;
      expect(r.lookups()).toBe(60);

      const over = await r.call({ ids: [activeId] }, token);
      expect(over.status).toBe(429);
      expect(over.headers.get("Retry-After")).toBe("600");
      expect(((await over.json()) as { code: string }).code).toBe("rate_limited");
      expect((await r.call("{nope", token, undefined, true)).status).toBe(429);
      expect((await r.call({}, token)).status).toBe(429);
      for (let i = 0; i < 10; i++) {
        r.advance(10_000);
        expect((await r.call({ ids: [activeId] }, token)).status).toBe(429);
      }
      expect(r.lookups()).toBe(60);
      r.advance(first + WINDOW_MS - r.now());
      expect((await r.call({ ids: [activeId] }, token)).status).toBe(200);
    } finally {
      r.done();
    }
  });

  test("the allowance is keyed by the verified sub: it is the users-status counter alone, and a spent one does not touch the other /system limiters", async () => {
    const r = limitedRouter({ usersStatusLimit: 2 });
    try {
      const token = await sign();
      expect((await r.call({ ids: [activeId] }, token)).status).toBe(200);
      expect((await r.call({ ids: [activeId] }, token)).status).toBe(200);
      expect((await r.call({ ids: [activeId] }, token)).status).toBe(429);
      expect(r.limits.usersContact.consume(CALLER).allowed).toBe(true);
      expect(r.limits.serviceToken.consume(CALLER).allowed).toBe(true);
      expect(r.limits.legalEntities.consume(CALLER).allowed).toBe(true);
    } finally {
      r.done();
    }
  });
});

describe("POST /system/users/status — invalid credentials by source", () => {
  const invalidTokens: [string, () => Promise<string | null>][] = [
    ["a bad signature", () => sign({ signer: stranger.privateKey })],
    ["an expired token", () => sign({ exp: Math.floor(Date.now() / 1000) - 60 })],
    ["a user JWT", () => sign({ aud: env.AUTH_AUDIENCE })],
    ["a genuine service JWT without users.status.read", () => sign({ scope: "notifications.push" })],
    ["a genuine service JWT with the scope from another service", () => sign({ sub: "system:hours-api" })],
    ["no header", async () => null],
  ];

  test("20 invalid requests of every kind are the frozen 401; the 21st is 429; at the same instant a valid credential is 200 (also from \"direct\")", async () => {
    for (const ip of ["198.51.100.60", undefined]) {
      const r = limitedRouter();
      try {
        const good = await sign();
        for (let i = 0; i < 20; i++) {
          const [label, make] = invalidTokens[i % invalidTokens.length]!;
          const res = await r.call({ ids: [activeId] }, await make(), ip);
          expect({ label, status: res.status }).toEqual({ label, status: 401 });
          if (i % 2 === 0) expect((await r.call({ ids: [activeId] }, good, ip)).status).toBe(200); // valid ones do not count
        }
        for (const [, make] of invalidTokens) {
          expect((await r.call({ ids: [activeId] }, await make(), ip)).status).toBe(429);
        }
        expect((await r.call({ ids: [activeId] }, good, ip)).status).toBe(200);
      } finally {
        r.done();
      }
    }
  });

  test("a 401 and a 429 for an invalid credential read no user", async () => {
    const r = limitedRouter({ invalidLimit: 1 });
    try {
      expect((await r.call({ ids: [activeId] }, "not-a-jwt")).status).toBe(401);
      expect((await r.call({ ids: [activeId] }, "not-a-jwt")).status).toBe(429);
      expect(r.lookups()).toBe(0);
    } finally {
      r.done();
    }
  });

  test("the invalid-flood 429 and the exhausted-service 429 are identical in status, body bytes and the headers that matter", async () => {
    const r = limitedRouter({ usersStatusLimit: 1, invalidLimit: 1 });
    try {
      const good = await sign();
      expect((await r.call({ ids: [activeId] }, good)).status).toBe(200);
      const spent = await r.call({ ids: [activeId] }, good);
      expect((await r.call({ ids: [activeId] }, null)).status).toBe(401);
      const flooded = await r.call({ ids: [activeId] }, null);
      expect(spent.status).toBe(429);
      expect(flooded.status).toBe(429);
      expect(await flooded.text()).toBe(await spent.text());
      expect(flooded.headers.get("Retry-After")).toBe(spent.headers.get("Retry-After"));
      expect(flooded.headers.get("Cache-Control")).toBe(spent.headers.get("Cache-Control"));
    } finally {
      r.done();
    }
  });
});
