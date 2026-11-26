import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createKit, type Kit } from "../test-support/routeKit";

// AC-6.6, AC-6.7, A1 (specs/20261126-meeting-scheduling T22): `POST /meetings/lookup` answers `{ id, title }` only for the
// meetings the caller can open (creator, Operai participant, host reader), and for any other id the answer is the same 200
// shape with nothing in it: not yours, unknown and deleted cannot be told apart.

const kit: Kit = await createKit();
// after createKit: the guards must be imported under the auth mocks (test-support/testAuth.ts)
const { setCalendarSwitchForTests } = await import("../calendar/featureSwitch");

beforeAll(() => setCalendarSwitchForTests(true));
afterAll(() => setCalendarSwitchForTests(null));

let logs: ReturnType<typeof spyOn>[];
beforeEach(async () => {
  setCalendarSwitchForTests(true);
  await kit.reset();
  kit.grant("creator", "access");
  kit.grant("pat", "access");
  kit.grant("hank", "access"); // a host reader
  kit.grant("hanna", "access");
  kit.grant("nora"); // no meetings:access
  kit.grant("stranger", "access");
  kit.fake.setEntity("widget", "w1", { title: "Widget one", href: "/testhost/widgets/w1", hostVisible: true });
  kit.fake.setEntity("widget", "w2", { title: "Widget two", href: "/testhost/widgets/w2", hostVisible: true });
  logs = [spyOn(console, "warn").mockImplementation(() => {}), spyOn(console, "error").mockImplementation(() => {}), spyOn(console, "log").mockImplementation(() => {})];
});
afterEach(() => logs.forEach((s) => s.mockRestore()));

const W1 = { hostApp: "testhost", hostEntityType: "widget", hostEntityId: "w1" };
const W2 = { hostApp: "testhost", hostEntityType: "widget", hostEntityId: "w2" };
let n = 0;
const seed = (over: Record<string, unknown> = {}) => {
  n += 1;
  return kit.db.meeting.create({
    data: {
      title: `Meeting ${n}`,
      format: "online",
      startsAt: new Date(Date.UTC(2026, 11, 1, 9, 0, n)),
      language: "en",
      source: "recorded",
      creatorUserId: "creator",
      ...over,
    } as never,
  });
};
const lookup = (who: string | null, ids: unknown) => kit.call(who, "POST", "/meetings/lookup", { ids });
const text = (res: Response) => res.text();
const items = async (res: Response) => ((await res.json()) as { items: { id: string; title: string }[] }).items;

describe("who gets a title (AC-6.6, A1)", () => {
  it("the creator, an Operai participant and a host reader get the title, and nothing else", async () => {
    const mine = await seed({ title: "Mine" });
    const shared = await seed({ title: "Shared", participants: { create: [{ userId: "pat", addedBy: "creator" }] } });
    const hosted = await seed({ title: "On the widget", hostVisible: true, ...W1 });

    const asCreator = await lookup("creator", [mine.id, shared.id, hosted.id]);
    expect(asCreator.status).toBe(200);
    expect(await items(asCreator)).toEqual([
      { id: mine.id, title: "Mine" },
      { id: shared.id, title: "Shared" },
      { id: hosted.id, title: "On the widget" },
    ]);

    // pat is a participant of `shared` and, holding meetings:access, also a host reader of the widget's meeting; never of `mine`
    const asParticipant = await lookup("pat", [mine.id, shared.id, hosted.id]);
    expect(await items(asParticipant)).toEqual([{ id: shared.id, title: "Shared" }, { id: hosted.id, title: "On the widget" }]);

    kit.fake.resolves.length = 0;
    const asReader = await lookup("hank", [mine.id, shared.id, hosted.id]);
    const body = (await asReader.json()) as Record<string, unknown>;
    expect(body).toEqual({ items: [{ id: hosted.id, title: "On the widget" }] });
    // the caller's own token went to the host, once, for the one entity
    expect(kit.fake.resolves).toHaveLength(1);
    expect(kit.fake.resolves[0]?.body).toEqual({ entityType: "widget", ids: ["w1"] });
  });

  it("a scheduled and a cancelled meeting follow the same rule", async () => {
    const scheduled = await seedScheduledFor("creator", { title: "Planned" });
    const cancelled = await seed({ title: "Called off", status: "cancelled", cancelledAt: new Date(), cancelledVia: "creator" });
    expect(await items(await lookup("creator", [scheduled.id, cancelled.id]))).toEqual([
      { id: scheduled.id, title: "Planned" },
      { id: cancelled.id, title: "Called off" },
    ]);
    expect(await items(await lookup("stranger", [scheduled.id, cancelled.id]))).toEqual([]);
  });

  it("the order is the request's, duplicates once", async () => {
    const a = await seed({ title: "A" });
    const b = await seed({ title: "B" });
    expect((await items(await lookup("creator", [b.id, a.id, b.id]))).map((i) => i.id)).toEqual([b.id, a.id]);
  });

  it("an administrator or an erase holder is an outsider like any other (AC-4.8)", async () => {
    kit.grant("admin", "access", "erase", "template");
    const m = await seed({ title: "Private" });
    expect(await items(await lookup("admin", [m.id]))).toEqual([]);
  });
});

