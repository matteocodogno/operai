import { describe, expect, it } from "bun:test";

// QE D1 (specs/20261126-meeting-scheduling/qe-report.md), fixed in T71: `jobs/runner.ts` imported `calendar/featureSwitch`, which imports
// `auth/jwt.middleware`, so a test file importing the runner before its kit installed the JWKS mock cached the real middleware and
// answered 401 everywhere when run on its own. The runner now imports `calendar/jobSwitch`, which has no auth import.
const FILES = ["src/jobs/handlers/prepareAudio.refuse.test.ts", "src/capture/upload.integrity.test.ts"];

describe("QE D1: test files that import the job runner pass when run on their own", () => {
  for (const file of FILES) {
    it(`${file} run alone exits 0`, async () => {
      const proc = Bun.spawn([process.execPath, "test", file], { cwd: new URL("../..", import.meta.url).pathname, stdout: "pipe", stderr: "pipe", env: process.env });
      const code = await proc.exited;
      expect(code).toBe(0);
    }, 60_000);
  }
});
