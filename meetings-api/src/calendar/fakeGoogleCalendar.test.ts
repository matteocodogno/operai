import { describe, expect, test } from "bun:test";
import { CalendarError, CALENDAR_ERROR_CODES, type InsertEventInput } from "./calendarClient";
import { createFakeGoogleCalendar } from "./fakeGoogleCalendar";
import type { WindowEvent } from "./calendarClient";

const ORG = "anna@welld.ch";
const GUEST = "bruno@welld.it";

const insertInput = (id: string, over: Partial<InsertEventInput> = {}): InsertEventInput => ({
  id,
  summary: "Kick-off",
  description: "notice\n\nhttps://operai.welld.io/my-meetings/m/m1",
  start: { dateTime: "2026-12-01T09:00:00Z", timeZone: "Europe/Zurich" },
  end: { dateTime: "2026-12-01T10:00:00Z", timeZone: "Europe/Zurich" },
  attendees: [{ email: ORG }, { email: GUEST, displayName: "Bruno" }],
  guestsCanInviteOthers: false,
  guestsCanModify: false,
  extendedProperties: { private: { operaiMeetingId: "m1" } },
  sendUpdates: "all",
  ...over,
});

const failure = async (p: Promise<unknown>): Promise<CalendarError> => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(CalendarError);
    return e as CalendarError;
  }
  throw new Error("expected the call to fail");
};

const ID1 = "opaaaaaaaa01";
const WINDOW = { timeMin: "2026-12-01T00:00:00Z", timeMax: "2026-12-08T00:00:00Z" };
const ID2 = "opaaaaaaaa02";

describe("closed error set", () => {
  test("the four codes and no message text", () => {
    expect([...CALENDAR_ERROR_CODES]).toEqual(["not_available", "refused", "changed", "unavailable"]);
    const e = new CalendarError("refused", 409);
    expect(e.message).toBe("calendar call failed: refused (HTTP 409)");
    expect(e.isDuplicate).toBe(true);
    expect(new CalendarError("refused", 410).isGone).toBe(true);
    expect(new CalendarError("unavailable").isGone).toBe(false);
  });
});

describe("insert", () => {
  test("a second insert of the same id is 409 duplicate, even after the event was deleted", async () => {
    const g = createFakeGoogleCalendar();
    await g.insertEvent(ORG, insertInput(ID1));
    const dup = await failure(g.insertEvent(ORG, insertInput(ID1)));
    expect(dup.code).toBe("refused");
    expect(dup.status).toBe(409);
    expect(dup.isDuplicate).toBe(true);
    await g.deleteEvent(ORG, ID1, "all");
    expect((await failure(g.insertEvent(ORG, insertInput(ID1)))).status).toBe(409);
    // another subject's calendar is another namespace
    await g.insertEvent("carla@welld.ch", insertInput(ID1));
  });

  test("ids outside Google's alphabet, and an end that is not after the start, are refused", async () => {
    const g = createFakeGoogleCalendar();
    for (const id of ["abcd", "UPPERCASE01", "has-dash-001", "wxyzwxyz01"]) {
      expect((await failure(g.insertEvent(ORG, insertInput(id)))).status).toBe(400);
    }
    const flat = insertInput(ID1, { end: { dateTime: "2026-12-01T09:00:00Z" } });
    expect((await failure(g.insertEvent(ORG, flat))).code).toBe("refused");
    expect(g.eventsOf(ORG)).toEqual([]);
  });

  test("the organiser is marked, guests need an answer, an online event gets a Meet request, in person none", async () => {
    const g = createFakeGoogleCalendar();
    const online = await g.insertEvent(ORG, insertInput(ID1, { conference: { requestId: "m1-1", type: "hangoutsMeet" } }));
    expect(online.conferenceData?.createRequest?.status.statusCode).toBe("success");
    const stored = g.eventOf(ORG, ID1)!;
    expect(stored.attendees).toEqual([
      { email: ORG, organizer: true, self: true, responseStatus: "accepted" },
      { email: GUEST, displayName: "Bruno", responseStatus: "needsAction" },
    ]);
    expect(stored.conferenceData?.entryPoints?.[0]?.uri).toContain(ID1);
    const inPerson = await g.insertEvent(ORG, insertInput(ID2));
    expect(inPerson.conferenceData).toBeUndefined();
    expect(g.eventOf(ORG, ID2)?.conferenceData).toBeUndefined();
  });

  test("returns copies: changing what was returned or read never changes the calendar", async () => {
    const g = createFakeGoogleCalendar();
    await g.insertEvent(ORG, insertInput(ID1));
    const got = await g.getEvent(ORG, ID1);
    (got.attendees as unknown as { responseStatus?: string }[])[1]!.responseStatus = "accepted";
    expect(g.eventOf(ORG, ID1)?.attendees?.[1]?.responseStatus).toBe("needsAction");
  });
});

describe("etag and updated", () => {
  test("every write bumps both, monotonically, even on a clock that stands still", async () => {
    const g = createFakeGoogleCalendar({ now: () => Date.UTC(2026, 10, 26, 9) });
    const seen: { etag: string; updated: string }[] = [];
    seen.push(await g.insertEvent(ORG, insertInput(ID1)));
    seen.push(await g.patchEvent(ORG, ID1, { summary: "B", sendUpdates: "all" }));
    seen.push(await g.patchEvent(ORG, ID1, { summary: "C", sendUpdates: "all" }));
    g.simulateEdit(ORG, ID1, { summary: "D" });
    seen.push(g.eventOf(ORG, ID1)!);
    g.simulateRespond(ORG, ID1, GUEST, "accepted");
    seen.push(g.eventOf(ORG, ID1)!);
    expect(new Set(seen.map((s) => s.etag)).size).toBe(seen.length);
    const times = seen.map((s) => Date.parse(s.updated));
    for (let i = 1; i < times.length; i++) expect(times[i]!).toBeGreaterThan(times[i - 1]!);
  });

  test("an advancing injectable clock is followed", async () => {
    let t = Date.UTC(2026, 10, 26, 9);
    const g = createFakeGoogleCalendar({ now: () => t });
    await g.insertEvent(ORG, insertInput(ID1));
    t += 60_000;
    const r = await g.patchEvent(ORG, ID1, { summary: "later", sendUpdates: "all" });
    expect(r.updated).toBe("2026-11-26T09:01:00.000Z");
  });

  test("is deterministic: two fakes given the same calls hand out the same etags and times", async () => {
    const run = async () => {
      const g = createFakeGoogleCalendar();
      const a = await g.insertEvent(ORG, insertInput(ID1));
      const b = await g.patchEvent(ORG, ID1, { summary: "x", sendUpdates: "all" });
      return [a, b];
    };
    expect(await run()).toEqual(await run());
  });

  test("reads do not bump", async () => {
    const g = createFakeGoogleCalendar();
    const w = await g.insertEvent(ORG, insertInput(ID1));
    const r = await g.getEvent(ORG, ID1);
    await g.listEvents(ORG, {});
    expect(r.etag).toBe(w.etag);
    expect(g.eventOf(ORG, ID1)?.updated).toBe(w.updated);
  });
});

