import { describe, expect, test } from "bun:test";
import type { CalendarEvent } from "./calendarClient";
import { createFakeGoogleCalendar, type FakeGoogleCalendar } from "./fakeGoogleCalendar";
import {
  MAX_TITLE_LENGTH,
  mergeGoogleItem,
  normaliseTitle,
  type MergeChange,
  type MergeParticipant,
  type MergeState,
  type StoredAnswer,
} from "./merge";

// AC-5.1 time, AC-5.2 cancel, AC-5.3 title, AC-5.4 answers, AC-5.5 attendees untouched, AC-5.6 non-draft untouched,
// AC-5.9 replay and order; spec A9 (a Google time is taken as it is, recurring is detached).

const ORG = "anna@welld.ch";
const BRUNO = "bruno@welld.it";
const CARLA = "carla@client.example";
const ID = "opmergeaaa01";
const T = (hhmm: string, day = "01") => ({ dateTime: `2026-12-${day}T${hhmm}:00Z`, timeZone: "Europe/Zurich" });

interface Fixture {
  g: FakeGoogleCalendar;
  /** The event as Operai stored it after its own write. */
  base: CalendarEvent;
  state: MergeState;
  /** The event as Google shows it now. */
  now: () => CalendarEvent;
}

async function fixture(): Promise<Fixture> {
  let t = Date.UTC(2026, 10, 26, 8, 0, 0);
  const g = createFakeGoogleCalendar({ now: () => (t += 1000) });
  await g.insertEvent(ORG, {
    id: ID,
    summary: "Kick-off",
    description: "d",
    start: T("09:00"),
    end: T("10:00"),
    attendees: [{ email: ORG }, { email: BRUNO }, { email: CARLA }],
    guestsCanInviteOthers: false,
    guestsCanModify: false,
    extendedProperties: { private: { operaiMeetingId: "m1" } },
    sendUpdates: "all",
  });
  const base = g.eventOf(ORG, ID)!;
  const participants: MergeParticipant[] = [
    { id: "p-bruno", email: BRUNO, answer: "no_answer" },
    { id: "p-carla", email: CARLA, answer: "no_answer" },
    { id: "p-nomail", email: null, answer: null },
  ];
  const state: MergeState = {
    meeting: { status: "draft", title: "Kick-off", startsAt: new Date("2026-12-01T09:00:00Z"), plannedEndsAt: new Date("2026-12-01T10:00:00Z") },
    googleUpdatedAt: new Date(base.updated),
    organiserEmail: ORG,
    participants,
  };
  return { g, base, state, now: () => g.eventOf(ORG, ID)! };
}

const change = (state: MergeState, item: CalendarEvent): MergeChange => {
  const r = mergeGoogleItem(state, item);
  if (r.kind !== "apply") throw new Error(`expected apply, got ${JSON.stringify(r)}`);
  return r.change;
};

/** What T26 does with an `apply`, so a sequence of items can be folded. */
function applied(state: MergeState, r: ReturnType<typeof mergeGoogleItem>): MergeState {
  if (r.kind !== "apply") return state;
  const c = r.change;
  return {
    ...state,
    meeting: {
      status: c.cancel ? "cancelled" : state.meeting.status,
      title: c.title ?? state.meeting.title,
      startsAt: c.startsAt ?? state.meeting.startsAt,
      plannedEndsAt: c.plannedEndsAt ?? state.meeting.plannedEndsAt,
    },
    googleUpdatedAt: c.googleUpdatedAt ?? state.googleUpdatedAt,
    participants: state.participants.map((p) => ({ ...p, answer: (c.answers.find((a) => a.participantId === p.id)?.answer ?? p.answer) as StoredAnswer | null })),
  };
}

