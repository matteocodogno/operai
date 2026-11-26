/**
 * The public push webhook (specs/20261126-meeting-scheduling T23; AC-5.1, AC-5.8): POST /google/calendar/v1/notifications.
 *
 * Every header is hostile. Unverifiable pushes (unknown channel, wrong token, wrong resource id, malformed UUID, missing headers, a
 * channel that is gone) answer 204, queue nothing, change nothing and leave ONE log line carrying a closed reason and none of the
 * header values. A verified push answers 204 and queues at most one `calendar_sync` per channel, however many arrive.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { createKit } from "../test-support/routeKit";

const kit = await createKit();
const { setCalendarSwitchForTests } = await import("./featureSwitch");
const { hashChannelToken, resetWebhookLimitsForTests, WEBHOOK_GLOBAL_PER_MINUTE, WEBHOOK_PER_SOURCE_PER_MINUTE, SYNC_DELAY_MS } = await import("./routes/webhook.routes");

const PATH = "/google/calendar/v1/notifications";
const CHANNEL = "5b1f0d2e-7c34-4a8e-9d51-0c2f6a7b8e90";
const OTHER_CHANNEL = "9a3c1e77-2b40-4d6f-8f10-3e5d7c9b1a22";
const TOKEN = "tok_q7x_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_";
const RESOURCE = "res_q7x_ID-0001";
const FORGED = "forged_q7x_SECRET-value";

const captured: string[] = [];
const spies: ReturnType<typeof spyOn>[] = [];
beforeAll(() => {
  for (const method of ["log", "info", "warn", "error", "debug", "trace"] as const) {
    spies.push(
      spyOn(console, method).mockImplementation((...args: unknown[]) => {
        captured.push(args.map((a) => (typeof a === "string" ? a : a instanceof Error ? `${a.name}: ${a.message}` : Bun.inspect(a))).join(" "));
      }),
    );
  }
});
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
  setCalendarSwitchForTests(null);
});

let clockNow = 1_800_000_000_000;
beforeEach(async () => {
  setCalendarSwitchForTests(true);
  await kit.reset();
  await kit.db.$executeRawUnsafe('TRUNCATE "calendar_channel", "meeting_job" CASCADE');
  resetWebhookLimitsForTests(() => clockNow);
  captured.length = 0;
});
afterEach(() => setCalendarSwitchForTests(null));

async function seedChannel(over: Record<string, unknown> = {}) {
  return kit.db.calendarChannel.create({
    data: {
      id: CHANNEL,
      organiserUserId: "u-organiser",
      organiserEmail: "organiser@welld.ch",
      resourceId: RESOURCE,
      tokenHash: hashChannelToken(TOKEN),
      expiresAt: new Date(Date.now() + 7 * 86_400_000),
      state: "active",
      ...over,
    },
  });
}

const valid = (over: Record<string, string | null> = {}): Record<string, string> => {
  const headers: Record<string, string | null> = {
    "X-Goog-Channel-ID": CHANNEL,
    "X-Goog-Channel-Token": TOKEN,
    "X-Goog-Resource-ID": RESOURCE,
    "X-Goog-Resource-State": "exists",
    "X-Goog-Message-Number": "7",
    "X-Forwarded-For": "203.0.113.9",
    ...over,
  };
  return Object.fromEntries(Object.entries(headers).filter((e): e is [string, string] => e[1] !== null));
};

const push = (headers: Record<string, string>, body?: string) => kit.app.request(PATH, { method: "POST", headers, ...(body !== undefined ? { body } : {}) });

const syncJobs = () => kit.db.meetingJob.findMany({ where: { kind: "calendar_sync" } });
const snapshot = async () => JSON.stringify({ channels: await kit.db.calendarChannel.findMany({ orderBy: { id: "asc" } }), jobs: await kit.db.meetingJob.findMany() });
const warnings = () => captured.filter((line) => line.startsWith("[calendar] webhook"));
const CLOSED = /^\[calendar\] webhook ignored reason=(headers_missing|channel_id_malformed|channel_unknown|token_mismatch|resource_mismatch|state_not_actionable|rate_limited|internal)$/;

/** Nothing a client sent may be in anything the service printed. */
const expectNoSecretsLogged = () => {
  for (const line of captured) {
    for (const secret of [TOKEN, RESOURCE, CHANNEL, OTHER_CHANNEL, FORGED, "203.0.113.9", hashChannelToken(TOKEN)]) expect(line).not.toContain(secret);
  }
};

