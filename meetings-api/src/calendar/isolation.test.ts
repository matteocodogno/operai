/**
 * Isolation sweep over the finished calendar module (specs/20261126-meeting-scheduling T31; AC-2.5, AC-5.8, plan § Security 1 and 7, R3).
 *
 *   A. AC-2.5. An external participant is an invitee of the Google event and nothing else: Operai never notifies one. Every outbound
 *      call that is not Google (notify-api, the host's notices, activities-api's task lines) is recorded over a full life of
 *      scheduled meetings with external participants (create, add to calendar, change, Google-side edits and answers, reminders,
 *      cancel, delete by the creator and by an erase holder, deactivation), and none of them names an external participant:
 *      no address, no name, no organisation, and no recipient that is not an Operai user.
 *   B. The no-network guard (`test-support/noGoogleNetwork.ts`, a `bunfig.toml` preload) is active over the whole suite: it is a
 *      preload, it blocks every Google host under the fetch wrappers of the kits, and it fails a test that reaches Google even
 *      when the code under test swallowed the rejection (proved by running such a test in a child `bun test`).
 *   C. The static rules of `access.static.test.ts` (T7) still pass over the finished module (run as a child `bun test`, so that the
 *      rules read the tree as it is NOW, after T16-T30).
 *
 * Nothing here reaches Google or any network but 127.0.0.1.
 */

import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCalendarKit } from "../test-support/calendarKit";
import { fakeUsersStatusToken, startFakeUserStatus } from "../test-support/testAuth";

const kit = await createCalendarKit();
// The calendar modules pull in the JWT middleware: they load after the kit installed the auth mocks.
const { createNotifier, setNotifierForTests } = await import("../lib/notify");
const { createMeetingReminder } = await import("../jobs/handlers/meetingReminder");
const { createRunner } = await import("../jobs/runner");
const { runDeactivation } = await import("./deactivation");
const { setUserStatusDepsForTests } = await import("../lib/userStatus");
const { setCalendarSwitchForTests } = await import("./featureSwitch");
const { takeGoogleNetworkViolations } = await import("../test-support/noGoogleNetwork");

type Json = Record<string, any>;
const HOUR = 3_600_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const MEETINGS_API = join(import.meta.dir, "../..");

// The externals of this file: three people with an address, a name and an organisation each. None of these strings may appear in
// anything that is not the Google invitation itself.
const EXTERNALS = [
  { name: "ISO-name-one-q7x", organisation: "ISO-org-one-q7x", email: "iso.one.q7x@ext-isolation.test" },
  { name: "ISO-name-two-q7x", organisation: "ISO-org-two-q7x", email: "iso.two.q7x@ext-isolation.test" },
  { name: "ISO-name-three-q7x", organisation: "ISO-org-three-q7x", email: "iso.three.q7x@ext-isolation.test" },
] as const;
const external = (i: number) => ({ kind: "external", ...EXTERNALS[i]! });
const EXTERNAL_STRINGS = EXTERNALS.flatMap((e) => [e.name, e.organisation, e.email, e.email.split("@")[0]!, e.email.split("@")[1]!]);
const OPERAI_USERS = new Set(["ann", "bob", "carl", "dora", "erin"]);

// ─── A. notify-api, the host and activities-api see no external ──────────────

interface Posted {
  readonly path: string;
  readonly body: Json;
}
const posted: Posted[] = [];
const auth = startFakeUserStatus();
afterAll(async () => {
  await auth.stop();
  setUserStatusDepsForTests(null);
  setNotifierForTests(null);
  setCalendarSwitchForTests(null);
});

beforeEach(async () => {
  await kit.reset();
  posted.length = 0;
  auth.reset();
  setUserStatusDepsForTests({ baseUrl: auth.url, tokens: { async getToken() { return fakeUsersStatusToken(); }, invalidate() {} } });
  kit.grant("erin", "access", "erase");
  kit.roster.set("erin", "erin@x.test");
  // The REAL notifier, over a `fetch` that records what it would send to notify-api (the kit's recording fake sees only the event, not the wire).
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    posted.push({ path: new URL(String(url)).pathname, body: JSON.parse(String(init?.body)) as Json });
    return new Response("{}", { status: 201 });
  }) as typeof fetch;
  setNotifierForTests(createNotifier({ baseUrl: "http://notify.fake", tokens: { async getToken() { return "service-token"; }, invalidate() {} }, fetchImpl }));
});

const schedule = (over: Record<string, unknown> = {}, sub = "ann") => kit.scheduled(over, sub);
const meetingRow = (id: string) => kit.db.meeting.findUniqueOrThrow({ where: { id } });
const eventRow = (id: string) => kit.db.calendarEvent.findUniqueOrThrow({ where: { meetingId: id } });

/** Everything that left the service towards something that is not Google, as text. */
const outbound = () => ({
  notifyApi: JSON.stringify(posted),
  host: JSON.stringify(kit.fake.notices),
  activities: JSON.stringify(kit.activities.calls),
});

