/**
 * The origin task of a scheduled meeting (specs/20261126-meeting-scheduling plan.md § Tasks; AC-1.2, A5).
 *
 * A meeting planned from a task (`originTaskId`) is verified AS THE CALLER, before anything is created:
 * `GET {ACTIVITIES_API_URL}/activities/{taskId}` with the caller's own JWT forwarded verbatim (no new secret; activities-api decides
 * readability through the task's host, ADR 20261110-activities-service-access-delegated-to-host). The host of the new meeting is
 * DERIVED from the task and must equal the one the request names:
 *
 *   pre-sales task   its deal (`crm/deal/<id>`), else its company (`crm/company/<id>`)
 *   operational task its project (`projects/project/<id>`)
 *   neither          422 `origin_task_without_parent` (a task without a parent offers no scheduling)
 *
 * Answers (thrown as `ProblemError`, like `verifyHostReference`):
 *
 *   422 `origin_task_not_found`        404, 403 or any other refusal for this caller, or not a task: one answer, so a
 *                                      caller cannot tell "missing" from "not yours" (the identical-404 rule)
 *   422 `origin_task_without_parent`   the task has no deal, company or project
 *   422 `origin_task_host_mismatch`    the derived host is not the request's `host`
 *   503 `activities_unavailable`       activities-api cannot answer (down, 5xx, 429, timeout, 401, a body that breaks the
 *                                      contract, no `ACTIVITIES_API_URL`): FAIL CLOSED, never an allow
 *
 * Logging: a closed reason, never the task id, a title or a token (AC-4.10).
 */

import { z } from "zod";
import { env } from "../lib/env";
import { ProblemError, unprocessable } from "../lib/problem";
import type { HostReference } from "../hosts/reference";

const TIMEOUT_MS = 3_000;
/** The `meeting.originTaskId` column's own bound (CHECK `meeting_origin_task_len`). */
const MAX_TASK_ID_LENGTH = 64;

export interface OriginTaskDeps {
  /** Default: `ACTIVITIES_API_URL`. */
  readonly baseUrl?: string | undefined;
  /** Default: the global `fetch`, looked up per call so a spied global is honoured. */
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}

export const originTaskNotFound = (): ProblemError =>
  unprocessable("The task does not exist or you cannot open it", { field: "originTaskId" }, "origin_task_not_found");

export const originTaskWithoutParent = (): ProblemError =>
  unprocessable("A task without a deal, company or project cannot be scheduled from", { field: "originTaskId" }, "origin_task_without_parent");

export const originTaskHostMismatch = (): ProblemError =>
  unprocessable("The task belongs to a different host than the one given", { field: "host" }, "origin_task_host_mismatch");

export const activitiesUnavailable = (): ProblemError =>
  new ProblemError({ status: 503, code: "activities_unavailable", detail: "The task could not be confirmed right now; try again" });

const ref = z.object({ id: z.string().min(1) });
/** Only what the derivation reads; every other member of the activity view is ignored. */
const taskView = z.object({
  id: z.string().min(1),
  kind: z.enum(["pre_sales", "operational"]),
  type: z.string(),
  deal: ref.nullable().optional(),
  company: ref.nullable().optional(),
  project: ref.nullable().optional(),
});

/** The host a task hangs on, or `null` for a task with no parent. */
export function hostOfTask(task: Pick<z.infer<typeof taskView>, "kind" | "deal" | "company" | "project">): HostReference | null {
  if (task.kind === "pre_sales") {
    if (task.deal) return { app: "crm", entityType: "deal", entityId: task.deal.id };
    if (task.company) return { app: "crm", entityType: "company", entityId: task.company.id };
    return null;
  }
  return task.project ? { app: "projects", entityType: "project", entityId: task.project.id } : null;
}

const sameHost = (a: HostReference, b: HostReference): boolean =>
  a.app === b.app && a.entityType === b.entityType && a.entityId === b.entityId;

/**
 * Verifies `taskId` as the caller (`authorization` is the whole `Authorization` header value) and checks that its host is
 * `requested`. Returns the derived host on success; throws one of the answers above otherwise.
 */
export async function verifyOriginTask(
  taskId: string,
  requested: HostReference,
  authorization: string,
  deps: OriginTaskDeps = {},
): Promise<HostReference> {
  const unavailable = (reason: string): never => {
    console.warn(`[calendar] origin task unavailable reason=${reason}`);
    throw activitiesUnavailable();
  };

  // A value the column could never hold names no task; nothing to ask.
  if (taskId.length === 0 || taskId.length > MAX_TASK_ID_LENGTH) throw originTaskNotFound();

  const baseUrl = (deps.baseUrl !== undefined ? deps.baseUrl : env.ACTIVITIES_API_URL)?.replace(/\/+$/, "");
  if (!baseUrl) return unavailable("not_configured");

  let res: Response;
  try {
    res = await (deps.fetchImpl ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args)))(
      `${baseUrl}/activities/${encodeURIComponent(taskId)}`,
      {
        method: "GET",
        headers: { Authorization: authorization, Accept: "application/json" },
        signal: AbortSignal.timeout(deps.timeoutMs ?? TIMEOUT_MS),
        // The caller's token travels with this request: never let a redirect carry it elsewhere.
        redirect: "error",
      },
    );
  } catch (error) {
    return unavailable(error instanceof Error && error.name === "TimeoutError" ? "timeout" : "transport");
  }

  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    // 401 is OUR fault (the caller's token was verified before this call): an outage, not "no such task".
    if (res.status === 401 || res.status === 429 || res.status >= 500) return unavailable(`http_${res.status}`);
    // 404, 403 and every other refusal: the caller cannot open it, indistinguishably from "it does not exist".
    throw originTaskNotFound();
  }

  let task: z.infer<typeof taskView>;
  try {
    const parsed = taskView.safeParse(await res.json());
    if (!parsed.success) return unavailable("malformed");
    task = parsed.data;
  } catch (error) {
    return unavailable(error instanceof Error && error.name === "TimeoutError" ? "timeout" : "malformed");
  }

  // An answer about another activity than the one asked is not an answer.
  if (task.id !== taskId) return unavailable("malformed");
  if (task.type !== "task") throw originTaskNotFound();

  const derived = hostOfTask(task);
  if (!derived) throw originTaskWithoutParent();
  if (!sameHost(derived, requested)) throw originTaskHostMismatch();
  return derived;
}
