/**
 * Shared route-integration test harness (specs/20261104-meetings).
 * Ported from crm-api/src/test-support/testAuth.ts.
 *
 * Mocks the TWO network-calling dependencies every gated route sits behind —
 * `../auth/jwt.middleware` (RS256 verification) and `../authz/resolveClient`
 * (`auth GET /authz/resolve`) — so route tests exercise the REAL Hono app +
 * REAL Postgres (`meetings_test`) without a live `auth` service.
 *
 * Usage — call `setupTestAuth()` ONCE at the top of a route test file, before
 * the router under test is imported (the mocks must be registered first), and
 * only then `await import(...)` it:
 *
 *   import { setupTestAuth } from "../test-support/testAuth";
 *   const harness = setupTestAuth();
 *   await harness.init();
 *   const { scopeRouter } = await import("./scope.routes");
 *   harness.setResolve(async () => fixture);
 *   const token = await harness.signToken({ sub: "user-1", email: "a@x.com" });
 *
 * Shared state, deliberately. `bun test` runs every file in ONE process and
 * `mock.module` is process-global, and a module such as `auth/guards.ts` that
 * was first imported by one test file keeps the middleware it got THEN. So the
 * keypair, the resolve fixture and the call counter live at module scope here
 * (this module is evaluated once per process), the mocks are registered once,
 * and every `setupTestAuth()` call returns the same harness. A per-call closure
 * would leave a second test file verifying tokens against the first file's key.
 * Each file sets the fixture it needs (`setResolve`) in its own `beforeEach`.
 *
 * Conversely, a test of the REAL `jwt.middleware` / `resolveClient` must import
 * them under a distinct specifier (`./jwt.middleware.ts?real`), so it does not
 * receive these mocks — see those files.
 */

import { mock } from "bun:test";
import {
  generateKeyPair,
  exportJWK,
  SignJWT,
  createLocalJWKSet,
  type JWSHeaderParameters,
  type FlattenedJWSInput,
} from "jose";
import type { ResolveResponse } from "../authz/resolveClient";

export const TEST_ISSUER = "http://localhost:3001";
export const TEST_AUDIENCE = "operai-suite";
export const TEST_KID = "operai-auth-rs256-v1-test";

// Environment: src/test-support/testEnv.ts (bunfig preload), which sets the same
// issuer and audience as TEST_ISSUER / TEST_AUDIENCE below.

export interface SignTokenOptions {
  readonly sub: string;
  readonly email: string;
  readonly name?: string;
  readonly permEpoch?: number;
}

export interface TestAuthHarness {
  /** Generates the fixture RS256 keypair. Call once, before signing tokens. */
  init(): Promise<void>;
  signToken(options: SignTokenOptions): Promise<string>;
  /** Swaps the `GET /authz/resolve` fixture response for subsequent requests. */
  setResolve(
    fn: (authorizationHeader: string) => Promise<ResolveResponse>,
  ): void;
  /** Number of times the (mocked) resolve client has been invoked. */
  resolveCallCount(): number;
}

// ─── Process-wide state (see the note above) ─────────────────────────────────

let privateKey: CryptoKey | undefined;
let localJWKS:
  | ((
      protectedHeader?: JWSHeaderParameters,
      token?: FlattenedJWSInput,
    ) => Promise<CryptoKey>)
  | undefined;

let resolveImpl: (
  authorizationHeader: string,
) => Promise<ResolveResponse> = async () => {
  throw new Error("resolveImpl not configured for this test");
};
let callCount = 0;
let mocksInstalled = false;