function expectNoExternal(): void {
  const wire = outbound();
  for (const [where, text] of Object.entries(wire)) for (const secret of EXTERNAL_STRINGS) expect(text, `${secret} reached ${where}`).not.toContain(secret);
  // No address of any kind in a notification (the allowlist has no `email`; AC-12.4 of the meetings spec), and only Operai users as recipients.
  for (const call of posted) {
    expect(call.path).toBe("/system/notifications");
    expect(Object.keys(call.body).sort()).toEqual(["body", "it", "link", "originApp", "recipientId", "severity", "title"].concat("idempotencyKey" in call.body ? ["idempotencyKey"] : []).sort());
    expect(OPERAI_USERS.has(call.body["recipientId"]), `recipient ${String(call.body["recipientId"])} is not an Operai user`).toBe(true);
    expect(JSON.stringify(call.body)).not.toMatch(/[^\s"@]+@[^\s"@]+\.[a-z]{2,}/i);
  }
}

describe("A. AC-2.5: no notify-api call names an external participant", () => {
  it("a meeting with only external participants notifies nobody at all", async () => {
    await schedule({ participants: [external(0), external(1)] });
    await sleep(30);
    expect(posted).toEqual([]);
    expect(kit.notified).toEqual([]);
    // They ARE invitees: the first half of AC-2.5.
    const gid = (await kit.db.calendarEvent.findFirstOrThrow()).googleEventId;
    const attendees = kit.google.eventOf("ann@x.test", gid)!.attendees?.map((a) => a.email.toLowerCase());
    expect(attendees).toEqual(expect.arrayContaining([EXTERNALS[0].email, EXTERNALS[1].email]));
    expectNoExternal();
  });

  it("an external without an address is refused, and nothing is created at Google", async () => {
    const before = kit.google.calls.length;
    const res = await kit.schedule("ann", kit.validBody({ participants: [{ kind: "external", name: EXTERNALS[0].name }] }));
    expect(res.status).toBe(422);
    expect(kit.google.calls.slice(before).filter((c) => c.method === "insertEvent")).toHaveLength(0);
    expect(await kit.db.meeting.count()).toBe(0);
  });

  it("a whole life of scheduled meetings with external participants: create, add to calendar, change, Google edits and answers, reminders, cancel, delete, erase, deactivation", async () => {
    // create, with Operai users and externals together
    const a = await schedule({ title: "Life A", participants: [{ kind: "user", userId: "bob" }, external(0), external(1)] });
    // add to calendar: a draft that already carries an external
    const draft = await kit.seedDraft({ title: "Life draft" }, [{ name: EXTERNALS[2].name, organisation: EXTERNALS[2].organisation, email: EXTERNALS[2].email }]);
    const added = await kit.addToCalendar("ann", draft.id, kit.formBody({ title: "Life draft", participants: [{ kind: "user", userId: "dora" }, external(2)] }));
    expect(added.status).toBe(201);
    // change: move, rename, drop one external, add another, add an Operai user
    const start = Date.now() + 30 * HOUR;
    const changed = await kit.changeSchedule(
      "ann",
      a.id,
      { title: "Life A moved", plannedStart: new Date(start).toISOString(), plannedEnd: new Date(start + HOUR).toISOString(), participants: [{ kind: "user", userId: "bob" }, { kind: "user", userId: "carl" }, external(1), external(2)] },
      { version: 0 },
    );
    expect(changed.status).toBe(200);
    // Google-side: a person edits, an external declines, an Operai user declines (the sync's own notices)
    const channel = await kit.openChannel("ann");
    const gid = (await eventRow(a.id)).googleEventId;
    kit.google.simulateEdit("ann@x.test", gid, { summary: "Life A renamed in Google", start: { dateTime: new Date(start + 2 * HOUR).toISOString() }, end: { dateTime: new Date(start + 3 * HOUR).toISOString() } });
    kit.google.simulateRespond("ann@x.test", gid, EXTERNALS[1].email, "declined");
    kit.google.simulateRespond("ann@x.test", gid, "bob@x.test", "tentative");
    await kit.sync(channel.id);
    // reminders for the meetings, at a time after their end
    const rowA = await meetingRow(a.id);
    const at = new Date((rowA.plannedEndsAt ?? rowA.startsAt).getTime() + 20 * 60_000);
    const runner = createRunner({ db: kit.db, handlers: { meeting_reminder: createMeetingReminder({ now: () => at }) }, listenUrl: null, now: () => at, backoffMs: [0] });
    await runner.tick();
    while (runner.running() > 0) await sleep(10);
    await runner.stop(1000);
    // cancel one, delete one as the creator, one as an erase holder
    const b = await schedule({ title: "Life B", participants: [{ kind: "user", userId: "carl" }, external(0)] });
    const c = await schedule({ title: "Life C", participants: [{ kind: "user", userId: "dora" }, external(1)] });
    const d = await schedule({ title: "Life D", participants: [{ kind: "user", userId: "bob" }, external(2)] });
    expect((await kit.cancel("ann", b.id)).status).toBe(200);
    expect((await kit.call("ann", "DELETE", `/meetings/${c.id}`)).status).toBe(204);
    expect((await kit.call("erin", "DELETE", `/meetings/${d.id}`)).status).toBe(204);
    // deactivation of the creator with a meeting still ahead
    await schedule({ title: "Life E", participants: [{ kind: "user", userId: "carl" }, external(0)] });
    auth.setStatus("ann", "deleted");
    expect((await runDeactivation()).cancelled).toBeGreaterThanOrEqual(1);
    await sleep(50);

    // Not vacuous: notifications really went out to Operai users, the host really heard of the meetings, and a sync really ran.
    expect(posted.length).toBeGreaterThanOrEqual(4);
    const recipients = new Set(posted.map((p) => p.body["recipientId"] as string));
    expect(recipients.size).toBeGreaterThanOrEqual(2);
    expect([...recipients].every((id) => OPERAI_USERS.has(id))).toBe(true);
    expect(kit.fake.notices.length).toBeGreaterThan(3);
    expect(kit.google.callsOf("listEvents").length).toBeGreaterThan(0);
    expectNoExternal();
  });
});