describe("unverifiable pushes: 204, no job, nothing changed, one closed log line", () => {
  const cases: readonly (readonly [name: string, headers: () => Record<string, string>, reason: string, seed?: () => Promise<unknown>])[] = [
    ["an unknown channel", () => valid({ "X-Goog-Channel-ID": OTHER_CHANNEL }), "channel_unknown"],
    ["a wrong token", () => valid({ "X-Goog-Channel-Token": FORGED }), "token_mismatch"],
    ["the token with one character changed", () => valid({ "X-Goog-Channel-Token": `${TOKEN.slice(0, -1)}x` }), "token_mismatch"],
    ["the token's own hash sent as the token", () => valid({ "X-Goog-Channel-Token": hashChannelToken(TOKEN) }), "token_mismatch"],
    ["a wrong resource id", () => valid({ "X-Goog-Resource-ID": FORGED }), "resource_mismatch"],
    ["the resource id in another case", () => valid({ "X-Goog-Resource-ID": RESOURCE.toUpperCase() }), "resource_mismatch"],
    ["a channel id that is not a UUID", () => valid({ "X-Goog-Channel-ID": FORGED }), "channel_id_malformed"],
    ["an upper-case UUID", () => valid({ "X-Goog-Channel-ID": CHANNEL.toUpperCase() }), "channel_id_malformed"],
    ["a UUID with SQL after it", () => valid({ "X-Goog-Channel-ID": `${CHANNEL}' OR '1'='1` }), "channel_id_malformed"],
    ["a 300-character channel id", () => valid({ "X-Goog-Channel-ID": "a".repeat(300) }), "headers_missing"],
    ["a 300-character token", () => valid({ "X-Goog-Channel-Token": "t".repeat(300) }), "headers_missing"],
    ["no channel id", () => valid({ "X-Goog-Channel-ID": null }), "headers_missing"],
    ["no token", () => valid({ "X-Goog-Channel-Token": null }), "headers_missing"],
    ["an empty token", () => valid({ "X-Goog-Channel-Token": "" }), "headers_missing"],
    ["no resource id", () => valid({ "X-Goog-Resource-ID": null }), "headers_missing"],
    ["no Google headers at all", () => ({}), "headers_missing"],
    ["a bad resource state with a good token", () => valid({ "X-Goog-Resource-State": FORGED }), "state_not_actionable"],
    ["no resource state with a good token", () => valid({ "X-Goog-Resource-State": null }), "state_not_actionable"],
  ];

  it.each(cases)("%s", async (_name, headers, reason) => {
    await seedChannel();
    const before = await snapshot();
    const res = await push(headers());
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(await snapshot()).toBe(before);
    expect(await syncJobs()).toHaveLength(0);
    expect(warnings()).toEqual([`[calendar] webhook ignored reason=${reason}`]);
    expect(captured.filter((line) => !/^POST /.test(line))).toHaveLength(1);
    for (const line of warnings()) expect(line).toMatch(CLOSED);
    expectNoSecretsLogged();
  });

  it("a stopped channel (its row is gone once `channels.stop` succeeded) is an unknown channel", async () => {
    await seedChannel();
    await kit.db.calendarChannel.delete({ where: { id: CHANNEL } });
    const res = await push(valid());
    expect(res.status).toBe(204);
    expect(await syncJobs()).toHaveLength(0);
    expect(warnings()).toEqual(["[calendar] webhook ignored reason=channel_unknown"]);
    expectNoSecretsLogged();
  });

  it("a channel whose stored hash is not a SHA-256 never verifies, whatever is sent", async () => {
    await seedChannel({ tokenHash: "" });
    for (const token of ["", TOKEN, "0".repeat(64)]) {
      const res = await push(valid({ "X-Goog-Channel-Token": token }));
      expect(res.status).toBe(204);
    }
    expect(await syncJobs()).toHaveLength(0);
  });

  it("the right token of ANOTHER channel does not verify this one", async () => {
    await seedChannel();
    await seedChannel({ id: OTHER_CHANNEL, organiserUserId: "u-other", organiserEmail: "other@welld.ch", resourceId: "res-other", tokenHash: hashChannelToken("other-token") });
    const res = await push(valid({ "X-Goog-Channel-Token": "other-token" }));
    expect(res.status).toBe(204);
    expect(await syncJobs()).toHaveLength(0);
    expect(warnings()).toEqual(["[calendar] webhook ignored reason=token_mismatch"]);
  });

  it("the stored token is a hash: the clear token is nowhere in the row", async () => {
    const row = await seedChannel();
    expect(JSON.stringify(row)).not.toContain(TOKEN);
    expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("a verified push", () => {
  it("answers 204, queues one calendar_sync due in 3 s and records lastNotifiedAt", async () => {
    await seedChannel();
    const before = Date.now();
    const res = await push(valid());
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    const jobs = await syncJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ kind: "calendar_sync", channelId: CHANNEL, state: "queued", meetingId: null });
    // Due 3 s after "now" of the (faked) clock the webhook reads.
    expect(jobs[0]!.runAfter.getTime()).toBe(clockNow + SYNC_DELAY_MS);
    const channel = await kit.db.calendarChannel.findUniqueOrThrow({ where: { id: CHANNEL } });
    expect(channel.lastNotifiedAt?.getTime()).toBe(clockNow);
    expect(channel.lastNotifiedAt!.getTime()).toBeGreaterThan(before - 1);
    expect(warnings()).toHaveLength(0);
    expectNoSecretsLogged();
  });

  it("not_exists is a change too", async () => {
    await seedChannel();
    expect((await push(valid({ "X-Goog-Resource-State": "not_exists" }))).status).toBe(204);
    expect(await syncJobs()).toHaveLength(1);
  });

  it("a `stopping` channel still verifies (both channels verify during a renewal overlap)", async () => {
    await seedChannel({ state: "stopping" });
    expect((await push(valid())).status).toBe(204);
    expect(await syncJobs()).toHaveLength(1);
  });

  it("ten pushes in a burst leave exactly one queued sync, sequentially and concurrently", async () => {
    await seedChannel();
    for (let i = 0; i < 10; i++) expect((await push(valid({ "X-Goog-Message-Number": String(i) }))).status).toBe(204);
    expect(await syncJobs()).toHaveLength(1);
    await kit.db.meetingJob.deleteMany();

    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => push(valid({ "X-Goog-Message-Number": String(i), "X-Forwarded-For": `203.0.113.${i + 1}` }))));
    expect(results.map((r) => r.status)).toEqual(Array(10).fill(204));
    expect(await syncJobs()).toHaveLength(1);
    expect(warnings()).toHaveLength(0);
  });

  it("one queued sync per CHANNEL: two channels, two jobs", async () => {
    await seedChannel();
    await seedChannel({ id: OTHER_CHANNEL, organiserUserId: "u-other", organiserEmail: "other@welld.ch", resourceId: "res-other", tokenHash: hashChannelToken("other-token") });
    await push(valid());
    await push(valid({ "X-Goog-Channel-ID": OTHER_CHANNEL, "X-Goog-Channel-Token": "other-token", "X-Goog-Resource-ID": "res-other" }));
    expect((await syncJobs()).map((j) => j.channelId).sort()).toEqual([CHANNEL, OTHER_CHANNEL].sort());
  });

  it("a push while the sync is RUNNING queues the next one, so a change made meanwhile is not missed", async () => {
    await seedChannel();
    await push(valid());
    await kit.db.meetingJob.updateMany({ where: { kind: "calendar_sync" }, data: { state: "running" } });
    expect((await push(valid())).status).toBe(204);
    expect((await push(valid())).status).toBe(204);
    expect((await syncJobs()).map((j) => j.state).sort()).toEqual(["queued", "running"]);
  });

  it("lastNotifiedAt follows every verified push even when the job was coalesced", async () => {
    await seedChannel();
    await push(valid());
    clockNow += 1_000;
    await push(valid());
    const channel = await kit.db.calendarChannel.findUniqueOrThrow({ where: { id: CHANNEL } });
    expect(channel.lastNotifiedAt?.getTime()).toBe(clockNow);
    expect(await syncJobs()).toHaveLength(1);
  });

  it("changes nothing else about the channel", async () => {
    await seedChannel({ syncToken: "st-1" });
    await push(valid());
    const channel = await kit.db.calendarChannel.findUniqueOrThrow({ where: { id: CHANNEL } });
    expect(channel).toMatchObject({ state: "active", syncToken: "st-1", resourceId: RESOURCE, tokenHash: hashChannelToken(TOKEN), lastSyncedAt: null });
  });
});