describe("time (AC-5.1, A9)", () => {
  test("a moved start and end are taken", async () => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { start: T("14:00"), end: T("15:30") });
    const c = change(f.state, f.now());
    expect(c.startsAt).toEqual(new Date("2026-12-01T14:00:00Z"));
    expect(c.plannedEndsAt).toEqual(new Date("2026-12-01T15:30:00Z"));
    expect(c.timeChanged).toBe(true);
    expect(c.titleChanged).toBe(false);
    expect(c.cancel).toBe(false);
    expect(c.etag).toBe(f.now().etag);
    expect(c.googleUpdatedAt).toEqual(new Date(f.now().updated));
  });

  test("only the end moved: start is not reported", async () => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { end: T("11:00") });
    const c = change(f.state, f.now());
    expect(c.startsAt).toBeUndefined();
    expect(c.plannedEndsAt).toEqual(new Date("2026-12-01T11:00:00Z"));
  });

  test("a time moved into the past is taken as it is", async () => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { start: T("09:00", "02"), end: T("10:00", "02") });
    const past = { ...f.now(), start: { dateTime: "2020-01-01T09:00:00Z" }, end: { dateTime: "2020-01-01T10:00:00Z" } };
    const c = change(f.state, past);
    expect(c.startsAt).toEqual(new Date("2020-01-01T09:00:00Z"));
    expect(c.plannedEndsAt).toEqual(new Date("2020-01-01T10:00:00Z"));
  });

  test("a 5 h event, and a 3 days one, are taken as they are", async () => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { end: T("14:00") });
    expect(change(f.state, f.now()).plannedEndsAt).toEqual(new Date("2026-12-01T14:00:00Z"));
    f.g.simulateEdit(ORG, ID, { end: T("09:00", "04") });
    expect(change(f.state, f.now()).plannedEndsAt).toEqual(new Date("2026-12-04T09:00:00Z"));
  });

  test("instants are compared, not strings: the same moment in another offset is no change", async () => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { start: { dateTime: "2026-12-01T10:00:00+01:00" }, end: { dateTime: "2026-12-01T11:00:00+01:00" } });
    const c = change(f.state, f.now());
    expect(c.timeChanged).toBe(false);
    expect(c.startsAt).toBeUndefined();
    expect(c.plannedEndsAt).toBeUndefined();
  });

  test.each([
    ["an end before the start", { start: { dateTime: "2026-12-01T12:00:00Z" }, end: { dateTime: "2026-12-01T11:00:00Z" } }],
    ["an end equal to the start", { start: { dateTime: "2026-12-01T12:00:00Z" }, end: { dateTime: "2026-12-01T12:00:00Z" } }],
    ["an all-day event (`date`, no `dateTime`)", { start: { date: "2026-12-02" }, end: { date: "2026-12-03" } }],
    ["a dateTime with no offset", { start: { dateTime: "2026-12-01T12:00:00" }, end: { dateTime: "2026-12-01T13:00:00" } }],
    ["garbage", { start: { dateTime: "soon" }, end: { dateTime: "later" } }],
    ["no start and no end", { start: undefined, end: undefined }],
  ])("%s keeps the stored time (the CHECK plannedEndsAt > startsAt holds)", async (_n, times) => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { summary: "Renamed" });
    const item = { ...f.now(), ...times } as unknown as CalendarEvent;
    const c = change(f.state, item);
    expect(c.timeChanged).toBe(false);
    expect(c.startsAt).toBeUndefined();
    expect(c.plannedEndsAt).toBeUndefined();
    expect(c.title).toBe("Renamed");
  });

  test("a start moved after the stored end, with no end in the item, is skipped", async () => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { summary: "x" });
    const item = { ...f.now(), start: { dateTime: "2026-12-01T18:00:00Z" }, end: undefined } as unknown as CalendarEvent;
    expect(change(f.state, item).startsAt).toBeUndefined();
  });

  test("a stored meeting with no planned end takes the item's end", async () => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { end: T("10:30") });
    const state = { ...f.state, meeting: { ...f.state.meeting, plannedEndsAt: null } };
    expect(change(state, f.now()).plannedEndsAt).toEqual(new Date("2026-12-01T10:30:00Z"));
  });
});