describe("patch", () => {
  test("a stale If-Match is `changed` and writes nothing; the current one applies", async () => {
    const g = createFakeGoogleCalendar();
    const first = await g.insertEvent(ORG, insertInput(ID1));
    g.simulateEdit(ORG, ID1, { summary: "edited in Google" });
    const err = await failure(g.patchEvent(ORG, ID1, { summary: "mine", ifMatch: first.etag, sendUpdates: "all" }));
    expect(err.code).toBe("changed");
    expect(err.status).toBe(412);
    expect(g.eventOf(ORG, ID1)?.summary).toBe("edited in Google");
    const current = g.eventOf(ORG, ID1)!.etag;
    await g.patchEvent(ORG, ID1, { summary: "mine", ifMatch: current, sendUpdates: "all" });
    expect(g.eventOf(ORG, ID1)?.summary).toBe("mine");
  });

  test("keys left out are kept; attendees are replaced as a set and answers of those still invited survive", async () => {
    const g = createFakeGoogleCalendar();
    await g.insertEvent(ORG, insertInput(ID1));
    g.simulateRespond(ORG, ID1, GUEST.toUpperCase(), "declined");
    await g.patchEvent(ORG, ID1, { attendees: [{ email: ORG }, { email: GUEST }, { email: "carla@welld.ch" }], sendUpdates: "all" });
    const e = g.eventOf(ORG, ID1)!;
    expect(e.summary).toBe("Kick-off");
    expect(e.attendees?.map((a) => [a.email, a.responseStatus])).toEqual([
      [ORG, "accepted"],
      [GUEST, "declined"],
      ["carla@welld.ch", "needsAction"],
    ]);
    await g.patchEvent(ORG, ID1, { attendees: [{ email: ORG }], sendUpdates: "all" });
    expect(g.eventOf(ORG, ID1)?.attendees?.map((a) => a.email)).toEqual([ORG]);
  });

  test("conference data is added with a request, kept for the same request id, and removed with null", async () => {
    const g = createFakeGoogleCalendar();
    await g.insertEvent(ORG, insertInput(ID1));
    const added = await g.patchEvent(ORG, ID1, { conference: { requestId: "m1-2", type: "hangoutsMeet" }, sendUpdates: "all" });
    expect(added.conferenceData?.createRequest?.requestId).toBe("m1-2");
    const uri = g.eventOf(ORG, ID1)?.conferenceData?.entryPoints?.[0]?.uri;
    await g.patchEvent(ORG, ID1, { conference: { requestId: "m1-2", type: "hangoutsMeet" }, sendUpdates: "all" });
    expect(g.eventOf(ORG, ID1)?.conferenceData?.entryPoints?.[0]?.uri).toBe(uri);
    await g.patchEvent(ORG, ID1, { conference: null, sendUpdates: "all" });
    expect(g.eventOf(ORG, ID1)?.conferenceData).toBeUndefined();
  });

  test("a window that would end before it starts is refused and nothing changes; unknown 404, deleted 410", async () => {
    const g = createFakeGoogleCalendar();
    await g.insertEvent(ORG, insertInput(ID1));
    const before = g.eventOf(ORG, ID1);
    expect((await failure(g.patchEvent(ORG, ID1, { end: { dateTime: "2026-12-01T08:00:00Z" }, sendUpdates: "all" }))).status).toBe(400);
    expect(g.eventOf(ORG, ID1)).toEqual(before);
    expect((await failure(g.patchEvent(ORG, "opzzzzzzz9", { summary: "x", sendUpdates: "all" }))).status).toBe(404);
    await g.deleteEvent(ORG, ID1, "all");
    expect((await failure(g.patchEvent(ORG, ID1, { summary: "x", sendUpdates: "all" }))).status).toBe(410);
  });
});

describe("get and delete", () => {
  test("404 for an id never seen, 410 for a deleted one, for get and for a second delete", async () => {
    const g = createFakeGoogleCalendar();
    expect((await failure(g.getEvent(ORG, ID1))).isGone).toBe(true);
    expect((await failure(g.getEvent(ORG, ID1))).status).toBe(404);
    await g.insertEvent(ORG, insertInput(ID1));
    await g.deleteEvent(ORG, ID1, "all");
    expect((await failure(g.getEvent(ORG, ID1))).status).toBe(410);
    expect((await failure(g.deleteEvent(ORG, ID1, "all"))).status).toBe(410);
    expect((await failure(g.deleteEvent(ORG, "opzzzzzzz9", "all"))).status).toBe(404);
  });

  test("the tombstone keeps no content", async () => {
    const g = createFakeGoogleCalendar();
    await g.insertEvent(ORG, insertInput(ID1));
    await g.deleteEvent(ORG, ID1, "all");
    const t = g.eventOf(ORG, ID1)!;
    expect(t.status).toBe("cancelled");
    expect(t.summary).toBeUndefined();
    expect(t.attendees).toBeUndefined();
  });
});

