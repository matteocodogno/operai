/**
 * What every desk route answers the same way (specs/20261221-service-desk plan § API contracts): the two 404s, which carry a
 * code on these routes, and the headers of a successful answer.
 */

import { etag } from "../lib/http";
import { ProblemError } from "../lib/problem";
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