describe("title (AC-5.3)", () => {
  test("a new title is taken, trimmed", async () => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { summary: "  Budget review \n" });
    const c = change(f.state, f.now());
    expect(c.title).toBe("Budget review");
    expect(c.titleChanged).toBe(true);
    expect(c.timeChanged).toBe(false);
  });

  test("the same title (after trimming) is no change", async () => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { summary: " Kick-off " });
    const c = change(f.state, f.now());
    expect(c.title).toBeUndefined();
    expect(c.titleChanged).toBe(false);
  });

  test("clipped to 200 characters, trimmed again", () => {
    expect(normaliseTitle("a".repeat(250))).toBe("a".repeat(MAX_TITLE_LENGTH));
    expect(normaliseTitle(`${"a".repeat(199)} ${"b".repeat(50)}`)).toBe("a".repeat(199));
    expect(normaliseTitle("\u0000 hi\u0000 ")).toBe("hi");
  });

  test("clipping never splits an emoji", () => {
    const clipped = normaliseTitle("😀".repeat(300));
    expect(Array.from(clipped)).toHaveLength(MAX_TITLE_LENGTH);
    expect(clipped).toBe("😀".repeat(MAX_TITLE_LENGTH));
  });

  test.each([[""], ["   "], [undefined]])("a blank or missing summary (%p) leaves the stored title", async (summary) => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { end: T("11:00") });
    const item = { ...f.now(), summary } as CalendarEvent;
    const c = change(f.state, item);
    expect(c.title).toBeUndefined();
    expect(c.plannedEndsAt).toBeDefined();
  });
});

describe("answers (AC-5.4, AC-5.5)", () => {
  test("accepted, declined, tentative are mapped; the participant's id is returned", async () => {
    const f = await fixture();
    f.g.simulateRespond(ORG, ID, BRUNO, "accepted");
    f.g.simulateRespond(ORG, ID, CARLA, "tentative");
    const c = change(f.state, f.now());
    expect(c.answers.map((a) => [a.participantId, a.answer])).toEqual([
      ["p-bruno", "accepted"],
      ["p-carla", "tentative"],
    ]);
    expect(c.answers[0]!.answeredAt).toEqual(new Date(f.now().updated));
    // an answer alone is neither a time nor a title change: no `changed` notice, no version bump
    expect(c.timeChanged).toBe(false);
    expect(c.titleChanged).toBe(false);
    expect(c.cancel).toBe(false);
  });

  test("needsAction maps to no_answer, with no answeredAt", async () => {
    const f = await fixture();
    const state = { ...f.state, participants: [{ id: "p-bruno", email: BRUNO, answer: "accepted" as const }] };
    f.g.simulateRespond(ORG, ID, BRUNO, "needsAction");
    expect(change(state, f.now()).answers).toEqual([{ participantId: "p-bruno", answer: "no_answer", answeredAt: null }]);
  });

  test("an unchanged answer is not reported; a stored null answer becomes no_answer", async () => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { summary: "x" });
    expect(change(f.state, f.now()).answers).toEqual([]);
    const state = { ...f.state, participants: [{ id: "p-bruno", email: BRUNO, answer: null }] };
    expect(change(state, f.now()).answers).toEqual([{ participantId: "p-bruno", answer: "no_answer", answeredAt: null }]);
  });

  test("matching is by lower-cased email, on both sides", async () => {
    const f = await fixture();
    f.g.simulateRespond(ORG, ID, BRUNO, "declined");
    const item = { ...f.now(), attendees: f.now().attendees!.map((a) => ({ ...a, email: a.email.toUpperCase() })) };
    const state = { ...f.state, participants: [{ id: "p-bruno", email: "Bruno@Welld.IT", answer: "no_answer" as const }] };
    expect(change(state, item).answers).toEqual([{ participantId: "p-bruno", answer: "declined", answeredAt: new Date(item.updated) }]);
  });

  test("the organiser's own answer is not mapped, by flag or by email, even if they are a stored participant", async () => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { summary: "Kick-off " });
    const item = {
      ...f.now(),
      attendees: [
        { email: ORG, responseStatus: "accepted" as const, organizer: true, self: true },
        { email: "ANNA@welld.ch", responseStatus: "declined" as const },
        { email: "flagged@welld.ch", responseStatus: "declined" as const, self: true },
      ],
    };
    const state = {
      ...f.state,
      participants: [
        { id: "p-org", email: ORG, answer: "no_answer" as const },
        { id: "p-flagged", email: "flagged@welld.ch", answer: "no_answer" as const },
      ],
    };
    expect(change(state, item).answers).toEqual([]);
  });

  test("an attendee added in Google is ignored: nobody is added to the result", async () => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { summary: "Kick-off " });
    const item = { ...f.now(), attendees: [...f.now().attendees!, { email: "intruder@evil.example", responseStatus: "accepted" as const }] };
    const c = mergeGoogleItem(f.state, item);
    expect(c.kind).toBe("apply");
    expect(JSON.stringify(c)).not.toContain("intruder");
    expect(change(f.state, item).answers).toEqual([]);
  });

  test("an attendee removed in Google leaves the participant and their stored answer alone", async () => {
    const f = await fixture();
    const state = { ...f.state, participants: f.state.participants.map((p) => (p.id === "p-carla" ? { ...p, answer: "accepted" as const } : p)) };
    f.g.simulateEdit(ORG, ID, { summary: "x" });
    const item = { ...f.now(), attendees: f.now().attendees!.filter((a) => a.email !== CARLA) };
    expect(change(state, item).answers).toEqual([]);
  });

  test("an item with no attendees at all changes no answer", async () => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { summary: "x" });
    const { attendees: _dropped, ...item } = f.now();
    expect(change(f.state, item).answers).toEqual([]);
  });

  test.each([["accepted-ish"], ["constructor"], ["__proto__"], [""], [undefined]])("an unknown responseStatus %p leaves the stored answer", async (status) => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { summary: "x" });
    const item = { ...f.now(), attendees: [{ email: BRUNO, responseStatus: status }] } as unknown as CalendarEvent;
    expect(change(f.state, item).answers).toEqual([]);
  });

  test("a participant without an email is never matched; a duplicate attendee counts once", async () => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { summary: "Kick-off " });
    const item = { ...f.now(), attendees: [{ email: BRUNO, responseStatus: "accepted" as const }, { email: BRUNO, responseStatus: "declined" as const }] };
    const c = change(f.state, item);
    expect(c.answers.map((a) => [a.participantId, a.answer])).toEqual([["p-bruno", "accepted"]]);
  });

  test("an item combining a move, a retitle and an answer reports all three", async () => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { summary: "New", start: T("13:00"), end: T("14:00") });
    f.g.simulateRespond(ORG, ID, CARLA, "accepted");
    const c = change(f.state, f.now());
    expect([c.timeChanged, c.titleChanged, c.answers.length]).toEqual([true, true, 1]);
  });
});