describe("list, sync tokens and 410", () => {
  const setup = async () => {
    const g = createFakeGoogleCalendar();
    await g.insertEvent(ORG, insertInput(ID1));
    await g.insertEvent(ORG, insertInput(ID2));
    return g;
  };

  test("a full list ends with a token; with it only what changed since is returned", async () => {
    const g = await setup();
    const full = await g.listEvents(ORG, {});
    expect(full.items.map((i) => i.id)).toEqual([ID1, ID2]);
    expect(full.nextPageToken).toBeUndefined();
    const token = full.nextSyncToken!;
    const none = await g.listEvents(ORG, { syncToken: token });
    expect(none.items).toEqual([]);
    expect(none.nextSyncToken).toBe(token);

    await g.patchEvent(ORG, ID2, { summary: "changed", sendUpdates: "all" });
    g.simulateRespond(ORG, ID1, GUEST, "tentative");
    const delta = await g.listEvents(ORG, { syncToken: token });
    expect(delta.items.map((i) => i.id)).toEqual([ID2, ID1]);
    expect(delta.nextSyncToken).not.toBe(token);
    expect((await g.listEvents(ORG, { syncToken: delta.nextSyncToken! })).items).toEqual([]);
  });

  test("an event changed twice is reported once, as it is now", async () => {
    const g = await setup();
    const token = (await g.listEvents(ORG, {})).nextSyncToken!;
    await g.patchEvent(ORG, ID1, { summary: "one", sendUpdates: "all" });
    await g.patchEvent(ORG, ID1, { summary: "two", sendUpdates: "all" });
    const delta = await g.listEvents(ORG, { syncToken: token });
    expect(delta.items.map((i) => i.summary)).toEqual(["two"]);
  });

  test("showDeleted adds the cancelled ones to a full list; a sync token always reports them", async () => {
    const g = await setup();
    const token = (await g.listEvents(ORG, {})).nextSyncToken!;
    await g.deleteEvent(ORG, ID1, "all");
    expect((await g.listEvents(ORG, {})).items.map((i) => i.id)).toEqual([ID2]);
    const withDeleted = await g.listEvents(ORG, { showDeleted: true });
    expect(withDeleted.items.map((i) => [i.id, i.status])).toEqual([
      [ID2, "confirmed"],
      [ID1, "cancelled"],
    ]);
    const delta = await g.listEvents(ORG, { syncToken: token });
    expect(delta.items.map((i) => [i.id, i.status])).toEqual([[ID1, "cancelled"]]);
    expect((await g.listEvents(ORG, { syncToken: token, showDeleted: true })).items).toHaveLength(1);
    // Google refuses showDeleted=false together with a sync token
    expect((await failure(g.listEvents(ORG, { syncToken: token, showDeleted: false }))).status).toBe(400);
  });

  test("an invalidated, a malformed and a future token are 410", async () => {
    const g = await setup();
    const token = (await g.listEvents(ORG, {})).nextSyncToken!;
    g.invalidateSyncTokens(ORG);
    const gone = await failure(g.listEvents(ORG, { syncToken: token }));
    expect(gone.code).toBe("refused");
    expect(gone.status).toBe(410);
    expect(gone.isGone).toBe(true);
    expect((await failure(g.listEvents(ORG, { syncToken: "garbage" }))).status).toBe(410);
    expect((await failure(g.listEvents(ORG, { syncToken: "sync.0.999" }))).status).toBe(410);
    // a fresh full list gives a token that works again
    const fresh = (await g.listEvents(ORG, {})).nextSyncToken!;
    expect((await g.listEvents(ORG, { syncToken: fresh })).items).toEqual([]);
  });

  test("pages: maxResults splits, the sync token comes only with the last page, a change between pages is not lost", async () => {
    const g = createFakeGoogleCalendar();
    const ids = ["opaaaaaa001", "opaaaaaa002", "opaaaaaa003", "opaaaaaa004", "opaaaaaa005"];
    for (const id of ids) await g.insertEvent(ORG, insertInput(id));
    const p1 = await g.listEvents(ORG, { maxResults: 2 });
    expect(p1.items.map((i) => i.id)).toEqual(ids.slice(0, 2));
    expect(p1.nextSyncToken).toBeUndefined();
    await g.patchEvent(ORG, ids[4]!, { summary: "during the listing", sendUpdates: "all" });
    const p2 = await g.listEvents(ORG, { maxResults: 2, pageToken: p1.nextPageToken! });
    expect(p2.items.map((i) => i.id)).toEqual(ids.slice(2, 4));
    // the listing is a snapshot: the change made meanwhile is not in it, and the token it ends with reports it
    expect(p2.nextPageToken).toBeUndefined();
    const delta = await g.listEvents(ORG, { syncToken: p2.nextSyncToken! });
    expect(delta.items.map((i) => [i.id, i.summary])).toEqual([[ids[4]!, "during the listing"]]);
  });

  test("paging a sync delta keeps its token semantics", async () => {
    const g = createFakeGoogleCalendar();
    const ids = ["opaaaaaa001", "opaaaaaa002", "opaaaaaa003"];
    for (const id of ids) await g.insertEvent(ORG, insertInput(id));
    const token = (await g.listEvents(ORG, {})).nextSyncToken!;
    for (const id of ids) await g.patchEvent(ORG, id, { summary: "x", sendUpdates: "all" });
    const p1 = await g.listEvents(ORG, { syncToken: token, maxResults: 2 });
    expect(p1.items).toHaveLength(2);
    const p2 = await g.listEvents(ORG, { syncToken: token, maxResults: 2, pageToken: p1.nextPageToken! });
    expect(p2.items.map((i) => i.id)).toEqual([ids[2]!]);
    expect(p2.nextSyncToken).toBeDefined();
  });

  test("a bad page size or page token is refused; a page token of an invalidated epoch is 410", async () => {
    const g = await setup();
    expect((await failure(g.listEvents(ORG, { maxResults: 0 }))).status).toBe(400);
    expect((await failure(g.listEvents(ORG, { maxResults: 2501 }))).status).toBe(400);
    expect((await failure(g.listEvents(ORG, { pageToken: "nope" }))).status).toBe(400);
    const p1 = await g.listEvents(ORG, { maxResults: 1 });
    g.invalidateSyncTokens(ORG);
    expect((await failure(g.listEvents(ORG, { pageToken: p1.nextPageToken! }))).status).toBe(410);
  });
});

describe("recurrence and Google-side edits", () => {
  test("an event can be made recurring; it is a change like any other", async () => {
    const g = createFakeGoogleCalendar();
    await g.insertEvent(ORG, insertInput(ID1));
    const token = (await g.listEvents(ORG, {})).nextSyncToken!;
    const before = g.eventOf(ORG, ID1)!;
    g.makeRecurring(ORG, ID1);
    const after = g.eventOf(ORG, ID1)!;
    expect(after.recurrence).toEqual(["RRULE:FREQ=WEEKLY;COUNT=10"]);
    expect(after.etag).not.toBe(before.etag);
    expect((await g.listEvents(ORG, { syncToken: token })).items[0]?.recurrence).toHaveLength(1);
    g.makeRecurring(ORG, ID1, "RRULE:FREQ=DAILY");
    expect(g.eventOf(ORG, ID1)?.recurrence).toEqual(["RRULE:FREQ=DAILY"]);
  });

  test("a recurring event's get and list return `recurrence`; an instance returns `recurringEventId` in both", async () => {
    const g = createFakeGoogleCalendar();
    await g.insertEvent(ORG, insertInput(ID1));
    expect((await g.getEvent(ORG, ID1)).recurrence).toBeUndefined();
    const token = (await g.listEvents(ORG, {})).nextSyncToken!;
    g.makeRecurring(ORG, ID1, "RRULE:FREQ=WEEKLY;COUNT=3");
    const got = await g.getEvent(ORG, ID1);
    expect(got.recurrence).toEqual(["RRULE:FREQ=WEEKLY;COUNT=3"]);
    expect(got.recurringEventId).toBeUndefined();

    const instance = g.addInstance(ORG, ID1, { dateTime: "2026-12-08T09:00:00Z" }, { dateTime: "2026-12-08T10:00:00Z" });
    expect(instance.id).toBe(`${ID1}_20261208T090000Z`);
    expect(instance.recurringEventId).toBe(ID1);
    expect(instance.recurrence).toBeUndefined();
    const gotInstance = await g.getEvent(ORG, instance.id);
    expect(gotInstance.recurringEventId).toBe(ID1);
    expect(gotInstance.extendedProperties?.private?.["operaiMeetingId"]).toBe("m1");

    const listed = await g.listEvents(ORG, { syncToken: token });
    expect(listed.items.map((i) => [i.id, i.recurrence, i.recurringEventId])).toEqual([
      [ID1, ["RRULE:FREQ=WEEKLY;COUNT=3"], undefined],
      [instance.id, undefined, ID1],
    ]);
    const full = await g.listEvents(ORG, {});
    expect(full.items.find((i) => i.id === ID1)?.recurrence).toHaveLength(1);
    expect(full.items.find((i) => i.id === instance.id)?.recurringEventId).toBe(ID1);
  });

  test("an instance needs a recurring parent", async () => {
    const g = createFakeGoogleCalendar();
    await g.insertEvent(ORG, insertInput(ID1));
    expect(() => g.addInstance(ORG, ID1, { dateTime: "2026-12-08T09:00:00Z" }, { dateTime: "2026-12-08T10:00:00Z" })).toThrow();
  });

  test("a guest that was not invited cannot answer; an unknown event cannot be simulated on", async () => {
    const g = createFakeGoogleCalendar();
    await g.insertEvent(ORG, insertInput(ID1));
    expect(() => g.simulateRespond(ORG, ID1, "stranger@x.test", "accepted")).toThrow();
    expect(() => g.simulateEdit(ORG, "opzzzzzzz9", { summary: "x" })).toThrow(CalendarError);
  });

  test("simulateDelete leaves a tombstone the sync reports", async () => {
    const g = createFakeGoogleCalendar();
    await g.insertEvent(ORG, insertInput(ID1));
    const token = (await g.listEvents(ORG, {})).nextSyncToken!;
    g.simulateDelete(ORG, ID1);
    expect((await g.listEvents(ORG, { syncToken: token })).items.map((i) => [i.id, i.status])).toEqual([[ID1, "cancelled"]]);
  });
});

