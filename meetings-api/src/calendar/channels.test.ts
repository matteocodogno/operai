import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createHash } from "node:crypto";
import { db } from "../lib/db";
import { createRunner, type Runner } from "../jobs/runner";
import { calendarChannels } from "../jobs/handlers/calendarChannels";
import { createCalendarAccess, setCalendarAccessForTests } from "./access";
import { CHANNEL_TTL_SECONDS, RENEW_WITHIN_MS, ensureChannel, followedOrganisers, hashChannelToken, maintainChannels } from "./channels";
import { setCalendarSwitchForTests } from "./featureSwitch";
import { createFakeGoogleCalendar, type FakeGoogleCalendar } from "./fakeGoogleCalendar";

// AC-5.1 to AC-5.4, AC-5.7 (specs/20261126-meeting-scheduling T24): watch channels, against the fake calendar and the real Postgres.

const HOUR = 3_600_000;
const T0 = Date.parse("2026-12-01T09:00:00Z");
const WEBHOOK = "https://meetings-api.test.example/google/calendar/v1/notifications";
const ANNA = "anna@welld.ch";
const BRUNO = "bruno@welld.ch";

let clock = T0;
let fake: FakeGoogleCalendar;
let logged: string[];
let spies: ReturnType<typeof spyOn>[];
const now = () => new Date(clock);
const deps = () => ({ now, webhookUrl: WEBHOOK });

beforeEach(async () => {
  clock = T0;
  fake = createFakeGoogleCalendar({ now: () => clock });
  setCalendarAccessForTests(createCalendarAccess({ client: fake, domains: ["welld.ch"] }));
  setCalendarSwitchForTests(true);
  await db.$executeRawUnsafe('TRUNCATE "calendar_channel", "meeting_job", "meeting" CASCADE');
  logged = [];
  const capture = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
  spies = [spyOn(console, "log").mockImplementation(capture), spyOn(console, "warn").mockImplementation(capture), spyOn(console, "error").mockImplementation(capture)];
});
afterEach(() => {
  spies.forEach((s) => s.mockRestore());
  setCalendarAccessForTests(null);
  setCalendarSwitchForTests(null);
});
afterAll(async () => {
  await db.$disconnect();
});

let seq = 0;
/** A scheduled meeting (a `calendar_event`) of `userId`; `meeting` overrides turn it into one that is not followed. */
async function schedule(userId: string, email: string, meeting: Record<string, unknown> = {}) {
  seq += 1;
  return db.meeting.create({
    data: {
      title: "Pricing call",
      format: "online",
      startsAt: new Date(T0 + 48 * HOUR),
      plannedEndsAt: new Date(T0 + 49 * HOUR),
      language: "en",
      source: "recorded",
      creatorUserId: userId,
      ...meeting,
      calendarEvent: {
        create: {
          googleEventId: `g-${seq}-${userId}`,
          organiserUserId: userId,
          organiserEmail: email,
          timeZone: "Europe/Zurich",
          conference: true,
          etag: "e1",
          googleUpdatedAt: new Date(T0),
        },
      },
    },
  });
}

const rowsOf = (userId: string) => db.calendarChannel.findMany({ where: { organiserUserId: userId }, orderBy: { createdAt: "asc" } });
const calls = (method: Parameters<FakeGoogleCalendar["callsOf"]>[0]) => fake.callsOf(method);

/** What the webhook (T23) checks of an incoming push: the id names an `active` or `stopping` channel and the token hashes to the stored hash. */
async function verifies(id: string, token: string): Promise<boolean> {
  const row = await db.calendarChannel.findUnique({ where: { id } });
  return row !== null && (row.state === "active" || row.state === "stopping") && row.tokenHash === hashChannelToken(token);
}

