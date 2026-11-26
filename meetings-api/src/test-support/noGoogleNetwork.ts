/**
 * Test preload (bunfig.toml [test] preload): no test may reach Google (specs/20261126-meeting-scheduling T4, plan § Google
 * client "Dev and test"). The suite holds no Google credential and must never send a request to `*.googleapis.com`
 * (the Calendar API, the OAuth token endpoint, Vertex, Speech, Cloud Storage). A test that needs Google's answer injects
 * a `fetch` stub, or `globalThis.fetch` is replaced for the test, as the existing provider tests do.
 *
 * `globalThis.fetch` is wrapped. A call to a googleapis.com host:
 *   1. never leaves the process: the call rejects with a `TypeError` that names the HOST only (a URL can carry a token);
 *   2. is recorded, and the test that made it FAILS in the global `afterEach` even when the code under test swallowed the
 *      rejection (the real adapter maps a network failure to `unavailable`, which a test could easily accept as "expected").
 *
 * Any other URL goes to the real `fetch` untouched. A test that installs its own `globalThis.fetch` replaces this wrapper
 * for its duration, which is the point: its stub answers, nothing is sent. The wrapper is installed once per process.
 *
 * Out of scope: sockets opened by other means than `fetch` (`node:http`, `node:net`, a gRPC client). Nothing in
 * meetings-api uses those towards Google; `access.static.test.ts` (T7) guards who may talk to Google at all.
 */

import { afterAll, afterEach } from "bun:test";

/** A host the suite must never reach: `googleapis.com` and any subdomain (`www.`, `oauth2.`, `europe-west1-aiplatform.`). */
export function isGoogleApisHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host === "googleapis.com" || host.endsWith(".googleapis.com");
}

/** The host a `fetch` argument targets, or `null` when it is not an absolute URL (a relative URL cannot be Google). */
export function hostOfFetchTarget(input: unknown): string | null {
  try {
    if (typeof input === "string" || input instanceof URL) return new URL(input).hostname;
    if (typeof input === "object" && input !== null && typeof (input as { url?: unknown }).url === "string") {
      return new URL((input as { url: string }).url).hostname;
    }
  } catch {
    // Not an absolute URL: the real fetch will refuse it.
  }
  return null;
}

const violations: string[] = [];

/** The googleapis.com hosts reached since the last call (host names only), cleared. For the guard's own self-test. */
export function takeGoogleNetworkViolations(): string[] {
  return violations.splice(0, violations.length);
}

const GUARD_MARK = Symbol.for("operai.meetings.noGoogleNetwork");

type FetchFn = typeof fetch;

function install(): void {
  const current = globalThis.fetch as FetchFn & { [GUARD_MARK]?: true };
  if (current[GUARD_MARK]) return;

  const real: FetchFn = current;
  const guarded = ((input: Parameters<FetchFn>[0], init?: Parameters<FetchFn>[1]) => {
    const host = hostOfFetchTarget(input);
    if (host !== null && isGoogleApisHost(host)) {
      violations.push(host.toLowerCase());
      return Promise.reject(new TypeError(`blocked by the test suite: fetch to ${host.toLowerCase()} (no test may reach googleapis.com)`));
    }
    return real(input, init);
  }) as FetchFn & { [GUARD_MARK]?: true };
  // Keep what Bun hangs off `fetch` (`preconnect`) and mark the wrapper so a second preload does not double-wrap.
  Object.assign(guarded, real);
  guarded[GUARD_MARK] = true;
  globalThis.fetch = guarded;
}

function failIfViolated(): void {
  const hosts = takeGoogleNetworkViolations();
  if (hosts.length > 0) {
    throw new Error(`test reached Google: fetch to ${[...new Set(hosts)].join(", ")}. No test may call googleapis.com: stub \`fetch\`.`);
  }
}

install();
afterEach(failIfViolated);
afterAll(failIfViolated);
