/**
 * What every `/portal/v1/*` request and answer goes through (specs/20261221-service-desk-portal T8; plan § API contracts and
 * P2): its own CORS, `no-store`, and `Content-Type: application/json` on anything that is not a GET. A browser cannot send that
 * type from another origin without a preflight, which only the portal's origin passes: that, with `SameSite=Strict`, is the
 * answer to cross-site request forgery.
 */

import { createMiddleware } from "hono/factory";
import { cors } from "hono/cors";
import { problem } from "../../lib/problem";

export const isPortalPath = (path: string): boolean => path.startsWith("/portal/v1/");

/** Credentials for one origin, the portal's; `Retry-After` readable by it (R-G5). */
export const portalCors = (portalUrl: string) =>
  cors({
    origin: new URL(portalUrl).origin,
    allowHeaders: ["Content-Type"],
    exposeHeaders: ["Retry-After"],
    allowMethods: ["GET", "POST", "PATCH", "DELETE"],
    credentials: true,
  });

export const noStore = createMiddleware(async (c, next) => {
  await next();
  c.res.headers.set("Cache-Control", "no-store");
});

const JSON_TYPE = /^application\/json\s*(;|$)/i;

export const jsonOnly = createMiddleware(async (c, next) => {
  if (c.req.method === "GET" || c.req.method === "HEAD" || c.req.method === "OPTIONS") return next();
  if (!JSON_TYPE.test(c.req.header("Content-Type") ?? "")) {
    return problem(
      { status: 415, code: "unsupported_media_type", detail: "Send the request as application/json" },
      c.req.path,
    );
  }
  const text = await c.req.text();
  if (text !== "") {
    try {
      JSON.parse(text);
    } catch {
      return problem(
        { status: 400, code: "validation_failed", detail: "body: not valid JSON", extras: { field: "", errors: [] } },
        c.req.path,
      );
    }
  }
  return next();
});
