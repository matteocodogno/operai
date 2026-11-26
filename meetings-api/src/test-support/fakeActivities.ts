/**
 * A fake activities-api for tests (specs/20261126-meeting-scheduling plan.md § Tasks and § activities-api contract). A `Bun.serve`
 * over in-memory tables, implementing the two things meetings-api asks of activities-api, and nothing else:
 *
 *   GET    {base}/activities/{id}                       the CALLER's JWT (origin-task check): 404 for an unknown task and
 *                                                       for one hidden from that caller (`hiddenFor`, by JWT `sub`)
 *   PUT    {base}/system/v1/task-meetings/{meetingId}   a service JWT with scope `task-meetings.write`, sub `system:meetings-api`;
 *                                                       strict body `{ seq, taskId, plannedStart, cancelled }`
 *   DELETE {base}/system/v1/task-meetings/{meetingId}?seq=<digits>
 *
 * The line routes behave as the real ones will: applied by seq (a lower or equal seq answers `{ applied: false }`), a DELETE
 * tombstones the meeting so any later PUT is refused (`applied: false`), the line's task is fixed by the FIRST PUT, and a task that
 * is gone or is not a task answers `applied: false`. Every request is recorded, with the scope and sub the fake read from the
 * Bearer token (unverified: the fake trusts its caller, like `fakeHost`), so a test can assert what was sent and as whom.
 *
 * Never reached in production: nothing here is imported outside tests.
 */

export interface FakeTask {
  readonly id: string;
  /** Default `pre_sales`. */
  readonly kind?: "pre_sales" | "operational";
  /** Default `task`; anything else is a non-task activity. */
  readonly type?: "task" | "note" | "call" | "meeting" | "email";
  readonly deal?: { id: string };
  readonly company?: { id: string };
  readonly project?: { id: string };
  /** JWT `sub`s that cannot open it: they get the 404 of a missing task. */
  readonly hiddenFor?: readonly string[];
}

export interface RecordedActivityRead {
  readonly path: string;
  readonly authorization: string | null;
  /** The `sub` read from the Bearer JWT, or null. */
  readonly sub: string | null;
}

export interface RecordedLineCall {
  readonly method: string;
  readonly path: string;
  readonly meetingId: string;
  readonly authorization: string | null;
  readonly sub: string | null;
  readonly scope: string | null;
  /** The parsed JSON body of a PUT; `null` on a DELETE. */
  readonly body: Record<string, unknown> | null;
  /** The raw `seq` query of a DELETE; `null` on a PUT. */
  readonly querySeq: string | null;
  /** What the fake answered: `applied`, or the refusing status. */
  readonly status: number;
  readonly applied: boolean | null;
}

export interface FakeLine {
  readonly taskId: string;
  readonly plannedStart: string;
  readonly cancelled: boolean;
  readonly seq: number;
}

/** How the next calls to an endpoint behave. */
export interface Mode {
  /** Answer with this status and an empty problem body. */
  status?: number;
  /** Answer 200 with a body that is not valid for the contract. */
  malformed?: boolean;
  /** Wait this long before answering. */
  delayMs?: number;
  /** Answer 302 to somewhere else (a service must refuse to follow it). */
  redirect?: boolean;
}

export interface FakeActivities {
  readonly url: string;
  setTask(task: FakeTask): void;
  /** The task no longer exists in activities-api; its line routes answer `applied: false`. */
  removeTask(id: string): void;
  readonly reads: RecordedActivityRead[];
  readonly calls: RecordedLineCall[];
  /** The lines as activities-api would show them, by meeting id. */
  lines(): ReadonlyMap<string, FakeLine>;
  /** Meeting ids whose DELETE was applied: no later PUT can bring them back. */
  tombstones(): ReadonlySet<string>;
  mode: { activity: Mode; line: Mode };
  reset(): void;
  stop(): Promise<void>;
}

export const SERVICE_SUB = "system:meetings-api";
export const TASK_MEETINGS_SCOPE = "task-meetings.write";

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** A JWT-shaped (unsigned) service token for the fake: `sub` and a space-delimited `scope`. */
export function fakeServiceToken(options: { sub?: string; scope?: string } = {}): string {
  return `${b64({ alg: "none" })}.${b64({ sub: options.sub ?? SERVICE_SUB, scope: options.scope ?? TASK_MEETINGS_SCOPE })}.sig`;
}