describe("cancel (AC-5.2)", () => {
  test("a deleted event cancels the meeting and carries nothing else", async () => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { summary: "ignored" });
    f.g.simulateDelete(ORG, ID);
    const c = change(f.state, f.now());
    expect(c).toMatchObject({ cancel: true, answers: [], timeChanged: false, titleChanged: false });
    expect(c.title).toBeUndefined();
    expect(c.googleUpdatedAt).toEqual(new Date(f.now().updated));
  });

  test("a status=cancelled item is a cancel", async () => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { summary: "x" });
    expect(change(f.state, { ...f.now(), status: "cancelled" }).cancel).toBe(true);
  });

  test("a bare tombstone with no `updated` still cancels, and keeps the stored guard", async () => {
    const f = await fixture();
    const c = change(f.state, { id: ID, etag: '"x"', status: "cancelled" } as unknown as CalendarEvent);
    expect(c.cancel).toBe(true);
    expect(c.googleUpdatedAt).toBeNull();
  });

  test("an older cancel (before the stored version) is ignored; so is a replay of one", async () => {
    const f = await fixture();
    f.g.simulateDelete(ORG, ID);
    const tomb = f.now();
    const newer = { ...f.state, googleUpdatedAt: new Date(Date.parse(tomb.updated) + 1) };
    expect(mergeGoogleItem(newer, tomb)).toEqual({ kind: "ignore", reason: "stale" });
    expect(mergeGoogleItem({ ...f.state, googleUpdatedAt: new Date(tomb.updated) }, tomb)).toEqual({ kind: "ignore", reason: "stale" });
  });

  test("once cancelled, any later item is ignored (the meeting is no longer a draft)", async () => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { summary: "back" });
    const state = { ...f.state, meeting: { ...f.state.meeting, status: "cancelled" } };
    expect(mergeGoogleItem(state, f.now())).toEqual({ kind: "ignore", reason: "not_draft" });
  });
});

