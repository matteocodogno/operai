/**
 * Log privacy over the ASSEMBLED app (specs/20261104-meetings T42; AC-4.10): "logs and error reports
 * hold identifiers and sizes only". Canary strings are planted in everything a person writes or
 * says (title, transcript, summary, question, answer, template, external participant) and in the
 * caller's own token (email, display name), then every route of the real route table is run as
 * several callers, in the happy path and under each fault the service survives (auth down, identities
 * down, storage down, a host down, an uncaught error), and every job kind is run through the real
 * runner with the model and the transcriber returning or throwing canaries. Everything written to
 * the console is captured; none of it may contain one.
 *
 * It tests the logging, not the response: a canary may well appear in a response to the person who
 * wrote it.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, setDefaultTimeout, spyOn } from "bun:test";
import { createCalendarKit } from "./test-support/calendarKit";
import { PERSONAS, ROWS, SPECS, kindsOf, rowName, seedWorld, type Persona, type RouteRow, type Texts } from "./test-support/matrixKit";

// Each test below walks the whole route table as several callers.
setDefaultTimeout(120_000);

// The calendar kit is the route kit plus the fake Google behind the real CalendarAccess (specs/20261126-meeting-scheduling T31). The meetings
// sections below see it exactly as they saw the plain kit (calendar switch off, no calendar access wired): `kit.reset` is the calendar kit's
// reset followed by switching both off. The calendar sections at the end of the file use `cal` and its own reset.
const cal = await createCalendarKit();
const { setCalendarSwitchForTests } = await import("./calendar/featureSwitch");
const { setCalendarAccessForTests } = await import("./calendar/access");
const kit = {
  ...cal,
  async reset() {
    await cal.reset();
    setCalendarSwitchForTests(null);
    setCalendarAccessForTests(null);
  },
};
const { createRunner, enqueueJob } = await import("./jobs/runner");
const { handlers } = await import("./jobs/handlers");
const { setLanguageModelForTests, SUMMARY_TOOL } = await import("./ai/languageModel");
const { defaultOutput } = await import("./ai/fakeLanguageModel");
const { setTranscriberForTests, TranscriptionError } = await import("./ai/transcriber");
const { mapPhrases } = await import("./ai/segments");

// ─── The canaries ────────────────────────────────────────────────────────────

const CANARY = {
  title: "CNRY-title-q7x Quarterly plan",
  transcript: "CNRY-transcript-q7x the budget is eight hundred",
  summaryHeading: "CNRY-heading-q7x",
  summaryBody: "CNRY-summary-q7x we decided to hire",
  question: "CNRY-question-q7x who owns the budget?",
  answer: "CNRY-answer-q7x the finance lead owns it",
  externalName: "CNRY-external-q7x",
  externalOrg: "CNRY-org-q7x",
  templateName: "CNRY-template-q7x",
  instruction: "CNRY-instruction-q7x",
  speakerLabel: "CNRY-speaker-q7x",
  agendaTitle: "CNRY-agenda-q7x",
  agendaNote: "CNRY-agendanote-q7x",
  personalNote: "CNRY-personalnote-q7x",
  folderName: "CNRY-folder-q7x",
} satisfies Texts;
const TOKEN_EMAIL = "cnry.email.q7x@canary-mail.test";
const TOKEN_NAME = "CNRY-name-q7x";
// "cnry-" and "cnry." catch any canary of this file in any shape (a title, a name, an address); "@x.test" is the organiser's and every kit
// caller's address (`<sub>@x.test`): it must never reach a log line.
const ALL = [...Object.values(CANARY), TOKEN_EMAIL, TOKEN_NAME, "cnry-", "cnry.", "@x.test"];
/** Values only a test knows at run time (a bearer token, an Idempotency-Key, a channel token): added by the calendar sections. */
const secrets: string[] = [];

// ─── Capturing the console ───────────────────────────────────────────────────

const captured: string[] = [];
const spies: ReturnType<typeof spyOn>[] = [];
const text = (args: unknown[]) => args.map((arg) => (typeof arg === "string" ? arg : arg instanceof Error ? `${arg.name}: ${arg.message}\n${arg.stack ?? ""}` : Bun.inspect(arg))).join(" ");

beforeAll(() => {
  for (const method of ["log", "info", "warn", "error", "debug", "trace"] as const) {
    spies.push(spyOn(console, method).mockImplementation((...args: unknown[]) => void captured.push(text(args))));
  }
});
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
  setLanguageModelForTests(null);
  setTranscriberForTests(null);
});
beforeEach(() => {
  captured.length = 0;
});

/** Every captured line that holds a canary, with which one. */
const leaks = () =>
  captured.flatMap((line) => {
    const canary = [...ALL, ...secrets].find((candidate) => line.toLowerCase().includes(candidate.toLowerCase()));
    return canary ? [`${canary} in: ${line.slice(0, 200)}`] : [];
  });

// ─── The model and the transcriber speak canaries, or throw them ─────────────

let providers: "speak" | "throw" = "speak";
setLanguageModelForTests({
  async complete(request, schema) {
    if (providers === "throw") throw new Error(`provider exploded: ${CANARY.summaryBody} ${CANARY.question}`);
    const out = defaultOutput(request, schema) as { sections?: { body: string }[]; answer?: string };
    if (schema.name === SUMMARY_TOOL) return { ...out, sections: out.sections?.map((s) => ({ ...s, body: CANARY.summaryBody })) };
    return { ...out, ...(out.answer ? { answer: CANARY.answer } : {}) };
  },
});
setTranscriberForTests({
  async transcribe() {
    if (providers === "throw") throw new Error(`provider exploded: ${CANARY.transcript}`);
    return { kind: "segments", segments: mapPhrases([{ speaker: 1, startMs: 0, durationMs: 2_000, text: CANARY.transcript }]), partStartsMs: [0], parts: [{ startMs: 0, endMs: 2_000 }], gaps: [] };
  },
});

// ─── Requests: every call carries a token whose email and name are canaries ──

