/**
 * The desk-ticket path (specs/20261221-service-desk-portal T7; AC-5.1, AC-5.4; plan § "the desk-ticket path", P5, P9, R-N1,
 * R-N2): `openDeskTicket` against a fake activities-api (test-support/activitiesFake.ts), with the real database for the
 * desk's project and the real service-token client against the fake auth. Made-up data only.
 */
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { SERVICE_JWT, activities, authSystem, call, db, resetWorld } from "../test-support/world";
import { listGuest, portal, sessionFor } from "../test-support/portal";
import type { Prisma } from "../lib/generated/prisma/client";
import { ProblemError } from "../lib/problem";
import { ServiceTokenError, type ServiceTokenProvider } from "../lib/serviceToken";
import { DESK_TICKET_TIMEOUT_MS, openDeskTicket, setDeskTicketSettingsForTests } from "./deskTickets";

/** A short deadline, so an answer that never comes costs the suite milliseconds. */
const TEST_DEADLINE_MS = 60;

let lines: string[] = [];
const spies: { mockRestore(): void }[] = [];
beforeEach(async () => {
  await resetWorld();
  setDeskTicketSettingsForTests({ timeoutMs: TEST_DEADLINE_MS });
  lines = [];
  for (const level of ["log", "warn", "error"] as const) {
    spies.push(spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map((a) => Bun.inspect(a)).join(" "))));
  }
});
afterEach(() => {
  setDeskTicketSettingsForTests(null);
  while (spies.length > 0) spies.pop()!.mockRestore();
});

/** The `ProblemError` `work` ends in. */
async function refusal(work: Promise<unknown>): Promise<ProblemError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof ProblemError) return error;
    throw error;
  }
  throw new Error("nothing was refused");
}
const refusedAs = async (work: Promise<unknown>) => {
  const error = await refusal(work);
  return [error.status, error.code];
};

const GUEST = "guest-opaque-1";
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const FILE = { fileId: "0b9a5f0e-6c3b-4d8a-9a41-6a2f6c1d2e3f", kind: "image", name: "screen.png", type: "image/png", size: 1200 } as const;
const DOC = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "It does not open." }] }] } as const;

async function seedDesk(over: Partial<Prisma.ServiceDeskUncheckedCreateInput> = {}) {
  const project = await db.project.create({
    data: {
      name: "Client project",
      type: "fixed_price",
      entity: "welld_ch",
      companyId: "co-acme",
      projectManagerId: "user-pm-ch",
      createdById: "user-pm-ch",
    },
  });
  return db.serviceDesk.create({ data: { projectId: project.id, defaultAssigneeId: "user-pm-ch", createdById: "user-pm-ch", ...over } });
}

const TICKET = { ownerGuestId: GUEST, title: "The page does not open" };

