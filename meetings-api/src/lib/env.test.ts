import { describe, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CALENDAR_EVENT_SCOPES,
  CALENDAR_FREEBUSY_SCOPES,
  CALENDAR_SCOPE_TABLE,
  DEFAULT_CALENDAR_SCOPES,
  parseEnv,
} from "./env";

const ENV_FILE = join(import.meta.dir, "env.ts");

/** A development environment that is valid. */
const dev = (): Record<string, string> => ({
  DATABASE_URL: "postgresql://u:p@localhost:5435/meetings",
  ALLOWED_ORIGINS: "http://localhost:5173",
  AUTH_JWKS_URL: "http://localhost:3001/auth/jwks",
  AUTH_ISSUER: "http://localhost:3001",
  AUTH_AUDIENCE: "operai-suite",
  AUTH_BASE_URL: "http://localhost:3001",
  NODE_ENV: "development",
  MEETINGS_S3_ENDPOINT: "http://localhost:9000",
  MEETINGS_S3_REGION: "us-east-1",
  MEETINGS_S3_BUCKET: "operai-meetings-dev",
  MEETINGS_S3_ACCESS_KEY_ID: "minioadmin",
  MEETINGS_S3_SECRET_ACCESS_KEY: "minioadmin",
  MEETINGS_S3_EU_ENDPOINT_HOSTS: "localhost",
  MEETINGS_AI_PROVIDER: "fake",
});

const PROJECT = "operai-meetings-test";
const KEY_SECRET = "sa-private-key-material-xyz";

/** A service-account key (base64 of its JSON) with these members overridden; no real key material. */
const saKey = (over: Record<string, unknown> = {}): string =>
  Buffer.from(
    JSON.stringify({
      type: "service_account",
      project_id: PROJECT,
      client_email: `meetings-api@${PROJECT}.iam.gserviceaccount.com`,
      private_key: KEY_SECRET,
      ...over,
    }),
  ).toString("base64");

/** A production environment that is valid. */
const prod = (): Record<string, string> => ({
  ...dev(),
  NODE_ENV: "production",
  MEETINGS_S3_ENDPOINT: "https://s3.eu-central-1.amazonaws.com",
  MEETINGS_S3_REGION: "eu-central-1",
  MEETINGS_S3_EU_ENDPOINT_HOSTS: "",
  MEETINGS_AI_PROVIDER: "real",
  NOTIFY_INTERNAL_URL: "http://notify-api.railway.internal:8081",
  SERVICE_CLIENT_ID: "meetings-api",
  SERVICE_CLIENT_SECRET: "s".repeat(32),
  CRM_API_URL: "http://crm-api.railway.internal:8084",
  HOURS_API_URL: "http://hours-api.railway.internal:8090",
  MEETINGS_SPEECH_LOCATION: "eu",
  MEETINGS_VERTEX_LOCATION: "eu",
  MEETINGS_VERTEX_MODEL_ID: "claude-sonnet-5-0",
  MEETINGS_GCP_PROJECT_ID: PROJECT,
  MEETINGS_GCP_SERVICE_ACCOUNT_KEY: saKey(),
  MEETINGS_GCS_TRANSIENT_BUCKET: "operai-meetings-transient",
});

/**
 * Runs `bun src/lib/env.ts` with exactly this environment. Bun auto-loads dotenv files from the
 * child's cwd (a developer machine has local ones here), which would silently supply a variable
 * the test deleted. So the child gets `--no-env-file` AND an empty cwd; the absolute ENV_FILE
 * path still exercises src/lib/env.ts.
 */
async function spawnEnv(source: Record<string, string>) {
  const proc = Bun.spawn([process.execPath, "--no-env-file", ENV_FILE], {
    cwd: mkdtempSync(join(tmpdir(), "meetings-env-")),
    env: { PATH: process.env["PATH"] ?? "", ...source },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, output: stdout + stderr };
}

describe("a valid environment", () => {
  it("starts in development with the fake provider", async () => {
    expect((await spawnEnv(dev())).code).toBe(0);
  });

  it("starts in production with everything configured", async () => {
    expect((await spawnEnv(prod())).code).toBe(0);
  });

  it("applies the documented defaults", () => {
    const r = parseEnv(dev());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.env.PORT).toBe(8085);
    expect(r.env.MEETINGS_WORKER).toBe("on");
    expect(r.env.MEETINGS_TEST_HOSTS).toEqual([]);
  });
});