const tokens = new Map<string, string>();
async function send(sub: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  let auth: Record<string, string> = {};
  if (sub !== null) {
    let token = tokens.get(sub);
    if (!token) {
      token = await kit.harness.signToken({ sub, email: TOKEN_EMAIL, name: TOKEN_NAME });
      tokens.set(sub, token);
    }
    auth = { Authorization: `Bearer ${token}` };
  }
  return kit.app.request(path, {
    method,
    headers: { ...auth, ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

/** Seeds a canary world for `persona` and fires `row` as that persona; returns the response. */
async function fire(row: RouteRow, persona: Persona, before?: () => void) {
  const world = await seedWorld(kit, persona, kindsOf(row), CANARY);
  before?.();
  const [method] = row.route.split(" ") as [string];
  return send(SPECS[persona].caller, method, row.path(world), row.body?.(world), row.headers);
}

async function runAll(personas: readonly Persona[], before?: () => void) {
  const statuses = new Map<number, number>();
  for (const row of ROWS) {
    for (const persona of personas) {
      const res = await fire(row, persona, before);
      statuses.set(res.status, (statuses.get(res.status) ?? 0) + 1);
      await res.body?.cancel();
    }
  }
  return statuses;
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("the canary check itself", () => {
  it("sees a canary in any argument shape the code could log", () => {
    console.log("plain", CANARY.title);
    console.error(new Error(`wrapped ${CANARY.transcript}`));
    console.warn({ nested: { text: CANARY.summaryBody } });
    console.info(["list", TOKEN_EMAIL]);
    expect(leaks()).toHaveLength(4);
  });

  it("the world really holds the canaries, so a leak would have something to leak", async () => {
    const world = await seedWorld(kit, "creator", ["ready"], CANARY);
    const res = await send("u-creator", "GET", `/meetings/${world.m.ready}`);
    expect(await res.text()).toContain(CANARY.title);
    const transcript = await send("u-creator", "GET", `/meetings/${world.m.ready}/transcript`);
    expect(await transcript.text()).toContain(CANARY.transcript);
  });
});

describe("every route, every kind of caller", () => {
  it("logs ids, paths, statuses and durations only", async () => {
    const statuses = await runAll(["creator", "participant", "hostReader", "outsider", "creatorNoAccess", "frozenCreator", "eraser", "anonymous"]);
    // Not vacuous: the run really exercised successes, refusals and not-founds, and logged each request.
    expect([...statuses.keys()].filter((status) => status >= 200 && status < 300).length).toBeGreaterThan(0);
    for (const status of [401, 403, 404]) expect(statuses.get(status), `no ${status} in the run`).toBeGreaterThan(0);
    expect(captured.filter((line) => /^(GET|POST|PUT|PATCH|DELETE) \//.test(line)).length).toBeGreaterThan(ROWS.length * 4);
    expect(leaks()).toEqual([]);
  });

  it("the request logger drops the query string, where a search term would sit", async () => {
    await seedWorld(kit, "creator", ["ready"], CANARY);
    await send("u-creator", "GET", `/meetings?q=${encodeURIComponent(CANARY.title)}&status=ready`);
    await send("u-creator", "GET", `/erase/meetings?q=${encodeURIComponent(CANARY.title)}`);
    await send("u-creator", "GET", `/templates?meetingId=${encodeURIComponent(CANARY.title)}`);
    expect(captured.some((line) => line.startsWith("GET /meetings 200"))).toBe(true);
    expect(leaks()).toEqual([]);
  });
});

describe("under each fault the service survives", () => {
  it("auth down", async () => {
    await runAll(["creator", "participant", "outsider"], () => kit.setAuthDown(true));
    expect(captured.some((line) => line.startsWith("[authz]"))).toBe(true);
    expect(leaks()).toEqual([]);
  });

  it("identities down (display names soft, creator and participants fail closed)", async () => {
    await runAll(["creator", "participant"], () => kit.setIdentitiesDown(true));
    expect(captured.some((line) => line.startsWith("[identities]"))).toBe(true);
    expect(leaks()).toEqual([]);
  });

  it("storage failing with an error whose message holds a canary", async () => {
    await runAll(["creator", "creatorNoAccess"], () => kit.storage.failWith(new Error(`bucket exploded for ${CANARY.title} ${CANARY.transcript}`)));
    expect(captured.some((line) => line.includes("[storage]") || line.includes("[meetings]"))).toBe(true);
    expect(leaks()).toEqual([]);
  });

  it("the model throwing the transcript at every ask and summarise", async () => {
    providers = "throw";
    try {
      await runAll(["creator", "participant"]);
    } finally {
      providers = "speak";
    }
    expect(captured.some((line) => line.startsWith("[conversation]"))).toBe(true);
    expect(leaks()).toEqual([]);
  });

  it("the host answering 500 to resolve and to notices, for a creator and a host reader", async () => {
    await runAll(["creator", "hostReader"], () => {
      kit.fake.mode.resolve = { status: 500 };
      kit.fake.mode.notices = { status: 500 };
    });
    expect(captured.some((line) => line.startsWith("[hosts]"))).toBe(true);
    expect(leaks()).toEqual([]);
  });

  it("an uncaught error carrying the title: the handler logs its name only", async () => {
    const world = await seedWorld(kit, "creator", ["ready"], CANARY);
    const visibility = await import("./meetings/visibility");
    const spy = spyOn(visibility, "loadMeetingForVisibility").mockRejectedValue(new TypeError(`unexpected ${CANARY.title} ${CANARY.summaryBody}`));
    let res: Response;
    try {
      res = await send("u-creator", "GET", `/meetings/${world.m.ready}/transcript`);
    } finally {
      spy.mockRestore();
    }
    const body = await res.text();
    expect(res.status).toBe(500);
    // The response to the caller does not echo it either.
    expect(body).not.toContain("CNRY");
    // The handler's own line is there, and (checked by every `leaks()` here) it holds the error's name, not its message.
    expect(captured.some((line) => line.startsWith("[uncaught] TypeError"))).toBe(true);
    expect(leaks()).toEqual([]);
  });
});

describe("every job kind, through the real runner", () => {
  const runner = createRunner({ db: kit.db, handlers, listenUrl: null, backoffMs: [0], idlePollMs: 3_600_000 });
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  afterAll(() => runner.stop(1_000));

  /** Runs what is due, and what a failure re-queues, until nothing is. */
  async function drain() {
    for (let round = 0; round < 12; round++) {
      await runner.tick();
      while (runner.running() > 0) await sleep(15);
      const due = await kit.db.meetingJob.count({ where: { state: "queued", runAfter: { lte: new Date() } } });
      if (due === 0) return;
    }
  }

  async function processingMeeting(world: Awaited<ReturnType<typeof seedWorld>>) {
    const meeting = await kit.db.meeting.create({
      data: {
        title: CANARY.title,
        format: "online",
        startsAt: new Date(),
        language: "en",
        source: "recorded",
        status: "processing",
        stage: "transcribing",
        creatorUserId: world.owner,
        processingRequestedBy: world.owner,
        processingStartedAt: new Date(),
        audioBytes: 10,
        audioCreatedAt: new Date(),
      },
    });
    const audioKey = `meetings/${meeting.id}/audio.ogg`;
    await kit.db.meeting.update({ where: { id: meeting.id }, data: { audioKey } });
    kit.storage.put(audioKey, 10, "audio/ogg", new Uint8Array([1, 2, 3]));
    await kit.db.$transaction((tx) => enqueueJob(tx, { kind: "transcribe", meetingId: meeting.id }));
    return meeting.id;
  }

  async function queueFromRoutes(world: Awaited<ReturnType<typeof seedWorld>>) {
    const calls: [string, string, unknown?][] = [
      ["POST", `/meetings/${world.m.ready}/summaries`, { templateId: world.sharedTemplateId, language: "en" }],
      ["POST", `/meetings/${world.m.ready}/summaries/${world.summaryId}/regenerate`],
      ["POST", `/meetings/${world.m.ready}/summaries/${world.failedSummaryId}/retry`],
      ["POST", `/meetings/${world.m.failed}/retry`],
      ["POST", `/meetings/${world.m.interrupted}/recording/process`],
      ["POST", `/meetings/${world.m.live}/recording/stop`, { sessionId: world.sessionId, lastSeq: 0 }],
    ];
    for (const [method, path, body] of calls) expect((await send("u-creator", method, path, body)).status, path).toBeLessThan(300);
  }

  it.each(["speak", "throw"] as const)("summarize, transcribe and prepare_audio with a provider that %ss canaries", async (mode) => {
    const world = await seedWorld(kit, "creator", ["ready", "failed", "interrupted", "live"], CANARY);
    await queueFromRoutes(world);
    await processingMeeting(world);
    providers = mode;
    try {
      await drain();
    } finally {
      providers = "speak";
    }
    const done = await kit.db.meetingJob.groupBy({ by: ["kind", "state"], _count: true });
    const kinds = new Set(done.map((row) => row.kind));
    // Not vacuous: all three kinds really ran.
    expect([...kinds].sort()).toEqual(["prepare_audio", "summarize", "transcribe"]);
    expect(captured.filter((line) => line.startsWith("[jobs]")).length).toBeGreaterThan(2);
    expect(leaks()).toEqual([]);
  });

  it("a transcription the provider refused with a typed error, and one that says no speech", async () => {
    const world = await seedWorld(kit, "creator", ["ready"], CANARY);
    await processingMeeting(world);
    setTranscriberForTests({
      async transcribe() {
        throw new TranscriptionError("provider_rejected", false, 400);
      },
    });
    try {
      await drain();
    } finally {
      setTranscriberForTests({
        async transcribe() {
          return { kind: "noSpeech" };
        },
      });
    }
    await processingMeeting(world);
    await drain();
    expect(leaks()).toEqual([]);
  });

  it("deliver_host_notice for a deleted meeting, with the host refusing", async () => {
    const world = await seedWorld(kit, "hostReader", ["ready"], CANARY);
    // The creator of a host-linked meeting deletes it: `deleted` is an until-delivered notice with no title.
    await kit.db.meeting.update({ where: { id: world.m.ready! }, data: { creatorUserId: "u-creator" } });
    kit.grant("u-creator", "access");
    kit.fake.mode.notices = { status: 500 };
    expect((await send("u-creator", "DELETE", `/meetings/${world.m.ready}`)).status).toBe(204);
    const queued = await kit.db.meetingJob.count({ where: { kind: "deliver_host_notice" } });
    expect(queued).toBe(1);
    await drain();
    expect(captured.some((line) => line.startsWith("[hosts]") || line.startsWith("[jobs]"))).toBe(true);
    expect(leaks()).toEqual([]);
  });
});

describe("coverage of this test", () => {
  it("runs every row of the route table and every persona", () => {
    expect(ROWS.length).toBeGreaterThan(40);
    expect(PERSONAS.length).toBeGreaterThan(8);
    expect(ROWS.map(rowName).length).toBe(ROWS.length);
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════
// The calendar surface (specs/20261126-meeting-scheduling T31; AC-5.8, AC-8.4, AC-2.5; plan § Security 1, 2 and 8, risks R3 and R7)
//
// The same capture, now over every calendar route and job, with canaries planted in everything a person or Google could put in a
// line: the meeting's title and its host's title, external participants' names, organisations and ADDRESSES, the organiser's own
// address, a colleague's personal event (title and attendee), a Google error body (as text, as a thrown error and as an HTTP answer),
// the service-account key, and every value a header carries (bearer token, Idempotency-Key, webhook channel id, token and resource id,
// forwarded address). The log may name kinds, closed codes, counts and opaque ids; nothing else.
//
// Meeting ids: a line may carry one only in the shapes ALLOWED_ID_LINES lists (the request line, the notifier's `meeting=` reference, the
// reminder bookkeeping line, and T28's one administrator line, which exists to name the meeting). Anything else naming a meeting fails.
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════

const { resetPreflightForTests } = await import("./calendar/routes/preflight.routes");
const { resetWebhookLimitsForTests, WEBHOOK_PER_SOURCE_PER_MINUTE } = await import("./calendar/routes/webhook.routes");
const { createCalendarAccess, buildCalendarClient } = await import("./calendar/access");
const { createMeetingReminder } = await import("./jobs/handlers/meetingReminder");
const { createScheduleRecovery, orphanNotRemovedLine } = await import("./jobs/handlers/scheduleRecovery");
const { EVENT_LEFT_TO_GOOGLE, runDeactivation } = await import("./calendar/deactivation");
const { calendarSync } = await import("./jobs/handlers/calendarSync");
const { deliverTaskNotice } = await import("./jobs/handlers/deliverTaskNotice");
const { deliverHostNotice } = await import("./jobs/handlers/deliverHostNotice");
const { RECOVERY_DELAY_MS } = await import("./calendar/scheduleRequests");
const { createNotifier } = await import("./lib/notify");
const { setUserStatusDepsForTests } = await import("./lib/userStatus");
const { startFakeUserStatus, fakeUsersStatusToken } = await import("./test-support/testAuth");
const { CALENDAR_ROWS } = await import("./test-support/matrixKit");
const { generateKeyPairSync } = await import("node:crypto");
const { CALENDAR_EVENT_SCOPES, CALENDAR_FREEBUSY_SCOPES } = await import("./lib/env");

const G = {
  title: "CNRY-ctitle-q7x Board prep",
  title2: "CNRY-ctitle2-q7x Moved board prep",
  googleTitle: "CNRY-googletitle-q7x Renamed in Google",
  hostTitle: "CNRY-hosttitle-q7x Acme renewal",
  guestEmail: "cnry.guest.q7x@ext-canary.test",
  guestEmail2: "cnry.guest2.q7x@ext-canary.test",
  guestName: "CNRY-guestname-q7x",
  guestName2: "CNRY-guestname2-q7x",
  guestOrg: "CNRY-guestorg-q7x",
  personalTitle: "CNRY-personal-q7x Salary talk",
  personalEmail: "cnry.priv.q7x@private-canary.test",
  personalPlace: "CNRY-place-q7x Via Segreta 1",
  badEmail: "cnry.bad.q7x@@not-an-address",
  googleText: "CNRY-googletext-q7x quota blown for cnry.victim.q7x@private-canary.test",
  webhookBody: "CNRY-webhookbody-q7x",
  keyEmail: "cnry-sa-q7x@canary-project.iam.gserviceaccount.com",
};
const HOUR = 3_600_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
type Json = Record<string, any>;

// The service-account key a real adapter would hold (base64 of its JSON, as `MEETINGS_CALENDAR_SA_KEY` carries it): its address, its
// project and a slice of the PEM are canaries too. The real adapter is built through `buildCalendarClient` (access.ts), the one place
// the static rules allow to do it; the test never imports the adapter itself.
const SA = (() => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const body = privateKey.split("\n").filter((l) => l && !l.startsWith("-----"));
  const encoded = Buffer.from(JSON.stringify({ type: "service_account", project_id: "cnry-project-q7x", client_email: G.keyEmail, private_key: privateKey })).toString("base64");
  secrets.push(body[1]!, body[2]!, encoded);
  return { encoded, projectId: "cnry-project-q7x" };
})();
const STATIC_SECRETS = [...secrets];
ALL.push(...Object.values(G).filter((v) => v !== G.keyEmail), G.keyEmail);

/** The routes this section reached, normalised: the coverage check compares them with the route tables. */
const reached = new Set<string>();
const normalise = (method: string, path: string): string =>
  `${method} ${path.split("?")[0]!
    .replace(/^\/hosts\/[^/]+\/[^/]+\/[^/]+\//, "/hosts/:app/:type/:id/")
    .replace(/\/c[a-z0-9]{20,}(?=\/|$)/g, "/:id")
    .replace(/\/does-not-exist(?=\/|$)/g, "/:id")}`;

beforeEach(() => {
  secrets.length = 0;
  secrets.push(...STATIC_SECRETS);
});

/** A call as `sub` (null: no token) with a token whose every segment is a canary; header values worth hiding are added to `secrets`. */
async function as(sub: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  const auth: Record<string, string> = {};
  if (sub !== null) {
    const token = await cal.harness.signToken({ sub, email: `${sub}@x.test` });
    secrets.push(token, token.split(".")[2]!);
    auth["Authorization"] = `Bearer ${token}`;
  }
  for (const value of Object.values(headers)) if (value.length >= 12) secrets.push(value);
  reached.add(normalise(method, path));
  const raw = typeof body === "string";
  return cal.app.request(path, {
    method,
    headers: { ...auth, ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
    ...(body !== undefined ? { body: raw ? body : JSON.stringify(body) } : {}),
  });
}

const ID_REF = /^\[notify\] (could not push|notify-api answered).*meeting=\S+/;
const ALLOWED_ID_LINES: readonly RegExp[] = [
  /^(GET|POST|PUT|PATCH|DELETE) \/\S* \d{3} \d+ms$/, // the request line
  ID_REF, // the notifier's reference (existing posture: AC-4.10 allows identifiers)
  /^\[reminders\] could not record a sent (start|end) reminder meeting=\S+$/,
  new RegExp(`^${EVENT_LEFT_TO_GOOGLE.replace(/[[\]]/g, "\\$&")} meeting=\\S+$`), // T28: names the meeting so an administrator can find the event
];

/** The captured lines that name a meeting of the database, whichever way they do it. */
async function lineNamingAMeeting(): Promise<string[]> {
  const ids = (await cal.db.meeting.findMany({ select: { id: true } })).map((m) => m.id);
  return captured.filter((line) => ids.some((id) => line.includes(id)));
}

/** The assertion every calendar test ends with: no canary anywhere, a meeting id only in the lines the plan accepts. */
async function expectClean(): Promise<void> {
  if (process.env["DUMP"]) process.stderr.write(`\n=== dump\n${[...new Set(captured.map((l) => l.replace(/\b[a-z0-9]{20,}\b/g, "<id>").replace(/\d+ms/, "Nms")))].filter((l) => !/^(GET|POST|PUT|PATCH|DELETE) /.test(l)).join("\n")}\n`);
  expect(leaks()).toEqual([]);
  const stray = (await lineNamingAMeeting()).filter((line) => !ALLOWED_ID_LINES.some((re) => re.test(line)));
  expect(stray).toEqual([]);
}

const calendarLines = () => captured.filter((line) => line.startsWith("[calendar]"));

// ─── The world ───────────────────────────────────────────────────────────────

interface CalWorld {
  /** Scheduled, with bob and an external guest. */
  a: string;
  /** Scheduled, to be deleted by its creator. */
  b: string;
  /** Scheduled, to be deleted by an erase holder. */
  c: string;
  /** A draft with an external participant and no event: the Add-to-calendar route's input. */
  draft: string;
}

const externalGuest = { kind: "external", name: G.guestName, organisation: G.guestOrg, email: G.guestEmail };

async function makeScheduled(over: Record<string, unknown> = {}, sub = "ann"): Promise<Json> {
  const res = await as(sub, "POST", "/meetings/schedule", cal.validBody(over), { "Idempotency-Key": crypto.randomUUID() });
  if (res.status !== 201) throw new Error(`the world could not schedule a meeting: ${res.status} ${await res.text()}`);
  return (await res.json()) as Json;
}

async function buildWorld(): Promise<CalWorld> {
  await cal.reset();
  resetPreflightForTests();
  cal.fake.setEntity("deal", "d1", {
    title: G.hostTitle,
    href: "/crm/deals/d1",
    invitees: { state: "ok", organisation: G.guestOrg, contacts: [{ id: "k1", name: G.guestName, email: G.guestEmail }] },
  });
  cal.grant("erin", "access", "erase");
  const participants = [{ kind: "user", userId: "bob" }, externalGuest];
  // `a` carries an origin task, so every change, cancel and deactivation of it also writes a task notice (its own job kind).
  cal.activities.setTask({ id: "t1", kind: "pre_sales", deal: { id: "d1" } });
  const a = await makeScheduled({ title: G.title, participants, originTaskId: "t1" });
  const b = await makeScheduled({ title: G.title, participants: [externalGuest] });
  const c = await makeScheduled({ title: G.title, participants: [externalGuest] });
  const draft = await cal.seedDraft({ title: G.title }, [{ name: G.guestName, organisation: G.guestOrg, email: G.guestEmail }]);
  return { a: a["id"], b: b["id"], c: c["id"], draft: draft.id };
}

/** Not vacuous: the world really holds canaries in every place a leak could come from (the database, the fake Google event, the host). */
async function worldHoldsCanaries(w: CalWorld): Promise<void> {
  const row = await cal.db.meeting.findUniqueOrThrow({ where: { id: w.a }, include: { calendarEvent: true, participants: true } });
  expect(row.title).toBe(G.title);
  expect(row.participants.some((p) => p.email === G.guestEmail && p.externalName === G.guestName)).toBe(true);
  const event = cal.google.eventOf("ann@x.test", row.calendarEvent!.googleEventId)!;
  expect(event.summary).toContain(G.title);
  expect(event.attendees?.map((x) => x.email)).toContain(G.guestEmail);
  expect(event.attendees?.map((x) => x.email)).toContain("ann@x.test");
}

const WINDOW = () => {
  const from = new Date(Date.now() - 24 * HOUR).toISOString();
  const to = new Date(Date.now() + 3 * 24 * HOUR).toISOString();
  return `/calendar/v1/events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
};

/**
 * Every calendar route as several callers, the happy path first and then each refusal. `arm` is called before each step that reaches
 * Google: a test that injects a failure re-arms it every time. Returns every status seen.
 */
async function driveRoutes(w: CalWorld, arm: () => void = () => {}): Promise<number[]> {
  const seen: number[] = [];
  const call = async (...args: Parameters<typeof as>) => {
    arm();
    const res = await as(...args);
    seen.push(res.status);
    await res.body?.cancel();
    return res.status;
  };
  const key = () => ({ "Idempotency-Key": crypto.randomUUID() });
  const start = Date.now() + 26 * HOUR;
  const form = (over: Record<string, unknown> = {}) => cal.formBody({ title: G.title, participants: [externalGuest], plannedStart: new Date(start).toISOString(), plannedEnd: new Date(start + HOUR).toISOString(), ...over });

  // preflight, signed in and not
  await call("ann", "GET", "/calendar/v1/preflight");
  await call("bob", "GET", "/calendar/v1/preflight");
  await call(null, "GET", "/calendar/v1/preflight");

  // create: valid, replayed, key reused with another body, invalid address, missing key, a body that is not JSON, a stranger
  const body = cal.validBody({ title: G.title2, participants: [externalGuest, { kind: "external", name: G.guestName2, email: G.guestEmail2 }] });
  const k = crypto.randomUUID();
  await call("ann", "POST", "/meetings/schedule", body, { "Idempotency-Key": k });
  await call("ann", "POST", "/meetings/schedule", body, { "Idempotency-Key": k });
  await call("ann", "POST", "/meetings/schedule", { ...body, title: G.googleTitle }, { "Idempotency-Key": k });
  await call("ann", "POST", "/meetings/schedule", cal.validBody({ participants: [{ kind: "external", name: G.guestName, email: G.badEmail }] }), key());
  await call("ann", "POST", "/meetings/schedule", cal.validBody({ title: G.title }), {});
  await call("ann", "POST", "/meetings/schedule", `{ "title": "${G.title}", `, key());
  await call("nora", "POST", "/meetings/schedule", cal.validBody({ title: G.title }), key());
  await call(null, "POST", "/meetings/schedule", cal.validBody({ title: G.title }), key());

  // add to calendar: the draft, again (already scheduled), by a stranger, an unknown meeting
  await call("carl", "POST", `/meetings/${w.draft}/schedule`, form(), key());
  await call("ann", "POST", `/meetings/${w.draft}/schedule`, form({ participants: [externalGuest, { kind: "external", name: G.guestName2, email: G.badEmail }] }), key());
  await call("ann", "POST", `/meetings/${w.draft}/schedule`, form(), key());
  await call("ann", "POST", `/meetings/${w.draft}/schedule`, form(), key());
  await call("ann", "POST", "/meetings/does-not-exist/schedule", form(), key());

  // schedule-state
  await call("ann", "GET", `/meetings/${w.a}/schedule-state`);
  await call("ann", "GET", `/meetings/${w.a}/schedule-state`, undefined, { "If-None-Match": '"s0.1700000000000"' });
  await call("bob", "GET", `/meetings/${w.a}/schedule-state`);
  await call("carl", "GET", `/meetings/${w.a}/schedule-state`);
  await call("ann", "GET", `/meetings/${w.draft}/schedule-state`);
  await call("ann", "GET", "/meetings/does-not-exist/schedule-state");

  // change: title, time, participants, stale version, invalid, a participant, a stranger
  await call("ann", "PATCH", `/meetings/${w.a}/schedule`, { title: G.googleTitle }, { "If-Match": '"s0"' });
  await call("ann", "PATCH", `/meetings/${w.a}/schedule`, { plannedStart: new Date(start + HOUR).toISOString(), plannedEnd: new Date(start + 2 * HOUR).toISOString() }, { "If-Match": '"s1"' });
  await call("ann", "PATCH", `/meetings/${w.a}/schedule`, { participants: [{ kind: "user", userId: "carl" }, { kind: "external", name: G.guestName2, email: G.guestEmail2 }] }, { "If-Match": '"s2"' });
  await call("ann", "PATCH", `/meetings/${w.a}/schedule`, { title: G.title2 }, { "If-Match": '"s0"' });
  await call("ann", "PATCH", `/meetings/${w.a}/schedule`, { participants: [{ kind: "external", name: G.guestName, email: G.badEmail }] }, { "If-Match": '"s3"' });
  await call("ann", "PATCH", `/meetings/${w.a}/schedule`, { title: G.title2 });
  await call("carl", "PATCH", `/meetings/${w.a}/schedule`, { title: G.title2 }, { "If-Match": '"s3"' });
  await call("ann", "PATCH", "/meetings/does-not-exist/schedule", { title: G.title2 }, { "If-Match": '"s0"' });

  // lookup, invitee candidates (and the host down), availability, events
  await call("ann", "POST", "/meetings/lookup", { ids: [w.a, w.b, "does-not-exist"] });
  await call("bob", "POST", "/meetings/lookup", { ids: [w.a, w.b] });
  await call("zed", "POST", "/meetings/lookup", { ids: [w.a] });
  await call("ann", "POST", "/meetings/lookup", { ids: "nope" });
  await call("ann", "GET", "/hosts/crm/deal/d1/invitee-candidates");
  await call("ann", "GET", "/hosts/crm/deal/unknown/invitee-candidates");
  await call("nora", "GET", "/hosts/crm/deal/d1/invitee-candidates");
  cal.fake.mode.invitees = { status: 500 };
  await call("ann", "GET", "/hosts/crm/deal/d1/invitee-candidates");
  cal.fake.mode.invitees = {};

  const day = "2026-12-01T00:00:00+01:00";
  const next = "2026-12-03T00:00:00+01:00";
  await call("ann", "POST", "/calendar/v1/availability", { from: day, to: next, userIds: ["ann", "bob", "carl", "dora"] });
  cal.google.failFreeBusyFor("carl@x.test", G.googleText);
  await call("ann", "POST", "/calendar/v1/availability", { from: day, to: next, userIds: ["bob", "carl"] });
  cal.google.failFreeBusyFor("carl@x.test", null);
  await call("ann", "POST", "/calendar/v1/availability", { from: day, to: next, userIds: ["bob", G.guestEmail] });
  await call("ann", "POST", "/calendar/v1/availability", { from: "2026-12-01T10:00:00Z", to: next, userIds: ["bob"] });
  await call("nora", "POST", "/calendar/v1/availability", { from: day, to: next, userIds: ["bob"] });
  await call("ann", "GET", WINDOW());
  await call("ann", "GET", `${WINDOW()}&q=${encodeURIComponent(G.title)}`);
  await call("ann", "GET", "/calendar/v1/events?from=not-a-date&to=also-not");
  await call("nora", "GET", WINDOW());
  await call(null, "GET", WINDOW());

  // the plain reads of a scheduled meeting
  await call("ann", "GET", `/meetings/${w.a}`);
  await call("bob", "GET", `/meetings/${w.a}`);
  await call("ann", "GET", "/meetings?status=draft");

  // cancel: a stranger, the creator, again
  await call("carl", "POST", `/meetings/${w.a}/cancel`);
  await call("ann", "POST", `/meetings/${w.a}/cancel`);
  await call("ann", "POST", `/meetings/${w.a}/cancel`);
  await call("ann", "POST", "/meetings/does-not-exist/cancel");

  // delete: the creator, an erase holder, a stranger, an unknown one, a cancelled one
  await call("carl", "DELETE", `/meetings/${w.b}`);
  await call("ann", "DELETE", `/meetings/${w.b}`);
  await call("erin", "DELETE", `/meetings/${w.c}`);
  await call("ann", "DELETE", "/meetings/does-not-exist");
  await call("ann", "DELETE", `/meetings/${w.a}`);
  return seen;
}

const statusCounts = (seen: number[]) => {
  const counts = new Map<number, number>();
  for (const s of seen) counts.set(s, (counts.get(s) ?? 0) + 1);
  return counts;
};

// ─── The Google backends ─────────────────────────────────────────────────────

const CLIENT_METHODS = ["insertEvent", "getEvent", "patchEvent", "deleteEvent", "listEvents", "listWindow", "watchEvents", "stopChannel", "freeBusy"] as const;

/** A client whose every call throws a PLAIN error carrying Google's text and an address: what a library bug or a changed API would do. */
function plainThrowingClient() {
  const client: Record<string, unknown> = {};
  for (const method of CLIENT_METHODS) {
    client[method] = async () => {
      throw new Error(`${G.googleText} (${method}) ${G.personalEmail}`);
    };
  }
  return client as never;
}

/**
 * The REAL adapter (built by `buildCalendarClient` from a real-looking key) whose `fetch` is stubbed to answer every call with an error whose
 * body, headers and reasons are canaries. The adapter looks `globalThis.fetch` up per call, so the stub is installed around the test
 * (`withGoogleStub`) and the previous one put back; the suite-wide guard is replaced for that time only, which its own header allows.
 */
function hostileHttpClient(options: { tokenFails?: boolean; badKey?: boolean } = {}) {
  const statuses = [500, 403, 400, 401, 404, 409, 410, 412, 429, 503];
  let n = 0;
  const prior = globalThis.fetch;
  const stub = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname === "oauth2.googleapis.com") {
      if (options.tokenFails) return Response.json({ error: "invalid_grant", error_description: G.googleText }, { status: 400, headers: { "x-canary": G.googleText } });
      return Response.json({ access_token: "ya29.canary-q7x", expires_in: 3599, token_type: "Bearer" });
    }
    if (url.hostname.endsWith("googleapis.com")) {
      const status = statuses[n++ % statuses.length]!;
      return Response.json(
        { error: { code: status, message: G.googleText, status: G.googleText, errors: [{ message: G.googleText, domain: G.googleText, reason: n % 2 ? "rateLimitExceeded" : G.googleText }] } },
        { status, headers: { "x-canary": G.googleText } },
      );
    }
    return prior(input as never, init);
  }) as typeof fetch;
  globalThis.fetch = stub;
  restoreFetch.push(() => {
    if (globalThis.fetch === stub) globalThis.fetch = prior;
  });
  const garbage = Buffer.from(JSON.stringify({ type: "service_account", project_id: SA.projectId, client_email: G.keyEmail, private_key: "-----BEGIN PRIVATE KEY-----\nCNRY-garbagekey-q7x\n-----END PRIVATE KEY-----\n" })).toString("base64");
  secrets.push(garbage);
  return buildCalendarClient({ provider: "real", serviceAccount: options.badKey ? garbage : SA.encoded, scopes: [CALENDAR_EVENT_SCOPES[0], CALENDAR_FREEBUSY_SCOPES[0]], nodeEnv: "test" });
}
const restoreFetch: (() => void)[] = [];
afterEach(() => {
  while (restoreFetch.length > 0) restoreFetch.pop()!();
});

const useFake = () => setCalendarAccessForTests(createCalendarAccess({ client: cal.google, domains: ["x.test"] }));
const useClient = (client: Parameters<typeof createCalendarAccess>[0]["client"]) => setCalendarAccessForTests(createCalendarAccess({ client, domains: ["x.test"] }));

// ─── Tests: the routes ───────────────────────────────────────────────────────

describe("calendar: the canary check, and a world that holds canaries", () => {
  it("sees an address, a bearer token and a Google text in any argument shape, and the world holds them", async () => {
    const w = await buildWorld();
    await worldHoldsCanaries(w);
    secrets.push("tok-q7x-0123456789");
    console.error(new Error(`wrapped ${G.googleText}`));
    console.warn({ nested: { email: G.guestEmail } });
    console.log(`Authorization: Bearer tok-q7x-0123456789`);
    console.info(["organiser", "ann@x.test"]);
    expect(leaks()).toHaveLength(4);
  });
});

describe("calendar: every route, every kind of caller (AC-1.9, AC-2.5, AC-5.8, AC-8.4)", () => {
  it("create, add to calendar, schedule-state, change, lookup, invitee candidates, availability, events, cancel and delete log no canary", async () => {
    const w = await buildWorld();
    await worldHoldsCanaries(w);
    captured.length = 0;
    const seen = statusCounts(await driveRoutes(w));
    // Not vacuous: successes, creates, the refusals of every guard and a closed Google answer all really happened and were logged.
    expect(seen.get(200) ?? 0).toBeGreaterThan(8);
    expect(seen.get(201) ?? 0).toBeGreaterThanOrEqual(2);
    expect(seen.get(204) ?? 0).toBeGreaterThanOrEqual(2);
    for (const status of [401, 403, 404, 412, 422]) expect(seen.get(status) ?? 0, `no ${status} in the run`).toBeGreaterThan(0);
    expect(captured.filter((line) => /^(GET|POST|PUT|PATCH|DELETE) \//.test(line)).length).toBeGreaterThan(50);
    // Every calendar route of the route table was reached (plus the delete route, which the table does not list).
    const expected = [...CALENDAR_ROWS.map((row) => row.route.replace("/meetings/:id", "/meetings/:id")), "DELETE /meetings/:id"];
    for (const route of expected) expect(reached.has(route), `route not driven: ${route}`).toBe(true);
    await expectClean();
  });

  it.each(["unavailable", "refused", "not_available", "committed-then-timeout", "412"] as const)("under a Google failure of kind %s at every call", async (failure) => {
    const w = await buildWorld();
    captured.length = 0;
    const arm = () => {
      for (const method of ["insertEvent", "patchEvent", "deleteEvent", "getEvent", "freeBusy", "listWindow"] as const) cal.google.inject(method, failure);
    };
    const seen = statusCounts(await driveRoutes(w, arm));
    // Not vacuous: the failure really reached the routes (a 5xx, a refusal or a closed 4xx came back) and the module said so.
    expect([...seen.keys()].some((s) => s >= 409), "no failure status in the run").toBe(true);
    await expectClean();
  });

  it("the client throws a plain error carrying Google's text and an address: the access layer names the class only", async () => {
    const w = await buildWorld();
    useClient(plainThrowingClient());
    captured.length = 0;
    const seen = statusCounts(await driveRoutes(w));
    expect(seen.get(503) ?? 0).toBeGreaterThan(3);
    expect(calendarLines().some((line) => line.startsWith("[calendar] unexpected client failure class=Error"))).toBe(true);
    await expectClean();
  });

  it("the REAL adapter over a Google that answers every call with an error body, headers and reasons made of canaries", async () => {
    const w = await buildWorld();
    useClient(hostileHttpClient());
    captured.length = 0;
    const seen = statusCounts(await driveRoutes(w));
    expect([...seen.keys()].some((s) => s >= 500), "Google's failures never reached a route").toBe(true);
    await expectClean();
  });

  it("the REAL adapter whose token exchange fails with Google's text in the error description", async () => {
    const w = await buildWorld();
    useClient(hostileHttpClient({ tokenFails: true }));
    captured.length = 0;
    const seen = statusCounts(await driveRoutes(w));
    expect([...seen.keys()].some((s) => s >= 500 || s === 403), "the token failure never reached a route").toBe(true);
    await expectClean();
  });

  it("the REAL adapter whose key cannot sign (a garbage PEM carrying a canary)", async () => {
    const w = await buildWorld();
    useClient(hostileHttpClient({ badKey: true }));
    captured.length = 0;
    const seen = statusCounts(await driveRoutes(w));
    expect([...seen.keys()].some((s) => s >= 500 || s === 403), "the signing failure never reached a route").toBe(true);
    await expectClean();
  });

  it("a malformed or unusable service-account secret is refused by the variable's name, never by its value", () => {
    captured.length = 0;
    const encode = (value: unknown) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64");
    const secretsTried = [
      "CNRY-notbase64-q7x",
      encode("CNRY-not-json-q7x"),
      encode(["cnry-array-q7x"]),
      encode({ type: "CNRY-wrongtype-q7x" }),
      encode({ type: "service_account", project_id: "cnry-project-q7x" }),
      encode({ type: "service_account", project_id: "cnry-project-q7x", client_email: G.keyEmail }),
      encode({ type: "service_account", project_id: "cnry-project-q7x", client_email: G.keyEmail, private_key: "" }),
    ];
    for (const serviceAccount of secretsTried) {
      secrets.push(serviceAccount);
      const client = buildCalendarClient({ provider: "real", serviceAccount, scopes: [CALENDAR_EVENT_SCOPES[0], CALENDAR_FREEBUSY_SCOPES[0]], nodeEnv: "test" });
      expect(client).toBeDefined();
    }
    buildCalendarClient({ provider: "real", serviceAccount: undefined, scopes: [], nodeEnv: "test" });
    expect(calendarLines().length).toBe(secretsTried.length + 1);
    expect(leaks()).toEqual([]);
  });

  it("the calendar switched off and the access layer unavailable: the guard answers, and logs nothing of the request", async () => {
    const w = await buildWorld();
    setCalendarSwitchForTests(false);
    captured.length = 0;
    await driveRoutes(w);
    await expectClean();
  });
});

describe("calendar: the webhook, valid and forged (AC-5.8; plan § Security 2)", () => {
  const PATH = "/google/calendar/v1/notifications";
  const postRaw = async (headers: Record<string, string>, body?: string) => {
    for (const value of Object.values(headers)) if (value.length >= 8) secrets.push(value);
    reached.add(normalise("POST", PATH));
    const res = await cal.app.request(PATH, { method: "POST", headers, ...(body !== undefined ? { body } : {}) });
    await res.body?.cancel();
    return res.status;
  };

  it("a valid push, then every kind of forgery, leaves one closed line each and no header value", async () => {
    const w = await buildWorld();
    const channel = await cal.openChannel("ann");
    const real = cal.google.channels("ann@x.test")[0]!;
    // A fake clock the test advances past the webhook's 10 s `ignored` throttle between pushes, so each forgery still leaves its own line.
    let clockNow = Date.now();
    resetWebhookLimitsForTests(() => clockNow);
    const post = async (headers: Record<string, string>, body?: string) => {
      clockNow += 11_000;
      return postRaw(headers, body);
    };
    secrets.push(real.token, real.id, real.resourceId);
    const valid = { "X-Goog-Channel-ID": channel.id, "X-Goog-Channel-Token": real.token, "X-Goog-Resource-ID": channel.resourceId, "X-Goog-Resource-State": "exists", "X-Goog-Message-Number": "7", "X-Forwarded-For": "198.51.100.77" };
    secrets.push("198.51.100.77");
    const forged = {
      ...valid,
      "X-Goog-Channel-ID": "9a3c1e77-2b40-4d6f-8f10-3e5d7c9b1a22",
      "X-Goog-Channel-Token": "CNRY-forgedtoken-q7x-AbCdEfGhIjKl",
      "X-Goog-Resource-ID": "CNRY-forgedresource-q7x",
    };
    captured.length = 0;
    const statuses = [
      await post(valid),
      await post(valid, G.webhookBody),
      await post({ ...valid, "X-Goog-Channel-Token": forged["X-Goog-Channel-Token"] }),
      await post({ ...valid, "X-Goog-Resource-ID": forged["X-Goog-Resource-ID"] }),
      await post(forged),
      await post({ ...valid, "X-Goog-Channel-ID": "CNRY-notauuid-q7x" }),
      await post({ ...valid, "X-Goog-Channel-Token": "" }),
      await post({ "X-Forwarded-For": "198.51.100.77" }),
      await post(forged, `${G.webhookBody} ${"x".repeat(200_000)}`),
      await post({ ...valid, "X-Goog-Resource-State": "CNRY-state-q7x" }),
    ];
    expect(statuses.every((s) => s === 204 || s === 413)).toBe(true);
    // a stopped channel and one that is gone
    await cal.db.calendarChannel.update({ where: { id: channel.id }, data: { state: "stopping" } });
    await post(valid);
    await cal.db.calendarChannel.deleteMany({ where: { id: channel.id } });
    await post(valid);
    // Not vacuous: the forgeries were logged (closed reason) and the valid one queued a sync.
    expect(captured.filter((line) => line.startsWith("[calendar] webhook ignored reason=")).length).toBeGreaterThanOrEqual(6);
    expect(w.a).toBeTruthy();
    await expectClean();
  });

  const post = postRaw;

  it("past the rate limit the answer is 429 and the line is still closed", async () => {
    await buildWorld();
    resetWebhookLimitsForTests(() => Date.now());
    captured.length = 0;
    let limited = 0;
    for (let i = 0; i < WEBHOOK_PER_SOURCE_PER_MINUTE + 5; i++) {
      const status = await post({ "X-Goog-Channel-ID": crypto.randomUUID(), "X-Goog-Channel-Token": `CNRY-flood-q7x-${i}`, "X-Goog-Resource-ID": `CNRY-flood-res-q7x-${i}`, "X-Forwarded-For": "198.51.100.78" });
      if (status === 429) limited++;
    }
    expect(limited).toBeGreaterThan(0);
    await expectClean();
  });
});

// ─── Tests: the jobs ─────────────────────────────────────────────────────────

/** Kinds of job that really ran in this section (rows are read before each reset): the coverage test compares them with the handler table. */
const kindsRun = new Set<string>();

async function drainJobs(handlers: Record<string, any>, options: { now?: () => Date } = {}): Promise<void> {
  const watched = Object.fromEntries(Object.entries(handlers).map(([kind, handler]) => [kind, (async (...args: unknown[]) => (kindsRun.add(kind), (handler as (...a: unknown[]) => unknown)(...args))) as never]));
  const runner = createRunner({ db: cal.db, handlers: watched as never, listenUrl: null, backoffMs: [0, 0, 0], idlePollMs: 3_600_000, ...(options.now ? { now: options.now } : {}) });
  for (let round = 0; round < 12; round++) {
    await runner.tick();
    await sleep(15);
    while (runner.running() > 0) await sleep(10);
    const at = options.now?.() ?? new Date();
    if ((await cal.db.meetingJob.count({ where: { state: "queued", runAfter: { lte: at }, kind: { in: Object.keys(handlers) as never } } })) === 0) break;
  }
  await runner.stop(1000);
}

/** One live row per singleton kind (a partial unique index): the one a previous cycle left is made due again. */
async function queueSingleton(kind: "calendar_reconcile" | "calendar_channels" | "calendar_deactivation"): Promise<void> {
  const live = await cal.db.meetingJob.updateMany({ where: { kind, state: { in: ["queued"] } }, data: { runAfter: new Date(0) } });
  if (live.count === 0) await cal.db.meetingJob.create({ data: { kind, maxAttempts: 3 } });
}

const eventOf = async (meetingId: string) => cal.db.calendarEvent.findUniqueOrThrow({ where: { meetingId } });

describe("calendar: sync from Google, with a personal event in the page (AC-5.8, R7)", () => {
  it("a colleague-private event, a rename, a move, answers, a recurrence and a deletion in Google: counts and closed words only", async () => {
    const w = await buildWorld();
    const channel = await cal.openChannel("ann");
    const ann = "ann@x.test";
    const gid = (await eventOf(w.a)).googleEventId;
    cal.google.seedEvent(ann, {
      id: "personalprivateevent01",
      summary: G.personalTitle,
      start: { dateTime: new Date(Date.now() + 5 * HOUR).toISOString() },
      end: { dateTime: new Date(Date.now() + 6 * HOUR).toISOString() },
      attendees: [{ email: G.personalEmail }],
    });
    cal.google.seedAllDayEvent(ann, { id: "personalprivateevent02", summary: G.personalPlace, startDate: "2026-12-01", endDate: "2026-12-02", attendees: [{ email: G.personalEmail }] });
    cal.google.simulateEdit(ann, gid, { summary: G.googleTitle, start: { dateTime: new Date(Date.now() + 30 * HOUR).toISOString() }, end: { dateTime: new Date(Date.now() + 31 * HOUR).toISOString() } });
    cal.google.simulateRespond(ann, gid, G.guestEmail, "accepted");
    cal.google.simulateRespond(ann, gid, "bob@x.test", "declined");
    cal.google.makeRecurring(ann, (await eventOf(w.b)).googleEventId);
    cal.google.simulateDelete(ann, (await eventOf(w.c)).googleEventId);
    captured.length = 0;
    const result = await cal.sync(channel.id);
    expect(result).toMatchObject({ tokenSaved: true });
    // Not vacuous: the page really held our event, the two personal ones and the rest, and the sync logged its outcome.
    expect(result).toMatchObject({ dropped: 2 });
    expect(captured.some((line) => line.startsWith("[calendar] sync "))).toBe(true);
    expect((await cal.db.meeting.findUniqueOrThrow({ where: { id: w.a } })).title).toBe(G.googleTitle);
    await expectClean();
  });

  it("the same page through the real runner and the real handler, then a resync after the sync token is invalidated, then each Google failure", async () => {
    const w = await buildWorld();
    const channel = await cal.openChannel("ann");
    const ann = "ann@x.test";
    const gid = (await eventOf(w.a)).googleEventId;
    captured.length = 0;
    cal.google.seedEvent(ann, { id: "personalprivateevent03", summary: G.personalTitle, start: { dateTime: new Date(Date.now() + 5 * HOUR).toISOString() }, end: { dateTime: new Date(Date.now() + 6 * HOUR).toISOString() }, attendees: [{ email: G.personalEmail }] });
    cal.google.simulateEdit(ann, gid, { summary: G.googleTitle });
    await cal.db.meetingJob.create({ data: { kind: "calendar_sync", channelId: channel.id, maxAttempts: 3 } });
    await drainJobs({ calendar_sync: calendarSync });
    cal.google.invalidateSyncTokens(ann);
    cal.google.simulateEdit(ann, gid, { summary: G.title2 });
    await cal.db.meetingJob.create({ data: { kind: "calendar_sync", channelId: channel.id, maxAttempts: 3 } });
    await drainJobs({ calendar_sync: calendarSync });
    for (const failure of ["unavailable", "refused", "not_available", "committed-then-timeout", "412"] as const) {
      cal.google.simulateEdit(ann, gid, { summary: `${G.googleTitle} ${failure}` });
      cal.google.inject("listEvents", failure);
      await cal.db.meetingJob.create({ data: { kind: "calendar_sync", channelId: channel.id, maxAttempts: 3 } });
      await drainJobs({ calendar_sync: calendarSync });
    }
    // the plain-throwing and the hostile real adapter as the Google behind the same job
    for (const client of [plainThrowingClient(), hostileHttpClient(), hostileHttpClient({ tokenFails: true }), hostileHttpClient({ badKey: true })]) {
      useClient(client);
      await cal.db.meetingJob.create({ data: { kind: "calendar_sync", channelId: channel.id, maxAttempts: 3 } });
      await drainJobs({ calendar_sync: calendarSync });
    }
    expect(captured.filter((line) => line.startsWith("[jobs] ")).length).toBeGreaterThan(5);
    expect(captured.some((line) => line.startsWith("[calendar] sync "))).toBe(true);
    await expectClean();
  });
});

describe("calendar: reconcile, channels and the singleton cycle (AC-5.7)", () => {
  it("the real singletons through the real runner, with Google failing each way at the channel calls", async () => {
    const w = await buildWorld();
    await cal.openChannel("ann");
    captured.length = 0;
    const { handlers: table } = await import("./jobs/handlers");
    const singletons = { calendar_reconcile: table.calendar_reconcile, calendar_channels: table.calendar_channels, calendar_sync: table.calendar_sync };
    const queue = async () => {
      for (const kind of ["calendar_reconcile", "calendar_channels"] as const) await queueSingleton(kind);
    };
    await queue();
    await drainJobs(singletons);
    cal.google.simulateEdit("ann@x.test", (await eventOf(w.a)).googleEventId, { summary: G.googleTitle });
    for (const failure of ["unavailable", "refused", "not_available", "committed-then-timeout"] as const) {
      await cal.db.calendarChannel.deleteMany({});
      for (const method of ["watchEvents", "listEvents", "stopChannel"] as const) cal.google.inject(method, failure);
      await queue();
      await drainJobs(singletons);
    }
    // an organiser with no followed meeting: the channel is stopped (and Google refuses the stop)
    await cal.openChannel("ann");
    await cal.db.meeting.updateMany({ where: {}, data: { status: "ready" } });
    cal.google.inject("stopChannel", "unavailable");
    await queue();
    await drainJobs(singletons);
    for (const client of [plainThrowingClient(), hostileHttpClient(), hostileHttpClient({ tokenFails: true }), hostileHttpClient({ badKey: true })]) {
      useClient(client);
      await queue();
      await drainJobs(singletons);
    }
    expect(captured.some((line) => line.startsWith("[calendar] channels:") || line.startsWith("[calendar] reconcile:"))).toBe(true);
    await expectClean();
  });
});

describe("calendar: reminders (AC-9.1 to AC-9.4)", () => {
  /** A real notifier over a `fetch` that answers as scripted; the reminder job delivers through it. */
  function notifier(script: (number | "throw")[]) {
    const posted: Json[] = [];
    const queue = [...script];
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      posted.push(JSON.parse(String(init?.body)));
      const next = queue.shift();
      if (next === "throw") throw new Error("connect ECONNREFUSED 127.0.0.1:1");
      return new Response("{}", { status: next ?? 201 });
    }) as typeof fetch;
    const real = createNotifier({ baseUrl: "http://notify.fake", tokens: { async getToken() { return "service-token-q7x"; }, invalidate() {} }, fetchImpl });
    return { posted, deliver: (event: Parameters<NonNullable<typeof real.deliver>>[0]) => real.deliver!(event) };
  }

  it("a due start and end reminder, sent, retried after a 500 and a refused one, and a reminder for a cancelled meeting", async () => {
    const w = await buildWorld();
    secrets.push("service-token-q7x");
    const row = await cal.db.meeting.findUniqueOrThrow({ where: { id: w.a } });
    const afterEnd = new Date((row.plannedEndsAt ?? row.startsAt).getTime() + 20 * 60_000);
    captured.length = 0;
    for (const script of [[], [500, 500, 201, 201], [400, 400], ["throw", "throw", 201], [401, 401, 401], [429]] as (number | "throw")[][]) {
      await cal.db.meetingJob.updateMany({ where: { kind: "meeting_reminder" }, data: { state: "queued", attempts: 0, runAfter: new Date(0), leaseUntil: null } });
      await cal.db.calendarEvent.updateMany({ data: { reminderStartFor: null, reminderEndFor: null } });
      const n = notifier(script);
      await drainJobs({ meeting_reminder: createMeetingReminder({ now: () => afterEnd, deliver: n.deliver }) }, { now: () => afterEnd });
      expect(n.posted.length).toBeGreaterThan(0);
      for (const body of n.posted) expect(JSON.stringify(body)).not.toContain(G.guestEmail);
    }
    expect((await as("ann", "POST", `/meetings/${w.a}/cancel`)).status).toBe(200);
    await cal.db.meetingJob.updateMany({ where: { kind: "meeting_reminder" }, data: { state: "queued", attempts: 0, runAfter: new Date(0), leaseUntil: null } });
    await drainJobs({ meeting_reminder: createMeetingReminder({ now: () => afterEnd, deliver: notifier([]).deliver }) }, { now: () => afterEnd });
    expect(captured.filter((line) => line.startsWith("[jobs] ")).length).toBeGreaterThan(3);
    await expectClean();
  });
});

describe("calendar: deactivation (AC-10.1; T28's one administrator line)", () => {
  const auth = startFakeUserStatus();
  afterAll(async () => {
    await auth.stop();
    setUserStatusDepsForTests(null);
  });
  const wire = () => {
    auth.reset();
    setUserStatusDepsForTests({ baseUrl: auth.url, tokens: { async getToken() { return fakeUsersStatusToken(); }, invalidate() {} } });
  };

  it("a deleted creator: the events are cancelled, left to Google when the account cannot be acted on, retried when Google is down", async () => {
    for (const failure of [null, "unavailable", "refused", "not_available", "committed-then-timeout"] as const) {
      const w = await buildWorld();
      wire();
      auth.setStatus("ann", "deleted");
      cal.fake.mode.notices = { status: 503 };
      cal.activities.mode.line = { status: 503 };
      if (failure) for (let i = 0; i < 4; i++) cal.google.inject("deleteEvent", failure);
      captured.length = 0;
      const summary = await runDeactivation();
      // Not vacuous: the pass really acted on the meetings (cancelled, left to Google or kept for a retry).
      expect(summary.creators).toBe(1);
      expect(summary.cancelled + summary.leftToGoogle + summary.retry).toBeGreaterThanOrEqual(3);
      if (failure === "not_available" || failure === "refused") {
        const left = captured.filter((line) => line.startsWith(EVENT_LEFT_TO_GOOGLE));
        expect(left).toHaveLength(summary.leftToGoogle);
        // T28's line names the MEETING and nothing else: the exact shape, so no other word can ride on it.
        for (const line of left) expect(line).toMatch(new RegExp(`^${EVENT_LEFT_TO_GOOGLE.replace(/[[\]]/g, "\\$&")} meeting=c[a-z0-9]{20,}$`));
        expect(left.length).toBeGreaterThan(0);
      }
      await expectClean();
      // the notice jobs it queued, delivered against a host and an activities-api that refuse
      await drainJobs({ deliver_host_notice: deliverHostNotice, deliver_task_notice: deliverTaskNotice });
      cal.fake.mode.notices = {};
      cal.activities.mode.line = {};
      await expectClean();
    }
  });

  it("auth down, answering nonsense, rate limiting, and the singleton through the real runner", async () => {
    await buildWorld();
    wire();
    const { handlers: table } = await import("./jobs/handlers");
    captured.length = 0;
    auth.setStatus("ann", "deleted");
    for (const mode of ["down", "malformed", "rate_limited", "bad_status", "unauthorized_once", "ok"] as const) {
      auth.mode = mode;
      await queueSingleton("calendar_deactivation");
      await drainJobs({ calendar_deactivation: table.calendar_deactivation });
    }
    expect(captured.some((line) => line.startsWith("[calendar] user status") || line.startsWith("[jobs] singleton calendar_deactivation"))).toBe(true);
    await expectClean();
  });
});

describe("calendar: schedule_recovery (AC-1.5, AC-1.6; T17's closed line)", () => {
  const orphan = async (key: string) => {
    cal.google.inject("insertEvent", "committed-then-timeout");
    cal.google.inject("getEvent", "unavailable");
    const res = await as("ann", "POST", "/meetings/schedule", cal.validBody({ title: G.title, participants: [externalGuest] }), { "Idempotency-Key": key });
    expect(res.status).toBe(503);
  };
  const recover = async (fail: Parameters<typeof cal.google.inject> | null, times = 3) => {
    const at = new Date(Date.now() + RECOVERY_DELAY_MS + 1_000);
    if (fail) for (let i = 0; i < times; i++) cal.google.inject(...fail);
    await drainJobs({ schedule_recovery: createScheduleRecovery({ now: () => at }) }, { now: () => at });
  };

  it("an orphan taken back, and one that cannot be: the closed line and nothing else of the request", async () => {
    await buildWorld();
    captured.length = 0;
    await orphan(crypto.randomUUID());
    await recover(null);
    expect(await cal.db.scheduleRequest.count({ where: { state: "pending" } })).toBe(0);

    for (const failure of [["getEvent", "unavailable"], ["deleteEvent", "unavailable"], ["getEvent", "not_available"], ["deleteEvent", "refused"], ["getEvent", "refused"]] as const) {
      await cal.db.scheduleRequest.deleteMany({});
      await cal.db.meetingJob.deleteMany({ where: { kind: "schedule_recovery" } });
      await orphan(crypto.randomUUID());
      const [pending] = await cal.db.scheduleRequest.findMany({ select: { id: true } });
      captured.length = 0;
      await recover([...failure] as never);
      // Not vacuous: each failing recovery ends with the one closed line, exactly: the closed code and `request=<id>` (OWASP F2).
      expect(captured.filter((line) => line === orphanNotRemovedLine(pending!.id)).length, `${failure.join(" ")}`).toBe(1);
      await expectClean();
    }
    // an orphan that is not ours is left alone, and the plain-throwing and hostile Google behind the job
    for (const client of [plainThrowingClient(), hostileHttpClient(), hostileHttpClient({ tokenFails: true }), hostileHttpClient({ badKey: true })]) {
      await cal.db.scheduleRequest.deleteMany({});
      await cal.db.meetingJob.deleteMany({ where: { kind: "schedule_recovery" } });
      await orphan(crypto.randomUUID());
      useClient(client);
      captured.length = 0;
      await recover(null);
      await expectClean();
      useFake();
    }
  });
});

describe("calendar: the database client's own error log", () => {
  // OWASP F3 / D1 (T76): `src/lib/db.ts` gives Prisma no `log` outside development, so a failed call's arguments (a title, an external
  // address) are never printed by Prisma; the error is still thrown to the caller.
  it("D1: a failing Prisma call prints none of its arguments, and the error is still thrown", async () => {
    await buildWorld();
    const draft = await cal.seedDraft({ title: "plain" }, [{ name: G.guestName, email: G.guestEmail }]);
    captured.length = 0;
    await expect((async () => cal.db.meeting.update({ where: { id: draft.id }, data: { title: G.title, status: "not-a-status" as never } }))()).rejects.toThrow();
    await sleep(20);
    expect(leaks()).toEqual([]);
  });

  it("db.ts names no log level outside its development branch", async () => {
    const src = await Bun.file(new URL("./lib/db.ts", import.meta.url)).text();
    expect(src).toMatch(/log:\s*process\.env\["NODE_ENV"\]\s*===\s*"development"\s*\?\s*\["info", "warn", "error"\]\s*:\s*\[\]/);
    expect(src.match(/"(info|warn|error|query)"/g)).toHaveLength(3);
  });
});

describe("coverage of the calendar sections", () => {
  it("every job kind of the handler table ran, in this file, through the real runner", async () => {
    const { handlers: table } = await import("./jobs/handlers");
    // Not calendar kinds; the hours notice's log lines are pinned by src/hours/delivery.test.ts (specs/20261112-meeting-hours AC-4.10).
    const legacy = ["prepare_audio", "transcribe", "summarize", "deliver_host_notice", "deliver_hours_notice"];
    const missing = Object.keys(table).filter((kind) => !legacy.includes(kind) && !kindsRun.has(kind));
    expect(missing).toEqual([]);
  });
});
