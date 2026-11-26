import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import {
  buildMeetingView,
  loadMeetingView,
  scheduleEtag,
  type MeetingRecord,
  type ViewCaller,
  type ViewInput,
} from "./view";
import type { VisibilityDeps } from "./visibility";
import { ProblemError } from "../lib/problem";
import { db } from "../lib/db";
import type { Identity } from "../lib/identities";
import { startFakeHost } from "../test-support/fakeHost";

// AC-2.8, AC-2.9 (G3), AC-4.4, AC-5.8, AC-5.11, AC-10.6 and amendment G1: the
// Meeting a caller sees, with every derived field and every `can` flag.

const NOW = new Date("2026-11-05T10:00:00.000Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);
const DAY = 86_400_000;

const record = (over: Partial<MeetingRecord> = {}): MeetingRecord => ({
  id: "m1",
  title: "Kick-off",
  format: "online",
  startsAt: at(-3600_000),
  language: "en",
  source: "recorded",
  status: "ready",
  stage: null,
  failureCode: null,
  noSpeech: false,
  creatorUserId: "creator",
  hostApp: null,
  hostEntityType: null,
  hostEntityId: null,
  hostVisible: false,
  consentUserId: null,
  consentAt: null,
  consentNoticeVersion: null,
  durationMs: 60_000,
  audioCreatedAt: at(-DAY),
  audioDeletedAt: null,
  processingStartedAt: at(-DAY),
  transcriptVersion: 2,
  cancelledAt: null,
  cancelledVia: null,
  plannedEndsAt: null,
  scheduleVersion: 0,
  ...over,
});

const people = (...ids: string[]) =>
  new Map<string, Identity>(ids.map((id) => [id, { id, name: `Name of ${id}`, status: "active" as const }]));

const input = (over: Partial<ViewInput> = {}): ViewInput => ({
  meeting: record(),
  role: "creator",
  caller: { holdsAccess: true, holdsErase: false, capabilities: "resolved" },
  frozen: false,
  people: people("creator", "pat", "consenter"),
  participants: [],
  calendarEvent: null,
  latestSession: null,
  storedMs: 0,
  latestSessionStoredMs: 0,
  hasContent: true,
  summaryCount: 0,
  host: null,
  hostVisibleOffered: false,
  failedHostNotice: null,
  retry: { audioKey: "meetings/m1/audio.ogg", oldestSourceAt: null },
  ...over,
});

const FLAGS = [
  "edit", "changeSource", "changeLanguage", "manageParticipants", "link", "setVisibility", "capture",
  "editTranscript", "retryProcessing", "deleteAudio", "deleteMeeting", "summarise", "ask", "retryHostNotice",
  "editSchedule", "cancel", "addToCalendar",
] as const;
const allFalse = Object.fromEntries(FLAGS.map((f) => [f, false])) as Record<(typeof FLAGS)[number], boolean>;
const can = (over: Partial<ViewInput> = {}) => buildMeetingView(input(over), NOW).can;

describe("buildMeetingView: plain fields", () => {
  it("carries the contract's fields, with instants as ISO strings", () => {
    const v = buildMeetingView(input({ summaryCount: 3 }), NOW);
    expect(v).toMatchObject({
      id: "m1",
      title: "Kick-off",
      format: "online",
      startsAt: at(-3600_000).toISOString(),
      language: "en",
      source: "recorded",
      status: "ready",
      stage: null,
      failure: null,
      noSpeech: false,
      durationMs: 60_000,
      role: "creator",
      frozen: false,
      consent: null,
      participants: [],
      hostVisible: false,
      hostVisibleOffered: false,
      host: null,
      summaryCount: 3,
      transcriptVersion: 2,
      capabilities: "resolved",
      recording: null,
      hostNotice: null,
      creator: { id: "creator", name: "Name of creator", status: "active" },
    });
    expect(Object.keys(v.can).sort()).toEqual([...FLAGS].sort());
  });

  it("a creator the identity service could not name is unknown, never a stale name", () => {
    const v = buildMeetingView(input({ people: new Map() }), NOW);
    expect(v.creator).toEqual({ id: "creator", name: null, status: "unknown" });
  });

  it("a deactivated creator shows as deleted with no name (AC-5.10)", () => {
    const v = buildMeetingView(input({ people: new Map([["creator", { id: "creator", name: null, status: "deleted" as const }]]) }), NOW);
    expect(v.creator).toEqual({ id: "creator", name: null, status: "deleted" });
  });

  it("failure and stage only mean something in their status", () => {
    const failed = buildMeetingView(input({ meeting: record({ status: "failed", failureCode: "audio_unreadable", stage: "transcribing" }) }), NOW);
    expect(failed.failure).toEqual({ code: "audio_unreadable" });
    expect(failed.stage).toBeNull();
    const processing = buildMeetingView(input({ meeting: record({ status: "processing", stage: "transcribing" }) }), NOW);
    expect(processing.stage).toBe("transcribing");
    expect(processing.failure).toBeNull();
  });

  it("maps consent and participants, naming Operai participants live and externals as typed", () => {
    const v = buildMeetingView(
      input({
        meeting: record({ consentUserId: "consenter", consentAt: at(-1000), consentNoticeVersion: "v1" }),
        participants: [
          { id: "p1", userId: "pat", externalName: null, externalOrganisation: null, email: null, answer: null },
          { id: "p2", userId: null, externalName: "Eve", externalOrganisation: "ACME", email: null, answer: null },
          { id: "p3", userId: "ghost", externalName: null, externalOrganisation: null, email: null, answer: null },
        ],
      }),
      NOW,
    );
    expect(v.consent).toEqual({ by: { id: "consenter", name: "Name of consenter", status: "active" }, at: at(-1000).toISOString(), noticeVersion: "v1" });
    expect(v.participants).toEqual([
      { id: "p1", kind: "operai", person: { id: "pat", name: "Name of pat", status: "active" }, answer: null },
      { id: "p2", kind: "external", name: "Eve", organisation: "ACME", email: null, answer: null },
      { id: "p3", kind: "operai", person: { id: "ghost", name: null, status: "unknown" }, answer: null },
    ]);
  });

  it("passes the host view through and reports whether visibility is offered", () => {
    const host = { app: "testhost", entityType: "widget", entityId: "w1", state: "open" as const, title: "W1", href: "/testhost/widgets/w1" };
    const v = buildMeetingView(input({ host, hostVisibleOffered: true }), NOW);
    expect(v.host).toEqual(host);
    expect(v.hostVisibleOffered).toBe(true);
  });
});

describe("buildMeetingView: derived status (AC-2.8)", () => {
  const live = { startedAt: at(-600_000), lastChunkAt: null, lastBeatAt: at(-30_000), paused: false, endedAt: null, capturedMs: null };

  it("recording with a fresh beat stays recording, and the view is live", () => {
    const v = buildMeetingView(input({ meeting: record({ status: "recording", durationMs: null }), latestSession: live, storedMs: 45_000 }), NOW);
    expect(v.status).toBe("recording");
    expect(v.recording).toEqual({ live: true, durationMs: 45_000, lostMs: null });
  });

  it("recording silent for 2 minutes reads interrupted, keeps the stored duration, and is no longer live", () => {
    const v = buildMeetingView(
      input({ meeting: record({ status: "recording", durationMs: null }), latestSession: { ...live, lastBeatAt: at(-120_000) }, storedMs: 45_000 }),
      NOW,
    );
    expect(v.status).toBe("interrupted");
    expect(v.recording?.live).toBe(false);
    expect(v.recording?.durationMs).toBe(45_000);
    expect(v.durationMs).toBe(45_000);
  });

  it("a paused session with beats stays recording", () => {
    const v = buildMeetingView(
      input({ meeting: record({ status: "recording", durationMs: null }), latestSession: { ...live, paused: true, startedAt: at(-3 * 3600_000) } }),
      NOW,
    );
    expect(v.status).toBe("recording");
  });
});

describe("buildMeetingView: recording.lostMs is the creator's alone (AC-2.9, G3)", () => {
  const session = { startedAt: at(-600_000), lastChunkAt: at(-10_000), lastBeatAt: at(-5_000), paused: false, endedAt: at(-1000), capturedMs: 100_000 };
  const base = { meeting: record({ status: "processing" }), latestSession: session, storedMs: 70_000, latestSessionStoredMs: 70_000 };

  it("capturedMs minus the latest session's stored durations", () => {
    expect(buildMeetingView(input(base), NOW).recording).toEqual({ live: false, durationMs: 70_000, lostMs: 30_000 });
  });

  it("floors at 0 and is null when the tab never reported", () => {
    expect(buildMeetingView(input({ ...base, latestSessionStoredMs: 120_000 }), NOW).recording?.lostMs).toBe(0);
    expect(buildMeetingView(input({ ...base, latestSession: { ...session, capturedMs: null } }), NOW).recording?.lostMs).toBeNull();
  });

  it("uses the latest session's chunks, not the whole meeting's", () => {
    expect(buildMeetingView(input({ ...base, storedMs: 500_000, latestSessionStoredMs: 70_000 }), NOW).recording?.lostMs).toBe(30_000);
  });

  it("a participant or host reader never sees it, even when it is positive", () => {
    for (const role of ["participant", "host_reader"] as const) {
      expect(buildMeetingView(input({ ...base, role }), NOW).recording).toEqual({ live: false, durationMs: 70_000, lostMs: null });
    }
  });
});

describe("buildMeetingView: audio (AC-4.4)", () => {
  it("kept until audioCreatedAt + 29 d, as an ISO instant", () => {
    const v = buildMeetingView(input({ meeting: record({ audioCreatedAt: at(-DAY) }) }), NOW);
    expect(v.audio).toEqual({ state: "kept", until: at(28 * DAY).toISOString() });
  });

  it("deleted at the boundary and after; none without audio", () => {
    expect(buildMeetingView(input({ meeting: record({ audioCreatedAt: at(-29 * DAY + 1) }) }), NOW).audio.state).toBe("kept");
    expect(buildMeetingView(input({ meeting: record({ audioCreatedAt: at(-29 * DAY) }) }), NOW).audio).toEqual({ state: "deleted" });
    expect(buildMeetingView(input({ meeting: record({ audioCreatedAt: null }) }), NOW).audio).toEqual({ state: "none" });
  });

  it("a frozen meeting's audio still expires on schedule (AC-5.12)", () => {
    const v = buildMeetingView(input({ frozen: true, meeting: record({ audioCreatedAt: at(-30 * DAY) }) }), NOW);
    expect(v.audio).toEqual({ state: "deleted" });
  });
});

describe("buildMeetingView: hostNotice is the creator's (AC-14.8)", () => {
  it("shown to the creator, hidden from everyone else", () => {
    const failed = { event: "linked" as const };
    expect(buildMeetingView(input({ failedHostNotice: failed }), NOW).hostNotice).toEqual({ state: "failed", event: "linked" });
    expect(buildMeetingView(input({ failedHostNotice: failed, role: "participant" }), NOW).hostNotice).toBeNull();
    expect(buildMeetingView(input({ failedHostNotice: failed, role: "host_reader" }), NOW).hostNotice).toBeNull();
  });
});

describe("can: the truth table (AC-5.8, AC-5.11, AC-10.6, G1)", () => {
  const creatorEverything = { ...allFalse, edit: true, manageParticipants: true, link: true, editTranscript: true, deleteAudio: true, deleteMeeting: true, summarise: true, ask: true, changeLanguage: false };

  it("a ready, processed meeting: the creator holding access can do everything that applies", () => {
    expect(can()).toEqual(creatorEverything);
  });

  it("a participant holding access can summarise and ask, and nothing else (AC-5.8)", () => {
    expect(can({ role: "participant" })).toEqual({ ...allFalse, summarise: true, ask: true });
    expect(can({ role: "host_reader" })).toEqual({ ...allFalse, summarise: true, ask: true });
  });

  it("a participant without meetings:access can only read (US-10)", () => {
    const caller = { holdsAccess: false, holdsErase: false, capabilities: "resolved" as const };
    expect(can({ role: "participant", caller })).toEqual(allFalse);
  });

  it("a creator who lost meetings:access keeps only deleting the meeting and its recording (A4)", () => {
    const caller = { holdsAccess: false, holdsErase: false, capabilities: "resolved" as const };
    expect(can({ caller })).toEqual({ ...allFalse, deleteAudio: true, deleteMeeting: true });
  });

  it("auth unreachable (capabilities unavailable) withholds capability controls but keeps the delete path (AC-10.6)", () => {
    const caller = { holdsAccess: false, holdsErase: false, capabilities: "unavailable" as const };
    const v = buildMeetingView(input({ caller }), NOW);
    expect(v.capabilities).toBe("unavailable");
    expect(v.can).toEqual({ ...allFalse, deleteAudio: true, deleteMeeting: true });
  });

  it("a frozen meeting: no creator control for anyone, summarise and ask stay (AC-5.11)", () => {
    expect(can({ frozen: true })).toEqual({ ...allFalse, summarise: true, ask: true });
  });

  it("a frozen meeting can still be deleted by a meeting:erase holder, and only by one (AC-5.12)", () => {
    const eraser = { holdsAccess: true, holdsErase: true, capabilities: "resolved" as const };
    expect(can({ frozen: true, caller: eraser, role: "participant" }).deleteMeeting).toBe(true);
    expect(can({ frozen: true, caller: eraser, role: "participant" })).toEqual({ ...allFalse, summarise: true, ask: true, deleteMeeting: true });
  });

  it("an erase holder who is only a participant gets no creator control, just the delete path (AC-4.8)", () => {
    const eraser = { holdsAccess: true, holdsErase: true, capabilities: "resolved" as const };
    expect(can({ caller: eraser, role: "participant" })).toEqual({ ...allFalse, summarise: true, ask: true, deleteMeeting: true });
  });

  it("an unknown frozen state (identity outage) fails closed on creator controls", () => {
    const v = buildMeetingView(input({ frozen: null }), NOW);
    expect(v.frozen).toBeNull();
    expect(v.can).toEqual({ ...allFalse, summarise: true, ask: true });
  });

  it("summarise and ask need a ready meeting with speech", () => {
    for (const status of ["draft", "recording", "processing", "failed"] as const) {
      const c = can({ meeting: record({ status }) });
      expect([status, c.summarise, c.ask]).toEqual([status, false, false]);
    }
    const none = can({ meeting: record({ noSpeech: true }) });
    expect([none.summarise, none.ask, none.editTranscript]).toEqual([false, false, false]);
  });

  describe("G1: changeSource and changeLanguage", () => {
    const draft = (over: Partial<MeetingRecord> = {}) => record({ status: "draft", audioCreatedAt: null, durationMs: null, processingStartedAt: null, ...over });

    it("changeSource: a draft with no audio, chunk or text", () => {
      expect(can({ meeting: draft(), hasContent: false }).changeSource).toBe(true);
    });

    it("changeSource: consent alone does not lock it", () => {
      const meeting = draft({ consentUserId: "creator", consentAt: at(-1), consentNoticeVersion: "v1" });
      expect(can({ meeting, hasContent: false }).changeSource).toBe(true);
    });

    it("changeSource: locked by audio, a chunk or text, and by any non-draft status", () => {
      expect(can({ meeting: draft(), hasContent: true }).changeSource).toBe(false);
      expect(can({ meeting: draft({ status: "recording" }), hasContent: false }).changeSource).toBe(false);
      expect(can({ meeting: draft({ status: "ready" }), hasContent: false }).changeSource).toBe(false);
    });

    it("changeSource: a creator control, so not for others, frozen, or without access", () => {
      const meeting = draft();
      expect(can({ meeting, hasContent: false, role: "participant" }).changeSource).toBe(false);
      expect(can({ meeting, hasContent: false, frozen: true }).changeSource).toBe(false);
      expect(can({ meeting, hasContent: false, caller: { holdsAccess: false, holdsErase: false, capabilities: "resolved" } }).changeSource).toBe(false);
    });

    it("changeLanguage: until processing starts (AC-1.8), whatever the status", () => {
      expect(can({ meeting: draft() }).changeLanguage).toBe(true);
      expect(can({ meeting: draft({ status: "recording" }) }).changeLanguage).toBe(true);
      expect(can({ meeting: draft({ processingStartedAt: at(-1) }) }).changeLanguage).toBe(false);
      expect(can({ meeting: draft(), frozen: true }).changeLanguage).toBe(false);
      expect(can({ meeting: draft(), role: "participant" }).changeLanguage).toBe(false);
    });
  });

  describe("per-status controls", () => {
    const m = (status: MeetingRecord["status"], over: Partial<MeetingRecord> = {}) => record({ status, ...over });

    it("capture: a creator control while draft, recording or interrupted", () => {
      expect(can({ meeting: m("draft") }).capture).toBe(true);
      expect(can({ meeting: m("recording") , latestSession: { startedAt: at(-1000), lastChunkAt: null, lastBeatAt: at(-1000), paused: false, endedAt: null, capturedMs: null } }).capture).toBe(true);
      // silent recording = interrupted
      expect(can({ meeting: m("recording") }).capture).toBe(true);
      expect(can({ meeting: m("processing") }).capture).toBe(false);
      expect(can({ meeting: m("ready") }).capture).toBe(false);
    });

    it("retryProcessing: failed with retained audio", () => {
      expect(can({ meeting: m("failed") }).retryProcessing).toBe(true);
      expect(can({ meeting: m("failed", { audioCreatedAt: at(-30 * DAY) }) }).retryProcessing).toBe(false);
      expect(can({ meeting: m("failed", { audioCreatedAt: null }), retry: { audioKey: null, oldestSourceAt: null } }).retryProcessing).toBe(false);
      expect(can({ meeting: m("ready") }).retryProcessing).toBe(false);
    });

    // AC-6.9: after a prepare_audio failure audio.ogg never existed, only the sources were kept.
    it("retryProcessing: failed with only retained sources, until 29 days after the oldest one", () => {
      const sourcesOnly = (ageMs: number, over: Partial<MeetingRecord> = {}) =>
        can({ meeting: m("failed", { audioCreatedAt: null, ...over }), retry: { audioKey: null, oldestSourceAt: at(-ageMs) } }).retryProcessing;
      expect(sourcesOnly(DAY)).toBe(true);
      expect(sourcesOnly(29 * DAY - 1000)).toBe(true);
      expect(sourcesOnly(29 * DAY)).toBe(false);
      expect(sourcesOnly(DAY, { audioDeletedAt: at(-1000) })).toBe(false);
    });

    it("deleteAudio: only while audio is kept and the meeting is not mid-recording or mid-processing", () => {
      expect(can({ meeting: m("ready") }).deleteAudio).toBe(true);
      expect(can({ meeting: m("ready", { audioCreatedAt: at(-30 * DAY) }) }).deleteAudio).toBe(false);
      expect(can({ meeting: m("ready", { audioCreatedAt: null }) }).deleteAudio).toBe(false);
      expect(can({ meeting: m("processing") }).deleteAudio).toBe(false);
    });

    it("retryHostNotice: only when a notice failed", () => {
      expect(can({ failedHostNotice: { event: "changed" } }).retryHostNotice).toBe(true);
      expect(can({ failedHostNotice: null }).retryHostNotice).toBe(false);
      expect(can({ failedHostNotice: { event: "changed" }, frozen: true }).retryHostNotice).toBe(false);
    });

    it("setVisibility: a creator control on a meeting whose host offers it", () => {
      const host = { app: "testhost", entityType: "widget", entityId: "w1", state: "open" as const, title: "W1", href: "/x" };
      const meeting = m("ready", { hostApp: "testhost", hostEntityType: "widget", hostEntityId: "w1" });
      expect(can({ meeting, host, hostVisibleOffered: true }).setVisibility).toBe(true);
      expect(can({ meeting, host, hostVisibleOffered: false }).setVisibility).toBe(false);
      expect(can({ hostVisibleOffered: true }).setVisibility).toBe(false); // standalone
    });
  });
});

// ─── A cancelled meeting (specs/20261126-meeting-scheduling AC-4.7, AC-9.5) ──

describe("buildMeetingView: a cancelled meeting", () => {
  const cancelledAt = at(-DAY);
  const cancelled = (over: Partial<ViewInput> = {}, meeting: Partial<MeetingRecord> = {}): ViewInput =>
    input({
      // a draft that never started: every creator control would be on if the status did not close them
      meeting: record({
        status: "cancelled",
        cancelledAt,
        cancelledVia: "google",
        durationMs: null,
        audioCreatedAt: null,
        processingStartedAt: null,
        hostApp: "testhost",
        hostEntityType: "widget",
        hostEntityId: "w1",
        ...meeting,
      }),
      hasContent: false,
      retry: { audioKey: null, oldestSourceAt: null },
      host: { app: "testhost", entityType: "widget", entityId: "w1", state: "open", title: "W1", href: "/x" },
      hostVisibleOffered: true,
      failedHostNotice: { event: "linked" },
      ...over,
    });

  it("shows status cancelled with when and why, and no duration", () => {
    const v = buildMeetingView(cancelled(), NOW);
    expect(v.status).toBe("cancelled");
    expect(v.cancelled).toEqual({ at: cancelledAt.toISOString(), via: "google" });
    expect(v.durationMs).toBeNull();
  });

  it("carries each way of being cancelled", () => {
    for (const via of ["creator", "google", "deactivation"] as const) {
      expect(buildMeetingView(cancelled({}, { cancelledVia: via }), NOW).cancelled?.via).toBe(via);
    }
  });

  it("durationMs stays null even if the row somehow holds one (the planned time is never a duration, AC-9.5)", () => {
    expect(buildMeetingView(cancelled({ storedMs: 90_000 }, { durationMs: 60_000 }), NOW).durationMs).toBeNull();
  });

  it("a meeting that is not cancelled has cancelled: null", () => {
    expect(buildMeetingView(input(), NOW).cancelled).toBeNull();
    expect(buildMeetingView(input({ meeting: record({ status: "draft" }) }), NOW).cancelled).toBeNull();
  });

  it("every can.* is false except deleteMeeting for the creator, whoever else the caller is", () => {
    expect(can(cancelled())).toEqual({ ...allFalse, deleteMeeting: true });
    // frozen or unknown creator: no creator control, and the delete follows the rule it has for every status
    expect(can(cancelled({ frozen: true }))).toEqual(allFalse);
    expect(can(cancelled({ frozen: null }))).toEqual(allFalse);
    // not the creator: nothing
    for (const role of ["participant", "host_reader"] as const) {
      expect(can(cancelled({ role }))).toEqual(allFalse);
    }
    // a creator who lost the grant still reads, still deletes (A4: removing your own data needs no grant), edits nothing
    expect(can(cancelled({ caller: { holdsAccess: false, holdsErase: false, capabilities: "resolved" } }))).toEqual({ ...allFalse, deleteMeeting: true });
  });

  it("the delete hint keeps its one rule: an erase holder may delete it too", () => {
    expect(can(cancelled({ role: "participant", caller: { holdsAccess: true, holdsErase: true, capabilities: "resolved" } }))).toEqual({ ...allFalse, deleteMeeting: true });
  });

  it("is not reinterpreted by a leftover session or the clock", () => {
    const old = { startedAt: at(-DAY), lastChunkAt: null, lastBeatAt: at(-DAY), paused: false, endedAt: null, capturedMs: null };
    const v = buildMeetingView(cancelled({ latestSession: old }), NOW);
    expect(v.status).toBe("cancelled");
    expect(v.can).toEqual({ ...allFalse, deleteMeeting: true });
  });
});

// ─── scheduled meetings (specs/20261126-meeting-scheduling AC-2.5, AC-4.5, AC-4.6, AC-4.8, AC-6.1) ───────────────────

describe("buildMeetingView: a scheduled meeting", () => {
  const event = { timeZone: "Europe/Rome", organiserUserId: "creator", lastSyncedAt: null };
  const hosted = { hostApp: "crm", hostEntityType: "deal", hostEntityId: "d1" };
  const scheduledDraft = (over: Partial<ViewInput> = {}, meeting: Partial<MeetingRecord> = {}): Partial<ViewInput> => ({
    meeting: record({ status: "draft", startsAt: at(DAY), plannedEndsAt: at(DAY + 3600_000), scheduleVersion: 4, durationMs: null, audioCreatedAt: null, processingStartedAt: null, ...hosted, ...meeting }),
    calendarEvent: event,
    hasContent: false,
    ...over,
  });
  const caller = { holdsAccess: true, holdsErase: false, capabilities: "resolved" as const };

  it("carries `scheduled`, the schedule with its version in the body, and the planned times (AC-6.1)", () => {
    const v = buildMeetingView(input(scheduledDraft({ calendarEvent: { ...event, lastSyncedAt: at(-60_000) } })), NOW);
    expect(v.scheduled).toBe(true);
    expect(v.status).toBe("draft");
    expect(v.schedule).toEqual({
      version: 4,
      plannedStart: at(DAY).toISOString(),
      plannedEnd: at(DAY + 3600_000).toISOString(),
      timeZone: "Europe/Rome",
      organiser: { id: "creator", name: "Name of creator", status: "active" },
      following: true,
      lastSyncedAt: at(-60_000).toISOString(),
    });
    expect(scheduleEtag(v)).toEqual({ ETag: '"s4"' });
  });

  it("a detached scheduled draft is not followed and cannot change its schedule, but can still be cancelled (T83)", () => {
    const v = buildMeetingView(input(scheduledDraft({ calendarEvent: { ...event, detachedAt: at(-1000) } })), NOW);
    expect(v.schedule?.following).toBe(false);
    expect(v.can).toMatchObject({ editSchedule: false, cancel: true, deleteMeeting: true });
    const live = buildMeetingView(input(scheduledDraft({ calendarEvent: { ...event, detachedAt: null } })), NOW);
    expect(live.schedule?.following).toBe(true);
    expect(live.can.editSchedule).toBe(true);
  });

  it("an unscheduled meeting is not scheduled, has no schedule and no ETag", () => {
    const v = buildMeetingView(input(), NOW);
    expect(v.scheduled).toBe(false);
    expect(v.schedule).toBeNull();
    expect(scheduleEtag(v)).toEqual({});
  });

  it("the creator of a scheduled draft edits through the schedule: editSchedule and cancel on, the plain edit controls and the link off (AC-4.5, AC-4.8)", () => {
    expect(can(scheduledDraft())).toEqual({
      ...allFalse,
      editSchedule: true,
      cancel: true,
      changeSource: true,
      capture: true,
      setVisibility: false,
      deleteMeeting: true,
    });
  });

  it("a participant, a host reader, a frozen or unknown creator and one without the grant get no schedule control", () => {
    const off = { editSchedule: false, cancel: false, addToCalendar: false };
    for (const role of ["participant", "host_reader"] as const) expect(can(scheduledDraft({ role }))).toMatchObject(off);
    expect(can(scheduledDraft({ frozen: true }))).toMatchObject(off);
    expect(can(scheduledDraft({ frozen: null }))).toMatchObject(off);
    expect(can(scheduledDraft({ caller: { ...caller, holdsAccess: false } }))).toMatchObject(off);
  });

  it("once it left draft the title is still editable but the schedule is closed and the event no longer follows (AC-4.6)", () => {
    for (const status of ["recording", "processing", "ready", "failed"] as const) {
      const v = buildMeetingView(input(scheduledDraft({}, { status })), NOW);
      expect(v.can).toMatchObject({ editSchedule: false, cancel: false, addToCalendar: false, link: false, edit: true });
      expect(v.schedule?.following).toBe(false);
    }
  });

  it("a cancelled meeting keeps its schedule for reading and every flag but the delete is off (AC-4.7)", () => {
    const v = buildMeetingView(input(scheduledDraft({}, { status: "cancelled", cancelledAt: NOW, cancelledVia: "creator" })), NOW);
    expect(v.status).toBe("cancelled");
    expect(v.scheduled).toBe(true);
    expect(v.schedule).toMatchObject({ following: false, version: 4 });
    expect(v.can).toEqual({ ...allFalse, deleteMeeting: true });
  });

  it("a hosted unscheduled draft can be added to the calendar by its creator alone; a standalone one cannot (AC-7.1)", () => {
    const draft = { meeting: record({ status: "draft", ...hosted }), hasContent: false };
    expect(can(draft)).toMatchObject({ addToCalendar: true, editSchedule: false, cancel: false, link: true, edit: true });
    expect(can({ ...draft, role: "participant" }).addToCalendar).toBe(false);
    expect(can({ ...draft, frozen: true }).addToCalendar).toBe(false);
    expect(can({ meeting: record({ status: "draft" }), hasContent: false }).addToCalendar).toBe(false);
    expect(can({ meeting: record({ status: "ready", ...hosted }) }).addToCalendar).toBe(false);
  });

  it("an external participant shows its address and answer; an Operai participant's address is never in the view (AC-2.5)", () => {
    const v = buildMeetingView(
      input(
        scheduledDraft({
          participants: [
            { id: "p1", userId: "pat", externalName: null, externalOrganisation: null, email: "pat.secret@welld.ch", answer: "accepted" },
            { id: "p2", userId: null, externalName: "Eve", externalOrganisation: "ACME", email: "eve@acme.test", answer: "no_answer" },
            { id: "p3", userId: null, externalName: "Ann", externalOrganisation: null, email: "ann@x.test", answer: "tentative" },
            { id: "p4", userId: null, externalName: "Bob", externalOrganisation: null, email: "bob@x.test", answer: "declined" },
            { id: "p5", userId: null, externalName: "Cy", externalOrganisation: null, email: null, answer: null },
          ],
        }),
      ),
      NOW,
    );
    expect(v.participants).toEqual([
      { id: "p1", kind: "operai", person: { id: "pat", name: "Name of pat", status: "active" }, answer: "accepted" },
      { id: "p2", kind: "external", name: "Eve", organisation: "ACME", email: "eve@acme.test", answer: "noAnswer" },
      { id: "p3", kind: "external", name: "Ann", organisation: null, email: "ann@x.test", answer: "tentative" },
      { id: "p4", kind: "external", name: "Bob", organisation: null, email: "bob@x.test", answer: "declined" },
      { id: "p5", kind: "external", name: "Cy", organisation: null, email: null, answer: null },
    ]);
    expect(JSON.stringify(v)).not.toContain("pat.secret");
  });

  it("an external's address is the creator's and an Operai participant's; a host reader gets email null with name and organisation (OWASP F5)", () => {
    const participants = [{ id: "p2", userId: null, externalName: "Eve", externalOrganisation: "ACME", email: "eve@acme.test", answer: null }];
    const emailFor = (role: "creator" | "participant" | "host_reader") => {
      const v = buildMeetingView(input(scheduledDraft({ participants, role })), NOW);
      return { v, external: v.participants[0] };
    };
    expect(emailFor("creator").external).toMatchObject({ email: "eve@acme.test" });
    expect(emailFor("participant").external).toMatchObject({ email: "eve@acme.test" });
    const reader = emailFor("host_reader");
    expect(reader.external).toEqual({ id: "p2", kind: "external", name: "Eve", organisation: "ACME", email: null, answer: null });
    expect(JSON.stringify(reader.v)).not.toContain("eve@acme.test");
  });
});

// ─── loadMeetingView: the database, identities and the host ──────────────────

describe("loadMeetingView", () => {
  const fake = startFakeHost();
  afterAll(() => fake.stop());
  const hostRegistry = { get: (a: string, t: string) => fake.definitions.find((d) => d.app === a && d.entityType === t) };

  let creatorStatus: "active" | "deleted" | "outage";
  const requireIdentities: NonNullable<VisibilityDeps["requireIdentities"]> = async (_a, ids) => {
    if (creatorStatus === "outage") throw new ProblemError({ status: 503, code: "identity_unavailable", detail: "down" });
    return new Map<string, Identity>(ids.map((id) => [id, { id, name: creatorStatus === "active" ? `N ${id}` : null, status: creatorStatus === "active" ? "active" : "deleted" }]));
  };
  const deps = { registry: hostRegistry, requireIdentities, resolveIdentities: async (_a: string, ids: readonly string[]) => new Map<string, Identity>(ids.map((id) => [id, { id, name: `N ${id}`, status: "active" as const }])) };

  const bearer = (sub: string) => `Bearer h.${Buffer.from(JSON.stringify({ sub })).toString("base64url")}.s`;
  const caller = (userId: string, over: Partial<ViewCaller> = {}): ViewCaller => ({
    userId,
    authorization: bearer(userId),
    holdsAccess: true,
    holdsErase: false,
    capabilities: "resolved",
    ...over,
  });

  const ids: string[] = [];
  let warnSpy: ReturnType<typeof spyOn>;
  beforeEach(() => {
    fake.reset();
    creatorStatus = "active";
    fake.setEntity("widget", "w1", { title: "Widget one", href: "/testhost/widgets/w1", hostVisible: true });
    warnSpy = spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(async () => {
    warnSpy.mockRestore();
    await db.hostNotice.deleteMany({ where: { meetingId: { in: ids } } });
    await db.meeting.deleteMany({ where: { id: { in: ids.splice(0) } } });
  });

  async function seed(over: Record<string, unknown> = {}) {
    const row = await db.meeting.create({
      data: {
        title: "Seeded",
        format: "online",
        startsAt: at(-3600_000),
        language: "en",
        source: "recorded",
        creatorUserId: "creator",
        ...over,
      } as never,
    });
    ids.push(row.id);
    return row.id;
  }

  it("builds the creator's view of a draft, with content flags from the database", async () => {
    const id = await seed();
    const v = await loadMeetingView(id, caller("creator"), NOW, deps);
    expect(v.role).toBe("creator");
    expect(v.status).toBe("draft");
    expect(v.frozen).toBe(false);
    expect(v.can.changeSource).toBe(true);
    expect(v.creator).toEqual({ id: "creator", name: "N creator", status: "active" });

    await db.recordingSession.create({ data: { meetingId: id, lastBeatAt: NOW } });
    await db.meeting.update({ where: { id }, data: { status: "recording" } });
    const rec = await loadMeetingView(id, caller("creator"), at(1000), deps);
    expect(rec.status).toBe("recording");
    expect(rec.recording?.live).toBe(true);
  });

  async function seedScheduled(over: Record<string, unknown> = {}, event: Record<string, unknown> = {}) {
    const id = await seed({ status: "draft", startsAt: at(DAY), plannedEndsAt: at(DAY + 3600_000), scheduleVersion: 7, hostApp: "testhost", hostEntityType: "widget", hostEntityId: "w1", ...over });
    await db.calendarEvent.create({
      data: { meetingId: id, googleEventId: `ev-${id}`, organiserUserId: "creator", organiserEmail: "creator@welld.ch", timeZone: "Europe/Rome", conference: true, etag: '"1"', googleUpdatedAt: NOW, ...event },
    });
    return id;
  }

  it("reads a scheduled meeting's schedule from its calendar event row, and `schedule.version` is the scheduleVersion (AC-6.1)", async () => {
    const id = await seedScheduled({
      participants: {
        create: [
          { userId: "pat", addedBy: "creator", email: "pat@welld.ch", answer: "accepted" },
          { externalName: "Eve", externalOrganisation: "ACME", email: "eve@acme.test", answer: "no_answer", addedBy: "creator" },
        ],
      },
    });
    const v = await loadMeetingView(id, caller("creator"), NOW, deps);
    expect(v.scheduled).toBe(true);
    expect(v.schedule).toEqual({
      version: 7,
      plannedStart: at(DAY).toISOString(),
      plannedEnd: at(DAY + 3600_000).toISOString(),
      timeZone: "Europe/Rome",
      organiser: { id: "creator", name: "N creator", status: "active" },
      following: true,
      lastSyncedAt: null,
    });
    expect(v.can).toMatchObject({ editSchedule: true, cancel: true, addToCalendar: false, link: false, edit: false });
    expect(v.participants).toEqual([
      { id: expect.any(String), kind: "operai", person: { id: "pat", name: "N pat", status: "active" }, answer: "accepted" },
      { id: expect.any(String), kind: "external", name: "Eve", organisation: "ACME", email: "eve@acme.test", answer: "noAnswer" },
    ]);
    expect(JSON.stringify(v)).not.toContain("pat@welld.ch");
    expect(scheduleEtag(v)).toEqual({ ETag: '"s7"' });
  });

  it("GET view: an external's address reaches the creator and an Operai participant, a host reader gets null (OWASP F5)", async () => {
    const id = await seedScheduled({
      hostVisible: true,
      participants: {
        create: [
          { userId: "pat", addedBy: "creator", email: "pat@welld.ch" },
          { externalName: "Eve", externalOrganisation: "ACME", email: "eve@acme.test", addedBy: "creator" },
        ],
      },
    });
    const external = async (who: string) => (await loadMeetingView(id, caller(who), NOW, deps)).participants.find((p) => p.kind === "external");
    expect(await external("creator")).toMatchObject({ email: "eve@acme.test" });
    expect(await external("pat")).toMatchObject({ email: "eve@acme.test" });
    expect(await external("reader")).toMatchObject({ name: "Eve", organisation: "ACME", email: null });
  });

  it("a participant and a host reader read the same schedule and may not act on it", async () => {
    const id = await seedScheduled({ hostVisible: true, participants: { create: [{ userId: "pat", addedBy: "creator" }] } });
    for (const who of [caller("pat"), caller("reader")]) {
      const v = await loadMeetingView(id, who, NOW, deps);
      expect(v.schedule?.version).toBe(7);
      expect(v.can).toMatchObject({ editSchedule: false, cancel: false, addToCalendar: false, link: false });
    }
  });

  it("a stored chunk locks the source, and unconfirmed chunks do not count as stored duration", async () => {
    const id = await seed();
    const session = await db.recordingSession.create({ data: { meetingId: id, lastBeatAt: NOW, capturedMs: 30_000, endedAt: NOW } });
    await db.recordingChunk.createMany({
      data: [
        { meetingId: id, seq: 0, sessionId: session.id, objectKey: "k0", sizeBytes: 1, durationMs: 10_000, storedAt: NOW },
        { meetingId: id, seq: 1, sessionId: session.id, objectKey: "k1", sizeBytes: 1, durationMs: 10_000, storedAt: null },
      ],
    });
    const v = await loadMeetingView(id, caller("creator"), NOW, deps);
    expect(v.can.changeSource).toBe(false);
    expect(v.recording).toEqual({ live: false, durationMs: 10_000, lostMs: 20_000 });
  });

  it("text on the meeting locks the source", async () => {
    const id = await seed({ source: "text" });
    await db.transcriptSegment.create({ data: { meetingId: id, ordinal: 0, text: "hello" } });
    expect((await loadMeetingView(id, caller("creator"), NOW, deps)).can.changeSource).toBe(false);
  });

  it("is frozen from the creator's live identity, null on an outage, and back on reactivation", async () => {
    const id = await seed({ participants: { create: [{ userId: "pat", addedBy: "creator" }] } });
    creatorStatus = "deleted";
    expect((await loadMeetingView(id, caller("pat"), NOW, deps)).frozen).toBe(true);
    creatorStatus = "outage";
    expect((await loadMeetingView(id, caller("pat"), NOW, deps)).frozen).toBeNull();
    creatorStatus = "active";
    expect((await loadMeetingView(id, caller("pat"), NOW, deps)).frozen).toBe(false);
  });

  it("a not-visible meeting is the identical 404", async () => {
    const id = await seed();
    const err = (await loadMeetingView(id, caller("outsider"), NOW, deps).then(() => null, (e: unknown) => e)) as ProblemError;
    expect(err.status).toBe(404);
  });

  it("resolves the host label as the caller, and fails soft to unavailable", async () => {
    const id = await seed({ hostApp: "testhost", hostEntityType: "widget", hostEntityId: "w1", hostVisible: true });
    const open = await loadMeetingView(id, caller("creator"), NOW, deps);
    expect(open.host).toEqual({ app: "testhost", entityType: "widget", entityId: "w1", state: "open", title: "Widget one", href: "/testhost/widgets/w1" });
    expect(open.hostVisible).toBe(true);
    expect(open.hostVisibleOffered).toBe(true);
    expect(open.can.setVisibility).toBe(true);

    fake.mode.resolve = { status: 503 };
    const down = await loadMeetingView(id, caller("creator"), NOW, deps);
    expect(down.host).toEqual({ app: "testhost", entityType: "widget", entityId: "w1", state: "unavailable", title: null, href: null });
  });

  it("a closed host entity reads closed with no title (the link survives, the label does not leak)", async () => {
    fake.setEntity("widget", "w1", { title: "Secret", href: "/x", state: "closed" });
    const id = await seed({ hostApp: "testhost", hostEntityType: "widget", hostEntityId: "w1" });
    const v = await loadMeetingView(id, caller("creator"), NOW, deps);
    expect(v.host).toEqual({ app: "testhost", entityType: "widget", entityId: "w1", state: "closed", title: null, href: null });
  });

  it("surfaces a failed manual host notice to the creator only", async () => {
    const id = await seed({ hostApp: "testhost", hostEntityType: "widget", hostEntityId: "w1", participants: { create: [{ userId: "pat", addedBy: "creator" }] } });
    await db.hostNotice.create({
      data: { hostApp: "testhost", entityType: "widget", entityId: "w1", meetingId: id, seq: 1, event: "linked", title: "t", creatorUserId: "creator", policy: "manual", state: "failed" },
    });
    await db.hostNotice.create({
      data: { hostApp: "testhost", entityType: "widget", entityId: "w1", meetingId: id, seq: 2, event: "unlinked", creatorUserId: "creator", policy: "until_delivered", state: "failed" },
    });
    expect((await loadMeetingView(id, caller("creator"), NOW, deps)).hostNotice).toEqual({ state: "failed", event: "linked" });
    expect((await loadMeetingView(id, caller("pat"), NOW, deps)).hostNotice).toBeNull();
  });

  it("counts summaries", async () => {
    const id = await seed();
    await db.summary.create({
      data: { meetingId: id, authorUserId: "creator", template: {}, language: "en", status: "ready", attemptId: "a", transcriptVersion: 0 },
    });
    expect((await loadMeetingView(id, caller("creator"), NOW, deps)).summaryCount).toBe(1);
  });
});