describe("openDeskTicket", () => {
  it("picks a UUID v4 and PUTs the ticket as the service, for the desk's default assignee and project", async () => {
    const desk = await seedDesk();
    const opened = await openDeskTicket(desk, { ...TICKET, description: DOC, files: [FILE] });

    expect(activities.requests).toHaveLength(1);
    const sent = activities.requests[0]!;
    const id = sent.path.slice("/system/v1/desk-tickets/".length);
    expect(id).toMatch(UUID_V4);
    expect(sent.method).toBe("PUT");
    expect(sent.authorization).toBe(`Bearer ${SERVICE_JWT}`);
    expect(sent.contentType).toBe("application/json");
    expect(sent.redirect).toBe("manual"); // the service credential never follows a redirect
    expect(sent.body).toEqual({
      projectId: desk.projectId,
      projectLabel: "Client project",
      title: TICKET.title,
      description: DOC,
      ownerGuestId: GUEST,
      assigneeUserId: "user-pm-ch",
      files: [FILE],
    });
    expect(opened.created).toBe(true);
    expect(opened.ticket).toEqual({
      id,
      title: TICKET.title,
      state: "open",
      createdAt: "2026-12-23T10:00:00.000Z",
      ownerGuestId: GUEST,
      description: DOC,
      files: [],
    });
    expect(opened.uploads).toEqual([
      { fileId: FILE.fileId, url: "http://bucket.test/activities", fields: { key: `tasks/${FILE.fileId}` }, expiresAt: "2026-12-23T10:01:00.000Z" },
    ]);
  });

  it("takes the caller's ticket id, and sends the webhook's plain text as it is", async () => {
    const desk = await seedDesk();
    const ticketId = "7d1f3c2a-1b4e-4f6a-8c9d-0e1f2a3b4c5d";
    const opened = await openDeskTicket(desk, { ...TICKET, ticketId, description: { text: "plain" } });
    expect(activities.requests[0]!.path).toBe(`/system/v1/desk-tickets/${ticketId}`);
    expect(activities.requests[0]!.body.description).toEqual({ text: "plain" });
    expect(opened.ticket.id).toBe(ticketId);
  });

  it("sends only the contract's members: none for what is absent, nothing extra of a file", async () => {
    const desk = await seedDesk();
    await openDeskTicket(desk, { ...TICKET, files: [{ ...FILE, declaredAtCreate: true } as typeof FILE] });
    await openDeskTicket(desk, TICKET);
    expect(activities.requests[0]!.body.files).toEqual([FILE]);
    expect(Object.keys(activities.requests[1]!.body).sort()).toEqual(["assigneeUserId", "ownerGuestId", "projectId", "projectLabel", "title"]);
  });

  it("assigns the stored default assignee even after they left the project (AC-5.4, P9)", async () => {
    const desk = await seedDesk({ defaultAssigneeId: "user-left-the-project" });
    await openDeskTicket(desk, TICKET);
    expect(activities.assigned.map((a) => a.assigneeUserId)).toEqual(["user-left-the-project"]);
  });

  it("gives a ticket opened on the portal to the desk's new default assignee, and leaves earlier ones as they were (AC-5.4)", async () => {
    const desk = await seedDesk();
    await db.projectMember.create({ data: { projectId: desk.projectId, userId: "user-viewer" } });
    const guest = await listGuest(desk.id, "tess@client.test");
    const cookie = await sessionFor(guest.id);
    const open = () =>
      portal("POST", `/portal/v1/desks/${desk.id}/tickets`, { cookie, body: { ticketId: crypto.randomUUID(), title: "t" } });

    expect((await open()).status).toBe(201);
    const changed = await call("PATCH", `/projects/${desk.projectId}/desk`, {
      as: "pmCh",
      ifMatch: desk.version,
      body: { defaultAssigneeId: "user-viewer" },
    });
    expect(changed.status).toBe(200);
    expect((await open()).status).toBe(201);

    expect(activities.requests.map((r) => r.body.assigneeUserId)).toEqual(["user-pm-ch", "user-viewer"]);
    expect(activities.assigned.map((a) => a.assigneeUserId)).toEqual(["user-pm-ch", "user-viewer"]);
  });

  it("answers only the members of the ticket and of an upload, whatever else activities-api says (AC-4.4)", async () => {
    const desk = await seedDesk();
    const ticket = { id: "t-1", title: "x", state: "open", createdAt: "2026-12-23T10:00:00.000Z", ownerGuestId: GUEST, description: null };
    const file = { id: "f-1", kind: "attachment", name: "a.pdf", type: "application/pdf", size: 3, uploadedAt: "2026-12-23T10:00:00.000Z", uploadedByGuest: true };
    const upload = { fileId: "f-2", url: "http://bucket.test/activities", fields: {}, expiresAt: "2026-12-23T10:01:00.000Z" };
    activities.script.push({
      reply: {
        status: 201,
        body: {
          ticket: { ...ticket, assigneeUserId: "user-x", files: [{ ...file, uploadedBy: { id: "user-x" } }] },
          uploads: [{ ...upload, key: "secret" }],
          participants: ["user-x"],
        },
      },
    });
    expect(await openDeskTicket(desk, TICKET)).toEqual({ ticket: { ...ticket, state: "open", files: [{ ...file, kind: "attachment" }] }, uploads: [upload], created: true });
  });
});

