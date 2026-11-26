import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createKit, type Kit } from "../test-support/routeKit";

// specs/20261126-meeting-scheduling T29 (AC-8.2, AC-8.3, AC-8.4, AC-8.6, AC-8.7, A5, A10): `GET /calendar/v1/events` over the
// real app, the real database and the in-memory fake calendar (no network).

const kit: Kit = await createKit();
// after createKit: the guards must be imported under the auth mocks (test-support/testAuth.ts)
const { setCalendarSwitchForTests } = await import("./featureSwitch");
const { createCalendarAccess, setCalendarAccessForTests } = await import("./access");
const { createFakeGoogleCalendar } = await import("./fakeGoogleCalendar");
const { CalendarError } = await import("./calendarClient");
type Fake = ReturnType<typeof createFakeGoogleCalendar>;

/** The kit signs every token as `<sub>@x.test`. */
const DOMAIN = "x.test";
const email = (sub: string) => `${sub}@${DOMAIN}`;

const FROM = "2026-12-07T00:00:00Z";
const TO = "2026-12-14T00:00:00Z";

let fake: Fake;
let warns: ReturnType<typeof spyOn>;
let spies: ReturnType<typeof spyOn>[];

function install(options: { pageSize?: number; domains?: string[] } = {}): void {
  fake = createFakeGoogleCalendar(options.pageSize !== undefined ? { windowPageSize: options.pageSize } : {});
  setCalendarAccessForTests(createCalendarAccess({ client: fake, domains: options.domains ?? [DOMAIN] }));
}

beforeAll(() => setCalendarSwitchForTests(true));
afterAll(() => {
  setCalendarSwitchForTests(null);
  setCalendarAccessForTests(null);
});

beforeEach(async () => {
  setCalendarSwitchForTests(true);
  await kit.reset();
  install();
  kit.grant("creator", "access");
  kit.grant("pat", "access");
  kit.grant("hank", "access");
  kit.grant("stranger", "access");
  kit.grant("nora"); // no meetings:access
  kit.fake.setEntity("widget", "w1", { title: "Widget one", href: "/testhost/widgets/w1", hostVisible: true });
  warns = spyOn(console, "warn").mockImplementation(() => {});
  spies = [warns, spyOn(console, "error").mockImplementation(() => {}), spyOn(console, "log").mockImplementation(() => {})];
});
afterEach(() => spies.forEach((s) => s.mockRestore()));

/** The `console.warn` lines so far. */
const warned = (): string[] => (warns.mock.calls as unknown[][]).map((call) => String(call[0]));

