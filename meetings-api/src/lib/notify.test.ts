import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createNotifier, notificationLink, recipientsOf, type NotifyEvent } from "./notify";
import type { ServiceTokenProvider } from "./serviceToken";

const event: NotifyEvent = {
  kind: "transcription_done",
  meetingId: "m1",
  meetingTitle: "Budget review",
  actorId: "actor",
  recipientIds: ["actor", "a", "b", "a", null, undefined, ""],
};

function harness(statuses: (number | "throw")[] = [201], tokensIssued: string[] = ["t1", "t2"]) {
  const calls: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
  const invalidated: string[] = [];
  let issued = 0;
  const tokens: ServiceTokenProvider = {
    async getToken() {
      return tokensIssued[Math.min(issued++, tokensIssued.length - 1)]!;
    },
    invalidate(token) {
      invalidated.push(token);
    },
  };
  const queue = [...statuses];
  const fetchImpl = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) });
    const next = queue.length > 1 ? queue.shift()! : queue[0]!;
    if (next === "throw") throw new Error("connect ECONNREFUSED");
    return new Response(null, { status: next });
  }) as typeof fetch;
  return { calls, invalidated, notifier: createNotifier({ baseUrl: "http://notify.test", tokens, fetchImpl }) };
}

let logged: string[];
let errSpy: ReturnType<typeof spyOn>;
beforeEach(() => {
  logged = [];
  errSpy = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  });
});
afterEach(() => errSpy.mockRestore());

describe("recipientsOf", () => {
  it("is distinct, without the actor and without empty ids", () => {
    expect(recipientsOf(event).sort()).toEqual(["a", "b"]);
  });
});

describe("meetings-api notifier", () => {
  it("posts one request per recipient with the contract's shape, never to the actor", async () => {
    const { calls, notifier } = harness();
    await notifier.notify(event);
    expect(calls.map((c) => c.body["recipientId"]).sort()).toEqual(["a", "b"]);
    expect(calls[0]).toMatchObject({
      url: "http://notify.test/system/notifications",
      headers: { Authorization: "Bearer t1", "Content-Type": "application/json" },
      body: {
        originApp: "meetings",
        severity: "success",
        link: { href: "/my-meetings/m/m1" },
      },
    });
  });

  it("sends the English text and the Italian variant (AC-12.5)", async () => {
    const { calls, notifier } = harness();
    await notifier.notify({ ...event, recipientIds: ["a"] });
    const body = calls[0]!.body as { title: string; body: string; it: { title: string; body: string } };
    expect(body.title).toContain("Budget review");
    expect(body.it.title).toContain("Budget review");
    expect(body.it.title).not.toBe(body.title);
    expect(typeof body.it.body).toBe("string");
  });

  it("only ever sends allowlisted keys: no content keys, and email is never set (AC-12.4)", async () => {
    const { calls, notifier } = harness();
    await notifier.notify(event);
    const allowed = ["recipientId", "originApp", "severity", "title", "body", "link", "it"];
    for (const call of calls) {
      expect(Object.keys(call.body).every((k) => allowed.includes(k))).toBe(true);
      expect("email" in call.body).toBe(false);
      expect(Object.keys(call.body.link as object)).toEqual(["href"]);
      expect(Object.keys(call.body.it as object).sort()).toEqual(["body", "title"]);
    }
  });

  it("links every kind to the route that works for every visibility class", () => {
    expect(notificationLink("m42")).toBe("/my-meetings/m/m42");
  });

  it("does not reject when notify-api answers 500", async () => {
    const { notifier } = harness([500]);
    await expect(notifier.notify(event)).resolves.toBeUndefined();
    expect(logged.join("\n")).toContain("500");
  });

  it("does not reject when the request throws", async () => {
    const { notifier } = harness(["throw"]);
    await expect(notifier.notify(event)).resolves.toBeUndefined();
  });

  it("does not reject when the token cannot be minted", async () => {
    const tokens: ServiceTokenProvider = {
      async getToken() {
        throw new Error("auth /system/service-token responded with HTTP 401");
      },
      invalidate() {},
    };
    const notifier = createNotifier({ baseUrl: "http://notify.test", tokens, fetchImpl: (async () => new Response(null)) as unknown as typeof fetch });
    await expect(notifier.notify(event)).resolves.toBeUndefined();
  });

  it("on one 401 drops the cached token and retries once with a fresh one", async () => {
    const { calls, invalidated, notifier } = harness([401, 201]);
    await notifier.notify({ ...event, recipientIds: ["a"] });
    expect(invalidated).toEqual(["t1"]);
    expect(calls.map((c) => c.headers["Authorization"])).toEqual(["Bearer t1", "Bearer t2"]);
  });

  it("gives up after the one retry: a second 401 is logged, not looped", async () => {
    const { calls, notifier } = harness([401]);
    await notifier.notify({ ...event, recipientIds: ["a"] });
    expect(calls).toHaveLength(2);
    expect(logged.join("\n")).toContain("401");
  });

  it("keeps going for the other recipients when one push fails", async () => {
    const { calls, notifier } = harness([500, 201]);
    await notifier.notify(event);
    expect(calls).toHaveLength(2);
  });

  it("logs the kind and the meeting id, never the title or a token", async () => {
    const { notifier } = harness([500], ["token-secret-value"]);
    await notifier.notify({ ...event, meetingTitle: "CANARY-TITLE", recipientIds: ["a"] });
    const text = logged.join("\n");
    expect(text).toContain("transcription_done");
    expect(text).not.toContain("CANARY-TITLE");
    expect(text).not.toContain("token-secret-value");
  });

  it("sends nothing when there is nobody to tell", async () => {
    const { calls, notifier } = harness();
    await notifier.notify({ ...event, recipientIds: ["actor"] });
    expect(calls).toHaveLength(0);
  });
});