describe("an answer that does not arrive (R-N2)", () => {
  for (const lost of ["hang", "broken", "cut"] as const) {
    it(`sends the PUT once more with the same id and body (${lost}, written): one ticket, one notification`, async () => {
      const desk = await seedDesk();
      activities.script.push({ lost, written: true });
      const opened = await openDeskTicket(desk, { ...TICKET, files: [FILE] });
      expect(activities.requests).toHaveLength(2);
      expect(activities.requests[1]!.path).toBe(activities.requests[0]!.path);
      expect(activities.requests[1]!.rawBody).toBe(activities.requests[0]!.rawBody);
      expect(activities.tickets.size).toBe(1);
      expect(activities.assigned).toHaveLength(1);
      expect(opened.created).toBe(false); // the replay
      expect(opened.uploads).toHaveLength(1);
    });

    it(`creates on the second send when the first was never written (${lost})`, async () => {
      const desk = await seedDesk();
      activities.script.push({ lost, written: false });
      expect((await openDeskTicket(desk, TICKET)).created).toBe(true);
      expect(activities.requests).toHaveLength(2);
      expect(activities.tickets.size).toBe(1);
    });
  }

  it("answers tickets_unavailable after two, and sends no third", async () => {
    const desk = await seedDesk();
    activities.script.push({ lost: "hang", written: false }, { lost: "broken", written: false });
    expect(await refusedAs(openDeskTicket(desk, TICKET))).toEqual([503, "tickets_unavailable"]);
    expect(activities.requests).toHaveLength(2);
  });

  it("gives each send a 10 s deadline", async () => {
    expect(DESK_TICKET_TIMEOUT_MS).toBe(10_000);
    setDeskTicketSettingsForTests(null);
    const desk = await seedDesk();
    const timeout = spyOn(AbortSignal, "timeout");
    try {
      await openDeskTicket(desk, TICKET);
      expect(timeout.mock.calls).toContainEqual([10_000]);
    } finally {
      timeout.mockRestore();
    }
  });
});

/** A token provider of its own, so a test sees what is forgotten and what is asked for. */
function tokenProvider(getToken: () => Promise<string> = async () => SERVICE_JWT) {
  const seen = { invalidated: [] as string[], asked: 0 };
  const tokens: ServiceTokenProvider = {
    getToken: () => {
      seen.asked++;
      return getToken();
    },
    invalidate: (token) => void seen.invalidated.push(token),
  };
  return { tokens, seen };
}

describe("an auth error that is not the provider's own", () => {
  it("is logged by its name only", async () => {
    const desk = await seedDesk();
    const { tokens } = tokenProvider(() => Promise.reject(new TypeError("sentinel-url-or-header")));
    setDeskTicketSettingsForTests({ tokens });
    expect(await refusedAs(openDeskTicket(desk, TICKET))).toEqual([503, "tickets_unavailable"]);
    expect(lines.join("\n")).toContain("TypeError");
    expect(lines.join("\n")).not.toContain("sentinel-url-or-header");
  });
});