const get = (who: string | null, from = FROM, to = TO) =>
  kit.call(who, "GET", `/calendar/v1/events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);

interface EventsBody {
  google: string;
  events: { id: string; title: string; start: string; end: string; allDay: boolean; declined: boolean; operai: { meetingId: string; host: Record<string, unknown> | null } | null }[];
  operaiMeetings: { id: string; title: string; role: string; plannedStart: string | null; plannedEnd: string | null; scheduled: boolean }[];
}
const body = async (res: Response) => (await res.json()) as EventsBody;

const at = (day: number, hour: number, minute = 0) => new Date(Date.UTC(2026, 11, day, hour, minute)).toISOString().replace(".000Z", "Z");
const timed = (day: number, hour: number, hours = 1) => ({ start: { dateTime: at(day, hour) }, end: { dateTime: at(day, hour + hours) } });

let n = 0;
const ids = (prefix = "ev") => `${prefix}${String(++n).padStart(5, "0")}`;

/** A scheduled meeting of `creator` planned for Dec `day`, with its Google event id. */
function scheduled(day: number, over: Record<string, unknown> = {}, event: Record<string, unknown> = {}) {
  return kit.seedScheduled(
    { startsAt: new Date(at(day, 9)), plannedEndsAt: new Date(at(day, 10)), ...over },
    { googleEventId: ids("mtg"), ...event },
  );
}
const eventIdOf = async (meetingId: string) => (await kit.db.calendarEvent.findUniqueOrThrow({ where: { meetingId } })).googleEventId;

describe("the caller's own events (AC-8.2, AC-8.4)", () => {
  it("lists the primary calendar of the caller with title and time, and asks Google as the caller only", async () => {
    const a = ids();
    const b = ids();
    fake.seedEvent(email("creator"), { id: a, summary: "Standup", ...timed(8, 9) });
    fake.seedEvent(email("creator"), { id: b, summary: "Lunch", ...timed(9, 12) });
    fake.seedEvent(email("pat"), { id: ids(), summary: "Pat's secret", ...timed(8, 9) });

    const res = await get("creator");
    expect(res.status).toBe(200);
    const answer = await body(res);
    expect(answer.google).toBe("ok");
    expect(answer.events).toEqual([
      { id: a, title: "Standup", start: at(8, 9), end: at(8, 10), allDay: false, declined: false, operai: null },
      { id: b, title: "Lunch", start: at(9, 12), end: at(9, 13), allDay: false, declined: false, operai: null },
    ]);
    expect(JSON.stringify(answer)).not.toContain("secret");

    // every fake call is the caller's `primary`, nothing else
    expect(fake.calls.length).toBeGreaterThan(0);
    for (const call of fake.calls) {
      expect(call.method).toBe("listWindow");
      expect(call.subject).toBe(email("creator"));
      expect(call.calendarId).toBe("primary");
      expect(call.timeMin).toBe(FROM);
      expect(call.timeMax).toBe(TO);
    }
  });

  it("an event with no title has an empty one, and a title is not trimmed or reworded", async () => {
    const a = ids();
    const b = ids();
    fake.seedEvent(email("creator"), { id: a, ...timed(8, 9) });
    fake.seedEvent(email("creator"), { id: b, summary: "  Odd  title ", ...timed(8, 11) });
    const answer = await body(await get("creator"));
    expect(answer.events.map((e) => e.title)).toEqual(["", "  Odd  title "]);
  });

  it("the period is the one asked, with an offset spelling too", async () => {
    fake.seedEvent(email("creator"), { id: ids(), summary: "Inside", ...timed(8, 9) });
    fake.seedEvent(email("creator"), { id: ids(), summary: "Outside", ...timed(20, 9) });
    const answer = await body(await get("creator", "2026-12-07T01:00:00+01:00", "2026-12-14T01:00:00+01:00"));
    expect(answer.events.map((e) => e.title)).toEqual(["Inside"]);
  });

  it("a self-declined event is declined: true, the others are not", async () => {
    const declined = ids();
    const accepted = ids();
    fake.seedEvent(email("creator"), { id: declined, summary: "Skip it", ...timed(8, 9), attendees: [{ email: email("creator") }, { email: "boss@welld.ch" }] });
    fake.simulateRespond(email("creator"), declined, email("creator"), "declined");
    fake.seedEvent(email("creator"), { id: accepted, summary: "Go", ...timed(8, 11), attendees: [{ email: email("creator") }, { email: "boss@welld.ch" }] });
    fake.simulateRespond(email("creator"), accepted, "boss@welld.ch", "declined"); // somebody else's answer says nothing about the caller

    const answer = await body(await get("creator"));
    expect(answer.events.map((e) => [e.title, e.declined])).toEqual([
      ["Skip it", true],
      ["Go", false],
    ]);
  });

  it("working-location entries are absent; out-of-office and focus time are present (A10)", async () => {
    fake.seedEvent(email("creator"), { id: ids(), summary: "Home", ...timed(8, 0, 24), eventType: "workingLocation" });
    fake.seedAllDayEvent(email("creator"), { id: ids(), summary: "Office", startDate: "2026-12-09", endDate: "2026-12-10", eventType: "workingLocation" });
    fake.seedEvent(email("creator"), { id: ids(), summary: "Away", ...timed(8, 9), eventType: "outOfOffice" });
    fake.seedEvent(email("creator"), { id: ids(), summary: "Deep work", ...timed(8, 13), eventType: "focusTime" });
    fake.seedEvent(email("creator"), { id: ids(), summary: "Normal", ...timed(8, 15), eventType: "default" });

    const answer = await body(await get("creator"));
    expect(answer.events.map((e) => e.title)).toEqual(["Away", "Deep work", "Normal"]);
  });

  it("an all-day event is allDay: true with its dates (the end is exclusive, as in Google)", async () => {
    const a = ids();
    fake.seedAllDayEvent(email("creator"), { id: a, summary: "Holiday", startDate: "2026-12-08", endDate: "2026-12-10" });
    fake.seedEvent(email("creator"), { id: ids(), summary: "Call", ...timed(8, 9) });
    const answer = await body(await get("creator"));
    expect(answer.events.find((e) => e.id === a)).toEqual({ id: a, title: "Holiday", start: "2026-12-08", end: "2026-12-10", allDay: true, declined: false, operai: null });
    expect(answer.events.find((e) => e.title === "Call")?.allDay).toBe(false);
  });

  it("an event carries exactly the documented members (no attendee, location, description or property leaks)", async () => {
    fake.seedEvent(email("creator"), { id: ids(), summary: "Plain", ...timed(8, 9), attendees: [{ email: email("creator") }, { email: "someone@elsewhere.example", displayName: "Someone" }] });
    const answer = await body(await get("creator"));
    expect(Object.keys(answer).sort()).toEqual(["events", "google", "operaiMeetings"]);
    expect(Object.keys(answer.events[0]!).sort()).toEqual(["allDay", "declined", "end", "id", "operai", "start", "title"]);
    expect(JSON.stringify(answer)).not.toContain("elsewhere");
  });

  it("is empty and still 200 for an empty period", async () => {
    expect(await body(await get("creator"))).toEqual({ google: "ok", events: [], operaiMeetings: [] });
  });
});

describe("the Operai join (AC-8.3)", () => {
  it("an event of a meeting the caller can open has operai { meetingId, host }; the creator, a participant and a host reader all can", async () => {
    const mine = await scheduled(8, { title: "Mine", hostVisible: false });
    const shared = await scheduled(9, { title: "Shared", hostVisible: false, participants: { create: [{ userId: "pat", addedBy: "creator" }] } });
    const hosted = await scheduled(10, { title: "Hosted", hostVisible: true });
    const mineId = await eventIdOf(mine.id);
    const sharedId = await eventIdOf(shared.id);
    const hostedId = await eventIdOf(hosted.id);

    // the creator's copy and the invitee's copy of the same event carry the same id: the join is by id alone
    fake.seedEvent(email("creator"), { id: mineId, summary: "Mine (in Google)", ...timed(8, 9) });
    fake.seedEvent(email("creator"), { id: sharedId, summary: "Shared", ...timed(9, 9) });
    fake.seedEvent(email("pat"), { id: sharedId, summary: "Shared", ...timed(9, 9) });
    fake.seedEvent(email("hank"), { id: hostedId, summary: "Hosted", ...timed(10, 9) });

    const widget = { app: "testhost", entityType: "widget", entityId: "w1", state: "open", title: "Widget one", href: "/testhost/widgets/w1" };

    const asCreator = await body(await get("creator"));
    expect(asCreator.events.find((e) => e.id === mineId)?.operai).toEqual({ meetingId: mine.id, host: widget });
    expect(asCreator.events.find((e) => e.id === sharedId)?.operai).toEqual({ meetingId: shared.id, host: widget });

    expect((await body(await get("pat"))).events.find((e) => e.id === sharedId)?.operai).toEqual({ meetingId: shared.id, host: widget });
    expect((await body(await get("hank"))).events.find((e) => e.id === hostedId)?.operai).toEqual({ meetingId: hosted.id, host: widget });
  });

  it("a meeting without a host has operai.host null", async () => {
    const m = await scheduled(8, { hostApp: null, hostEntityType: null, hostEntityId: null });
    const eid = await eventIdOf(m.id);
    fake.seedEvent(email("creator"), { id: eid, summary: "Free", ...timed(8, 9) });
    expect((await body(await get("creator"))).events[0]?.operai).toEqual({ meetingId: m.id, host: null });
  });

  it("a meeting the caller cannot open is an ordinary event, otherwise identical", async () => {
    const hidden = await scheduled(8, { title: "Secret meeting", hostVisible: false });
    const hiddenId = await eventIdOf(hidden.id);
    const ordinaryId = ids();

    // `stranger` holds meetings:access and sits on the same event id in their own calendar, but cannot open the meeting;
    // `hank` is a host reader of the widget, but the meeting is not host-visible
    for (const who of ["stranger", "hank"]) {
      fake.seedEvent(email(who), { id: hiddenId, summary: "Standup", ...timed(8, 9) });
      fake.seedEvent(email(who), { id: ordinaryId, summary: "Standup", ...timed(8, 9) });
      const answer = await body(await get(who));
      const [one, other] = [answer.events.find((e) => e.id === hiddenId)!, answer.events.find((e) => e.id === ordinaryId)!];
      expect(one.operai).toBeNull();
      expect({ ...one, id: "x" }).toEqual({ ...other, id: "x" });
      expect(JSON.stringify(answer)).not.toContain("Secret meeting");
      expect(JSON.stringify(answer)).not.toContain(hidden.id);
    }
  });

  it("a host reader of a host-visible meeting loses the hint when the host no longer opens it for them, or cannot answer (fail closed)", async () => {
    const m = await scheduled(8, { hostVisible: true });
    const eid = await eventIdOf(m.id);
    fake.seedEvent(email("hank"), { id: eid, summary: "Hosted", ...timed(8, 9) });
    expect((await body(await get("hank"))).events[0]?.operai?.meetingId).toBe(m.id);

    kit.fake.setEntity("widget", "w1", { title: "Widget one", href: "/testhost/widgets/w1", state: "closed" });
    expect((await body(await get("hank"))).events[0]?.operai).toBeNull();
  });

  it("an unrelated event whose id matches nothing is ordinary, and the join asks the host once per host type", async () => {
    const a = await scheduled(8, { hostVisible: true });
    const b = await scheduled(9, { hostVisible: true });
    fake.seedEvent(email("hank"), { id: await eventIdOf(a.id), summary: "A", ...timed(8, 9) });
    fake.seedEvent(email("hank"), { id: await eventIdOf(b.id), summary: "B", ...timed(9, 9) });
    fake.seedEvent(email("hank"), { id: ids(), summary: "C", ...timed(10, 9) });
    kit.fake.resolves.length = 0;
    const answer = await body(await get("hank"));
    expect(answer.events.map((e) => e.operai !== null)).toEqual([true, true, false]);
    // one resolve for the candidates, one more to label the opened rows' hosts: never one per event
    expect(kit.fake.resolves.length).toBeLessThanOrEqual(2);
  });
});

describe("the caller's scheduled meetings of the period (AC-8.6)", () => {
  it("lists the caller's own scheduled meetings of the period, creator or participant, and nobody else's", async () => {
    const mine = await scheduled(8, { title: "Mine" });
    const shared = await scheduled(9, { title: "Shared", creatorUserId: "pat", participants: { create: [{ userId: "creator", addedBy: "pat" }] } });
    await scheduled(10, { title: "Not mine", creatorUserId: "stranger" });
    await scheduled(20, { title: "Next fortnight" });
    await scheduled(8, { title: "Called off", status: "cancelled", cancelledAt: new Date(), cancelledVia: "creator" });
    await kit.db.meeting.create({ data: { title: "Unscheduled", format: "online", startsAt: new Date(at(8, 14)), language: "en", source: "recorded", creatorUserId: "creator" } });

    const answer = await body(await get("creator"));
    expect(answer.operaiMeetings.map((m) => [m.id, m.role, m.scheduled])).toEqual([
      [mine.id, "creator", true],
      [shared.id, "participant", true],
    ]);
    expect(answer.operaiMeetings[0]).toMatchObject({ title: "Mine", plannedStart: new Date(at(8, 9)).toISOString(), plannedEnd: new Date(at(8, 10)).toISOString() });
  });

  it("includes a meeting that overlaps the period's edges, and excludes one that ends exactly at its start", async () => {
    const before = await scheduled(6, { title: "Ends at start", startsAt: new Date("2026-12-06T23:00:00Z"), plannedEndsAt: new Date(FROM) });
    const across = await scheduled(6, { title: "Crosses start", startsAt: new Date("2026-12-06T23:30:00Z"), plannedEndsAt: new Date("2026-12-07T00:30:00Z") });
    const atEnd = await scheduled(14, { title: "Starts at end", startsAt: new Date(TO), plannedEndsAt: new Date("2026-12-14T01:00:00Z") });
    const last = await scheduled(13, { title: "Last", startsAt: new Date("2026-12-13T23:00:00Z"), plannedEndsAt: new Date("2026-12-14T00:30:00Z") });
    const titles = (await body(await get("creator"))).operaiMeetings.map((m) => m.title);
    expect(titles).toEqual(["Crosses start", "Last"]);
    expect([before.id, atEnd.id]).not.toContain(across.id);
  });

  it("Google unavailable: google 'unavailable', events [], and the scheduled meetings still listed", async () => {
    const m = await scheduled(8, { title: "Planned" });
    fake.seedEvent(email("creator"), { id: ids(), summary: "Hidden by the outage", ...timed(8, 9) });
    fake.inject("listWindow", "unavailable");
    const res = await get("creator");
    expect(res.status).toBe(200);
    const answer = await body(res);
    expect(answer.google).toBe("unavailable");
    expect(answer.events).toEqual([]);
    expect(answer.operaiMeetings.map((x) => x.id)).toEqual([m.id]);
  });

  it("Google refusing is 'unavailable' too, logged with its status only", async () => {
    const m = await scheduled(8);
    fake.inject("listWindow", "refused");
    const answer = await body(await get("creator"));
    expect(answer).toMatchObject({ google: "unavailable", events: [] });
    expect(answer.operaiMeetings.map((x) => x.id)).toEqual([m.id]);
    const lines = warned();
    expect(lines.filter((l) => l.includes("window_refused"))).toHaveLength(1);
  });

  it("not available for the account: google 'not_available' with the same list", async () => {
    const m = await scheduled(8);
    fake.inject("listWindow", "not_available");
    const answer = await body(await get("creator"));
    expect(answer.google).toBe("not_available");
    expect(answer.events).toEqual([]);
    expect(answer.operaiMeetings.map((x) => x.id)).toEqual([m.id]);
  });

  it("a failure on a later page discards the pages already read: one state, not half of one", async () => {
    fake = createFakeGoogleCalendar({ windowPageSize: 2 });
    let calls = 0;
    const flaky = {
      ...fake,
      listWindow: async (subject: string, input: Parameters<Fake["listWindow"]>[1]) => {
        calls += 1;
        if (calls === 2) throw new CalendarError("unavailable");
        return fake.listWindow(subject, input);
      },
    };
    setCalendarAccessForTests(createCalendarAccess({ client: flaky, domains: [DOMAIN] }));
    for (let i = 0; i < 5; i++) fake.seedEvent(email("creator"), { id: ids(), summary: `E${i}`, ...timed(8, 8 + i) });
    const first = await body(await get("creator"));
    expect(first).toMatchObject({ google: "unavailable", events: [] });
    expect(calls).toBe(2);
    // the next request is served normally again
    const second = await body(await get("creator"));
    expect(second.google).toBe("ok");
    expect(second.events).toHaveLength(5);
  });

  it("an out-of-domain caller is 'not_available' and Google is never called", async () => {
    install({ domains: ["welld.ch"] }); // the kit's callers are @x.test
    const m = await scheduled(8);
    fake.seedEvent(email("creator"), { id: ids(), summary: "Never read", ...timed(8, 9) });
    const answer = await body(await get("creator"));
    expect(answer).toMatchObject({ google: "not_available", events: [] });
    expect(answer.operaiMeetings.map((x) => x.id)).toEqual([m.id]);
    expect(fake.calls).toHaveLength(0);
  });
});

describe("paging (plan: at most 4 pages, 1 000 items)", () => {
  it("reads page after page up to four, in order", async () => {
    install({ pageSize: 2 });
    for (let i = 0; i < 7; i++) fake.seedEvent(email("creator"), { id: ids(), summary: `E${i}`, ...timed(8, 8 + i) });
    const answer = await body(await get("creator"));
    expect(answer.events.map((e) => e.title)).toEqual(["E0", "E1", "E2", "E3", "E4", "E5", "E6"]);
    expect(fake.callsOf("listWindow")).toHaveLength(4);
    expect(warned().filter((l) => l.includes("window_truncated"))).toHaveLength(0);
  });

  it("more than four pages: the first four, a fifth token ignored and one closed-code log line", async () => {
    install({ pageSize: 2 });
    for (let i = 0; i < 12; i++) fake.seedEvent(email("creator"), { id: ids(), summary: `Private title ${i}`, ...timed(8, 8 + i) });
    const answer = await body(await get("creator"));
    expect(answer.google).toBe("ok");
    expect(answer.events).toHaveLength(8);
    expect(fake.callsOf("listWindow")).toHaveLength(4);
    const lines = warned();
    expect(lines.filter((l) => l.includes("window_truncated"))).toHaveLength(1);
    expect(lines.join("\n")).not.toContain("Private title");
    expect(lines.join("\n")).not.toContain("@");
  });

  it("with Google's own page size, 1 100 events give the first 1 000", async () => {
    for (let i = 0; i < 1_100; i++) {
      const hour = Math.floor(i / 60);
      fake.seedEvent(email("creator"), { id: ids("bulk"), summary: `B${i}`, start: { dateTime: at(8, hour, i % 60) }, end: { dateTime: at(8, hour, (i % 60) + 1) } });
    }
    const answer = await body(await get("creator"));
    expect(answer.events).toHaveLength(1_000);
    expect(fake.callsOf("listWindow")).toHaveLength(4);
    expect(warned().filter((l) => l.includes("window_truncated"))).toHaveLength(1);
  });

  it("the filter applies after the cap: working locations take a slot but are never shown", async () => {
    install({ pageSize: 2 });
    for (let i = 0; i < 4; i++) fake.seedEvent(email("creator"), { id: ids(), summary: `WL${i}`, ...timed(8, 1 + i), eventType: "workingLocation" });
    fake.seedEvent(email("creator"), { id: ids(), summary: "Real", ...timed(9, 9) });
    const answer = await body(await get("creator"));
    expect(answer.events.map((e) => e.title)).toEqual(["Real"]);
  });
});

describe("the period and the guards", () => {
  it("exactly 8 days is allowed; more is 422 and Google is not called", async () => {
    expect((await get("creator", "2026-12-07T00:00:00Z", "2026-12-15T00:00:00Z")).status).toBe(200);
    const before = fake.calls.length;
    const res = await get("creator", "2026-12-07T00:00:00Z", "2026-12-15T00:00:01Z");
    expect(res.status).toBe(422);
    expect(((await res.json()) as { field: string }).field).toBe("to");
    expect(fake.calls.length).toBe(before);
  });

  it("an empty, reversed, unparsable, offset-less or missing period is 422", async () => {
    expect((await get("creator", TO, FROM)).status).toBe(422);
    expect((await get("creator", FROM, FROM)).status).toBe(422);
    expect((await get("creator", "yesterday", TO)).status).toBe(422);
    expect((await get("creator", "2026-12-07T00:00:00", TO)).status).toBe(422);
    expect((await get("creator", "2026-12-07", TO)).status).toBe(422);
    expect((await get("creator", "2026-13-40T00:00:00Z", TO)).status).toBe(422);
    expect((await kit.call("creator", "GET", "/calendar/v1/events")).status).toBe(422);
    expect((await kit.call("creator", "GET", `/calendar/v1/events?from=${FROM}`)).status).toBe(422);
    expect(fake.calls).toHaveLength(0);
  });

  it("answers 404 while the calendar is switched off, 401 without a token, 403 without meetings:access", async () => {
    expect((await get(null)).status).toBe(401);
    const forbidden = await get("nora");
    expect(forbidden.status).toBe(403);
    expect(((await forbidden.json()) as { code: string }).code).toBe("meetings_access_required");
    setCalendarSwitchForTests(false);
    expect((await get("creator")).status).toBe(404);
    expect((await get(null)).status).toBe(404);
    expect(fake.calls).toHaveLength(0);
  });

  it("503 when auth cannot say who the caller is, with no Google call", async () => {
    kit.setAuthDown(true);
    expect((await get("creator")).status).toBe(503);
    expect(fake.calls).toHaveLength(0);
  });

  it("past 30 a minute: 429 with Retry-After, per caller", async () => {
    install(); // fresh windows on the real clock
    for (let i = 0; i < 30; i++) expect((await get("creator")).status).toBe(200);
    const limited = await get("creator");
    expect(limited.status).toBe(429);
    const wait = Number(limited.headers.get("Retry-After"));
    expect(Number.isInteger(wait)).toBe(true);
    expect(wait).toBeGreaterThanOrEqual(1);
    expect(wait).toBeLessThanOrEqual(60);
    expect(((await limited.json()) as { code: string }).code).toBe("rate_limited");
    expect(fake.callsOf("listWindow")).toHaveLength(30);
    // someone else is not held up by it
    expect((await get("pat")).status).toBe(200);
  });
});