describe("non-draft meetings never change (AC-5.6)", () => {
  for (const status of ["recording", "processing", "ready", "failed", "cancelled"]) {
    test(`${status}: edit, retitle, answer, delete and recurring all ignore`, async () => {
      const f = await fixture();
      const state = { ...f.state, meeting: { ...f.state.meeting, status } };
      const items: CalendarEvent[] = [];
      f.g.simulateEdit(ORG, ID, { summary: "T", start: T("15:00"), end: T("16:00") });
      items.push(f.now());
      f.g.simulateRespond(ORG, ID, BRUNO, "declined");
      items.push(f.now());
      f.g.makeRecurring(ORG, ID);
      items.push(f.now());
      f.g.simulateDelete(ORG, ID);
      items.push(f.now());
      for (const item of items) expect(mergeGoogleItem(state, item)).toEqual({ kind: "ignore", reason: "not_draft" });
    });
  }
});

describe("a detached event is ignored whatever the item says (T83)", () => {
  test("time, title, cancellation, answers and a recurring item all ignore", async () => {
    const f = await fixture();
    const state = { ...f.state, detached: true };
    const items: CalendarEvent[] = [];
    f.g.simulateEdit(ORG, ID, { summary: "T", start: T("15:00"), end: T("16:00") });
    items.push(f.now());
    f.g.simulateRespond(ORG, ID, BRUNO, "declined");
    items.push(f.now());
    f.g.makeRecurring(ORG, ID);
    items.push(f.now());
    f.g.simulateDelete(ORG, ID);
    items.push(f.now());
    for (const item of items) expect(mergeGoogleItem(state, item)).toEqual({ kind: "ignore", reason: "detached" });
  });
});

describe("recurring is detached (A9)", () => {
  test("an event made recurring returns detach, whatever else changed", async () => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { summary: "Weekly", start: T("13:00"), end: T("14:00") });
    f.g.makeRecurring(ORG, ID);
    expect(mergeGoogleItem(f.state, f.now())).toEqual({ kind: "detach" });
  });

  test("an instance of a recurring event (recurringEventId) returns detach", async () => {
    const f = await fixture();
    f.g.makeRecurring(ORG, ID);
    const inst = f.g.addInstance(ORG, ID, T("09:00", "08"), T("10:00", "08"));
    expect(inst.recurringEventId).toBe(ID);
    expect(mergeGoogleItem(f.state, inst)).toEqual({ kind: "detach" });
  });

  test("every later item that still carries the recurrence detaches, even a stale or cancelled one", async () => {
    const f = await fixture();
    f.g.makeRecurring(ORG, ID);
    const first = f.now();
    expect(mergeGoogleItem(f.state, first)).toEqual({ kind: "detach" });
    f.g.simulateRespond(ORG, ID, BRUNO, "accepted");
    f.g.simulateEdit(ORG, ID, { summary: "later" });
    // nothing was applied after the first detach, so the stored state is the same one; the same and later items detach again
    expect(mergeGoogleItem(f.state, first)).toEqual({ kind: "detach" });
    expect(mergeGoogleItem(f.state, f.now())).toEqual({ kind: "detach" });
    expect(mergeGoogleItem({ ...f.state, googleUpdatedAt: new Date(Date.parse(first.updated) + 99999) }, first)).toEqual({ kind: "detach" });
    expect(mergeGoogleItem(f.state, { ...f.now(), status: "cancelled" })).toEqual({ kind: "detach" });
  });

  test("an empty recurrence array or an empty recurringEventId is not recurring", async () => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { summary: "x" });
    const item = { ...f.now(), recurrence: [], recurringEventId: "" } as CalendarEvent;
    expect(mergeGoogleItem(f.state, item).kind).toBe("apply");
  });
});

