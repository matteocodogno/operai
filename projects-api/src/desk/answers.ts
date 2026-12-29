/**
 * What every desk route answers the same way (specs/20261221-service-desk plan § API contracts): the two 404s, which carry a
 * code on these routes, and the headers of a successful answer. And the refusal of an add over its limit
 * (specs/20261221-service-desk-portal).
 */

import { etag } from "../lib/http";
import { ProblemError, problem } from "../lib/problem";
import { noStore, type ViewContext } from "../purchase-orders/view";

export const projectNotFound = () =>
  new ProblemError({ status: 404, code: "project_not_found", detail: "Project not found" });
export const deskNotFound = () =>
  new ProblemError({ status: 404, code: "desk_not_found", detail: "This project has no service desk" });

/**
 * The desk's version as ETag, and `no-store`: a desk answer carries the addresses and names of people outside wellD, which no
 * browser or proxy may keep (ADR 20261221-a-guests-identity-lives-only-in-projects-api-…).
 */
export function deskHeaders(c: ViewContext, version: number): void {
  c.header("ETag", etag(version));
  noStore(c);
}

/** 429 for a person who has added too many in a while, with the seconds to wait: the dialog says how long (R-G5). */
export function tooManyAdds(instance: string, retryAfterMs: number): Response {
  const res = problem(
    { status: 429, code: "too_many_requests", detail: "You have added many guests in a short time. Try again later." },
    instance,
  );
  res.headers.set("Retry-After", String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
  return res;
}