// specs/20261126-meeting-scheduling T14: the reminder push reports its outcome and carries a repeat-protection key.
describe("meetings-api notifier: reliable delivery (reminders, AC-9.4)", () => {
  const reminder: NotifyEvent = {
    kind: "meeting_starting",
    meetingId: "m1",
    meetingTitle: "Budget review",
    actorId: "system:meetings-api",
    recipientIds: ["creator"],
    idempotencyKey: "meeting-reminder:m1:meeting_starting:1795000000000",
  };

  it("sends the idempotencyKey, and only when the event has one", async () => {
    const { calls, notifier } = harness([201, 201]);
    await notifier.deliver!(reminder);
    const { idempotencyKey: _unused, ...withoutKey } = reminder;
    await notifier.deliver!(withoutKey);
    expect(calls[0]!.body["idempotencyKey"]).toBe("meeting-reminder:m1:meeting_starting:1795000000000");
    expect("idempotencyKey" in calls[1]!.body).toBe(false);
    expect(calls[0]!.body).toMatchObject({ recipientId: "creator", originApp: "meetings", severity: "info", link: { href: "/my-meetings/m/m1" } });
  });

  it("201 and 200 (a repeat) are both sent", async () => {
    expect(await harness([201]).notifier.deliver!(reminder)).toBe("sent");
    expect(await harness([200]).notifier.deliver!(reminder)).toBe("sent");
  });

  it("an outage, throttling, a server error, a throw and a token failure are retry", async () => {
    for (const status of [500, 502, 503, 429, 408, "throw"] as const) {
      expect(await harness([status]).notifier.deliver!(reminder)).toBe("retry");
    }
    const tokens: ServiceTokenProvider = {
      async getToken() {
        throw new Error("auth /system/service-token responded with HTTP 503");
      },
      invalidate() {},
    };
    const notifier = createNotifier({ baseUrl: "http://notify.test", tokens, fetchImpl: (async () => new Response(null)) as unknown as typeof fetch });
    expect(await notifier.deliver!(reminder)).toBe("retry");
  });

  it("a second 401 after a fresh token is retry; a 400 or 403 is refused", async () => {
    expect(await harness([401]).notifier.deliver!(reminder)).toBe("retry");
    expect(await harness([400]).notifier.deliver!(reminder)).toBe("refused");
    expect(await harness([403]).notifier.deliver!(reminder)).toBe("refused");
  });

  it("one 401 then 201 is sent, after exactly one fresh token", async () => {
    const { calls, notifier } = harness([401, 201]);
    expect(await notifier.deliver!(reminder)).toBe("sent");
    expect(calls).toHaveLength(2);
  });

  it("never rejects, and logs no title", async () => {
    const { notifier } = harness([500]);
    await expect(notifier.deliver!({ ...reminder, meetingTitle: "CANARY-TITLE" })).resolves.toBe("retry");
    expect(logged.join("\n")).not.toContain("CANARY-TITLE");
  });

  it("deliverNotification takes a notifier without `deliver` at its word, and uses one that has it", async () => {
    const { deliverNotification, setNotifierForTests } = await import("./notify");
    const seen: NotifyEvent[] = [];
    setNotifierForTests({ async notify(e) { seen.push(e); } });
    expect(await deliverNotification(reminder)).toBe("sent");
    expect(seen).toHaveLength(1);
    setNotifierForTests({ async notify() {}, async deliver() { return "retry"; } });
    expect(await deliverNotification(reminder)).toBe("retry");
    setNotifierForTests({ async notify() { throw new Error("x"); } });
    expect(await deliverNotification(reminder)).toBe("retry");
    setNotifierForTests(null);
  });
});