async function seedScheduledFor(creator: string, over: Record<string, unknown> = {}) {
  return kit.seedScheduled({ creatorUserId: creator, hostApp: null, hostEntityType: null, hostEntityId: null, ...over });
}

describe("everyone else: simply absent, indistinguishably (A1)", () => {
  it("a task reader who cannot open the meeting, an unknown id and a deleted id all get the same bytes", async () => {
    const hidden = await seed({ title: "Secret title", hostVisible: false, ...W1 });
    const gone = await seed({ title: "Deleted one" });
    await kit.db.meeting.delete({ where: { id: gone.id } });

    const answers = [
      await lookup("hank", [hidden.id]), // a reader (holds access) of the host entity, but the meeting is not host-visible
      await lookup("hank", ["does-not-exist"]),
      await lookup("hank", [gone.id]),
      await lookup("stranger", [hidden.id]),
      await lookup("nora", [hidden.id]),
    ];
    for (const res of answers) expect(res.status).toBe(200);
    const bodies = await Promise.all(answers.map(text));
    expect(new Set(bodies)).toEqual(new Set([JSON.stringify({ items: [] })]));
    expect([...answers].map((r) => r.headers.get("content-type"))).toEqual(answers.map(() => answers[0]!.headers.get("content-type")));
  });

  it("a mix returns only the openable ones, with no trace of the others anywhere in the body", async () => {
    const open = await seed({ title: "Open one" });
    const closed = await seed({ title: "Closed one", creatorUserId: "someone-else" });
    const res = await lookup("creator", [closed.id, "nope", open.id]);
    const raw = await text(res);
    expect(JSON.parse(raw)).toEqual({ items: [{ id: open.id, title: "Open one" }] });
    expect(raw).not.toContain(closed.id);
    expect(raw).not.toContain("Closed one");
    expect(raw).not.toContain("nope");
  });

  it("a host reader whose host entity is closed to them, or missing, gets nothing", async () => {
    kit.fake.setEntity("widget", "w1", { title: "W1", href: "/x", stateFor: { hank: "closed" } });
    const m = await seed({ title: "Hosted", hostVisible: true, ...W1 });
    expect(await items(await lookup("hank", [m.id]))).toEqual([]);
    expect(await items(await lookup("hanna", [m.id]))).toEqual([{ id: m.id, title: "Hosted" }]);
    kit.fake.setEntity("widget", "w1", { title: "W1", href: "/x", state: "missing" });
    expect(await items(await lookup("hank", [m.id]))).toEqual([]);
    // the host's answer for this caller lacks hostVisible (no financial permission): nothing
    kit.fake.setEntity("widget", "w1", { title: "W1", href: "/x", hostVisible: false });
    expect(await items(await lookup("hank", [m.id]))).toEqual([]);
  });

  it("access that ends is withheld on the very next request (no cache)", async () => {
    const m = await seed({ title: "Hosted", hostVisible: true, ...W1 });
    expect(await items(await lookup("hank", [m.id]))).toHaveLength(1);
    kit.fake.setEntity("widget", "w1", { title: "W1", href: "/x", state: "closed" });
    expect(await items(await lookup("hank", [m.id]))).toEqual([]);
  });
});

describe("no host call for a non-candidate, one batched call otherwise", () => {
  it("unknown ids, a stranger on a private meeting, a non-host-visible meeting, a standalone one and a caller without access ask nobody", async () => {
    const privateOne = await seed({ title: "P" });
    const notVisible = await seed({ hostVisible: false, ...W1 });
    const visible = await seed({ hostVisible: true, ...W1 });
    const unregistered = await seed({ hostVisible: true, hostApp: "gone", hostEntityType: "thing", hostEntityId: "x" });

    await lookup("stranger", ["does-not-exist", privateOne.id, notVisible.id, unregistered.id]);
    await lookup("hank", ["does-not-exist", privateOne.id, notVisible.id, unregistered.id]);
    // no meetings:access: even a host-visible meeting on a readable entity is not asked about
    expect(await items(await lookup("nora", [visible.id]))).toEqual([]);
    expect(kit.fake.resolves).toHaveLength(0);
  });

  it("the creator and a participant are decided locally, with no host call", async () => {
    const m = await seed({ hostVisible: true, ...W1, participants: { create: [{ userId: "pat", addedBy: "creator" }] } });
    expect(await items(await lookup("creator", [m.id]))).toHaveLength(1);
    expect(await items(await lookup("pat", [m.id]))).toHaveLength(1);
    expect(kit.fake.resolves).toHaveLength(0);
  });

  it("several host-visible meetings of one host type are asked in one call, each entity once", async () => {
    const a = await seed({ title: "A", hostVisible: true, ...W1 });
    const b = await seed({ title: "B", hostVisible: true, ...W1 });
    const c = await seed({ title: "C", hostVisible: true, ...W2 });
    expect((await items(await lookup("hank", [a.id, b.id, c.id]))).map((i) => i.title)).toEqual(["A", "B", "C"]);
    expect(kit.fake.resolves).toHaveLength(1);
    expect([...(kit.fake.resolves[0]!.body as { ids: string[] }).ids].sort()).toEqual(["w1", "w2"]);
  });
});