describe("watch and stop", () => {
  const watch = { id: "11111111-1111-4111-8111-111111111111", address: "https://meetings.example.test/google/calendar/v1/notifications", token: "t0k3n", ttlSeconds: 604800 };

  test("watch returns a resource id and an expiration from the clock; stop needs both ids and the subject", async () => {
    const now = Date.UTC(2026, 10, 26, 9);
    const g = createFakeGoogleCalendar({ now: () => now });
    const w = await g.watchEvents(ORG, watch);
    expect(w.id).toBe(watch.id);
    expect(w.expiration).toBe(now + 604_800_000);
    expect(g.channels(ORG)).toHaveLength(1);
    expect((await failure(g.stopChannel(ORG, { id: watch.id, resourceId: "other" }))).status).toBe(404);
    expect((await failure(g.stopChannel("carla@welld.ch", { id: watch.id, resourceId: w.resourceId }))).status).toBe(404);
    await g.stopChannel(ORG, { id: watch.id, resourceId: w.resourceId });
    expect(g.channels()).toEqual([]);
    expect((await failure(g.stopChannel(ORG, { id: watch.id, resourceId: w.resourceId }))).code).toBe("refused");
  });

  test("a channel id is used once; resource ids differ; a bad ttl is refused", async () => {
    const g = createFakeGoogleCalendar();
    const a = await g.watchEvents(ORG, watch);
    expect((await failure(g.watchEvents(ORG, watch))).code).toBe("refused");
    const b = await g.watchEvents(ORG, { ...watch, id: "22222222-2222-4222-8222-222222222222" });
    expect(b.resourceId).not.toBe(a.resourceId);
    expect((await failure(g.watchEvents(ORG, { ...watch, id: "33333333-3333-4333-8333-333333333333", ttlSeconds: 0 }))).status).toBe(400);
  });
});

describe("freeBusy", () => {
  const window = { timeMin: "2026-12-01T00:00:00Z", timeMax: "2026-12-02T00:00:00Z" };

  test("busy intervals are clipped to the window and merged, cancelled events are free", async () => {
    const g = createFakeGoogleCalendar();
    g.seedEvent(GUEST, { id: "opfb000001", start: { dateTime: "2026-11-30T23:00:00Z" }, end: { dateTime: "2026-12-01T01:00:00Z" } });
    g.seedEvent(GUEST, { id: "opfb000002", start: { dateTime: "2026-12-01T10:00:00Z" }, end: { dateTime: "2026-12-01T11:00:00Z" } });
    g.seedEvent(GUEST, { id: "opfb000003", start: { dateTime: "2026-12-01T10:30:00Z" }, end: { dateTime: "2026-12-01T12:00:00Z" } });
    g.seedEvent(GUEST, { id: "opfb000004", start: { dateTime: "2026-12-01T15:00:00Z" }, end: { dateTime: "2026-12-01T16:00:00Z" } });
    g.simulateDelete(GUEST, "opfb000004");
    g.seedEvent(GUEST, { id: "opfb000005", start: { dateTime: "2026-12-05T10:00:00Z" }, end: { dateTime: "2026-12-05T11:00:00Z" } });
    const r = await g.freeBusy(ORG, { ...window, calendars: [GUEST, "nobody@welld.ch"] });
    expect(r.calendars[GUEST]).toEqual({
      busy: [
        { start: "2026-12-01T00:00:00.000Z", end: "2026-12-01T01:00:00.000Z" },
        { start: "2026-12-01T10:00:00.000Z", end: "2026-12-01T12:00:00.000Z" },
      ],
    });
    expect(r.calendars["nobody@welld.ch"]).toEqual({ busy: [] });
  });

  test("an event made through the client is busy time on its organiser's calendar", async () => {
    const g = createFakeGoogleCalendar();
    await g.insertEvent(ORG, insertInput(ID1));
    const r = await g.freeBusy(GUEST, { ...window, calendars: [ORG.toUpperCase()] });
    expect(r.calendars[ORG.toUpperCase()]?.busy).toEqual([{ start: "2026-12-01T09:00:00.000Z", end: "2026-12-01T10:00:00.000Z" }]);
  });

  test("a calendar that cannot be read has errors[] and no busy time, the others are unaffected", async () => {
    const g = createFakeGoogleCalendar();
    g.seedEvent(ORG, { id: "opfb000001", start: { dateTime: "2026-12-01T10:00:00Z" }, end: { dateTime: "2026-12-01T11:00:00Z" } });
    g.failFreeBusyFor(GUEST, "notFound");
    const r = await g.freeBusy(ORG, { ...window, calendars: [GUEST, ORG] });
    expect(r.calendars[GUEST]).toEqual({ busy: [], errors: [{ domain: "global", reason: "notFound" }] });
    expect(r.calendars[ORG]?.busy).toHaveLength(1);
    g.failFreeBusyFor(GUEST, null);
    expect((await g.freeBusy(ORG, { ...window, calendars: [GUEST] })).calendars[GUEST]).toEqual({ busy: [] });
  });

  test("a bad window or an empty / oversized calendar list is refused", async () => {
    const g = createFakeGoogleCalendar();
    expect((await failure(g.freeBusy(ORG, { timeMin: window.timeMax, timeMax: window.timeMin, calendars: [GUEST] }))).status).toBe(400);
    expect((await failure(g.freeBusy(ORG, { ...window, calendars: [] }))).status).toBe(400);
    expect((await failure(g.freeBusy(ORG, { ...window, calendars: Array.from({ length: 51 }, (_, i) => `u${i}@welld.ch`) }))).status).toBe(400);
  });
});