describe("creating a channel", () => {
  it("gives an organiser with a followed meeting one active channel, and never stores the token in clear", async () => {
    await schedule("u-anna", ANNA);
    const summary = await maintainChannels(deps());
    expect(summary).toEqual({ created: 1, renewed: 0, stopped: 0, failed: 0 });

    const [row, ...rest] = await rowsOf("u-anna");
    expect(rest).toEqual([]);
    expect(row!.state).toBe("active");
    expect(row!.organiserEmail).toBe(ANNA);

    // At Google: one channel for the organiser's own calendar, pushing to the configured address, ttl 7 days.
    const google = fake.channels(ANNA);
    expect(google).toHaveLength(1);
    const channel = google[0]!;
    expect(channel.id).toBe(row!.id);
    expect(channel.resourceId).toBe(row!.resourceId);
    expect(channel.address).toBe(WEBHOOK);
    expect(channel.expiration).toBe(T0 + CHANNEL_TTL_SECONDS * 1000);
    expect(row!.expiresAt.getTime()).toBe(channel.expiration);
    expect(row!.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

    // The token is 32 random bytes (base64url, 43 chars) and only its SHA-256 is stored.
    expect(channel.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(row!.tokenHash).toBe(createHash("sha256").update(channel.token).digest("hex"));
    expect(JSON.stringify(row)).not.toContain(channel.token);
    expect(JSON.stringify(await db.$queryRawUnsafe('SELECT * FROM "calendar_channel"'))).not.toContain(channel.token);
    expect(await verifies(row!.id, channel.token)).toBe(true);
    expect(await verifies(row!.id, `${channel.token}x`)).toBe(false);

    // The first sync token was read (token only, no sync token asked), before the channel was opened.
    expect(row!.syncToken).toMatch(/^sync\./);
    const order = fake.calls.map((c) => c.method);
    expect(order).toEqual(["listEvents", "watchEvents"]);
    expect(calls("listEvents")[0]!.syncToken).toBeUndefined();
    expect(fake.calls.every((c) => c.subject === ANNA && c.calendarId === "primary")).toBe(true);

    // Neither the token, nor the address, nor an id reaches the log.
    const text = logged.join("\n");
    expect(text).not.toContain(channel.token);
    expect(text).not.toContain(ANNA);
    expect(text).not.toContain(row!.id);
    expect(text).not.toContain(row!.resourceId);
  });

  it("is idempotent: the next pass changes nothing and calls Google not at all", async () => {
    await schedule("u-anna", ANNA);
    await maintainChannels(deps());
    const before = fake.calls.length;
    expect(await maintainChannels(deps())).toEqual({ created: 0, renewed: 0, stopped: 0, failed: 0 });
    expect(fake.calls.length).toBe(before);
    expect(await rowsOf("u-anna")).toHaveLength(1);
  });

  it("one channel per organiser however many meetings, each in their own calendar", async () => {
    await schedule("u-anna", ANNA);
    await schedule("u-anna", ANNA);
    await schedule("u-bruno", BRUNO);
    await maintainChannels(deps());
    expect(await rowsOf("u-anna")).toHaveLength(1);
    expect(await rowsOf("u-bruno")).toHaveLength(1);
    expect(fake.channels(ANNA)).toHaveLength(1);
    expect(fake.channels(BRUNO)).toHaveLength(1);
    expect(fake.channels(BRUNO)[0]!.id).not.toBe(fake.channels(ANNA)[0]!.id);
    expect(fake.channels(BRUNO)[0]!.token).not.toBe(fake.channels(ANNA)[0]!.token);
  });

  it("follows only scheduled, draft, not cancelled meetings", async () => {
    await schedule("u-cancelled", "c@welld.ch", { status: "cancelled", cancelledAt: new Date(T0), cancelledVia: "creator" });
    await schedule("u-recording", "r@welld.ch", { status: "recording" });
    await schedule("u-ready", "d@welld.ch", { status: "ready" });
    await db.meeting.create({
      data: { title: "Plain", format: "online", startsAt: new Date(T0), language: "en", source: "recorded", creatorUserId: "u-plain" },
    });
    await schedule("u-anna", ANNA);
    expect((await followedOrganisers(db)).map((o) => o.organiserUserId)).toEqual(["u-anna"]);
    await maintainChannels(deps());
    expect(await db.calendarChannel.count()).toBe(1);
    expect(fake.calls.every((c) => c.subject === ANNA)).toBe(true);
  });

  it("two passes at once end with one channel at Google and one row (the loser closes its own)", async () => {
    await schedule("u-anna", ANNA);
    await Promise.all([maintainChannels(deps()), maintainChannels(deps()), ensureChannel({ organiserUserId: "u-anna", organiserEmail: ANNA }, deps())]);
    expect(await rowsOf("u-anna")).toHaveLength(1);
    expect(fake.channels(ANNA)).toHaveLength(1);
    expect((await rowsOf("u-anna"))[0]!.id).toBe(fake.channels(ANNA)[0]!.id);
  });
});

describe("a creation that fails", () => {
  it("is logged by a closed code, leaves no row, and is retried by the next pass", async () => {
    await schedule("u-anna", ANNA);
    fake.inject("watchEvents", "unavailable");
    expect(await maintainChannels(deps())).toEqual({ created: 0, renewed: 0, stopped: 0, failed: 1 });
    expect(await rowsOf("u-anna")).toHaveLength(0);
    expect(fake.channels(ANNA)).toHaveLength(0);
    const line = logged.find((l) => l.includes("creation failed"));
    expect(line).toBe("[calendar] channels: creation failed code=unavailable");

    expect(await maintainChannels(deps())).toEqual({ created: 1, renewed: 0, stopped: 0, failed: 0 });
    expect(await rowsOf("u-anna")).toHaveLength(1);
    expect(fake.channels(ANNA)).toHaveLength(1);
  });

  it("a first sync token that cannot be read stops the creation before anything is opened at Google", async () => {
    await schedule("u-anna", ANNA);
    fake.inject("listEvents", "unavailable");
    expect((await maintainChannels(deps())).failed).toBe(1);
    expect(calls("watchEvents")).toHaveLength(0);
    expect(await rowsOf("u-anna")).toHaveLength(0);
    expect((await maintainChannels(deps())).created).toBe(1);
  });

  it("one organiser's failure does not stop the others", async () => {
    await schedule("u-anna", ANNA);
    await schedule("u-bruno", BRUNO);
    fake.inject("watchEvents", "refused", ANNA);
    const summary = await maintainChannels(deps());
    expect(summary).toEqual({ created: 1, renewed: 0, stopped: 0, failed: 1 });
    expect(await rowsOf("u-anna")).toHaveLength(0);
    expect(await rowsOf("u-bruno")).toHaveLength(1);
  });

  it("an organiser outside the allowed domains is not available: no channel, one closed-code line", async () => {
    await schedule("u-out", "x@elsewhere.example");
    const summary = await maintainChannels(deps());
    expect(summary.failed).toBe(1);
    expect(fake.calls).toHaveLength(0);
    expect(logged.join("\n")).toContain("code=not_available");
    expect(logged.join("\n")).not.toContain("elsewhere");
  });

  it("without a webhook address nothing is opened (config), and the line says so", async () => {
    await schedule("u-anna", ANNA);
    const summary = await maintainChannels({ now, webhookUrl: undefined });
    expect(summary.failed).toBe(1);
    expect(fake.calls).toHaveLength(0);
    expect(logged.join("\n")).toContain("code=config");
  });

  it("a channel opened at Google that loses the race for the active slot is closed again", async () => {
    await schedule("u-anna", ANNA);
    // Another runner records its own active channel between our watch and our insert.
    const racing = {
      ...fake,
      watchEvents: async (subject: string, input: Parameters<FakeGoogleCalendar["watchEvents"]>[1]) => {
        const result = await fake.watchEvents(subject, input);
        await db.calendarChannel.create({
          data: {
            id: "other-runner",
            organiserUserId: "u-anna",
            organiserEmail: ANNA,
            resourceId: "r-other",
            tokenHash: "h",
            expiresAt: new Date(clock + 7 * 24 * HOUR),
            state: "active",
          },
        });
        return result;
      },
    };
    setCalendarAccessForTests(createCalendarAccess({ client: racing, domains: ["welld.ch"] }));
    const summary = await maintainChannels(deps());
    expect(summary).toEqual({ created: 0, renewed: 0, stopped: 0, failed: 0 });
    expect((await rowsOf("u-anna")).map((r) => r.id)).toEqual(["other-runner"]);
    // Ours is stopped again: nothing is left pushing at an id nobody recorded.
    expect(calls("stopChannel")).toHaveLength(1);
    expect(fake.channels(ANNA)).toHaveLength(0);
  });

  it("ensureChannel reports a failure instead of throwing", async () => {
    fake.inject("watchEvents", "unavailable");
    expect(await ensureChannel({ organiserUserId: "u-anna", organiserEmail: ANNA }, deps())).toBe("failed");
    expect(await ensureChannel({ organiserUserId: "u-anna", organiserEmail: ANNA }, deps())).toBe("created");
    expect(await ensureChannel({ organiserUserId: "u-anna", organiserEmail: ANNA }, deps())).toBe("exists");
  });

  it("an active channel whose first token was never read gets it on the next pass", async () => {
    await schedule("u-anna", ANNA);
    await maintainChannels(deps());
    await db.calendarChannel.updateMany({ where: { organiserUserId: "u-anna" }, data: { syncToken: null } });
    await maintainChannels(deps());
    expect((await rowsOf("u-anna"))[0]!.syncToken).toMatch(/^sync\./);
    expect(fake.channels(ANNA)).toHaveLength(1);
  });
});

describe("renewal (AC-5.7)", () => {
  async function opened() {
    await schedule("u-anna", ANNA);
    await maintainChannels(deps());
    const [old] = await rowsOf("u-anna");
    const google = fake.channels(ANNA)[0]!;
    return { old: old!, oldToken: google.token };
  }

  it("does not renew with 25 h left", async () => {
    await opened();
    clock = T0 + CHANNEL_TTL_SECONDS * 1000 - 25 * HOUR;
    expect((await maintainChannels(deps())).renewed).toBe(0);
    expect(calls("watchEvents")).toHaveLength(1);
  });

  it("with 23 h left creates the new channel first, then stops the old one; both verified during the overlap", async () => {
    const { old, oldToken } = await opened();
    clock = T0 + CHANNEL_TTL_SECONDS * 1000 - 23 * HOUR;
    expect(old.expiresAt.getTime() - clock).toBeLessThan(RENEW_WITHIN_MS);

    // Stopping the old one fails this time: that is the overlap, and both are valid for the webhook.
    fake.inject("stopChannel", "unavailable");
    const summary = await maintainChannels(deps());
    expect(summary).toEqual({ created: 0, renewed: 1, stopped: 0, failed: 1 });

    const rows = await rowsOf("u-anna");
    expect(rows).toHaveLength(2);
    const fresh = rows.find((r) => r.state === "active")!;
    const stopping = rows.find((r) => r.state === "stopping")!;
    expect(fresh.id).not.toBe(old.id);
    expect(stopping.id).toBe(old.id);
    expect(fresh.expiresAt.getTime()).toBe(clock + CHANNEL_TTL_SECONDS * 1000);
    expect(fake.channels(ANNA)).toHaveLength(2);
    const freshToken = fake.channels(ANNA).find((c) => c.id === fresh.id)!.token;
    expect(freshToken).not.toBe(oldToken);
    expect(await verifies(old.id, oldToken)).toBe(true);
    expect(await verifies(fresh.id, freshToken)).toBe(true);
    // The new one carries on from the old one's sync token: nothing between the two is lost, and no event content was listed.
    expect(fresh.syncToken).toBe(old.syncToken);
    expect(calls("listEvents")).toHaveLength(1);

    // New first, then stop.
    expect(fake.calls.map((c) => c.method)).toEqual(["listEvents", "watchEvents", "watchEvents", "stopChannel"]);
    expect(calls("stopChannel")[0]!.channelId).toBe(old.id);

    // The next pass finishes the stop; the old one no longer verifies, the new one does.
    const next = await maintainChannels(deps());
    expect(next).toEqual({ created: 0, renewed: 0, stopped: 1, failed: 0 });
    expect(await rowsOf("u-anna")).toHaveLength(1);
    expect(fake.channels(ANNA).map((c) => c.id)).toEqual([fresh.id]);
    expect(await verifies(old.id, oldToken)).toBe(false);
    expect(await verifies(fresh.id, freshToken)).toBe(true);
  });

  it("a clean renewal leaves one active row and one channel at Google", async () => {
    const { old } = await opened();
    clock = T0 + CHANNEL_TTL_SECONDS * 1000 - 23 * HOUR;
    expect(await maintainChannels(deps())).toEqual({ created: 0, renewed: 1, stopped: 1, failed: 0 });
    const rows = await rowsOf("u-anna");
    expect(rows.map((r) => r.state)).toEqual(["active"]);
    expect(rows[0]!.id).not.toBe(old.id);
    expect(fake.channels(ANNA).map((c) => c.id)).toEqual([rows[0]!.id]);
  });

  it("a renewal that fails leaves the old channel active, and is retried at the next pass", async () => {
    const { old } = await opened();
    clock = T0 + CHANNEL_TTL_SECONDS * 1000 - 23 * HOUR;
    fake.inject("watchEvents", "unavailable");
    expect(await maintainChannels(deps())).toEqual({ created: 0, renewed: 0, stopped: 0, failed: 1 });
    expect(logged).toContain("[calendar] channels: renewal failed code=unavailable");
    expect((await rowsOf("u-anna")).map((r) => [r.id, r.state])).toEqual([[old.id, "active"]]);
    expect(calls("stopChannel")).toHaveLength(0);

    clock += HOUR;
    expect((await maintainChannels(deps())).renewed).toBe(1);
  });

  it("a channel that already expired is replaced, and Google no longer knowing it is not a failure", async () => {
    const { old } = await opened();
    clock = old.expiresAt.getTime() + HOUR;
    fake.inject("stopChannel", "refused");
    expect(await maintainChannels(deps())).toEqual({ created: 0, renewed: 1, stopped: 1, failed: 0 });
    expect((await rowsOf("u-anna")).map((r) => r.state)).toEqual(["active"]);
  });
});

describe("stopping (no followed meeting left)", () => {
  it("an organiser with none left gets channels.stop and no row", async () => {
    const meeting = await schedule("u-anna", ANNA);
    await maintainChannels(deps());
    const [row] = await rowsOf("u-anna");

    await db.meeting.update({ where: { id: meeting.id }, data: { status: "cancelled", cancelledAt: new Date(clock), cancelledVia: "creator" } });
    expect(await maintainChannels(deps())).toEqual({ created: 0, renewed: 0, stopped: 1, failed: 0 });
    expect(calls("stopChannel")).toHaveLength(1);
    expect(calls("stopChannel")[0]!.channelId).toBe(row!.id);
    expect(calls("stopChannel")[0]!.subject).toBe(ANNA);
    expect(await rowsOf("u-anna")).toHaveLength(0);
    expect(fake.channels(ANNA)).toHaveLength(0);
  });

  it("a deleted meeting, or one that moved past draft, counts the same", async () => {
    const gone = await schedule("u-anna", ANNA);
    const started = await schedule("u-bruno", BRUNO);
    await maintainChannels(deps());
    await db.meeting.delete({ where: { id: gone.id } });
    await db.meeting.update({ where: { id: started.id }, data: { status: "recording" } });
    expect((await maintainChannels(deps())).stopped).toBe(2);
    expect(await db.calendarChannel.count()).toBe(0);
  });

  it("keeps the channel while another meeting is still followed", async () => {
    const one = await schedule("u-anna", ANNA);
    await schedule("u-anna", ANNA);
    await maintainChannels(deps());
    await db.meeting.delete({ where: { id: one.id } });
    expect((await maintainChannels(deps())).stopped).toBe(0);
    expect(fake.channels(ANNA)).toHaveLength(1);
  });

  it("a stop that fails transiently leaves the row `stopping` (still verifying) and the next pass finishes it", async () => {
    const meeting = await schedule("u-anna", ANNA);
    await maintainChannels(deps());
    const [row] = await rowsOf("u-anna");
    const token = fake.channels(ANNA)[0]!.token;
    await db.meeting.delete({ where: { id: meeting.id } });

    fake.inject("stopChannel", "unavailable");
    expect(await maintainChannels(deps())).toEqual({ created: 0, renewed: 0, stopped: 0, failed: 1 });
    expect((await rowsOf("u-anna")).map((r) => r.state)).toEqual(["stopping"]);
    expect(await verifies(row!.id, token)).toBe(true);
    expect(logged).toContain("[calendar] channels: stop failed code=unavailable");

    expect(await maintainChannels(deps())).toEqual({ created: 0, renewed: 0, stopped: 1, failed: 0 });
    expect(await rowsOf("u-anna")).toHaveLength(0);
    expect(fake.channels(ANNA)).toHaveLength(0);
  });

  it("a channel Google no longer knows (404) is simply forgotten", async () => {
    const meeting = await schedule("u-anna", ANNA);
    await maintainChannels(deps());
    await db.meeting.delete({ where: { id: meeting.id } });
    fake.inject("stopChannel", "refused");
    expect((await maintainChannels(deps())).stopped).toBe(1);
    expect(await rowsOf("u-anna")).toHaveLength(0);
  });

  it("an organiser who is followed again while a stop was pending gets a fresh channel and the old one is finished", async () => {
    const meeting = await schedule("u-anna", ANNA);
    await maintainChannels(deps());
    await db.meeting.delete({ where: { id: meeting.id } });
    fake.inject("stopChannel", "unavailable");
    await maintainChannels(deps());
    await schedule("u-anna", ANNA);
    const summary = await maintainChannels(deps());
    expect(summary).toEqual({ created: 1, renewed: 0, stopped: 1, failed: 0 });
    expect((await rowsOf("u-anna")).map((r) => r.state)).toEqual(["active"]);
    expect(fake.channels(ANNA)).toHaveLength(1);
  });
});

describe("the calendar_channels job", () => {
  it("runs one pass through the real runner and puts itself back in the queue an hour on", async () => {
    await schedule("u-anna", ANNA);
    const job = await db.meetingJob.create({ data: { kind: "calendar_channels", maxAttempts: 3 } });
    const runner: Runner = createRunner({ db, handlers: { calendar_channels: calendarChannels }, listenUrl: null });
    const before = Date.now();
    await runner.tick();
    while (runner.running() > 0) await new Promise((r) => setTimeout(r, 5));
    await runner.stop(1000);

    expect(await db.calendarChannel.count({ where: { state: "active" } })).toBe(1);
    const again = await db.meetingJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(again.state).toBe("queued");
    expect(again.runAfter.getTime()).toBeGreaterThanOrEqual(before + HOUR);
    expect(again.runAfter.getTime()).toBeLessThanOrEqual(Date.now() + HOUR);
    expect(again.lastErrorCode).toBeNull();
  });
});

describe("hashChannelToken", () => {
  it("is the lower-case hex SHA-256 of the token", () => {
    expect(hashChannelToken("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});
