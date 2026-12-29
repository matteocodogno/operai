/**
 * Which addresses a desk's list refuses (specs/20261221-service-desk AC-2.2, plan A3, R-B3): those on the domains of Operai's own
 * people, `ALLOWED_SIGNUP_DOMAINS`. The matcher is a byte-identical copy of auth's (`mise run shared:check`); the environment
 * reading is projects-api's own.
 */
import { describe, expect, it } from "bun:test";
import { env } from "../lib/env";
import { isAllowedDomain, parseAllowedDomains } from "./allowedDomains";

const OWN = ["welld.ch", "welld.it"];

describe("isAllowedDomain: exact, case-insensitive, after the last @ (AC-2.2)", () => {
  it.each(["a@welld.ch", "a@welld.it", "A@WELLD.CH", "a@Welld.It", "x@y@welld.ch", "a@welld.ch".toUpperCase()])(
    "%s is a wellD address",
    (email) => expect(isAllowedDomain(email, OWN)).toBe(true),
  );

  it.each([
    "a@client.test",
    "a@sub.welld.ch", // a subdomain is not a wellD domain
    "a@welld.ch.evil.test",
    "a@notwelld.ch",
    "a@welld.com",
    "a@welld.ch ", // not trimmed here: the route trims before it asks
    "welld.ch", // no @
    "a@",
    "a@welld.chx",
    "a@wеlld.ch", // a Cyrillic "е": a look-alike, not the domain
  ])("%s is not", (email) => expect(isAllowedDomain(email, OWN)).toBe(false));
});

describe("the environment value", () => {
  it("is the parsed list of the test preload", () => {
    expect(env.ALLOWED_SIGNUP_DOMAINS).toEqual(OWN);
  });

  it("parses a comma-separated list and refuses a malformed one", () => {
    expect(parseAllowedDomains("welld.ch, welld.it")).toEqual(OWN);
    for (const bad of ["", "WELLD.CH", "welld", "welld.ch,", ".welld.ch", "a b.ch"]) {
      expect(() => parseAllowedDomains(bad)).toThrow();
    }
  });

  /** Starts the env module in a child with the given value, and returns its exit code and what it printed. */
  const startWith = async (value: string | undefined) => {
    const child = Bun.spawn(["bun", "-e", 'await import("./src/lib/env")'], {
      cwd: `${import.meta.dir}/../..`,
      env: { ...process.env, ALLOWED_SIGNUP_DOMAINS: value ?? "" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { code, text: out + err };
  };

  it("a missing or empty value stops the start, naming the variable", async () => {
    const result = await startWith(undefined);
    expect(result.code).toBe(1);
    expect(result.text).toContain("ALLOWED_SIGNUP_DOMAINS");
  });

  it("a malformed value stops the start without echoing it", async () => {
    const result = await startWith("Not A Domain");
    expect(result.code).toBe(1);
    expect(result.text).toContain("ALLOWED_SIGNUP_DOMAINS");
    expect(result.text).not.toContain("Not A Domain");
  });

  it("a good value starts", async () => {
    expect((await startWith("welld.ch,welld.it")).code).toBe(0);
  });
});