describe("fail closed", () => {
  it("host resolver down: the host-reader items are absent, the creator's and participant's stay", async () => {
    const hosted = await seed({ title: "Hosted", creatorUserId: "someone-else", hostVisible: true, ...W1 });
    const mine = await seed({ title: "Mine", hostVisible: true, ...W1 });
    const invited = await seed({ title: "Invited", creatorUserId: "someone-else", hostVisible: true, ...W1, participants: { create: [{ userId: "hank", addedBy: "x" }] } });
    kit.fake.mode.resolve = { status: 503 };
    const res = await lookup("hank", [hosted.id, invited.id]);
    expect(res.status).toBe(200);
    expect(await items(res)).toEqual([{ id: invited.id, title: "Invited" }]);
    kit.fake.mode.resolve = { status: 503 };
    expect(await items(await lookup("creator", [mine.id, hosted.id]))).toEqual([{ id: mine.id, title: "Mine" }]);
  });

  it("a host that answers garbage grants nothing", async () => {
    const hosted = await seed({ title: "Hosted", hostVisible: true, ...W1 });
    kit.fake.mode.resolve = { status: 200, body: { nonsense: true } } as never;
    expect(await items(await lookup("hank", [hosted.id]))).toEqual([]);
  });

  it("auth down: a host reader is withheld (no meetings:access known), the creator still gets the title", async () => {
    const hosted = await seed({ title: "Hosted", creatorUserId: "someone-else", hostVisible: true, ...W1 });
    const mine = await seed({ title: "Mine" });
    kit.setAuthDown(true);
    const res = await lookup("creator", [hosted.id, mine.id]);
    expect(res.status).toBe(200);
    expect(await items(res)).toEqual([{ id: mine.id, title: "Mine" }]);
    expect(kit.fake.resolves).toHaveLength(0);
  });
});

describe("the request", () => {
  it("50 ids are fine; 51 are a 422", async () => {
    const m = await seed({ title: "One" });
    const fifty = [m.id, ...Array.from({ length: 49 }, (_, i) => `x${i}`)];
    const ok = await lookup("creator", fifty);
    expect(ok.status).toBe(200);
    expect(await items(ok)).toEqual([{ id: m.id, title: "One" }]);
    const res = await lookup("creator", [...fifty, "one-more"]);
    expect(res.status).toBe(422);
    expect(((await res.json()) as { items?: unknown }).items).toBeUndefined();
  });

  it.each([
    ["no ids", []],
    ["an empty id", [""]],
    ["an overlong id", ["x".repeat(65)]],
    ["a non-string id", [1]],
    ["not an array", "abc"],
  ])("%s is a 422", async (_name, ids) => {
    expect((await lookup("creator", ids)).status).toBe(422);
  });

  it("a body with another key, or none, is a 422", async () => {
    expect((await kit.call("creator", "POST", "/meetings/lookup", { ids: ["a"], extra: 1 })).status).toBe(422);
    expect((await kit.call("creator", "POST", "/meetings/lookup", {})).status).toBe(422);
  });

  it("is 401 without a token, and a 404 like an unknown path while the switch is off", async () => {
    expect((await lookup(null, ["a"])).status).toBe(401);
    setCalendarSwitchForTests(false);
    expect((await lookup("creator", ["a"])).status).toBe(404);
  });

  it("never logs an id or a title", async () => {
    const m = await seed({ title: "Do not log me", hostVisible: true, ...W1 });
    await lookup("hank", [m.id, "other-id"]);
    kit.fake.mode.resolve = { status: 503 };
    await lookup("hank", [m.id]);
    const lines = logs.flatMap((s) => s.mock.calls.map((call: unknown[]) => call.map(String).join(" "))).join("\n");
    expect(lines).not.toContain("Do not log me");
    expect(lines).not.toContain(m.id);
    expect(lines).not.toContain("other-id");
  });
});