function installMocks(): void {
  if (mocksInstalled) return;
  mocksInstalled = true;

  // ─── Mock jwt.middleware — verifies against OUR local JWKS, not a live auth ──
  mock.module("../auth/jwt.middleware", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { createMiddleware } = require("hono/factory") as typeof import("hono/factory");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const jose = require("jose") as typeof import("jose");

    const unauthorized = (detail: string, path: string) =>
      Response.json(
        {
          type: "https://httpstatuses.com/401",
          title: "Unauthorized",
          status: 401,
          detail,
          instance: path,
        },
        { status: 401 },
      );

    const jwtMiddleware = createMiddleware<{
      Variables: {
        userId: string;
        email: string;
        userName?: string;
        permEpoch: number;
      };
    }>(async (c, next) => {
      const authHeader = c.req.header("Authorization");
      if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return unauthorized("A valid Bearer token is required", c.req.path);
      }
      const token = authHeader.slice(7);
      if (!token) {
        return unauthorized("A valid Bearer token is required", c.req.path);
      }
      try {
        if (!localJWKS) throw new Error("harness.init() was not called");
        const { payload } = await jose.jwtVerify(token, localJWKS, {
          issuer: TEST_ISSUER,
          audience: TEST_AUDIENCE,
          algorithms: ["RS256"],
        });
        const userId = payload.sub;
        const email =
          typeof payload.email === "string" ? payload.email : undefined;
        if (!userId || !email) {
          return unauthorized("Token is missing required claims", c.req.path);
        }
        const permEpoch =
          typeof payload["perm_epoch"] === "number"
            ? payload["perm_epoch"]
            : 0;
        c.set("userId", userId);
        c.set("email", email);
        if (typeof payload["name"] === "string" && payload["name"].trim()) {
          c.set("userName", payload["name"]);
        }
        c.set("permEpoch", permEpoch);
        return next();
      } catch {
        return unauthorized(
          "The provided token is invalid or has expired",
          c.req.path,
        );
      }
    });

    return { jwtMiddleware };
  });

  // ─── Mock resolveClient — fixture GET /authz/resolve response ──────────────
  mock.module("../authz/resolveClient", () => ({
    fetchAuthzResolve: async (authorizationHeader: string) => {
      callCount++;
      return resolveImpl(authorizationHeader);
    },
  }));
}

const harness: TestAuthHarness = {
  async init() {
    if (privateKey) return;
    const kp = await generateKeyPair("RS256", { extractable: true });
    privateKey = kp.privateKey;
    const publicJwk = await exportJWK(kp.publicKey);
    localJWKS = createLocalJWKSet({
      keys: [{ ...publicJwk, use: "sig", alg: "RS256", kid: TEST_KID }],
    });
  },
  async signToken({ sub, email, name, permEpoch }: SignTokenOptions) {
    if (!privateKey) throw new Error("harness.init() was not called");
    const jwt = new SignJWT({
      email,
      ...(name !== undefined ? { name } : {}),
      ...(permEpoch !== undefined ? { perm_epoch: permEpoch } : {}),
    })
      .setProtectedHeader({ alg: "RS256", kid: TEST_KID })
      .setIssuer(TEST_ISSUER)
      .setSubject(sub)
      .setAudience(TEST_AUDIENCE)
      .setExpirationTime("1h");
    return jwt.sign(privateKey);
  },
  setResolve(fn) {
    resolveImpl = fn;
  },
  resolveCallCount() {
    return callCount;
  },
};

/** Installs the two mocks (once per process) and returns the shared harness. */
export function setupTestAuth(): TestAuthHarness {
  installMocks();
  return harness;
}

// ─── A fake of auth's `POST /system/users/status` (specs/20261126-meeting-scheduling T28) ─────────────────────────────────────

export const USERS_STATUS_TEST_SCOPE = "users.status.read";
export const USERS_STATUS_TEST_SUB = "system:meetings-api";

const b64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** A JWT-shaped (unsigned) service token for the fake: `sub` and a space-delimited `scope` (default: exactly `users.status.read`). */
export function fakeUsersStatusToken(options: { sub?: string; scope?: string } = {}): string {
  return `${b64url({ alg: "none" })}.${b64url({ sub: options.sub ?? USERS_STATUS_TEST_SUB, scope: options.scope ?? USERS_STATUS_TEST_SCOPE })}.sig`;
}

