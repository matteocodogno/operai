/**
 * The scopes `users.status.read` and `task-meetings.write` and the `meetings-api` client end to end through the token
 * endpoint (specs/20261126-meeting-scheduling, T32 — AC-10.1, AC-6.6): a client parsed from `SERVICE_CLIENTS` holding a
 * scope gets exactly it in its minted JWT, the documented string is exact, and an unknown scope never reaches a token
 * because the entry does not parse.
 *
 * Same shape as `serviceClients.meetingsHostsRead.test.ts` (injected signer over a throwaway in-memory key; secrets are
 * obvious dummies).
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { decodeJwt, generateKeyPair, SignJWT } from "jose";
import type { ServiceJwtPayload } from "./serviceToken.routes";
import { DOCUMENTED_CLIENT_SCOPES, KNOWN_SERVICE_SCOPES, parseServiceClients } from "./serviceClients";

const { env } = await import("../lib/env");
const { createServiceTokenRouter } = await import("./serviceToken.routes");
const { createSystemRateLimits } = await import("./systemRateLimits");

const { privateKey } = await generateKeyPair("RS256");
const signJwt = async (payload: ServiceJwtPayload): Promise<string> =>
  new SignJWT({ scope: payload.scope })
    .setProtectedHeader({ alg: "RS256", kid: "test-kid" })
    .setIssuer(payload.iss)
    .setSubject(payload.sub)
    .setAudience(payload.aud)
    .setIssuedAt(payload.iat)
    .setExpirationTime(payload.exp)
    .setJti(payload.jti)
    .sign(privateKey);

const router = createServiceTokenRouter({ signJwt, limits: createSystemRateLimits() });

const SERVICE_AUDIENCE = "operai-calendar-test";
const SECRET = "dummy-meetings-api-secret-0123456789-abcdefgh";
const DOCUMENTED = "notifications.push host-notices.send users.status.read task-meetings.write meeting-hours-notices.send";

const mutableEnv = env as unknown as Record<string, unknown>;
const saved = { audience: env.SERVICE_AUDIENCE, clients: env.SERVICE_CLIENTS };

/** Configures the env the way startup would: by parsing the raw `SERVICE_CLIENTS` JSON. */
function configureFrom(rawClients: string): void {
  const parsed = parseServiceClients(rawClients);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  mutableEnv["SERVICE_AUDIENCE"] = SERVICE_AUDIENCE;
  mutableEnv["SERVICE_CLIENTS"] = parsed.clients;
}

const documentedClients = () =>
  JSON.stringify(
    Object.fromEntries(Object.entries(DOCUMENTED_CLIENT_SCOPES).map(([id, scope]) => [id, { secret: SECRET, scope }])),
  );

beforeAll(() => configureFrom(documentedClients()));
afterAll(() => {
  mutableEnv["SERVICE_AUDIENCE"] = saved.audience;
  mutableEnv["SERVICE_CLIENTS"] = saved.clients;
});

let ipCounter = 0;
const mint = (clientId: string) =>
  router.request("/system/service-token", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": `192.0.2.${(ipCounter += 1)}` },
    body: JSON.stringify({ clientId, clientSecret: SECRET }),
  });

const scopeOf = async (clientId: string): Promise<string> => {
  const res = await mint(clientId);
  expect(res.status).toBe(200);
  return String(decodeJwt(((await res.json()) as { token: string }).token)["scope"]);
};

describe("users.status.read and task-meetings.write (specs/20261126-meeting-scheduling T32 — AC-10.1, AC-6.6)", () => {
  test("the documented meetings-api string is exact", () => {
    expect(DOCUMENTED_CLIENT_SCOPES["meetings-api"]).toBe(DOCUMENTED);
  });

  test("both are known scopes", () => {
    expect(KNOWN_SERVICE_SCOPES).toContain("users.status.read");
    expect(KNOWN_SERVICE_SCOPES).toContain("task-meetings.write");
  });

  test("a token minted for meetings-api has sub system:meetings-api, aud = SERVICE_AUDIENCE and exactly the documented scope", async () => {
    const res = await mint("meetings-api");
    expect(res.status).toBe(200);
    const claims = decodeJwt(((await res.json()) as { token: string }).token);
    expect(claims.sub).toBe("system:meetings-api");
    expect(claims.aud).toBe(SERVICE_AUDIENCE);
    expect(claims["scope"]).toBe(DOCUMENTED);
    expect(String(claims["scope"]).split(" ")).not.toContain("emails.send");
  });

  test.each(["users.status.read", "task-meetings.write"])("a meetings-api entry holding only %s mints exactly it", async (scope) => {
    configureFrom(JSON.stringify({ "meetings-api": { secret: SECRET, scope } }));
    try {
      expect(await scopeOf("meetings-api")).toBe(scope);
    } finally {
      configureFrom(documentedClients());
    }
  });

  test("no other documented client's token carries either scope", async () => {
    for (const clientId of Object.keys(DOCUMENTED_CLIENT_SCOPES).filter((id) => id !== "meetings-api")) {
      const scopes = (await scopeOf(clientId)).split(" ");
      expect({ clientId, has: scopes.includes("users.status.read") }).toEqual({ clientId, has: false });
      expect({ clientId, has: scopes.includes("task-meetings.write") }).toEqual({ clientId, has: false });
    }
  });

  test("an unknown scope still never reaches a token: the entry does not parse, so no client exists to mint for", async () => {
    for (const scope of [
      `${DOCUMENTED} users.status.write`,
      "users.status",
      "users.status.reads",
      "USERS.STATUS.READ",
      "task-meetings.read",
      "task-meeting.write",
      "task-meetings",
    ]) {
      const parsed = parseServiceClients(JSON.stringify({ "meetings-api": { secret: SECRET, scope } }));
      expect({ scope, ok: parsed.ok }).toEqual({ scope, ok: false });
      if (!parsed.ok) {
        expect(parsed.errors.join("\n")).toContain('"meetings-api"');
        expect(parsed.errors.join("\n")).not.toContain(SECRET);
      }
    }

    // With the env left empty by a refused configuration, the endpoint authenticates nobody.
    mutableEnv["SERVICE_CLIENTS"] = new Map();
    try {
      expect((await mint("meetings-api")).status).toBe(401);
    } finally {
      configureFrom(documentedClients());
    }
  });
});

describe("auth/.env.example documents the meetings-api client (specs/20261126-meeting-scheduling T32)", () => {
  test("the commented SERVICE_CLIENTS example parses and meetings-api holds exactly the documented scopes", () => {
    const text = readFileSync(new URL("../../.env.example", import.meta.url), "utf8");
    const line = text.split("\n").find((l) => l.startsWith("# SERVICE_CLIENTS='"));
    if (!line) throw new Error("auth/.env.example has no `# SERVICE_CLIENTS='…'` example line");
    const parsed = parseServiceClients(line.slice("# SERVICE_CLIENTS='".length, line.lastIndexOf("'")));
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    expect([...(parsed.clients.get("meetings-api")?.scopes ?? [])].sort()).toEqual(DOCUMENTED.split(" ").sort());
  });
});