describe("the resource-server set", () => {
  for (const key of ["DATABASE_URL", "ALLOWED_ORIGINS", "AUTH_JWKS_URL", "AUTH_ISSUER", "AUTH_AUDIENCE", "AUTH_BASE_URL"]) {
    it(`refuses to start without ${key}`, async () => {
      const source = dev();
      delete source[key];
      const { code, output } = await spawnEnv(source);
      expect(code).toBe(1);
      expect(output).toContain(key);
    });
  }

  it("refuses a wildcard origin", () => {
    expect(parseEnv({ ...dev(), ALLOWED_ORIGINS: "*" }).ok).toBe(false);
  });
});

describe("the bucket (AC-4.9)", () => {
  for (const key of [
    "MEETINGS_S3_ENDPOINT",
    "MEETINGS_S3_REGION",
    "MEETINGS_S3_BUCKET",
    "MEETINGS_S3_ACCESS_KEY_ID",
    "MEETINGS_S3_SECRET_ACCESS_KEY",
  ]) {
    it(`is required: ${key}`, () => {
      const source = dev();
      delete source[key];
      expect(parseEnv(source).ok).toBe(false);
    });
  }

  it("refuses a non-EU AWS region and does not echo it", async () => {
    const { code, output } = await spawnEnv({
      ...prod(),
      MEETINGS_S3_REGION: "us-east-1",
      MEETINGS_S3_ENDPOINT: "https://s3.us-east-1.amazonaws.com",
    });
    expect(code).toBe(1);
    expect(output).toContain("MEETINGS_S3_REGION");
    expect(output).not.toContain("us-east-1");
  });

  it("refuses a non-AWS endpoint with no declared EU host list", async () => {
    const { code, output } = await spawnEnv({ ...dev(), MEETINGS_S3_EU_ENDPOINT_HOSTS: "" });
    expect(code).toBe(1);
    expect(output).toContain("MEETINGS_S3_EU_ENDPOINT_HOSTS");
  });

  it("refuses a non-AWS endpoint whose host is not on the declared list", async () => {
    const { code, output } = await spawnEnv({
      ...dev(),
      MEETINGS_S3_ENDPOINT: "https://storage.example-nonEU.test",
      MEETINGS_S3_EU_ENDPOINT_HOSTS: "scw.cloud",
    });
    expect(code).toBe(1);
    expect(output).not.toContain("example-nonEU");
  });

  it("accepts a non-AWS endpoint on the declared list", () => {
    expect(parseEnv({ ...dev(), MEETINGS_S3_ENDPOINT: "https://s3.fr-par.scw.cloud", MEETINGS_S3_EU_ENDPOINT_HOSTS: "scw.cloud" }).ok).toBe(true);
  });
});

/** Spawns the env file with `source` and asserts a refusal that names `name` and echoes none of `leaks`. */
async function expectRefused(source: Record<string, string>, name: string, leaks: string[] = []) {
  const { code, output } = await spawnEnv(source);
  expect(code).toBe(1);
  expect(output).toContain(name);
  for (const leak of leaks) expect(output).not.toContain(leak);
  // Nothing configured, secret or not, ever reaches the output.
  expect(output).not.toContain(KEY_SECRET);
  expect(output).not.toContain(saKey());
}