function claimsOf(authorization: string | null): { sub: string | null; scope: string | null } {
  const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : null;
  const payload = token?.split(".")[1];
  if (!payload) return { sub: null, scope: null };
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { sub?: unknown; scope?: unknown };
    return { sub: typeof claims.sub === "string" ? claims.sub : null, scope: typeof claims.scope === "string" ? claims.scope : null };
  } catch {
    return { sub: null, scope: null };
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const BODY_KEYS = ["seq", "taskId", "plannedStart", "cancelled"] as const;
const problem = (status: number, code?: string) => Response.json({ status, ...(code ? { code } : {}) }, { status });

export function startFakeActivities(): FakeActivities {
  const tasks = new Map<string, FakeTask>();
  const reads: RecordedActivityRead[] = [];
  const calls: RecordedLineCall[] = [];
  const lines = new Map<string, FakeLine>();
  const lastSeq = new Map<string, number>();
  const tombstoned = new Set<string>();
  const mode: FakeActivities["mode"] = { activity: {}, line: {} };

  async function handleActivity(req: Request, id: string, path: string): Promise<Response> {
    if (mode.activity.delayMs) await sleep(mode.activity.delayMs);
    const authorization = req.headers.get("Authorization");
    const { sub } = claimsOf(authorization);
    reads.push({ path, authorization, sub });
    if (mode.activity.redirect) return Response.redirect("http://127.0.0.1:1/elsewhere", 302);
    if (mode.activity.status) return problem(mode.activity.status);
    if (mode.activity.malformed) return Response.json({ id, kind: "sideways", type: 7 });
    if (!authorization) return problem(401);
    const task = tasks.get(id);
    if (!task || (sub !== null && task.hiddenFor?.includes(sub))) return problem(404);
    // The view carries far more than meetings-api reads; the client must ignore it.
    return Response.json({
      id: task.id,
      kind: task.kind ?? "pre_sales",
      type: task.type ?? "task",
      subject: "Call the customer",
      body: null,
      company: task.company ? { ...task.company, name: "Acme" } : null,
      project: task.project ? { ...task.project, name: "Plant" } : null,
      deal: task.deal ? { ...task.deal, title: "Big deal" } : null,
      scheduledMeetings: [],
    });
  }

  async function handleLine(req: Request, meetingId: string, url: URL): Promise<Response> {
    if (mode.line.delayMs) await sleep(mode.line.delayMs);
    const authorization = req.headers.get("Authorization");
    const { sub, scope } = claimsOf(authorization);
    const record = (status: number, applied: boolean | null, body: Record<string, unknown> | null) =>
      calls.push({
        method: req.method,
        path: url.pathname + url.search,
        meetingId,
        authorization,
        sub,
        scope,
        body,
        querySeq: req.method === "DELETE" ? url.searchParams.get("seq") : null,
        status,
        applied,
      });
    const refuse = (status: number, body: Record<string, unknown> | null, code?: string) => {
      record(status, null, body);
      return problem(status, code);
    };

    const rawBody = req.method === "PUT" ? ((await req.json().catch(() => null)) as Record<string, unknown> | null) : null;
    if (mode.line.redirect) {
      record(302, null, rawBody);
      return Response.redirect("http://127.0.0.1:1/elsewhere", 302);
    }
    if (mode.line.status) return refuse(mode.line.status, rawBody);
    if (!authorization) return refuse(401, rawBody);
    if (sub !== SERVICE_SUB || !(scope ?? "").split(" ").includes(TASK_MEETINGS_SCOPE)) return refuse(403, rawBody);
    if (mode.line.malformed) {
      record(200, null, rawBody);
      return Response.json({ applied: "maybe" });
    }

    let seq: number;
    if (req.method === "PUT") {
      const body = rawBody;
      const strict =
        body !== null &&
        typeof body === "object" &&
        !Array.isArray(body) &&
        Object.keys(body).length === BODY_KEYS.length &&
        BODY_KEYS.every((key) => key in body) &&
        Number.isInteger(body["seq"]) &&
        (body["seq"] as number) >= 1 &&
        typeof body["taskId"] === "string" &&
        body["taskId"] !== "" &&
        typeof body["plannedStart"] === "string" &&
        !Number.isNaN(Date.parse(body["plannedStart"] as string)) &&
        typeof body["cancelled"] === "boolean";
      if (!strict) return refuse(422, body, "invalid_body");
      seq = body["seq"] as number;
      const taskId = body["taskId"] as string;

      const task = tasks.get(taskId);
      const last = lastSeq.get(meetingId) ?? 0;
      const applied = !tombstoned.has(meetingId) && seq > last && task !== undefined && (task.type ?? "task") === "task";
      if (applied) {
        lastSeq.set(meetingId, seq);
        // The line's task is fixed by the first PUT.
        const fixed = lines.get(meetingId)?.taskId ?? taskId;
        lines.set(meetingId, { taskId: fixed, plannedStart: body["plannedStart"] as string, cancelled: body["cancelled"] as boolean, seq });
      }
      record(200, applied, body);
      return Response.json({ applied });
    }

    // DELETE: `seq` is digits only, and the only query member.
    const raw = url.searchParams.get("seq");
    if (raw === null || !/^\d+$/.test(raw) || [...url.searchParams.keys()].length !== 1) return refuse(422, null, "invalid_seq");
    seq = Number(raw);
    const last = lastSeq.get(meetingId) ?? 0;
    const applied = seq > last;
    if (applied) {
      lastSeq.set(meetingId, seq);
      lines.delete(meetingId);
      tombstoned.add(meetingId);
    }
    record(200, applied, null);
    return Response.json({ applied });
  }

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const activity = /^\/activities\/([^/]+)$/.exec(url.pathname);
      if (activity && req.method === "GET") return handleActivity(req, decodeURIComponent(activity[1]!), url.pathname);
      const line = /^\/system\/v1\/task-meetings\/([^/]+)$/.exec(url.pathname);
      if (line && (req.method === "PUT" || req.method === "DELETE")) return handleLine(req, decodeURIComponent(line[1]!), url);
      return problem(404);
    },
  });

  return {
    url: `http://127.0.0.1:${server.port}`,
    setTask(task) {
      tasks.set(task.id, task);
    },
    removeTask(id) {
      tasks.delete(id);
    },
    reads,
    calls,
    lines: () => lines,
    tombstones: () => tombstoned,
    mode,
    reset() {
      tasks.clear();
      reads.length = 0;
      calls.length = 0;
      lines.clear();
      lastSeq.clear();
      tombstoned.clear();
      mode.activity = {};
      mode.line = {};
    },
    async stop() {
      await server.stop(true);
    },
  };
}