export interface RecordedStatusCall {
  readonly method: string;
  readonly path: string;
  readonly authorization: string | null;
  /** The `sub` and `scope` read from the Bearer JWT, or null. */
  readonly sub: string | null;
  readonly scope: string | null;
  /** The ids of the parsed body (`null`: it did not parse as `{ ids: string[] }`). */
  readonly ids: string[] | null;
  /** What the fake answered. */
  readonly status: number;
}

export type StatusFakeMode = "ok" | "down" | "rate_limited" | "malformed" | "bad_status" | "unauthorized_once";

export interface FakeUserStatus {
  readonly url: string;
  /** The status answered for an id (default for an id nobody set: `unknown`). */
  setStatus(id: string, status: "active" | "deleted" | "unknown"): void;
  mode: StatusFakeMode;
  readonly calls: RecordedStatusCall[];
  reset(): void;
  stop(): Promise<void>;
}

/**
 * auth's route as the contract says: service JWT with sub `system:meetings-api` and scope `users.status.read` (403 otherwise),
 * `{ ids }` of 1..100 strings (422 otherwise), `{ items: [{ id, status }] }` back and nothing else. Listens on 127.0.0.1 only.
 */
export function startFakeUserStatus(): FakeUserStatus {
  const statuses = new Map<string, string>();
  const calls: RecordedStatusCall[] = [];
  let unauthorizedDone = false;
  const state = { mode: "ok" as StatusFakeMode };

  const claims = (authorization: string | null): { sub: string | null; scope: string | null } => {
    const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : null;
    const payload = token?.split(".")[1];
    if (!payload) return { sub: null, scope: null };
    try {
      const c = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { sub?: unknown; scope?: unknown };
      return { sub: typeof c.sub === "string" ? c.sub : null, scope: typeof c.scope === "string" ? c.scope : null };
    } catch {
      return { sub: null, scope: null };
    }
  };

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const authorization = req.headers.get("authorization");
      const { sub, scope } = claims(authorization);
      let ids: string[] | null = null;
      try {
        const body = (await req.json()) as { ids?: unknown };
        if (Array.isArray(body.ids) && body.ids.every((i) => typeof i === "string")) ids = body.ids as string[];
      } catch {
        ids = null;
      }
      const answer = (status: number, body?: unknown): Response => {
        calls.push({ method: req.method, path: url.pathname, authorization, sub, scope, ids, status });
        return body === undefined ? new Response(null, { status }) : Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
      };

      if (req.method !== "POST" || url.pathname !== "/system/users/status") return answer(404);
      if (state.mode === "unauthorized_once" && !unauthorizedDone) {
        unauthorizedDone = true;
        return answer(401);
      }
      if (!authorization || sub === null) return answer(401);
      if (sub !== USERS_STATUS_TEST_SUB || !(scope ?? "").split(" ").includes(USERS_STATUS_TEST_SCOPE)) return answer(403);
      if (state.mode === "down") return answer(503);
      if (state.mode === "rate_limited") return answer(429);
      if (ids === null || ids.length < 1 || ids.length > 100) return answer(422);
      if (state.mode === "malformed") return answer(200, { items: "nope" });
      if (state.mode === "bad_status") return answer(200, { items: ids.map((id) => ({ id, status: "suspended" })) });
      return answer(200, { items: ids.map((id) => ({ id, status: statuses.get(id) ?? "unknown" })) });
    },
  });

  return {
    url: `http://127.0.0.1:${server.port}`,
    setStatus: (id, status) => void statuses.set(id, status),
    get mode() {
      return state.mode;
    },
    set mode(mode: StatusFakeMode) {
      state.mode = mode;
    },
    calls,
    reset() {
      statuses.clear();
      calls.length = 0;
      state.mode = "ok";
      unauthorizedDone = false;
    },
    async stop() {
      await server.stop(true);
    },
  };
}