describe("failure injection", () => {
  test.each([
    ["unavailable", "unavailable"],
    ["refused", "refused"],
    ["not_available", "not_available"],
    ["412", "changed"],
  ] as const)("%s fires once on the named method, writes nothing, and the next call succeeds", async (injected, code) => {
    const g = createFakeGoogleCalendar();
    g.inject("insertEvent", injected);
    const err = await failure(g.insertEvent(ORG, insertInput(ID1)));
    expect(err.code).toBe(code);
    expect(err.message).not.toContain("welld");
    expect(g.eventOf(ORG, ID1)).toBeUndefined();
    await g.insertEvent(ORG, insertInput(ID1));
    expect(g.eventOf(ORG, ID1)).toBeDefined();
  });

  test("committed-then-timeout: the write lands, the call throws unavailable with a timeout reason", async () => {
    const g = createFakeGoogleCalendar();
    g.inject("insertEvent", "committed-then-timeout");
    const err = await failure(g.insertEvent(ORG, insertInput(ID1)));
    expect(err.code).toBe("unavailable");
    expect(err.reason).toBe("timeout");
    expect(err.status).toBeUndefined();
    expect(g.eventOf(ORG, ID1)?.summary).toBe("Kick-off");
    // a retry with the same id is the 409 the plan resolves with events.get
    expect((await failure(g.insertEvent(ORG, insertInput(ID1)))).isDuplicate).toBe(true);
    expect((await g.getEvent(ORG, ID1)).extendedProperties?.private?.["operaiMeetingId"]).toBe("m1");
  });

  test("committed-then-timeout on patch and delete lands the change too", async () => {
    const g = createFakeGoogleCalendar();
    await g.insertEvent(ORG, insertInput(ID1));
    g.inject("patchEvent", "committed-then-timeout");
    await failure(g.patchEvent(ORG, ID1, { summary: "landed", sendUpdates: "all" }));
    expect(g.eventOf(ORG, ID1)?.summary).toBe("landed");
    g.inject("deleteEvent", "committed-then-timeout");
    await failure(g.deleteEvent(ORG, ID1, "all"));
    expect(g.eventOf(ORG, ID1)?.status).toBe("cancelled");
  });

  test("an injection is per method: other methods are untouched and it waits for its method", async () => {
    const g = createFakeGoogleCalendar();
    g.inject("patchEvent", "unavailable");
    await g.insertEvent(ORG, insertInput(ID1));
    await g.getEvent(ORG, ID1);
    expect((await failure(g.patchEvent(ORG, ID1, { summary: "x", sendUpdates: "all" }))).code).toBe("unavailable");
    await g.patchEvent(ORG, ID1, { summary: "x", sendUpdates: "all" });
  });

  test("injections queue in order, one per call", async () => {
    const g = createFakeGoogleCalendar();
    g.inject("getEvent", "unavailable");
    g.inject("getEvent", "refused");
    await g.insertEvent(ORG, insertInput(ID1));
    expect((await failure(g.getEvent(ORG, ID1))).code).toBe("unavailable");
    expect((await failure(g.getEvent(ORG, ID1))).code).toBe("refused");
    expect((await g.getEvent(ORG, ID1)).id).toBe(ID1);
  });

  test("an injection naming a subject fires only for that subject", async () => {
    const g = createFakeGoogleCalendar();
    g.inject("insertEvent", "not_available", "CARLA@welld.ch");
    await g.insertEvent(ORG, insertInput(ID1));
    expect((await failure(g.insertEvent("carla@welld.ch", insertInput(ID1)))).code).toBe("not_available");
    await g.insertEvent("carla@welld.ch", insertInput(ID1));
  });

  test("every method can be injected (including the reads, watch, stop and freeBusy)", async () => {
    const g = createFakeGoogleCalendar();
    const w = await g.watchEvents(ORG, { id: "44444444-4444-4444-8444-444444444444", address: "https://x.test/h", token: "t", ttlSeconds: 60 });
    await g.insertEvent(ORG, insertInput(ID1));
    const calls: [Parameters<typeof g.inject>[0], () => Promise<unknown>][] = [
      ["insertEvent", () => g.insertEvent(ORG, insertInput(ID2))],
      ["getEvent", () => g.getEvent(ORG, ID1)],
      ["patchEvent", () => g.patchEvent(ORG, ID1, { sendUpdates: "all" })],
      ["deleteEvent", () => g.deleteEvent(ORG, ID1, "all")],
      ["listEvents", () => g.listEvents(ORG, {})],
      ["listWindow", () => g.listWindow(ORG, WINDOW)],
      ["watchEvents", () => g.watchEvents(ORG, { id: "55555555-5555-4555-8555-555555555555", address: "https://x.test/h", token: "t", ttlSeconds: 60 })],
      ["stopChannel", () => g.stopChannel(ORG, { id: w.id, resourceId: w.resourceId })],
      ["freeBusy", () => g.freeBusy(ORG, { timeMin: "2026-12-01T00:00:00Z", timeMax: "2026-12-02T00:00:00Z", calendars: [GUEST] })],
    ];
    for (const [method, run] of calls) {
      g.inject(method, "unavailable");
      expect((await failure(run())).code).toBe("unavailable");
    }
    // none of the failed calls changed anything
    expect(g.eventOf(ORG, ID1)?.status).toBe("confirmed");
    expect(g.channels(ORG)).toHaveLength(1);
    for (const [, run] of calls) await run();
  });
});

describe("call log", () => {
  test("every call, failed ones included, is recorded with its subject (lower-cased) and calendar id", async () => {
    const g = createFakeGoogleCalendar();
    await g.insertEvent("Anna@Welld.CH", insertInput(ID1));
    g.inject("getEvent", "unavailable");
    await failure(g.getEvent(ORG, ID1));
    await g.patchEvent(ORG, ID1, { summary: "x", ifMatch: g.eventOf(ORG, ID1)!.etag, sendUpdates: "none" });
    await g.listEvents(ORG, { syncToken: "sync.0.0" });
    await g.freeBusy(ORG, { timeMin: "2026-12-01T00:00:00Z", timeMax: "2026-12-02T00:00:00Z", calendars: [GUEST] });
    await failure(g.deleteEvent(ORG, "opzzzzzzz9", "all"));

    expect(g.calls.map((c) => c.method)).toEqual(["insertEvent", "getEvent", "patchEvent", "listEvents", "freeBusy", "deleteEvent"]);
    expect(g.calls.map((c) => c.n)).toEqual([1, 2, 3, 4, 5, 6]);
    for (const c of g.calls) {
      expect(c.subject).toBe(ORG);
      expect(c.calendarId).toBe("primary");
    }
    expect(g.calls[0]).toMatchObject({ eventId: ID1, sendUpdates: "all" });
    expect(g.calls[1]).toMatchObject({ injected: "unavailable" });
    expect(g.calls[2]).toMatchObject({ sendUpdates: "none" });
    expect(g.calls[2]?.ifMatch).toStartWith('"fake-');
    expect(g.calls[3]?.syncToken).toBe("sync.0.0");
    expect(g.calls[4]?.calendars).toEqual([GUEST]);
    expect(g.callsOf("deleteEvent")).toHaveLength(1);
  });

  test("a call without a subject is not_available and is not a Google call that could have been made", async () => {
    const g = createFakeGoogleCalendar();
    expect((await failure(g.insertEvent("  ", insertInput(ID1)))).code).toBe("not_available");
    expect(g.calls).toEqual([]);
  });

  test("simulated Google-side changes are not calls", async () => {
    const g = createFakeGoogleCalendar();
    g.seedEvent(ORG, { id: "opseed0001", start: { dateTime: "2026-12-01T09:00:00Z" }, end: { dateTime: "2026-12-01T10:00:00Z" } });
    g.simulateEdit(ORG, "opseed0001", { summary: "x" });
    expect(g.calls).toEqual([]);
  });
});

// ─── listWindow: the Calendar page's read ────────────────────────────────────────────────────────────────────────────

