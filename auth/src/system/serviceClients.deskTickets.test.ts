/**
 * The `desk-tickets.write` service scope and the `projects-api` client of the service desk portal
 * (specs/20261221-service-desk-portal, T1 — AC-5.1, AC-2.4; ADR
 * 20261221-guest-and-webhook-ticket-writes-reach-activities-api-through-projects-api-as-a-system-caller):
 * a client parsed from `SERVICE_CLIENTS` with the scope starts auth and gets exactly it in its minted
 * JWT, the documented string is exact, only projects-api holds it, and an unknown scope still stops the
 * start. activities-api verifies it on `/system/v1/desk-tickets/*` and checks the `sub` against its own
 * allowlist `system:projects-api`; `emails.send` is what lets projects-api send the guest's access email
 * and sign-in code through notify-api.
 *
 * Same shape as `serviceClients.calendar.test.ts` (injected signer over a throwaway in-memory key;
 * secrets are obvious dummies). The start cases import `lib/env.ts` in a child process, as
 * `env.startup.test.ts` does, because it validates at import and calls `process.exit(1)`.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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

const SERVICE_AUDIENCE = "operai-desk-tickets-test";
const SECRET = "dummy-desk-tickets-secret-0123456789-abcdef";
const SCOPE = "desk-tickets.write";
const DOCUMENTED =
  "crm.companies.read crm.deals.read crm.contacts.read estimai.estimates.read notifications.push teams:read emails.send desk-tickets.write";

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
    headers: { "Content-Type": "application/json", "X-Forwarded-For": `198.51.100.${(ipCounter += 1)}` },
    body: JSON.stringify({ clientId, clientSecret: SECRET }),
  });

const claimsOf = async (clientId: string) => {
  const res = await mint(clientId);
  expect(res.status).toBe(200);
  return decodeJwt(((await res.json()) as { token: string }).token);
};

describe(`${SCOPE} (specs/20261221-service-desk-portal T1 — AC-5.1, AC-2.4)`, () => {
  test("is a known service scope", () => {
    expect(KNOWN_SERVICE_SCOPES as readonly string[]).toContain(SCOPE);
  });

  test("the documented projects-api string is exact", () => {
    expect(DOCUMENTED_CLIENT_SCOPES["projects-api"] as string).toBe(DOCUMENTED);
  });

  test("a token minted for projects-api has sub system:projects-api, aud = SERVICE_AUDIENCE and exactly the documented scope", async () => {
    const claims = await claimsOf("projects-api");
    expect(claims.sub).toBe("system:projects-api");
    expect(claims.aud).toBe(SERVICE_AUDIENCE);
    expect(claims["scope"]).toBe(DOCUMENTED);
  });

  test("a client holding only desk-tickets.write mints exactly it", async () => {
    configureFrom(JSON.stringify({ "projects-api": { secret: SECRET, scope: SCOPE } }));
    try {
      expect((await claimsOf("projects-api"))["scope"]).toBe(SCOPE);
    } finally {
      configureFrom(documentedClients());
    }
  });

  test("no other documented client holds it", async () => {
    for (const clientId of Object.keys(DOCUMENTED_CLIENT_SCOPES).filter((id) => id !== "projects-api")) {
      const scopes = String((await claimsOf(clientId))["scope"]).split(" ");
      expect({ clientId, has: scopes.includes(SCOPE) }).toEqual({ clientId, has: false });
    }
  });

  test("a near miss does not parse, and names the client, never the secret", () => {
    for (const scope of [
      "desk-tickets.read",
      "desk-tickets",
      "desk-ticket.write",
      "desk.tickets.write",
      "desk-tickets:write",
      "DESK-TICKETS.WRITE",
      "desk-tickets.write,emails.send",
      `${SCOPE} desk-tickets.admin`,
    ]) {
      const parsed = parseServiceClients(JSON.stringify({ "projects-api": { secret: SECRET, scope } }));
      expect({ scope, ok: parsed.ok }).toEqual({ scope, ok: false });
      if (!parsed.ok) {
        expect(parsed.errors.join("\n")).toContain('"projects-api"');
        expect(parsed.errors.join("\n")).not.toContain(SECRET);
      }
    }
  });
});

describe(`auth's start with ${SCOPE} in SERVICE_CLIENTS (specs/20261221-service-desk-portal T1)`, () => {
  /** Imports `lib/env.ts` in a child that reads no dotenv file and inherits the test preload's variables. */
  async function startWith(scope: string): Promise<{ exitCode: number; output: string }> {
    const child = Bun.spawn(
      [
        process.execPath,
        "--no-env-file",
        "-e",
        'const { env } = await import("./src/lib/env"); console.log("ENV_OK", env.SERVICE_CLIENTS.get("projects-api").scopes.join(" "));',
      ],
      {
        cwd: resolve(import.meta.dir, "../.."),
        env: {
          ...(process.env as Record<string, string>),
          SERVICE_AUDIENCE,
          SERVICE_CLIENTS: JSON.stringify({ "projects-api": { secret: SECRET, scope } }),
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { exitCode, output: stdout + stderr };
  }

  test("starts with projects-api's documented scopes, desk-tickets.write included", async () => {
    const { exitCode, output } = await startWith(DOCUMENTED);
    expect(exitCode).toBe(0);
    expect(output).toContain(`ENV_OK ${DOCUMENTED}`);
  });

  test("an unknown scope beside it still refuses to start, naming the variable and never the secret", async () => {
    const { exitCode, output } = await startWith(`${SCOPE} desk-tickets.admin`);
    expect(exitCode).not.toBe(0);
    expect(output).toContain("SERVICE_CLIENTS");
    expect(output).not.toContain("ENV_OK");
    expect(output).not.toContain(SECRET);
  });
});

describe("auth/.env.example documents the projects-api client (specs/20261221-service-desk-portal T1)", () => {
  test("the commented SERVICE_CLIENTS example parses and projects-api holds exactly the documented scopes", () => {
    const text = readFileSync(new URL("../../.env.example", import.meta.url), "utf8");
    const line = text.split("\n").find((l) => l.startsWith("# SERVICE_CLIENTS='"));
    if (!line) throw new Error("auth/.env.example has no `# SERVICE_CLIENTS='…'` example line");
    const parsed = parseServiceClients(line.slice("# SERVICE_CLIENTS='".length, line.lastIndexOf("'")));
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    expect([...(parsed.clients.get("projects-api")?.scopes ?? [])].sort()).toEqual(DOCUMENTED.split(" ").sort());
  });
});