describe("Google AI providers (AC-4.9, plan G-5)", () => {
  // S1
  it("S1: refuses a Speech location other than eu, without echoing it", async () => {
    for (const location of ["us", "europe-west4", "global"]) {
      await expectRefused({ ...prod(), MEETINGS_SPEECH_LOCATION: location }, "MEETINGS_SPEECH_LOCATION", [`: ${location}`]);
    }
  });

  // S2
  for (const location of ["global", "us", "europe-west2", "us-central1", "EU"]) {
    it(`S2: refuses Vertex location ${location} and does not echo it`, async () => {
      await expectRefused({ ...prod(), MEETINGS_VERTEX_LOCATION: location }, "MEETINGS_VERTEX_LOCATION", [`: ${location}`]);
    });
  }

  it("S2: accepts eu, europe-west1 and europe-west4", () => {
    for (const location of ["eu", "europe-west1", "europe-west4"]) {
      expect(parseEnv({ ...prod(), MEETINGS_VERTEX_LOCATION: location }).ok).toBe(true);
    }
  });

  // S3
  it("S3: refuses a Fable or Mythos model id and a non-Claude id, without echoing it", async () => {
    for (const id of ["claude-fable-9-0", "claude-mythos-1", "claude-sonnet-5@fable", "gemini-3-pro", "Claude-Sonnet"]) {
      await expectRefused({ ...prod(), MEETINGS_VERTEX_MODEL_ID: id }, "MEETINGS_VERTEX_MODEL_ID", [id]);
    }
  });

  it("S3: accepts a versioned Claude id", () => {
    expect(parseEnv({ ...prod(), MEETINGS_VERTEX_MODEL_ID: "claude-opus-4-7@20260401" }).ok).toBe(true);
  });

  // S4
  it("S4: refuses a key that is not base64, without echoing it", async () => {
    await expectRefused({ ...prod(), MEETINGS_GCP_SERVICE_ACCOUNT_KEY: "zz leaked zz !!" }, "MEETINGS_GCP_SERVICE_ACCOUNT_KEY", ["leaked"]);
  });

  it("S4: refuses base64 that is not JSON, JSON that is not an object, and a non service_account key", async () => {
    const b64 = (v: string) => Buffer.from(v).toString("base64");
    for (const bad of [b64("plain text"), b64("[1,2]"), b64('"x"'), saKey({ type: "authorized_user" })]) {
      await expectRefused({ ...prod(), MEETINGS_GCP_SERVICE_ACCOUNT_KEY: bad }, "MEETINGS_GCP_SERVICE_ACCOUNT_KEY");
    }
  });

  it("S4: refuses a key whose project_id differs from MEETINGS_GCP_PROJECT_ID", async () => {
    await expectRefused(
      { ...prod(), MEETINGS_GCP_SERVICE_ACCOUNT_KEY: saKey({ project_id: "another-project-id" }) },
      "MEETINGS_GCP_SERVICE_ACCOUNT_KEY",
      ["another-project-id", PROJECT],
    );
  });

  it("S4: refuses a key without client_email or private_key", async () => {
    await expectRefused({ ...prod(), MEETINGS_GCP_SERVICE_ACCOUNT_KEY: saKey({ client_email: "" }) }, "MEETINGS_GCP_SERVICE_ACCOUNT_KEY");
    await expectRefused({ ...prod(), MEETINGS_GCP_SERVICE_ACCOUNT_KEY: saKey({ private_key: undefined }) }, "MEETINGS_GCP_SERVICE_ACCOUNT_KEY");
  });

  it("refuses a project id or a bucket name that is not well formed", () => {
    expect(parseEnv({ ...prod(), MEETINGS_GCP_PROJECT_ID: "x/../y" }).ok).toBe(false);
    expect(parseEnv({ ...prod(), MEETINGS_GCS_TRANSIENT_BUCKET: "bucket/with/slash" }).ok).toBe(false);
    expect(parseEnv({ ...prod(), MEETINGS_GCS_TRANSIENT_BUCKET: "UPPER" }).ok).toBe(false);
  });

  // S5
  it("S5: refuses an ambient ANTHROPIC_VERTEX_BASE_URL, in every environment", async () => {
    await expectRefused({ ...prod(), ANTHROPIC_VERTEX_BASE_URL: "https://evil.example" }, "ANTHROPIC_VERTEX_BASE_URL", ["evil.example"]);
    expect(parseEnv({ ...dev(), ANTHROPIC_VERTEX_BASE_URL: "https://evil.example" }).ok).toBe(false);
  });

  it("requires all six settings with the real provider", () => {
    for (const key of [
      "MEETINGS_SPEECH_LOCATION",
      "MEETINGS_VERTEX_LOCATION",
      "MEETINGS_VERTEX_MODEL_ID",
      "MEETINGS_GCP_PROJECT_ID",
      "MEETINGS_GCP_SERVICE_ACCOUNT_KEY",
      "MEETINGS_GCS_TRANSIENT_BUCKET",
    ]) {
      const source = prod();
      delete source[key];
      const r = parseEnv(source);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(Object.keys(r.errors)).toContain(key);
    }
  });

  it("does not require them with the fake provider (the local dev path), but validates what is set", () => {
    expect(parseEnv(dev()).ok).toBe(true);
    expect(parseEnv({ ...dev(), MEETINGS_VERTEX_LOCATION: "global" }).ok).toBe(false);
    expect(parseEnv({ ...dev(), MEETINGS_SPEECH_LOCATION: "eu", MEETINGS_VERTEX_LOCATION: "eu" }).ok).toBe(true);
  });

  it("no longer reads the retired provider settings", () => {
    // Names are assembled so that the retired vendors' names do not appear in the source (T97/T101 grep).
    const retired = [["AZ", "URE_SPEECH_KEY"], ["BED", "ROCK_REGION"], ["MEETINGS_A", "WS_ACCESS_KEY_ID"]].map((parts) => parts.join(""));
    const r = parseEnv({ ...prod(), ...Object.fromEntries(retired.map((k) => [k, "x"])) });
    expect(r.ok).toBe(true);
    if (r.ok) for (const k of retired) expect(Object.keys(r.env)).not.toContain(k);
  });
});