describe("an answer is never retried", () => {
  // activities-api caps a body before it reads it, so nothing was written and the guest's own request is the cause (T12).
  it("a 413 is a 413 after one send, never tickets_unavailable", async () => {
    const desk = await seedDesk();
    activities.script.push({ reply: { status: 413 } });
    expect(await refusedAs(openDeskTicket(desk, TICKET))).toEqual([413, undefined]);
    expect(activities.requests).toHaveLength(1);
  });

  const answers: [string, { status: number; body?: unknown; raw?: string }][] = [
    ["a 500", { status: 500 }],
    ["a 502 that is not JSON", { status: 502, raw: "<html>bad gateway</html>" }],
    ["a 503 without a known code", { status: 503, body: { code: "maintenance" } }],
    ["a 404 without a code", { status: 404 }],
    ["a redirect", { status: 302 }],
    ["a 4xx with a code the plan does not name", { status: 409, body: { code: "something_else" } }],
    ["a 5xx that carries a named code", { status: 500, body: { code: "id_taken" } }],
    ["a 201 that is not JSON", { status: 201, raw: "created" }],
    ["a 200 of another shape", { status: 200, body: { ticket: { id: "t" } } }],
  ];
  for (const [name, reply] of answers) {
    it(`${name} is tickets_unavailable after one send`, async () => {
      const desk = await seedDesk();
      activities.script.push({ reply });
      expect(await refusedAs(openDeskTicket(desk, TICKET))).toEqual([503, "tickets_unavailable"]);
      expect(activities.requests).toHaveLength(1);
    });
  }

  for (const code of ["storage_unconfigured", "storage_unavailable"]) {
    it(`${code} is storage_unavailable: files cannot be saved now`, async () => {
      const desk = await seedDesk();
      activities.script.push({ reply: { status: 503, body: { code } } });
      expect(await refusedAs(openDeskTicket(desk, { ...TICKET, files: [FILE] }))).toEqual([503, "storage_unavailable"]);
      expect(activities.requests).toHaveLength(1);
    });
  }
});

describe("a refusal of activities-api the plan names", () => {
  const named: [string, number][] = [
    ["validation_failed", 400],
    ["owner_only", 403],
    ["not_uploader", 403],
    ["ticket_not_found", 404],
    ["file_not_found", 404],
    ["id_taken", 409],
    ["ticket_not_open", 409],
    ["image_in_use", 409],
    ["too_many_files", 409],
    ["upload_missing", 409],
    ["upload_expired", 409],
    ["already_stored", 409],
    ["file_type_not_allowed", 422],
    ["file_too_large", 422],
    ["image_not_found", 422],
  ];
  for (const [code, status] of named) {
    it(`passes ${code} on with its status`, async () => {
      const desk = await seedDesk();
      activities.script.push({ reply: { status, body: { code } } });
      expect(await refusedAs(openDeskTicket(desk, TICKET))).toEqual([status, code]);
      expect(activities.requests).toHaveLength(1);
    });
  }

  it("keeps field, allowed, max and maxBytes, and nothing else of what was said", async () => {
    const desk = await seedDesk();
    activities.script.push({
      reply: {
        status: 422,
        body: {
          code: "file_too_large",
          field: "sizeBytes",
          allowed: ["image/png"],
          max: 20,
          maxBytes: 10,
          detail: "sentinel-detail",
          errors: [{ message: "sentinel-errors" }],
          userIds: ["user-x"],
        },
      },
    });
    const error = await refusal(openDeskTicket(desk, TICKET));
    expect(error.extras).toEqual({ field: "sizeBytes", allowed: ["image/png"], max: 20, maxBytes: 10 });
    expect(error.message).not.toContain("sentinel");
  });

  it("drops one of those members when it is not of its own shape", async () => {
    const desk = await seedDesk();
    activities.script.push({ reply: { status: 400, body: { code: "validation_failed", field: { a: 1 }, allowed: "all", max: "many" } } });
    expect((await refusal(openDeskTicket(desk, TICKET))).extras).toEqual({});
  });

  it("passes a named refusal of the second send on, after a first that was lost", async () => {
    const desk = await seedDesk();
    activities.script.push({ lost: "hang", written: false }, { reply: { status: 409, body: { code: "id_taken" } } });
    expect(await refusedAs(openDeskTicket(desk, TICKET))).toEqual([409, "id_taken"]);
  });
});