describe("listWindow", () => {
  const at = (day: number, hour = 9, minute = 0) => `2026-12-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00Z`;
  const win = (fromDay: number, toDay: number, extra: { pageToken?: string } = {}) => ({ timeMin: at(fromDay, 0), timeMax: at(toDay, 0), ...extra });
  const seed = (g: ReturnType<typeof createFakeGoogleCalendar>, id: string, day: number, over: { summary?: string; hours?: number; eventType?: string } = {}) =>
    g.seedEvent(ORG, {
      id,
      ...(over.summary !== undefined ? { summary: over.summary } : {}),
      start: { dateTime: at(day) },
      end: { dateTime: at(day, 9 + (over.hours ?? 1)) },
      ...(over.eventType !== undefined ? { eventType: over.eventType } : {}),
    });
  const ids = (items: readonly WindowEvent[]) => items.map((e) => e.id);
  /** A weekly event, Tuesdays 09:00-10:00 UTC from 2026-12-01. */
  const weekly = async (g: ReturnType<typeof createFakeGoogleCalendar>, rule?: string) => {
    await g.insertEvent(ORG, insertInput(ID1));
    g.makeRecurring(ORG, ID1, rule);
  };

  test("a weekly recurring event is one instance per week inside [timeMin, timeMax) and nothing outside it", async () => {
    const g = createFakeGoogleCalendar();
    await weekly(g, "RRULE:FREQ=WEEKLY");
    const { items, nextPageToken } = await g.listWindow(ORG, win(2, 23));
    // 8, 15 and 22 December at 09:00 (the 1st is before the window, the 29th after it)
    expect(ids(items)).toEqual([`${ID1}_20261208T090000Z`, `${ID1}_20261215T090000Z`, `${ID1}_20261222T090000Z`]);
    expect(items.map((e) => e.start.dateTime)).toEqual([at(8), at(15), at(22)]);
    expect(items.map((e) => e.end.dateTime)).toEqual([at(8, 10), at(15, 10), at(22, 10)]);
    for (const item of items) {
      expect(item).toMatchObject({ status: "confirmed", summary: "Kick-off" });
      // the recurring event itself (the master) is never listed with singleEvents=true
      expect(item.id).not.toBe(ID1);
    }
    expect(nextPageToken).toBeUndefined();
    // the instances are not stored: the calendar still holds the one master
    expect(g.eventsOf(ORG)).toHaveLength(1);
  });

  test("the window is half-open on the instance's own span: an instance ending at timeMin or starting at timeMax is out", async () => {
    const g = createFakeGoogleCalendar();
    await weekly(g, "RRULE:FREQ=WEEKLY");
    const idsIn = async (timeMin: string, timeMax: string) => ids((await g.listWindow(ORG, { timeMin, timeMax })).items);
    expect(await idsIn(at(8, 9), at(15, 9))).toEqual([`${ID1}_20261208T090000Z`]); // starts at timeMin: in; the 15th starts at timeMax: out
    expect(await idsIn(at(8, 10), at(15, 9))).toEqual([]); // ends exactly at timeMin: out
    expect(await idsIn(at(8, 9, 59), at(15, 9, 1))).toEqual([`${ID1}_20261208T090000Z`, `${ID1}_20261215T090000Z`]); // overlaps either edge: in
    // an offset window means the same instants
    expect(ids((await g.listWindow(ORG, { timeMin: "2026-12-08T10:00:00+01:00", timeMax: "2026-12-08T10:30:00+01:00" })).items)).toEqual([`${ID1}_20261208T090000Z`]);
  });

  test("COUNT and UNTIL end the series, INTERVAL skips weeks, DAILY repeats daily; the master's own occurrence counts", async () => {
    const g = createFakeGoogleCalendar();
    await weekly(g, "RRULE:FREQ=WEEKLY;COUNT=3");
    // 1, 8, 15 December: three occurrences, then none
    expect(ids((await g.listWindow(ORG, win(1, 31))).items)).toEqual([`${ID1}_20261201T090000Z`, `${ID1}_20261208T090000Z`, `${ID1}_20261215T090000Z`]);
    expect((await g.listWindow(ORG, { timeMin: "2027-01-01T00:00:00Z", timeMax: "2027-03-01T00:00:00Z" })).items).toEqual([]);

    const u = createFakeGoogleCalendar();
    await weekly(u, "RRULE:FREQ=WEEKLY;UNTIL=20261215T090000Z");
    expect(ids((await u.listWindow(ORG, win(1, 31))).items)).toEqual([`${ID1}_20261201T090000Z`, `${ID1}_20261208T090000Z`, `${ID1}_20261215T090000Z`]);
    const d = createFakeGoogleCalendar();
    await weekly(d, "RRULE:FREQ=WEEKLY;UNTIL=20261215");
    expect((await d.listWindow(ORG, win(1, 31))).items).toHaveLength(3);

    const i = createFakeGoogleCalendar();
    await weekly(i, "RRULE:FREQ=WEEKLY;INTERVAL=2");
    expect(ids((await i.listWindow(ORG, win(1, 31))).items)).toEqual([`${ID1}_20261201T090000Z`, `${ID1}_20261215T090000Z`, `${ID1}_20261229T090000Z`]);

    const daily = createFakeGoogleCalendar();
    await weekly(daily, "RRULE:FREQ=DAILY");
    expect((await daily.listWindow(ORG, win(3, 6))).items.map((e) => e.start.dateTime)).toEqual([at(3), at(4), at(5)]);
    // a window long after the first occurrence still finds its instances
    expect((await daily.listWindow(ORG, { timeMin: "2031-03-04T00:00:00Z", timeMax: "2031-03-06T00:00:00Z" })).items).toHaveLength(2);
  });

  test("a rule the fake does not expand is a test-setup error (a plain Error, not a Google failure)", async () => {
    for (const rule of ["RRULE:FREQ=MONTHLY", "RRULE:FREQ=WEEKLY;BYDAY=MO,WE", "RRULE:FREQ=WEEKLY;COUNT=2;UNTIL=20261231", "RRULE:FREQ=WEEKLY;INTERVAL=0", "EXDATE:20261208", "garbage"]) {
      const g = createFakeGoogleCalendar();
      await weekly(g, rule);
      const error = await g.listWindow(ORG, WINDOW).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(CalendarError);
    }
  });

  test("ordered by start, whatever the order they were made in; recurring instances interleave with one-off events", async () => {
    const g = createFakeGoogleCalendar();
    seed(g, "opccccccc03", 9);
    await weekly(g, "RRULE:FREQ=WEEKLY");
    seed(g, "opccccccc01", 2);
    seed(g, "opccccccc02", 8, { hours: 3 }); // starts with the instance of the 8th: same start, ordered by id
    const { items } = await g.listWindow(ORG, win(1, 15));
    // 8 December: the instance (id opaaaaaaaa01_…) and opccccccc02 start together, so the id decides
    expect(ids(items)).toEqual([`${ID1}_20261201T090000Z`, "opccccccc01", `${ID1}_20261208T090000Z`, "opccccccc02", "opccccccc03"]);
    const starts = items.map((e) => Date.parse(e.start.dateTime!));
    expect(starts).toEqual([...starts].sort((x, y) => x - y));
  });

  test("never a cancelled event: a deleted one, a deleted instance, a deleted series, and an instance moved out of the window", async () => {
    const g = createFakeGoogleCalendar();
    seed(g, "opddddddd01", 2);
    seed(g, "opddddddd02", 3);
    await weekly(g, "RRULE:FREQ=WEEKLY;COUNT=4");
    expect(ids((await g.listWindow(ORG, win(1, 31))).items)).toHaveLength(6);

    g.simulateDelete(ORG, "opddddddd01");
    await g.deleteEvent(ORG, "opddddddd02", "all");
    // an instance Google reports (addInstance) and then the person deletes
    const instance = g.addInstance(ORG, ID1, { dateTime: at(8) }, { dateTime: at(8, 10) });
    g.simulateDelete(ORG, instance.id);
    // and one moved to January: gone from December, present in its new place
    const moved = g.addInstance(ORG, ID1, { dateTime: at(15) }, { dateTime: at(15, 10) });
    g.simulateEdit(ORG, moved.id, { start: { dateTime: "2027-01-05T09:00:00Z" }, end: { dateTime: "2027-01-05T10:00:00Z" } });
    const december = (await g.listWindow(ORG, win(1, 31))).items;
    expect(ids(december)).toEqual([`${ID1}_20261201T090000Z`, `${ID1}_20261222T090000Z`]);
    expect(ids((await g.listWindow(ORG, { timeMin: "2027-01-01T00:00:00Z", timeMax: "2027-02-01T00:00:00Z" })).items)).toEqual([moved.id]);
    // ... while sync still sees the tombstones
    expect((await g.listEvents(ORG, { showDeleted: true })).items.filter((e) => e.status === "cancelled")).toHaveLength(3);

    g.simulateDelete(ORG, ID1);
    expect((await g.listWindow(ORG, { timeMin: "2026-12-01T00:00:00Z", timeMax: "2027-02-01T00:00:00Z" })).items).toEqual([]);
  });

  test("an edited instance replaces the computed one of the same id (new time, same id); an answer to the series shows on the computed ones", async () => {
    const g = createFakeGoogleCalendar();
    await weekly(g, "RRULE:FREQ=WEEKLY");
    const instance = g.addInstance(ORG, ID1, { dateTime: at(8) }, { dateTime: at(8, 10) });
    g.simulateEdit(ORG, instance.id, { summary: "Moved", start: { dateTime: at(9, 11) }, end: { dateTime: at(9, 12) } });
    const { items } = await g.listWindow(ORG, win(2, 16));
    expect(items.map((e) => [e.id, e.summary, e.start.dateTime])).toEqual([
      [instance.id, "Moved", at(9, 11)],
      [`${ID1}_20261215T090000Z`, "Kick-off", at(15)],
    ]);
    // an answer to the series reaches the computed instances; an instance Google already reported (`addInstance`) keeps its own copy
    g.simulateRespond(ORG, ID1, ORG, "declined");
    expect((await g.listWindow(ORG, win(2, 16))).items.map((e) => e.selfResponse)).toEqual(["accepted", "declined"]);
  });

  test("selfResponse is the subject's own attendee entry (`declined` kept, the event still listed); no entry, none; nobody else's data", async () => {
    const g = createFakeGoogleCalendar();
    await g.insertEvent(ORG, insertInput(ID1, { start: { dateTime: at(2) }, end: { dateTime: at(2, 10) } })); // ORG and GUEST invited
    g.seedEvent(ORG, { id: "opeeeeeee01", summary: "Lunch", start: { dateTime: at(3) }, end: { dateTime: at(3, 10) } }); // no attendees at all
    g.simulateRespond(ORG, ID1, GUEST, "declined");
    let { items } = await g.listWindow(ORG, WINDOW);
    // the guest's answer is not the caller's
    expect(items.map((e) => [e.id, e.selfResponse])).toEqual([[ID1, "accepted"], ["opeeeeeee01", undefined]]);

    g.simulateRespond(ORG, ID1, ORG, "declined");
    items = (await g.listWindow(ORG, WINDOW)).items;
    expect(items[0]).toMatchObject({ id: ID1, selfResponse: "declined" });
    for (const [k, v] of [["tentative", "tentative"], ["needsAction", "needsAction"]] as const) {
      g.simulateRespond(ORG, ID1, ORG, k);
      expect((await g.listWindow(ORG, WINDOW)).items[0]?.selfResponse).toBe(v);
    }
    // nothing but the known keys: no attendees, no address, no description, no private properties
    const everything = JSON.stringify((await g.listWindow(ORG, WINDOW)).items);
    for (const leaked of [GUEST, "Bruno", "attendees", "description", "extendedProperties", "operaiMeetingId", "welld.io", "notice"]) expect(everything).not.toContain(leaked);
    expect(items.every((e) => Object.keys(e).every((k) => ["id", "status", "summary", "start", "end", "eventType", "selfResponse"].includes(k)))).toBe(true);
  });

  test("summary is absent (not empty) when the event has none; eventType is passed through", async () => {
    const g = createFakeGoogleCalendar();
    seed(g, "opfffffff01", 2, { eventType: "outOfOffice" });
    seed(g, "opfffffff02", 3, { summary: "Focus", eventType: "focusTime" });
    seed(g, "opfffffff03", 4, { summary: "Home", eventType: "workingLocation" });
    seed(g, "opfffffff04", 5);
    const { items } = await g.listWindow(ORG, WINDOW);
    expect(items[0]).not.toHaveProperty("summary");
    expect(items.map((e) => e.eventType)).toEqual(["outOfOffice", "focusTime", "workingLocation", undefined]);
    expect(items[3]).not.toHaveProperty("eventType");
    // the sync's view of an event carries neither the type nor the all-day dates: listEvents is unchanged
    const synced = (await g.listEvents(ORG, {})).items;
    for (const e of synced) expect(Object.keys(e).sort()).toEqual(["etag", "id", "start", "end", "status", "updated", ...(e.summary !== undefined ? ["summary"] : [])].sort());
  });

  test("an all-day event is `start.date` / `end.date` (end exclusive); a recurring all-day one gives one date per instance; the sync sees no instant", async () => {
    const g = createFakeGoogleCalendar();
    g.seedAllDayEvent(ORG, { id: "opggggggg01", summary: "Holiday", startDate: "2026-12-04", endDate: "2026-12-06", eventType: "outOfOffice" });
    const { items } = await g.listWindow(ORG, WINDOW);
    expect(items).toEqual([{ id: "opggggggg01", status: "confirmed", summary: "Holiday", start: { date: "2026-12-04" }, end: { date: "2026-12-06" }, eventType: "outOfOffice" }]);
    expect(items[0]!.start).not.toHaveProperty("dateTime");
    // end is exclusive: a window starting on the end date does not include it; one starting the day before does
    expect((await g.listWindow(ORG, { timeMin: "2026-12-06T00:00:00Z", timeMax: "2026-12-07T00:00:00Z" })).items).toEqual([]);
    expect((await g.listWindow(ORG, { timeMin: "2026-12-05T12:00:00Z", timeMax: "2026-12-07T00:00:00Z" })).items).toHaveLength(1);
    // the sync reads it with no start and end, as the real adapter maps an all-day item
    const synced = await g.getEvent(ORG, "opggggggg01");
    expect(synced.start).toBeUndefined();
    expect(synced.end).toBeUndefined();
    expect(synced).not.toHaveProperty("eventType");
    expect(synced).not.toHaveProperty("allDay");

    g.seedAllDayEvent(ORG, { id: "opggggggg02", summary: "Daily thing", startDate: "2026-12-01", endDate: "2026-12-02" });
    g.makeRecurring(ORG, "opggggggg02", "RRULE:FREQ=DAILY;COUNT=3");
    const recurring = (await g.listWindow(ORG, win(1, 8))).items.filter((e) => e.summary === "Daily thing");
    expect(recurring.map((e) => [e.id, e.start.date, e.end.date])).toEqual([
      ["opggggggg02_20261201", "2026-12-01", "2026-12-02"],
      ["opggggggg02_20261202", "2026-12-02", "2026-12-03"],
      ["opggggggg02_20261203", "2026-12-03", "2026-12-04"],
    ]);
    // a deleted all-day event is gone
    g.simulateDelete(ORG, "opggggggg01");
    expect((await g.listWindow(ORG, WINDOW)).items.map((e) => e.id)).not.toContain("opggggggg01");
    expect(() => g.seedAllDayEvent(ORG, { id: "opggggggg03", startDate: "2026-12-05", endDate: "2026-12-05" })).toThrow();
    expect(() => g.seedAllDayEvent(ORG, { id: "opggggggg04", startDate: "2026-02-30", endDate: "2026-03-05" })).toThrow();
  });

  test("an event made through insertEvent is listed (its attendee entry gives selfResponse), another subject's calendar is not", async () => {
    const g = createFakeGoogleCalendar();
    await g.insertEvent(ORG, insertInput(ID1, { start: { dateTime: at(2) }, end: { dateTime: at(2, 10) } }));
    await g.insertEvent(GUEST, insertInput(ID2, { start: { dateTime: at(3) }, end: { dateTime: at(3, 10) }, attendees: [{ email: GUEST }] }));
    expect(ids((await g.listWindow(ORG, WINDOW)).items)).toEqual([ID1]);
    expect(ids((await g.listWindow("  ANNA@welld.ch ", WINDOW)).items)).toEqual([ID1]);
    expect(ids((await g.listWindow(GUEST, WINDOW)).items)).toEqual([ID2]);
    expect(ids((await g.listWindow("nobody@welld.ch", WINDOW)).items)).toEqual([]);
  });

  test("an empty or unreadable subject is not_available and is not a call", async () => {
    const g = createFakeGoogleCalendar();
    expect((await failure(g.listWindow("  ", WINDOW))).code).toBe("not_available");
    expect(g.calls).toEqual([]);
  });

  test("maxResults and pageToken: pages of 250 (the adapter's fixed size), then the rest; a smaller page size on request", async () => {
    const g = createFakeGoogleCalendar();
    g.seedEvent(ORG, { id: "ophhhhhhh01", summary: "Daily", start: { dateTime: "2026-12-01T00:00:00Z" }, end: { dateTime: "2026-12-01T00:30:00Z" } });
    g.makeRecurring(ORG, "ophhhhhhh01", "RRULE:FREQ=DAILY;COUNT=300");
    const wide = { timeMin: "2026-12-01T00:00:00Z", timeMax: "2027-12-01T00:00:00Z" };
    const first = await g.listWindow(ORG, wide);
    expect(first.items).toHaveLength(250);
    expect(first.nextPageToken).toBeDefined();
    const second = await g.listWindow(ORG, { ...wide, pageToken: first.nextPageToken! });
    expect(second.items).toHaveLength(50);
    expect(second.nextPageToken).toBeUndefined();
    const all = [...first.items, ...second.items];
    expect(new Set(ids(all)).size).toBe(300);
    expect(all.map((e) => Date.parse(e.start.dateTime!))).toEqual([...all.map((e) => Date.parse(e.start.dateTime!))].sort((a, b) => a - b));

    const small = createFakeGoogleCalendar({ windowPageSize: 2 });
    for (const [n, day] of [["01", 1], ["02", 2], ["03", 3], ["04", 4], ["05", 5]] as const) seed(small, `opiiiiiii${n}`, day);
    const pages: string[][] = [];
    let token: string | undefined;
    do {
      const page = await small.listWindow(ORG, { ...WINDOW, ...(token !== undefined ? { pageToken: token } : {}) });
      pages.push(ids(page.items));
      token = page.nextPageToken;
    } while (token !== undefined);
    expect(pages).toEqual([["opiiiiiii01", "opiiiiiii02"], ["opiiiiiii03", "opiiiiiii04"], ["opiiiiiii05"]]);
    // exactly a full last page has no token
    const exact = createFakeGoogleCalendar({ windowPageSize: 5 });
    for (const day of [1, 2, 3, 4, 5]) seed(exact, `opjjjjjjj0${day}`, day);
    expect((await exact.listWindow(ORG, WINDOW)).nextPageToken).toBeUndefined();
    expect(() => createFakeGoogleCalendar({ windowPageSize: 0 })).toThrow();
    expect(() => createFakeGoogleCalendar({ windowPageSize: 2501 })).toThrow();
  });

  test("a page token is for its own window: another window, a made-up token, and a sync / page token of listEvents are refused (400)", async () => {
    const g = createFakeGoogleCalendar({ windowPageSize: 1 });
    seed(g, "opkkkkkkk01", 2);
    seed(g, "opkkkkkkk02", 3);
    const first = await g.listWindow(ORG, WINDOW);
    const token = first.nextPageToken!;
    expect(ids((await g.listWindow(ORG, { ...WINDOW, pageToken: token })).items)).toEqual(["opkkkkkkk02"]);
    const sync = (await g.listEvents(ORG, {})).nextSyncToken!;
    for (const bad of [token, "win.1.2", "win.x.y.z", "garbage", sync, "page.0.2.0.0.1"]) {
      const input = bad === token ? { timeMin: at(1), timeMax: at(9), pageToken: bad } : { ...WINDOW, pageToken: bad };
      const error = await failure(g.listWindow(ORG, input));
      expect([error.code, error.status]).toEqual(["refused", 400]);
    }
    // and a window token is not a listEvents token
    expect((await failure(g.listEvents(ORG, { pageToken: token }))).code).toBe("refused");
  });

  test("a window without an offset, reversed, empty or unparseable is refused (400) and recorded", async () => {
    const g = createFakeGoogleCalendar();
    for (const input of [
      { timeMin: "2026-12-01T00:00:00", timeMax: "2026-12-02T00:00:00Z" },
      { timeMin: "2026-12-02T00:00:00Z", timeMax: "2026-12-01T00:00:00Z" },
      { timeMin: "2026-12-01T00:00:00Z", timeMax: "2026-12-01T00:00:00Z" },
      { timeMin: "", timeMax: "" },
    ]) {
      const error = await failure(g.listWindow(ORG, input));
      expect([error.code, error.status]).toEqual(["refused", 400]);
    }
    expect(g.callsOf("listWindow")).toHaveLength(4);
  });

  test("failure injection on listWindow: unavailable, refused, not_available, each once, the next call succeeds", async () => {
    const g = createFakeGoogleCalendar();
    seed(g, "opllllll001", 2);
    for (const [injected, code] of [["unavailable", "unavailable"], ["refused", "refused"], ["not_available", "not_available"]] as const) {
      g.inject("listWindow", injected);
      const error = await failure(g.listWindow(ORG, WINDOW));
      expect(error.code).toBe(code);
      expect(error.message).not.toContain("welld");
      expect(ids((await g.listWindow(ORG, WINDOW)).items)).toEqual(["opllllll001"]);
    }
    // queued in order; per subject; other methods are untouched and do not consume it
    g.inject("listWindow", "unavailable", "carla@welld.ch");
    g.inject("listWindow", "refused");
    await g.listEvents(ORG, {});
    expect((await failure(g.listWindow(ORG, WINDOW))).code).toBe("refused");
    await g.listWindow(ORG, WINDOW);
    expect((await failure(g.listWindow("carla@welld.ch", WINDOW))).code).toBe("unavailable");
    // a failed read changes nothing
    expect(g.eventsOf(ORG)).toHaveLength(1);
  });

  test("the call log records the subject (lower-cased), `primary`, the window and the page token; failed calls too", async () => {
    const g = createFakeGoogleCalendar({ windowPageSize: 1 });
    seed(g, "opmmmmmmm01", 2);
    seed(g, "opmmmmmmm02", 3);
    const first = await g.listWindow("Anna@Welld.CH", WINDOW);
    g.inject("listWindow", "unavailable");
    await failure(g.listWindow(ORG, { ...WINDOW, pageToken: first.nextPageToken! }));
    expect(g.calls.map((c) => c.method)).toEqual(["listWindow", "listWindow"]);
    expect(g.callsOf("listWindow")).toEqual([
      { n: 1, method: "listWindow", subject: ORG, calendarId: "primary", timeMin: WINDOW.timeMin, timeMax: WINDOW.timeMax },
      { n: 2, method: "listWindow", subject: ORG, calendarId: "primary", timeMin: WINDOW.timeMin, timeMax: WINDOW.timeMax, pageToken: first.nextPageToken!, injected: "unavailable" },
    ]);
  });

  test("listWindow does not change the calendar: no etag bump, no new change for a sync, and results are copies", async () => {
    const g = createFakeGoogleCalendar();
    await weekly(g, "RRULE:FREQ=WEEKLY");
    const before = JSON.stringify(g.eventsOf(ORG));
    const token = (await g.listEvents(ORG, {})).nextSyncToken!;
    const { items } = await g.listWindow(ORG, win(1, 20));
    (items as WindowEvent[]).length = 0;
    await g.listWindow(ORG, win(1, 20));
    expect(JSON.stringify(g.eventsOf(ORG))).toBe(before);
    expect((await g.listEvents(ORG, { syncToken: token })).items).toEqual([]);
    expect((await g.listWindow(ORG, win(1, 20))).items).toHaveLength(3);
  });
});
