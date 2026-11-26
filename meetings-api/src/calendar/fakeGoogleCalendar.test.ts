import { describe, expect, test } from "bun:test";
import { CalendarError, CALENDAR_ERROR_CODES, type InsertEventInput } from "./calendarClient";
import { createFakeGoogleCalendar } from "./fakeGoogleCalendar";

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