describe("`sync`, Google's handshake", () => {
  it("is verified but queues nothing, changes nothing and is not an error", async () => {
    await seedChannel();
    const before = await snapshot();
    const res = await push(valid({ "X-Goog-Resource-State": "sync" }));
    expect(res.status).toBe(204);
    expect(await syncJobs()).toHaveLength(0);
    expect(await snapshot()).toBe(before);
    expect(warnings()).toHaveLength(0);
  });

  it("an unverified `sync` is logged as the unverified push it is", async () => {
    await seedChannel();
    const res = await push(valid({ "X-Goog-Resource-State": "sync", "X-Goog-Channel-Token": FORGED }));
    expect(res.status).toBe(204);
    expect(warnings()).toEqual(["[calendar] webhook ignored reason=token_mismatch"]);
  });
});

describe("the body", () => {
  it("is never parsed or read by the handler, and a garbage body changes nothing", async () => {
    await seedChannel();
    const spied = (["json", "text", "formData", "arrayBuffer", "blob"] as const).map((m) => spyOn(Request.prototype, m));
    try {
      const res = await push({ ...valid(), "Content-Type": "application/json" }, "{ not json at all ".padEnd(900, "x"));
      expect(res.status).toBe(204);
      for (const spy of spied) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spied) spy.mockRestore();
    }
    expect(await syncJobs()).toHaveLength(1);
  });

  it("above 1 KiB is a 413 and queues nothing (T8's stack is kept)", async () => {
    await seedChannel();
    const res = await push(valid(), "x".repeat(2048));
    expect(res.status).toBe(413);
    expect(await syncJobs()).toHaveLength(0);
  });

  it("is not part of the verification: the same body-less and bodied pushes agree", async () => {
    await seedChannel();
    expect((await push(valid({ "X-Goog-Channel-Token": FORGED }), JSON.stringify({ token: TOKEN }))).status).toBe(204);
    expect(await syncJobs()).toHaveLength(0);
  });
});