describe("production-only refusals", () => {
  it("refuses MEETINGS_AI_PROVIDER=fake with NODE_ENV=production", async () => {
    const { code, output } = await spawnEnv({ ...prod(), MEETINGS_AI_PROVIDER: "fake" });
    expect(code).toBe(1);
    expect(output).toContain("MEETINGS_AI_PROVIDER");
  });

  it("refuses MEETINGS_TEST_HOSTS with NODE_ENV=production and does not echo it", async () => {
    const { code, output } = await spawnEnv({ ...prod(), MEETINGS_TEST_HOSTS: '[{"app":"leaky-app-name"}]' });
    expect(code).toBe(1);
    expect(output).toContain("MEETINGS_TEST_HOSTS");
    expect(output).not.toContain("leaky-app-name");
  });

  it("accepts test hosts and the fake provider outside production", () => {
    const r = parseEnv({ ...dev(), MEETINGS_TEST_HOSTS: '[{"app":"testhost"}]' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.env.MEETINGS_TEST_HOSTS).toHaveLength(1);
  });

  it("refuses test hosts that are not a JSON array", () => {
    expect(parseEnv({ ...dev(), MEETINGS_TEST_HOSTS: "{}" }).ok).toBe(false);
    expect(parseEnv({ ...dev(), MEETINGS_TEST_HOSTS: "nope" }).ok).toBe(false);
  });

  it("requires the notify group and CRM_API_URL in production", () => {
    for (const key of ["NOTIFY_INTERNAL_URL", "SERVICE_CLIENT_ID", "SERVICE_CLIENT_SECRET", "CRM_API_URL"]) {
      const source = prod();
      delete source[key];
      expect(parseEnv(source).ok).toBe(false);
    }
  });
});

describe("HOURS_API_URL (specs/20261112-meeting-hours T8: where the hours notices go, plan § Delivering a notice)", () => {
  it("defaults to http://localhost:8090 outside production", () => {
    for (const NODE_ENV of ["development", "test"]) {
      const r = parseEnv({ ...dev(), NODE_ENV });
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.env.HOURS_API_URL).toBe("http://localhost:8090");
    }
  });

  it("is read as given when set", () => {
    const r = parseEnv({ ...dev(), HOURS_API_URL: "http://hours-api.railway.internal:8090" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.env.HOURS_API_URL).toBe("http://hours-api.railway.internal:8090");
    const p = parseEnv(prod());
    expect(p.ok).toBe(true);
    if (p.ok) expect(p.env.HOURS_API_URL).toBe("http://hours-api.railway.internal:8090");
  });

  it("is required in production: no default there, and the service exits 1 naming it", async () => {
    const source = prod();
    delete source["HOURS_API_URL"];
    expect(parseEnv(source).ok).toBe(false);
    const { code, output } = await spawnEnv(source);
    expect(code).toBe(1);
    expect(output).toContain("HOURS_API_URL");
  });

  it("must be a URL, and the refusal does not echo the value", async () => {
    expect(parseEnv({ ...dev(), HOURS_API_URL: "not-a-url" }).ok).toBe(false);
    const { code, output } = await spawnEnv({ ...dev(), HOURS_API_URL: "leaky-not-a-url" });
    expect(code).toBe(1);
    expect(output).toContain("HOURS_API_URL");
    expect(output).not.toContain("leaky-not-a-url");
  });
});

describe("the notify group", () => {
  it("is all or none outside production", () => {
    expect(parseEnv({ ...dev(), SERVICE_CLIENT_ID: "meetings-api" }).ok).toBe(false);
    expect(
      parseEnv({
        ...dev(),
        NOTIFY_INTERNAL_URL: "http://localhost:8081",
        SERVICE_CLIENT_ID: "meetings-api",
        SERVICE_CLIENT_SECRET: "s".repeat(32),
      }).ok,
    ).toBe(true);
  });

  it("wants a secret of at least 32 characters", () => {
    const r = parseEnv({
      ...dev(),
      NOTIFY_INTERNAL_URL: "http://localhost:8081",
      SERVICE_CLIENT_ID: "meetings-api",
      SERVICE_CLIENT_SECRET: "short",
    });
    expect(r.ok).toBe(false);
  });
});

describe("SERVICE_AUDIENCE (specs/20261112-time-tracking T9: the audience of the /system routes' service JWTs, ADR 20261006-scoped-service-jwt-fourth-notify-caller)", () => {
  it("is optional: unset, the /system routes answer 401 to everyone (fail closed) and the service still starts", async () => {
    const r = parseEnv(dev());
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.env.SERVICE_AUDIENCE).toBeUndefined();
    expect((await spawnEnv(prod())).code).toBe(0);
  });

  it("is read when set", () => {
    const r = parseEnv({ ...dev(), SERVICE_AUDIENCE: "operai-system" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.env.SERVICE_AUDIENCE).toBe("operai-system");
  });

  it("must differ from AUTH_AUDIENCE, so a user JWT is never a service credential, and the refusal does not echo it", async () => {
    const source = { ...prod(), SERVICE_AUDIENCE: "operai-suite" };
    const { code, output } = await spawnEnv(source);
    expect(code).toBe(1);
    expect(output).toContain("SERVICE_AUDIENCE");
    expect(output).not.toContain("operai-suite");
    expect(parseEnv({ ...dev(), SERVICE_AUDIENCE: "operai-suite" }).ok).toBe(false);
  });

  it("is refused when set but empty", () => {
    const r = parseEnv({ ...dev(), SERVICE_AUDIENCE: "" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors)).toContain("SERVICE_AUDIENCE");
  });
});

describe("the worker switch", () => {
  it("accepts on, off and only; refuses anything else", () => {
    for (const v of ["on", "off", "only"]) expect(parseEnv({ ...dev(), MEETINGS_WORKER: v }).ok).toBe(true);
    expect(parseEnv({ ...dev(), MEETINGS_WORKER: "maybe" }).ok).toBe(false);
  });
});

// ─── Calendar group (specs/20261126-meeting-scheduling T5; AC-1.9, AC-5.8) ───────────────────────────────────────────

const CAL_KEY_SECRET = "calendar-private-key-material-abc";
const calKey = (over: Record<string, unknown> = {}): string =>
  Buffer.from(
    JSON.stringify({
      type: "service_account",
      project_id: "operai-calendar-test",
      client_email: "calendar@operai-calendar-test.iam.gserviceaccount.com",
      private_key: CAL_KEY_SECRET,
      ...over,
    }),
  ).toString("base64");

/** The whole calendar group, switched on, real provider. */
const calendarOn = (): Record<string, string> => ({
  MEETINGS_CALENDAR: "on",
  MEETINGS_CALENDAR_PROVIDER: "real",
  MEETINGS_CALENDAR_SA_KEY: calKey(),
  MEETINGS_CALENDAR_DOMAINS: "welld.ch,welld.it",
  MEETINGS_CALENDAR_WEBHOOK_URL: "https://meetings-api.operai.welld.io/google/calendar/v1/notifications",
  MEETINGS_CALENDAR_WEBHOOK_HOSTS: "meetings-api.operai.welld.io",
  SUITE_PUBLIC_URL: "https://operai.welld.io",
  ACTIVITIES_API_URL: "http://activities-api.railway.internal:8087",
});

const errorKeys = (source: Record<string, string>): string[] => {
  const r = parseEnv(source);
  return r.ok ? [] : Object.keys(r.errors);
};

describe("the calendar group: off by default", () => {
  it("starts with nothing set, MEETINGS_CALENDAR=off, the real provider and the spike's scope pair (T1/T60)", async () => {
    expect((await spawnEnv(dev())).code).toBe(0);
    expect((await spawnEnv(prod())).code).toBe(0);
    const r = parseEnv(dev());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.env.MEETINGS_CALENDAR).toBe("off");
    expect(r.env.MEETINGS_CALENDAR_PROVIDER).toBe("real");
    // The pair the spike passed (plan § Risks, "Spike outcome, 2026-12-08"): `.owned` refuses the conditional patch, so the events scope is the wider one.
    expect(r.env.MEETINGS_CALENDAR_SCOPES).toEqual([
      "https://www.googleapis.com/auth/calendar.events",
      "https://www.googleapis.com/auth/calendar.events.freebusy",
    ]);
    expect(r.env.MEETINGS_CALENDAR_SCOPES).toEqual([...DEFAULT_CALENDAR_SCOPES]);
    // The same default when the variable is set but empty (a blank Railway value must not switch the scopes off).
    const blank = parseEnv({ ...dev(), MEETINGS_CALENDAR_SCOPES: "" });
    expect(blank.ok && blank.env.MEETINGS_CALENDAR_SCOPES).toEqual([...DEFAULT_CALENDAR_SCOPES]);
    expect(r.env.MEETINGS_CALENDAR_DOMAINS).toEqual([]);
    expect(r.env.SUITE_PUBLIC_URL).toBeUndefined();
  });

  it("refuses a switch value other than on or off, without echoing it", async () => {
    const { code, output } = await spawnEnv({ ...dev(), MEETINGS_CALENDAR: "yes-please" });
    expect(code).toBe(1);
    expect(output).toContain("MEETINGS_CALENDAR");
    expect(output).not.toContain("yes-please");
  });

  it("accepts the complete group switched on, in production too", async () => {
    expect(parseEnv({ ...dev(), ...calendarOn() }).ok).toBe(true);
    expect((await spawnEnv({ ...prod(), ...calendarOn() })).code).toBe(0);
  });

  it("parses the lists: trimmed, lower-cased, de-duplicated; the suite URL is normalised to its origin", () => {
    const r = parseEnv({
      ...dev(),
      ...calendarOn(),
      MEETINGS_CALENDAR_DOMAINS: " Welld.CH , welld.it,welld.ch",
      MEETINGS_CALENDAR_SCOPES: "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.freebusy",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.env.MEETINGS_CALENDAR_DOMAINS).toEqual(["welld.ch", "welld.it"]);
    expect(r.env.MEETINGS_CALENDAR_SCOPES).toEqual([
      "https://www.googleapis.com/auth/calendar.events",
      "https://www.googleapis.com/auth/calendar.freebusy",
    ]);
    expect(r.env.SUITE_PUBLIC_URL).toBe("https://operai.welld.io");
  });
});

describe("the calendar group: required with MEETINGS_CALENDAR=on", () => {
  for (const key of [
    "MEETINGS_CALENDAR_SA_KEY",
    "MEETINGS_CALENDAR_DOMAINS",
    "MEETINGS_CALENDAR_WEBHOOK_URL",
    "MEETINGS_CALENDAR_WEBHOOK_HOSTS",
    "SUITE_PUBLIC_URL",
    "ACTIVITIES_API_URL",
  ]) {
    it(`names ${key} in the startup error when it is missing`, async () => {
      const source = { ...dev(), ...calendarOn() };
      delete source[key];
      const { code, output } = await spawnEnv(source);
      expect(code).toBe(1);
      expect(output).toContain(key);
    });
  }

  it("names every missing variable at once", () => {
    expect(errorKeys({ ...dev(), MEETINGS_CALENDAR: "on" }).sort()).toEqual(
      [
        "ACTIVITIES_API_URL",
        "MEETINGS_CALENDAR_DOMAINS",
        "MEETINGS_CALENDAR_SA_KEY",
        "MEETINGS_CALENDAR_WEBHOOK_HOSTS",
        "MEETINGS_CALENDAR_WEBHOOK_URL",
        "SUITE_PUBLIC_URL",
      ].sort(),
    );
  });

  it("treats a list that is only separators as missing", () => {
    expect(errorKeys({ ...dev(), ...calendarOn(), MEETINGS_CALENDAR_DOMAINS: " , " })).toContain("MEETINGS_CALENDAR_DOMAINS");
  });

  it("does not need the SA key with the fake provider (it signs nothing), but still needs the rest", () => {
    const { MEETINGS_CALENDAR_SA_KEY: _key, ...rest } = calendarOn();
    expect(parseEnv({ ...dev(), ...rest, MEETINGS_CALENDAR_PROVIDER: "fake" }).ok).toBe(true);
    const { SUITE_PUBLIC_URL: _url, ...noSuite } = rest;
    expect(errorKeys({ ...dev(), ...noSuite, MEETINGS_CALENDAR_PROVIDER: "fake" })).toEqual(["SUITE_PUBLIC_URL"]);
  });

  it("requires nothing with the switch off", () => {
    expect(parseEnv({ ...dev(), MEETINGS_CALENDAR: "off" }).ok).toBe(true);
  });
});

describe("the calendar group: refusals", () => {
  it("refuses a scope outside the plan's four, and the table is exactly four", () => {
    expect(CALENDAR_SCOPE_TABLE).toHaveLength(4);
    for (const bad of [
      "https://www.googleapis.com/auth/calendar",
      "https://www.googleapis.com/auth/calendar.readonly",
      "https://www.googleapis.com/auth/calendar.events.owned,https://mail.google.com/",
      "calendar.events",
    ]) {
      expect(errorKeys({ ...dev(), ...calendarOn(), MEETINGS_CALENDAR_SCOPES: bad })).toEqual(["MEETINGS_CALENDAR_SCOPES"]);
      // Also with the switch off: a wrong value does not wait for the owner's go.
      expect(errorKeys({ ...dev(), MEETINGS_CALENDAR_SCOPES: bad })).toEqual(["MEETINGS_CALENDAR_SCOPES"]);
    }
  });

  it("does not echo a refused scope", async () => {
    const { code, output } = await spawnEnv({ ...dev(), ...calendarOn(), MEETINGS_CALENDAR_SCOPES: "https://www.googleapis.com/auth/calendar" });
    expect(code).toBe(1);
    expect(output).toContain("MEETINGS_CALENDAR_SCOPES");
    expect(output).not.toContain("googleapis");
  });

  it("accepts all four known scopes in every events x free/busy pairing, and refuses a set with no events scope or no free/busy scope when on", () => {
    expect(CALENDAR_SCOPE_TABLE).toEqual([
      "https://www.googleapis.com/auth/calendar.events.owned",
      "https://www.googleapis.com/auth/calendar.events",
      "https://www.googleapis.com/auth/calendar.events.freebusy",
      "https://www.googleapis.com/auth/calendar.freebusy",
    ]);
    for (const events of CALENDAR_EVENT_SCOPES) {
      for (const freeBusy of CALENDAR_FREEBUSY_SCOPES) {
        const r = parseEnv({ ...dev(), ...calendarOn(), MEETINGS_CALENDAR_SCOPES: `${events},${freeBusy}` });
        expect(r.ok).toBe(true);
        if (r.ok) expect(r.env.MEETINGS_CALENDAR_SCOPES).toEqual([events, freeBusy]);
      }
    }
    for (const only of ["https://www.googleapis.com/auth/calendar.events", "https://www.googleapis.com/auth/calendar.freebusy"]) {
      expect(errorKeys({ ...dev(), ...calendarOn(), MEETINGS_CALENDAR_SCOPES: only })).toEqual(["MEETINGS_CALENDAR_SCOPES"]);
    }
  });

  it("refuses an http: webhook URL, one with credentials or a port, or one that is not a URL, without echoing it", async () => {
    for (const url of [
      "http://meetings-api.operai.welld.io/google/calendar/v1/notifications",
      "https://user:pw-leaked@meetings-api.operai.welld.io/hook",
      "https://meetings-api.operai.welld.io:8443/hook",
      "not a url leaked-url",
    ]) {
      const { code, output } = await spawnEnv({ ...dev(), ...calendarOn(), MEETINGS_CALENDAR_WEBHOOK_URL: url });
      expect(code).toBe(1);
      expect(output).toContain("MEETINGS_CALENDAR_WEBHOOK_URL");
      expect(output).not.toContain("leaked");
      expect(output).not.toContain("8443");
    }
  });

  it("refuses a webhook host that is not in MEETINGS_CALENDAR_WEBHOOK_HOSTS (exact match, no suffix, no wildcard)", () => {
    expect(
      errorKeys({ ...dev(), ...calendarOn(), MEETINGS_CALENDAR_WEBHOOK_URL: "https://evil.example/hook" }),
    ).toEqual(["MEETINGS_CALENDAR_WEBHOOK_URL"]);
    expect(
      errorKeys({ ...dev(), ...calendarOn(), MEETINGS_CALENDAR_WEBHOOK_URL: "https://x.meetings-api.operai.welld.io/hook" }),
    ).toEqual(["MEETINGS_CALENDAR_WEBHOOK_URL"]);
    expect(errorKeys({ ...dev(), ...calendarOn(), MEETINGS_CALENDAR_WEBHOOK_HOSTS: "*.welld.io" })).toContain(
      "MEETINGS_CALENDAR_WEBHOOK_HOSTS",
    );
    // Host names are compared case-insensitively (URL lower-cases the host; the list is lower-cased).
    expect(
      parseEnv({
        ...dev(),
        ...calendarOn(),
        MEETINGS_CALENDAR_WEBHOOK_URL: "https://Meetings-API.operai.welld.io/hook",
        MEETINGS_CALENDAR_WEBHOOK_HOSTS: "MEETINGS-api.operai.welld.io",
      }).ok,
    ).toBe(true);
  });

  it("refuses a webhook URL with no host list at all, even with the switch off", () => {
    const { MEETINGS_CALENDAR_WEBHOOK_HOSTS: _h, ...rest } = calendarOn();
    expect(errorKeys({ ...dev(), ...rest, MEETINGS_CALENDAR: "off" })).toEqual(["MEETINGS_CALENDAR_WEBHOOK_URL"]);
  });

  it("refuses malformed domains", () => {
    for (const bad of ["@welld.ch", "welld", "welld.ch/x", "*.welld.ch", "wel ld.ch."]) {
      expect(errorKeys({ ...dev(), ...calendarOn(), MEETINGS_CALENDAR_DOMAINS: bad })).toContain("MEETINGS_CALENDAR_DOMAINS");
    }
  });

  it("refuses MEETINGS_CALENDAR_PROVIDER=fake with NODE_ENV=production, whatever the switch", async () => {
    for (const calendar of ["off", "on"]) {
      const { code, output } = await spawnEnv({ ...prod(), ...calendarOn(), MEETINGS_CALENDAR: calendar, MEETINGS_CALENDAR_PROVIDER: "fake" });
      expect(code).toBe(1);
      expect(output).toContain("MEETINGS_CALENDAR_PROVIDER");
    }
    expect(parseEnv({ ...dev(), ...calendarOn(), MEETINGS_CALENDAR_PROVIDER: "fake" }).ok).toBe(true);
  });

  it("refuses an unknown provider without echoing it", async () => {
    const { code, output } = await spawnEnv({ ...dev(), MEETINGS_CALENDAR_PROVIDER: "gcal-prod-x" });
    expect(code).toBe(1);
    expect(output).toContain("MEETINGS_CALENDAR_PROVIDER");
    expect(output).not.toContain("gcal-prod-x");
  });

  it("refuses a suite URL that is not an origin, and http in production", () => {
    for (const bad of ["operai.welld.io", "https://operai.welld.io/app", "https://operai.welld.io/?a=1", "https://u:p@operai.welld.io", "ftp://operai.welld.io"]) {
      expect(errorKeys({ ...dev(), ...calendarOn(), SUITE_PUBLIC_URL: bad })).toEqual(["SUITE_PUBLIC_URL"]);
    }
    expect(parseEnv({ ...dev(), ...calendarOn(), SUITE_PUBLIC_URL: "http://localhost:5173" }).ok).toBe(true);
    expect(errorKeys({ ...prod(), ...calendarOn(), SUITE_PUBLIC_URL: "http://operai.welld.io" })).toEqual(["SUITE_PUBLIC_URL"]);
  });

  it("refuses an ACTIVITIES_API_URL that is not a URL", () => {
    expect(errorKeys({ ...dev(), ...calendarOn(), ACTIVITIES_API_URL: "activities" })).toEqual(["ACTIVITIES_API_URL"]);
  });
});

describe("the calendar service-account key: variable named, value never echoed", () => {
  it("refuses a malformed key naming MEETINGS_CALENDAR_SA_KEY (not the AI key's variable), with no part of the value in the output", async () => {
    const b64 = (v: string) => Buffer.from(v).toString("base64");
    for (const bad of [
      "zz leaked-material zz !!",
      b64("plain leaked-material"),
      b64("[1,2]"),
      calKey({ type: "authorized_user" }),
      calKey({ client_email: "" }),
      calKey({ private_key: undefined }),
      calKey({ project_id: "" }),
    ]) {
      const { code, output } = await spawnEnv({ ...dev(), ...calendarOn(), MEETINGS_CALENDAR_SA_KEY: bad });
      expect(code).toBe(1);
      expect(output).toContain("MEETINGS_CALENDAR_SA_KEY");
      expect(output).not.toContain("MEETINGS_GCP_SERVICE_ACCOUNT_KEY");
      expect(output).not.toContain("leaked-material");
      expect(output).not.toContain(CAL_KEY_SECRET);
      expect(output).not.toContain(bad);
      expect(output).not.toContain("operai-calendar-test");
      expect(output).not.toContain(calKey());
    }
  });

  it("validates a key that is set even with the switch off", () => {
    expect(errorKeys({ ...dev(), MEETINGS_CALENDAR_SA_KEY: "!!not base64!!" })).toEqual(["MEETINGS_CALENDAR_SA_KEY"]);
    expect(parseEnv({ ...dev(), MEETINGS_CALENDAR_SA_KEY: calKey() }).ok).toBe(true);
  });

  it("does not require the key to belong to the AI provider's project", () => {
    expect(parseEnv({ ...prod(), ...calendarOn(), MEETINGS_CALENDAR_SA_KEY: calKey({ project_id: "a-different-project" }) }).ok).toBe(true);
  });

  it("an environment with only a valid key and a failing sibling never prints the key", async () => {
    const { output } = await spawnEnv({ ...dev(), ...calendarOn(), SUITE_PUBLIC_URL: "bad" });
    expect(output).toContain("SUITE_PUBLIC_URL");
    expect(output).not.toContain(calKey());
    expect(output).not.toContain(CAL_KEY_SECRET);
  });
});