describe("replay and order (AC-5.9)", () => {
  test("the same item replayed after it was applied is no change", async () => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { summary: "New", start: T("13:00"), end: T("14:00") });
    const item = f.now();
    const first = mergeGoogleItem(f.state, item);
    expect(first.kind).toBe("apply");
    const after = applied(f.state, first);
    expect(mergeGoogleItem(after, item)).toEqual({ kind: "ignore", reason: "stale" });
    expect(mergeGoogleItem(after, structuredClone(item))).toEqual({ kind: "ignore", reason: "stale" });
  });

  test("our own write's echo (updated = the stored one) is no change", async () => {
    const f = await fixture();
    expect(mergeGoogleItem(f.state, f.base)).toEqual({ kind: "ignore", reason: "stale" });
  });

  test("an older item than the stored one is no change, even with other content", async () => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { summary: "v1", start: T("11:00"), end: T("12:00") });
    const v1 = f.now();
    f.g.simulateEdit(ORG, ID, { summary: "v2" });
    const after = applied(f.state, mergeGoogleItem(f.state, f.now()));
    expect(mergeGoogleItem(after, v1)).toEqual({ kind: "ignore", reason: "stale" });
  });

  test("an item without a usable `updated` cannot be ordered and is ignored", async () => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { summary: "x" });
    for (const updated of [undefined, "", "yesterday"]) {
      expect(mergeGoogleItem(f.state, { ...f.now(), updated } as unknown as CalendarEvent)).toEqual({ kind: "ignore", reason: "unordered" });
    }
  });

  test("a newer item that changes nothing we show still moves the guard forward", async () => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, {});
    const c = change(f.state, f.now());
    expect(c).toMatchObject({ cancel: false, answers: [], timeChanged: false, titleChanged: false, etag: f.now().etag });
    expect(c.googleUpdatedAt).toEqual(new Date(f.now().updated));
  });

  const orders = [
    [0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0],
    [0, 1, 2, 1, 0, 2, 2], [2, 2, 1, 1, 0, 0],
  ];
  test.each(orders)("versions delivered in the order %p end in the latest version's state", async (...order) => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { start: T("11:00"), end: T("12:00") });
    const v0 = f.now();
    f.g.simulateEdit(ORG, ID, { summary: "Second" });
    f.g.simulateRespond(ORG, ID, BRUNO, "accepted");
    const v1 = f.now();
    f.g.simulateEdit(ORG, ID, { start: T("16:00"), end: T("16:30"), summary: "Third" });
    f.g.simulateRespond(ORG, ID, BRUNO, "declined");
    f.g.simulateRespond(ORG, ID, CARLA, "tentative");
    const v2 = f.now();
    const versions = [v0, v1, v2];

    let state = f.state;
    let applies = 0;
    for (const i of order) {
      const r = mergeGoogleItem(state, versions[i]!);
      if (r.kind === "apply") applies += 1;
      state = applied(state, r);
    }
    expect(state.meeting.title).toBe("Third");
    expect(state.meeting.startsAt).toEqual(new Date("2026-12-01T16:00:00Z"));
    expect(state.meeting.plannedEndsAt).toEqual(new Date("2026-12-01T16:30:00Z"));
    expect(state.googleUpdatedAt).toEqual(new Date(v2.updated));
    expect(state.participants.map((p) => p.answer)).toEqual(["declined", "tentative", null]);
    // each delivery either applied (strictly newer than all before) or was a no-op; never more applies than versions
    expect(applies).toBeLessThanOrEqual(3);
    expect(applies).toBeGreaterThanOrEqual(1);
  });

  test("a cancel arriving before an older edit wins: the edit is ignored", async () => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { summary: "edit" });
    const edit = f.now();
    f.g.simulateDelete(ORG, ID);
    const tomb = f.now();
    let state = f.state;
    for (const item of [tomb, edit]) state = applied(state, mergeGoogleItem(state, item));
    expect(state.meeting.status).toBe("cancelled");
    expect(state.meeting.title).toBe("Kick-off");
  });
});

describe("purity", () => {
  test("neither the state nor the item is mutated, and equal inputs give equal results", async () => {
    const f = await fixture();
    f.g.simulateEdit(ORG, ID, { summary: "New", start: T("13:00"), end: T("14:00") });
    f.g.simulateRespond(ORG, ID, BRUNO, "accepted");
    const item = f.now();
    const deepFreeze = <V>(v: V): V => {
      if (v && typeof v === "object") for (const x of Object.values(v)) deepFreeze(x);
      return Object.freeze(v);
    };
    const state = deepFreeze(structuredClone(f.state));
    const frozen = deepFreeze(structuredClone(item));
    const a = mergeGoogleItem(state, frozen);
    const b = mergeGoogleItem(state, frozen);
    expect(a).toEqual(b);
    expect(a.kind).toBe("apply");
  });
});