describe("the switch", () => {
  it("off: 404 before anything is looked at, no job", async () => {
    await seedChannel();
    setCalendarSwitchForTests(false);
    expect((await push(valid())).status).toBe(404);
    expect(await syncJobs()).toHaveLength(0);
  });

  it("flipped off between the gate and the enqueue: still 204, no job, one closed log line", async () => {
    await seedChannel();
    // The webhook reads its clock after the gate has let the request in: the switch turns off exactly there.
    resetWebhookLimitsForTests(() => {
      setCalendarSwitchForTests(false);
      return clockNow;
    });
    const res = await push(valid());
    expect(res.status).toBe(204);
    expect(await syncJobs()).toHaveLength(0);
    expect(warnings()).toEqual(["[calendar] webhook ignored reason=internal"]);
  });
});

describe("rate limits", () => {
  it(`${WEBHOOK_PER_SOURCE_PER_MINUTE} a minute per source, then 429 with Retry-After, and the budget returns with the window`, async () => {
    await seedChannel();
    for (let i = 0; i < WEBHOOK_PER_SOURCE_PER_MINUTE; i++) expect((await push(valid({ "X-Goog-Channel-Token": FORGED }))).status).toBe(204);
    const res = await push(valid());
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(await syncJobs()).toHaveLength(0);
    // Another source is not affected.
    expect((await push(valid({ "X-Forwarded-For": "198.51.100.7" }))).status).toBe(204);
    expect(await syncJobs()).toHaveLength(1);
    clockNow += 61_000;
    expect((await push(valid())).status).toBe(204);
  });

  it("a refused call is a 429 even when its headers are perfect, and the 429 says nothing about the channel", async () => {
    await seedChannel();
    for (let i = 0; i < WEBHOOK_PER_SOURCE_PER_MINUTE; i++) await push({ "X-Forwarded-For": "203.0.113.9" });
    const good = await push(valid());
    const bad = await push(valid({ "X-Goog-Channel-Token": FORGED }));
    expect(good.status).toBe(429);
    expect(bad.status).toBe(429);
    expect(await good.text()).toBe(await bad.text());
  });

  it("the source is the LAST X-Forwarded-For entry: whatever a prober writes before it picks no bucket", async () => {
    await seedChannel();
    for (let i = 0; i < WEBHOOK_PER_SOURCE_PER_MINUTE; i++) await push(valid({ "X-Forwarded-For": `10.0.${i}.1, 203.0.113.9` }));
    expect((await push(valid({ "X-Forwarded-For": "10.9.9.9, 203.0.113.9" }))).status).toBe(429);
  });

  it("a hostile X-Forwarded-For (not an address) falls to the shared bucket and grows nothing", async () => {
    await seedChannel();
    for (let i = 0; i < WEBHOOK_PER_SOURCE_PER_MINUTE; i++) await push(valid({ "X-Forwarded-For": `<script>${i}</script>` }));
    expect((await push(valid({ "X-Forwarded-For": "also not an ip" }))).status).toBe(429);
  });

  it("1 000 unverified pushes from many sources leave the global window untouched: a verified push right after is accepted and queues one sync", async () => {
    await seedChannel();
    const results = new Set<number>();
    for (let i = 0; i < 1_000; i++) {
      results.add((await push(valid({ "X-Goog-Channel-Token": FORGED, "X-Forwarded-For": `10.${i >> 8}.${i & 255}.1` }))).status);
    }
    expect([...results]).toEqual([204]);
    const res = await push(valid({ "X-Forwarded-For": "192.0.2.77" }));
    expect(res.status).toBe(204);
    expect(await syncJobs()).toHaveLength(1);
  }, 60_000);

  it(`${WEBHOOK_GLOBAL_PER_MINUTE} verified pushes a minute overall, whatever the sources, then 429 with Retry-After`, async () => {
    await seedChannel();
    for (let i = 0; i < WEBHOOK_GLOBAL_PER_MINUTE; i++) {
      expect((await push(valid({ "X-Forwarded-For": `10.${i >> 8}.${i & 255}.1` }))).status).toBe(204);
    }
    const res = await push(valid({ "X-Forwarded-For": "192.0.2.77" }));
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    // An unverified push is still a plain 204: the global window is not consulted for it.
    expect((await push(valid({ "X-Goog-Channel-Token": FORGED, "X-Forwarded-For": "192.0.2.78" }))).status).toBe(204);
    clockNow += 61_000;
    expect((await push(valid({ "X-Forwarded-For": "192.0.2.79" }))).status).toBe(204);
  }, 60_000);

  it("one source beyond its window is a 429 before any database read", async () => {
    await seedChannel();
    for (let i = 0; i < WEBHOOK_PER_SOURCE_PER_MINUTE; i++) await push(valid({ "X-Goog-Channel-Token": FORGED }));
    const reads = [spyOn(kit.db.calendarChannel, "findFirst"), spyOn(kit.db.calendarChannel, "findUnique"), spyOn(kit.db, "$transaction")];
    try {
      expect((await push(valid())).status).toBe(429);
      for (const spy of reads) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of reads) spy.mockRestore();
    }
  });

  it("100 unverified pushes in 10 s write one `ignored` line, and a new one after 10 s; responses stay byte-identical 204s", async () => {
    await seedChannel();
    const bodies = new Set<string>();
    for (let i = 0; i < 100; i++) {
      const res = await push(valid({ "X-Goog-Channel-Token": FORGED, "X-Forwarded-For": `10.0.0.${i + 1}` }));
      expect(res.status).toBe(204);
      bodies.add(`${[...res.headers.entries()].map(([k, v]) => `${k}=${v}`).sort().join(";")}|${await res.text()}`);
      clockNow += 90;
    }
    expect(bodies.size).toBe(1);
    expect(warnings()).toEqual(["[calendar] webhook ignored reason=token_mismatch"]);
    clockNow += 10_000;
    await push(valid({ "X-Goog-Channel-Token": FORGED }));
    expect(warnings()).toHaveLength(2);
    expectNoSecretsLogged();
  });

  it("a flood logs its 429 once a minute, not once a request", async () => {
    await seedChannel();
    for (let i = 0; i < WEBHOOK_PER_SOURCE_PER_MINUTE + 30; i++) await push({ "X-Forwarded-For": "203.0.113.9" });
    expect(warnings().filter((line) => line.endsWith("reason=rate_limited"))).toHaveLength(1);
    expectNoSecretsLogged();
  });
});

describe("the code", () => {
  const source = readFileSync(new URL("./routes/webhook.routes.ts", import.meta.url), "utf8");

  it("compares the token hash and the resource id with timingSafeEqual and never with ===", () => {
    expect(source).toContain("timingSafeEqual(sha256(token), storedHash)");
    expect(source).toContain("timingSafeEqual(sha256(resourceId), sha256(channel.resourceId))");
    expect(source).not.toMatch(/\.tokenHash\s*[!=]==/);
    expect(source).not.toMatch(/\.resourceId\s*[!=]==/);
  });

  it("reads no body and logs no header", () => {
    expect(source).not.toMatch(/c\.req\.(json|text|parseBody|formData|arrayBuffer|blob)\(/);
    const logCalls = source.split("\n").filter((line) => /console\.\w+\(/.test(line));
    expect(logCalls).toHaveLength(1);
    expect(logCalls[0]).toContain("reason=${reason}");
  });
});
