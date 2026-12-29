/**
 * `parseEnv` and the start-up refusal for the desk-ticket path (specs/20261221-service-desk-portal T7; plan § Environment,
 * R-B7, R-N7): the three variables production cannot start without, the service credential's new rule, the test route's
 * switch, and no message that carries a received value (secrets live in this environment).
 */
import { describe, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "./env";

const SECRET = "t".repeat(40);
/** A made-up pepper: 32 bytes of one value, never a real one. */
const PEPPER = Buffer.alloc(32, 7).toString("base64");

/** What projects-api needs at the least: the resource-server set and the sign-up domains. */
const BASE: Record<string, string> = {
  DATABASE_URL: "postgresql://u:p@localhost:5435/projects_test",
  ALLOWED_ORIGINS: "http://localhost:5173",
  AUTH_JWKS_URL: "http://localhost:3001/auth/jwks",
  AUTH_ISSUER: "http://localhost:3001",
  AUTH_AUDIENCE: "operai-suite",
  AUTH_BASE_URL: "http://localhost:3001",
  ALLOWED_SIGNUP_DOMAINS: "welld.ch,welld.it",
};

const PAIR = { SERVICE_CLIENT_ID: "projects-api", SERVICE_CLIENT_SECRET: SECRET };

const PRODUCTION: Record<string, string> = {
  ...BASE,
  ...PAIR,
  NODE_ENV: "production",
  CRM_INTERNAL_URL: "http://crm.internal:8084",
  ACTIVITIES_INTERNAL_URL: "http://activities.internal:8087",
  DESK_PORTAL_URL: "https://desk.example.test",
  DESK_CODE_PEPPER: PEPPER,
};

const DESK_KEYS = ["ACTIVITIES_INTERNAL_URL", "DESK_PORTAL_URL", "DESK_CODE_PEPPER"] as const;

const without = (source: Record<string, string>, ...keys: string[]) =>
  Object.fromEntries(Object.entries(source).filter(([key]) => !keys.includes(key)));

const failing = (source: Record<string, string>): string[] => {
  const result = parseEnv(source);
  return result.ok ? [] : Object.keys(result.errors).sort();
};

describe("production needs the three desk variables (R-B7)", () => {
  it("starts with all of them", () => {
    expect(failing(PRODUCTION)).toEqual([]);
  });

  for (const key of DESK_KEYS) {
    it(`refuses a missing ${key}, naming only that variable`, () => {
      expect(failing(without(PRODUCTION, key))).toEqual([key]);
    });

    it(`does not ask for ${key} outside production`, () => {
      expect(failing(without({ ...PRODUCTION, NODE_ENV: "development" }, key))).toEqual([]);
    });
  }
});

describe("the service credential (R-N7)", () => {
  it("starts with only NOTIFY_INTERNAL_URL, or only ESTIMAI_INTERNAL_URL, and no credential", () => {
    expect(failing({ ...BASE, NOTIFY_INTERNAL_URL: "http://localhost:8081" })).toEqual([]);
    expect(failing({ ...BASE, ESTIMAI_INTERNAL_URL: "http://localhost:8080" })).toEqual([]);
  });

  for (const url of ["CRM_INTERNAL_URL", "ACTIVITIES_INTERNAL_URL"]) {
    it(`refuses ${url} without the pair, naming both halves`, () => {
      expect(failing({ ...BASE, [url]: "http://peer.test" })).toEqual(["SERVICE_CLIENT_ID", "SERVICE_CLIENT_SECRET"]);
    });

    it(`accepts ${url} with the pair`, () => {
      expect(failing({ ...BASE, ...PAIR, [url]: "http://peer.test" })).toEqual([]);
    });
  }

  it("refuses one half of the pair without the other", () => {
    const withUrl = { ...BASE, ACTIVITIES_INTERNAL_URL: "http://peer.test" };
    expect(failing({ ...withUrl, SERVICE_CLIENT_ID: "projects-api" })).toEqual(["SERVICE_CLIENT_SECRET"]);
    expect(failing({ ...withUrl, SERVICE_CLIENT_SECRET: SECRET })).toEqual(["SERVICE_CLIENT_ID"]);
    expect(failing({ ...BASE, SERVICE_CLIENT_SECRET: SECRET })).toContain("SERVICE_CLIENT_ID");
  });

  it("refuses the pair with neither of the two URLs", () => {
    expect(failing({ ...BASE, ...PAIR, NOTIFY_INTERNAL_URL: "http://localhost:8081" })).toEqual(["CRM_INTERNAL_URL"]);
  });
});

describe("the desk values' shape", () => {
  it("DESK_PORTAL_URL is a bare origin: https, or http on a loopback host", () => {
    for (const good of ["https://desk.example.test", "http://localhost:5190", "http://127.0.0.1:5190"]) {
      expect({ good, failing: failing({ ...BASE, DESK_PORTAL_URL: good }) }).toEqual({ good, failing: [] });
    }
    for (const bad of ["https://desk.example.test/", "https://desk.example.test/sign-in", "http://desk.example.test", "*", "desk", "ftp://desk.example.test"]) {
      expect({ bad, failing: failing({ ...BASE, DESK_PORTAL_URL: bad }) }).toEqual({ bad, failing: ["DESK_PORTAL_URL"] });
    }
  });

  it("DESK_CODE_PEPPER is base64 of at least 32 bytes, and a refusal never echoes it", () => {
    for (const bad of [Buffer.alloc(31, 7).toString("base64"), "not base64 at all, but long enough to pass a length check!!", ""]) {
      const result = parseEnv({ ...BASE, DESK_CODE_PEPPER: bad });
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(Object.keys(result.errors)).toEqual(["DESK_CODE_PEPPER"]);
      if (bad !== "") expect(JSON.stringify(result.errors)).not.toContain(bad);
    }
    expect(failing({ ...BASE, DESK_CODE_PEPPER: Buffer.alloc(48, 7).toString("base64") })).toEqual([]);
  });
});

describe("ENABLE_TEST_AUTH", () => {
  it("is off unless it is set to true, 1 or yes", () => {
    for (const [value, on] of [[undefined, false], ["false", false], ["no", false], ["true", true], ["1", true], ["YES", true]] as const) {
      const result = parseEnv(value === undefined ? BASE : { ...BASE, ENABLE_TEST_AUTH: value });
      expect({ value, on: result.ok && result.env.ENABLE_TEST_AUTH }).toEqual({ value, on });
    }
  });

  it("refuses to start with it on in production, and starts with it off", () => {
    expect(failing({ ...PRODUCTION, ENABLE_TEST_AUTH: "true" })).toEqual(["ENABLE_TEST_AUTH"]);
    expect(failing({ ...PRODUCTION, ENABLE_TEST_AUTH: "false" })).toEqual([]);
  });
});

/**
 * The module itself, in a process of its own: `src/lib/env` validates at import and exits 1. The child runs from an empty
 * directory so no dotenv file next to the service can fill in a variable the test left out.
 */
describe("importing src/lib/env", () => {
  const ENV_MODULE = join(import.meta.dir, "env.ts");
  const cwd = mkdtempSync(join(tmpdir(), "projects-env-"));

  function load(vars: Record<string, string>) {
    const clean = { PATH: process.env["PATH"] ?? "", HOME: process.env["HOME"] ?? "", ...vars };
    const child = Bun.spawnSync([process.execPath, "-e", `import ${JSON.stringify(ENV_MODULE)}`], { cwd, env: clean });
    return { code: child.exitCode, output: child.stderr.toString() + child.stdout.toString() };
  }

  it("starts in production with everything set", () => {
    expect(load(PRODUCTION).code).toBe(0);
  });

  for (const key of DESK_KEYS) {
    it(`exits 1 in production without ${key}, naming it and never a value`, () => {
      const out = load(without(PRODUCTION, key));
      expect(out.code).toBe(1);
      expect(out.output).toContain(`${key} is required in production`);
      for (const value of [SECRET, PEPPER, PRODUCTION["ACTIVITIES_INTERNAL_URL"]!, PRODUCTION["DESK_PORTAL_URL"]!]) {
        expect(out.output).not.toContain(value);
      }
    });
  }
});

describe("DESK_DEFAULT_TITLE, the optional default title (specs/20261221-service-desk-portal T29, AC-10.1)", () => {
  const titleOf = (value: string | undefined) => {
    const result = parseEnv(value === undefined ? BASE : { ...BASE, DESK_DEFAULT_TITLE: value });
    return result.ok ? result.env.DESK_DEFAULT_TITLE : result.errors;
  };

  it("is exactly \"Service desk WellD\" when absent, empty or only spaces", () => {
    for (const value of [undefined, "", " ", "    "]) {
      expect({ value, title: titleOf(value) }).toEqual({ value, title: "Service desk WellD" });
    }
  });

  it("is exactly \"Service desk WellD\" when nothing in the value can be seen (D52)", () => {
    for (const value of ["\u200B", " \u3164 \u2800 ", "\u00AD\u200E\u202E", "\u200B".repeat(61)]) {
      expect({ value, title: titleOf(value) }).toEqual({ value, title: "Service desk WellD" });
    }
  });

  it("is what the deployment sets, without its outer spaces, up to 60 characters", () => {
    expect(titleOf("  Acme  Help  ")).toBe("Acme  Help");
    expect(titleOf("🙂".repeat(60))).toBe("🙂".repeat(60));
  });

  it("is not one of the variables production cannot start without", () => {
    const result = parseEnv(PRODUCTION);
    expect(result.ok && result.env.DESK_DEFAULT_TITLE).toBe("Service desk WellD");
  });

  const REFUSED_VALUES: ReadonlyArray<readonly [string, string, RegExp]> = [
    ["61 characters", `SENTINEL${"x".repeat(53)}`, /at most 60 characters/],
    ["a tab", "SENTINEL\tdesk", /line break or another control character/],
    ["a line break", "SENTINEL desk\n", /line break or another control character/],
  ];

  it.each(REFUSED_VALUES)("refuses %s, naming the variable and the rule and never the value", (_, value, rule) => {
    const result = parseEnv({ ...PRODUCTION, DESK_DEFAULT_TITLE: value });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(Object.keys(result.errors)).toEqual(["DESK_DEFAULT_TITLE"]);
    expect(result.errors["DESK_DEFAULT_TITLE"]!.join(" ")).toMatch(rule);
    expect(JSON.stringify(result.errors)).not.toContain("SENTINEL");
  });

  it("stops the start of the service without printing the value", () => {
    const clean = { PATH: process.env["PATH"] ?? "", HOME: process.env["HOME"] ?? "" };
    const run = (vars: Record<string, string>) => {
      const cwd = mkdtempSync(join(tmpdir(), "projects-env-title-"));
      const child = Bun.spawnSync([process.execPath, "-e", `import ${JSON.stringify(join(import.meta.dir, "env.ts"))}`], {
        cwd,
        env: { ...clean, ...vars },
      });
      return { code: child.exitCode, output: child.stderr.toString() + child.stdout.toString() };
    };
    const out = run({ ...PRODUCTION, DESK_DEFAULT_TITLE: "SENTINEL\tdesk" });
    expect(out.code).toBe(1);
    expect(out.output).toContain("DESK_DEFAULT_TITLE");
    expect(out.output).not.toContain("SENTINEL");
  });
});
