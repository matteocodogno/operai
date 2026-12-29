/**
 * DESK_PORTAL_URL (specs/20261221-service-desk-portal T2, R-B7): optional at start, the portal's address for the
 * guest emails. env.ts runs process.exit(1) at import time, so each case boots it in a child process, as
 * env.emailNotices.test.ts does. A refusal names the variable, never its value.
 */
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..", "..");

async function boot(value: string | undefined) {
  const childEnv: Record<string, string | undefined> = { ...process.env };
  delete childEnv["DESK_PORTAL_URL"];
  if (value !== undefined) childEnv["DESK_PORTAL_URL"] = value;
  const proc = Bun.spawn(
    [
      process.execPath,
      // Otherwise a local dotenv file in ROOT puts back the variable a case removes.
      "--no-env-file",
      "-e",
      `const { env } = await import("./src/lib/env.ts"); console.log("BOOT_OK:" + String(env.DESK_PORTAL_URL));`,
    ],
    { cwd: ROOT, env: childEnv, stdout: "pipe", stderr: "pipe" },
  );
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { out, err, code };
}

describe("DESK_PORTAL_URL", () => {
  test("absent: the service starts, and says guest emails are off", async () => {
    const { out, err, code } = await boot(undefined);
    expect(code).toBe(0);
    expect(out).toContain("BOOT_OK:undefined");
    expect(err).toContain("DESK_PORTAL_URL is not set");
  });

  test("blank counts as absent", async () => {
    for (const blank of ["", "   "]) {
      const { out, code } = await boot(blank);
      expect(code).toBe(0);
      expect(out).toContain("BOOT_OK:undefined");
    }
  });

  test("an http(s) URL is kept", async () => {
    for (const url of ["https://desk.example.test", "http://localhost:5190"]) {
      const { out, err, code } = await boot(url);
      expect(code).toBe(0);
      expect(out).toContain(`BOOT_OK:${url}`);
      expect(err).not.toContain("DESK_PORTAL_URL");
    }
  });

  test("anything else is refused, naming the variable and not its value", async () => {
    for (const bad of ["desk.example.test", "javascript:alert('sentinel-value')", "ftp://sentinel-value.test"]) {
      const { err, code } = await boot(bad);
      expect(code).toBe(1);
      expect(err).toContain("DESK_PORTAL_URL");
      expect(err).not.toContain("sentinel-value");
      expect(err).not.toContain("desk.example.test");
    }
  });
});
