/**
 * The source address a per-address limit counts (specs/20261221-service-desk-portal; plan § API contracts, "Source address",
 * R-N6): meetings-api's reading (`sourceKey`, meetings-api/src/calendar/routes/webhook.routes.ts, found in production
 * 2026-12-16), held here on its own with its vectors. auth's `callerAddress` (last `X-Forwarded-For` entry) is NOT used.
 *
 * The result is a limiter key: it stays in memory and is never logged.
 */

import type { Context } from "hono";

const IP_SHAPE = /^[0-9a-fA-F:.]{2,45}$/;

/**
 * Railway's internal hops (carrier-grade NAT and IPv6 unique-local): no public client is ever in them, so an `X-Real-IP` or
 * `X-Forwarded-For` entry in these ranges is never taken as a client.
 */
export function isRailwayInternal(address: string): boolean {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(address);
  if (v4) return Number(v4[1]) === 100 && Number(v4[2]) >= 64 && Number(v4[2]) <= 127; // 100.64.0.0/10
  return /^fd[0-9a-f]{0,2}:/i.test(address); // fd00::/8
}

/**
 * The FALLBACK source when `X-Real-IP` is absent (off Railway): the rightmost `X-Forwarded-For` entry that is not an internal
 * hop. On Railway this header is NOT trustworthy: the edge does not append to it, so it reaches the app as the client wrote
 * it. Only the shape of an address is accepted, so a hostile header cannot grow the key space with text.
 */
export function forwardedClient(forwarded: string): string | undefined {
  const entries = forwarded.split(",").map((e) => e.trim());
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    if (!IP_SHAPE.test(entry)) return undefined;
    if (!isRailwayInternal(entry)) return entry;
  }
  return undefined;
}

/** `X-Real-IP` (set by Railway's edge over what a client sends), else the forwarded client, else the peer, else one bucket. */
export function sourceAddress(c: Context): string {
  const real = c.req.header("x-real-ip")?.trim();
  if (real !== undefined && IP_SHAPE.test(real) && !isRailwayInternal(real)) return real;
  const forwarded = c.req.header("x-forwarded-for");
  if (forwarded !== undefined) {
    const client = forwardedClient(forwarded);
    if (client !== undefined) return client;
  }
  const server = (c.env as { requestIP?: (request: Request) => { address?: string } | null } | undefined) ?? undefined;
  try {
    const address = server?.requestIP?.(c.req.raw)?.address;
    if (typeof address === "string" && IP_SHAPE.test(address)) return address;
  } catch {
    // No peer address (a test, a closed socket): the shared bucket.
  }
  return "unknown";
}
