import { describe, expect, it } from "bun:test";

// QE DEFECT D1 (specs/20261126-meeting-scheduling/qe-report.md): MARKED KNOWN-FAILING, owner: dev (meetings-api).
//
// `src/jobs/runner.ts:42` imports `../calendar/featureSwitch` at the top, which imports `../auth/jwt.middleware`. Any test file that
// imports the runner (directly or through `jobs/handlers/prepareAudio`) BEFORE its kit has installed the JWKS mock therefore caches the
// real JWT middleware, and every authenticated request in that file answers 401. In the full `bun test` run an earlier file has
// already installed the mock, so the suite is green; run on their own, these two files fail on this branch and pass on main
// (225f0275): prepareAudio.refuse.test.ts (1 fail), upload.integrity.test.ts (9 fail).
//
// The fix is in production code (import featureSwitch lazily from runner.ts, or make `assertJobKindEnabled` not pull the middleware).
// When it lands this test turns RED because of `it.failing`: delete the `.failing` then, keep the test.
const FILES = ["src/jobs/handlers/prepareAudio.refuse.test.ts", "src/capture/upload.integrity.test.ts"];

describe("QE D1: test files that import the job runner pass when run on their own", () => {
  for (const file of FILES) {
    it.failing(`${file} run alone exits 0`, async () => {
      const proc = Bun.spawn([process.execPath, "test", file], { cwd: new URL("../..", import.meta.url).pathname, stdout: "pipe", stderr: "pipe", env: process.env });
      const code = await proc.exited;
      expect(code).toBe(0);
    }, 60_000);
  }
});
