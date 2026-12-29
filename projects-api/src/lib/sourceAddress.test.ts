/**
 * The address a per-source limit counts (specs/20261221-service-desk-portal T7; plan § API contracts, "Source address",
 * R-N6): the vectors of meetings-api's reading (meetings-api/src/calendar/webhook.test.ts), held here on their own because
 * that reading is private to its file.
 */
import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { forwardedClient, isRailwayInternal, sourceAddress } from "./sourceAddress";

const app = new Hono().get("/", (c) => c.text(sourceAddress(c)));

/** The source of a request with these headers, from a socket whose peer is `peer` (Bun passes the server as `env`). */
async function source(headers: Record<string, string>, peer?: string): Promise<string> {
  const env = peer === undefined ? {} : { requestIP: () => ({ address: peer }) };
  return (await app.request("/", { headers }, env)).text();
}

describe("forwardedClient", () => {
  it("is the rightmost non-internal entry: neither the internal ranges nor a stuffed prefix pick it", () => {
    expect(forwardedClient("203.0.113.9")).toBe("203.0.113.9");
    expect(forwardedClient("10.0.0.1, 203.0.113.9, 100.64.0.1")).toBe("203.0.113.9");
    expect(forwardedClient("203.0.113.9, fd00::1, fdab:1::2")).toBe("203.0.113.9");
    expect(forwardedClient("100.63.255.255")).toBe("100.63.255.255"); // just outside 100.64.0.0/10
    expect(forwardedClient("100.128.0.1")).toBe("100.128.0.1");
    expect(forwardedClient("100.64.0.1, fd00::1")).toBeUndefined(); // only internal hops: the socket peer decides
    expect(forwardedClient("203.0.113.9, not-an-ip, 100.64.0.1")).toBeUndefined();
  });

  it("knows Railway's internal ranges", () => {
    for (const internal of ["100.64.0.1", "100.127.255.255", "fd12:3456::1", "FD00::1"]) expect(isRailwayInternal(internal)).toBe(true);
    for (const outside of ["100.63.255.255", "100.128.0.0", "10.0.0.1", "2001:db8::1"]) expect(isRailwayInternal(outside)).toBe(false);
  });
});

describe("sourceAddress", () => {
  it("is X-Real-IP first: a stuffed X-Forwarded-For picks nothing", async () => {
    expect(await source({ "X-Real-IP": " 203.0.113.9 ", "X-Forwarded-For": "198.18.250.250" }, "192.0.2.1")).toBe("203.0.113.9");
  });

  it("passes over an X-Real-IP that is internal or not an address", async () => {
    expect(await source({ "X-Real-IP": "100.64.0.3", "X-Forwarded-For": "198.18.0.1" })).toBe("198.18.0.1");
    expect(await source({ "X-Real-IP": "not an ip", "X-Forwarded-For": "198.18.0.1" })).toBe("198.18.0.1");
  });

  it("is the LAST client entry of X-Forwarded-For without X-Real-IP, internal hops skipped", async () => {
    expect(await source({ "X-Forwarded-For": "10.9.9.9, 203.0.113.9" })).toBe("203.0.113.9");
    expect(await source({ "X-Forwarded-For": "198.18.0.1, 203.0.113.9, 100.127.255.1" })).toBe("203.0.113.9");
  });

  it("is the peer when the headers name nobody", async () => {
    expect(await source({}, "192.0.2.7")).toBe("192.0.2.7");
    expect(await source({ "X-Forwarded-For": "100.64.0.1, fd00::1" }, "192.0.2.7")).toBe("192.0.2.7");
  });

  it("a hostile header falls to one shared bucket and grows no key space", async () => {
    expect(await source({ "X-Forwarded-For": "<script>1</script>" })).toBe("unknown");
    expect(await source({ "X-Real-IP": "x".repeat(4000) })).toBe("unknown");
    expect(await source({}, "not-an-address")).toBe("unknown");
    expect((await app.request("/", {}, { requestIP: () => { throw new Error("closed socket"); } })).status).toBe(200);
  });
});