// ─── B. The no-network guard is active over the whole suite ─────────────────

describe("B. no test reaches Google (T4 guard)", () => {
  it("is a test preload of the project, so it covers every file of the suite", () => {
    const bunfig = readFileSync(join(MEETINGS_API, "bunfig.toml"), "utf8");
    expect(bunfig).toMatch(/\[test\][\s\S]*preload\s*=\s*\[[^\]]*noGoogleNetwork\.ts/);
    // ... and the preload is not undone by a script that runs the tests another way
    const pkg = JSON.parse(readFileSync(join(MEETINGS_API, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts["test"]).toBe("bun test");
  });

  it("blocks every Google host through the kits' fetch wrappers, naming the host only, and records the attempt", async () => {
    for (const url of [
      "https://www.googleapis.com/calendar/v3/calendars/primary/events?access_token=SECRET-in-url",
      "https://oauth2.googleapis.com/token",
      "https://europe-west1-aiplatform.googleapis.com/v1/projects/p/locations/l/publishers/google/models/m:generateContent",
      "https://speech.googleapis.com/v2/recognize",
      "https://storage.googleapis.com/bucket/object",
    ]) {
      let failure: unknown;
      try {
        await fetch(url, { method: "POST", headers: { Authorization: "Bearer SECRET-in-header" }, body: "SECRET-in-body" });
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(TypeError);
      const message = (failure as Error).message;
      expect(message).toContain("blocked by the test suite");
      for (const secret of ["SECRET-in-url", "SECRET-in-header", "SECRET-in-body", "access_token"]) expect(message).not.toContain(secret);
    }
    // This test made the five attempts on purpose: take them, or the suite-wide afterEach (which is the point) fails this very test.
    expect(takeGoogleNetworkViolations()).toEqual(["www.googleapis.com", "oauth2.googleapis.com", "europe-west1-aiplatform.googleapis.com", "speech.googleapis.com", "storage.googleapis.com"]);
  });

  it("fails a test that reaches Google even though the code under test swallowed the rejection (a child `bun test` of a scratch file)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "t31-guard-"));
    try {
      const file = join(dir, "reaches-google.test.ts");
      writeFileSync(file, `import { it, expect } from "bun:test";\nit("swallows the rejection", async () => {\n  const answer = await fetch("https://www.googleapis.com/calendar/v3/users/me/calendarList").catch(() => "swallowed");\n  expect(answer).toBe("swallowed");\n});\n`);
      const child = Bun.spawn([process.execPath, "test", file], { cwd: MEETINGS_API, stdout: "pipe", stderr: "pipe", env: { ...process.env } });
      const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      const output = `${out}\n${err}`;
      expect(code).not.toBe(0);
      expect(output).toContain("test reached Google");
      expect(output).toContain("www.googleapis.com");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

// ─── C. The static rules still hold over the finished module ────────────────

describe("C. the static rules of access.static.test.ts hold over the finished tree", () => {
  it("passes, run now as its own `bun test`", async () => {
    const child = Bun.spawn([process.execPath, "test", "src/calendar/access.static.test.ts"], { cwd: MEETINGS_API, stdout: "pipe", stderr: "pipe", env: { ...process.env } });
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    const output = `${out}\n${err}`;
    expect(output).toMatch(/\b0 fail\b/);
    expect(output).not.toMatch(/\b[1-9]\d* fail\b/);
    expect(code).toBe(0);
    // Not vacuous: the rules really ran.
    expect(Number(/(\d+) pass/.exec(output)?.[1] ?? 0)).toBeGreaterThan(10);
  }, 120_000);
});