describe("desk_unconfigured: nothing is written", () => {
  for (const [name, over] of [
    ["without ACTIVITIES_INTERNAL_URL", { baseUrl: undefined }],
    ["without the service credential", { tokens: null }],
  ] as const) {
    it(`${name}, before any call`, async () => {
      const desk = await seedDesk();
      setDeskTicketSettingsForTests(over);
      authSystem.tokenCalls = 0;
      expect(await refusedAs(openDeskTicket(desk, TICKET))).toEqual([503, "desk_unconfigured"]);
      expect(activities.requests).toHaveLength(0);
      expect(authSystem.tokenCalls).toBe(0);
    });
  }

  it("when activities-api refuses the token (its scope is not granted yet): the token is forgotten, the PUT not repeated", async () => {
    const desk = await seedDesk();
    const { tokens, seen } = tokenProvider();
    setDeskTicketSettingsForTests({ tokens });
    activities.script.push({ reply: { status: 401 } });
    expect(await refusedAs(openDeskTicket(desk, TICKET))).toEqual([503, "desk_unconfigured"]);
    expect(seen.invalidated).toEqual([SERVICE_JWT]);
    expect(activities.requests).toHaveLength(1);
  });

  it("but a refused token after a lost send is tickets_unavailable: the first may have written", async () => {
    const desk = await seedDesk();
    activities.script.push({ lost: "hang", written: true }, { reply: { status: 401 } });
    expect(await refusedAs(openDeskTicket(desk, TICKET))).toEqual([503, "tickets_unavailable"]);
  });

  it("an auth that will not answer the exchange is tickets_unavailable, and nothing is sent", async () => {
    const desk = await seedDesk();
    const { tokens } = tokenProvider(() => Promise.reject(new ServiceTokenError("auth /system/service-token responded with HTTP 503")));
    setDeskTicketSettingsForTests({ tokens });
    expect(await refusedAs(openDeskTicket(desk, TICKET))).toEqual([503, "tickets_unavailable"]);
    expect(activities.requests).toHaveLength(0);
  });
});

describe("no guest data, no token and no ticket text in a log line or an error (R-N10)", () => {
  const SENTINELS = ["sentinel-title", "sentinel-body", GUEST, SERVICE_JWT, "Client project"];
  const sentinel = { ...TICKET, title: "sentinel-title", description: { text: "sentinel-body" } };

  it("holds on every failure of the send, and still says what happened", async () => {
    const desk = await seedDesk();
    const failures = [
      [{ reply: { status: 500, body: { detail: `sentinel-body ${GUEST}` } } }],
      [{ reply: { status: 401 } }],
      [{ lost: "hang" as const, written: false }, { lost: "broken" as const, written: false }],
    ];
    const messages: string[] = [];
    for (const steps of failures) {
      activities.script.push(...steps);
      messages.push((await refusal(openDeskTicket(desk, sentinel))).message);
    }
    expect(lines.filter((line) => line.includes("[desk]")).length).toBeGreaterThanOrEqual(failures.length);
    const all = [...lines, ...messages].join("\n");
    for (const secret of SENTINELS) expect({ secret, leaked: all.includes(secret) }).toEqual({ secret, leaked: false });
  });

  it("a failed read of the project says only that a guest read or write failed", async () => {
    const desk = await seedDesk();
    // Prisma builds a model's delegate on each access, so the client's `project` is replaced for this one call, and then put
    // back as a value: the client is shared by every test file, and deleting the property would leave it without one.
    const original = db.project;
    const failing = () =>
      Promise.reject(Object.assign(new Error("Failing row contains (sentinel-title)"), { code: "P2010", meta: {} }));
    Object.defineProperty(db, "project", { configurable: true, value: { findUnique: failing } });
    try {
      await expect(openDeskTicket(desk, sentinel)).rejects.toThrow(/^A guest read or write failed \(P2010\)$/);
    } finally {
      Object.defineProperty(db, "project", { configurable: true, value: original });
    }
    expect(activities.requests).toHaveLength(0);
  });
});
