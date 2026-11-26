import { describe, expect, it } from "bun:test";
import { MAX_PARTICIPANTS } from "../meetings/participants.routes";
import {
  type FieldError,
  MAX_SCHEDULE_PARTICIPANTS,
  type ValidationContext,
  validateSchedule,
} from "./validate";

// AC-1.3 (title, times, duration), AC-2.1 (<= 30, creator not counted), AC-2.4 (external name + email),
// AC-2.5 (email on every external), AC-7.3 (missing email named). The clock is injected.

const NOW = new Date("2026-12-01T09:00:00Z");
const CREATOR = "user-creator";
const ctx: ValidationContext = { now: () => NOW, creatorUserId: CREATOR };

const valid = () => ({
  title: "Kick-off",
  format: "online",
  language: "it",
  plannedStart: "2026-12-02T10:00:00+01:00",
  plannedEnd: "2026-12-02T11:00:00+01:00",
  timeZone: "Europe/Rome",
  participants: [
    { kind: "user", userId: "user-1" },
    { kind: "external", name: "Ada Rossi", organisation: "ACME", email: "ada@acme.example" },
  ] as unknown[],
});

const run = (patch: Record<string, unknown> = {}, base: Record<string, unknown> = valid()) =>
  validateSchedule({ ...base, ...patch }, ctx);
const errorsOf = (r: ReturnType<typeof validateSchedule>): FieldError[] => (r.ok ? [] : r.errors);
const users = (n: number) => Array.from({ length: n }, (_, i) => ({ kind: "user", userId: `u${i}` }));

describe("validateSchedule: valid bodies", () => {
  it("accepts a full body and returns the normalised value", () => {
    const r = run({
      title: "  Kick-off  ",
      timeZone: "europe/rome",
      participants: [
        { kind: "user", userId: " user-1 " },
        { kind: "external", name: " Ada ", organisation: "  ", email: " Ada@Acme.example ", extra: 1 },
      ],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.title).toBe("Kick-off");
    expect(r.value.timeZone).toBe("Europe/Rome");
    expect(r.value.plannedStart.toISOString()).toBe("2026-12-02T09:00:00.000Z");
    expect(r.value.participants).toEqual([
      { kind: "user", userId: "user-1" },
      { kind: "external", name: "Ada", organisation: null, email: "Ada@Acme.example" },
    ]);
  });

  const accepted: [string, Record<string, unknown>][] = [
    ["title of exactly 200 characters", { title: "t".repeat(200) }],
    ["format in_person, language en", { format: "in_person", language: "en" }],
    ["start one millisecond after now", { plannedStart: "2026-12-01T09:00:00.001Z", plannedEnd: "2026-12-01T09:30:00Z" }],
    ["duration of exactly 3 h", { plannedEnd: "2026-12-02T13:00:00+01:00" }],
    ["UTC zone", { timeZone: "UTC" }],
    ["no participants", { participants: [] }],
    ["external with name 100 and organisation 100", {
      participants: [{ kind: "external", name: "n".repeat(100), organisation: "o".repeat(100), email: "a@b.example" }],
    }],
    ["email of exactly 254 characters", {
      participants: [{ kind: "external", name: "N", email: `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(58)}.it` }],
    }],
  ];
  it.each(accepted)("accepts %s", (_n, patch) => {
    const r = run(patch);
    expect(errorsOf(r)).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it("30 participants pass (creator not counted)", () => {
    expect(run({ participants: users(30) }).ok).toBe(true);
    expect(MAX_SCHEDULE_PARTICIPANTS).toBe(MAX_PARTICIPANTS);
  });
});

describe("validateSchedule: invalid fields are named with codes only", () => {
  const cases: [string, Record<string, unknown>, FieldError[]][] = [
    ["missing title", { title: undefined }, [{ field: "title", code: "required" }]],
    ["blank title", { title: "   " }, [{ field: "title", code: "required" }]],
    ["title 201 long", { title: "t".repeat(201) }, [{ field: "title", code: "too_long" }]],
    ["title with a newline", { title: "a\nb" }, [{ field: "title", code: "invalid" }]],
    ["title not a string", { title: 5 }, [{ field: "title", code: "invalid" }]],
    ["bad format", { format: "hybrid" }, [{ field: "format", code: "invalid" }]],
    ["missing language", { language: undefined }, [{ field: "language", code: "required" }]],
    ["bad language", { language: "fr" }, [{ field: "language", code: "invalid" }]],
    ["start in the past", { plannedStart: "2026-11-30T10:00:00Z", plannedEnd: "2026-11-30T11:00:00Z" }, [{ field: "plannedStart", code: "not_in_future" }]],
    ["start exactly now", { plannedStart: "2026-12-01T09:00:00Z", plannedEnd: "2026-12-01T10:00:00Z" }, [{ field: "plannedStart", code: "not_in_future" }]],
    ["start missing", { plannedStart: undefined }, [{ field: "plannedStart", code: "required" }]],
    ["start without offset", { plannedStart: "2026-12-02T10:00:00" }, [{ field: "plannedStart", code: "invalid" }]],
    ["start not a date", { plannedStart: "tomorrow" }, [{ field: "plannedStart", code: "invalid" }]],
    ["start 31 February", { plannedStart: "2027-02-31T10:00:00Z", plannedEnd: "2027-02-28T11:00:00Z" }, [{ field: "plannedStart", code: "invalid" }]],
    ["start a number", { plannedStart: 1796205600000 }, [{ field: "plannedStart", code: "invalid" }]],
    ["end equal to start", { plannedEnd: "2026-12-02T10:00:00+01:00" }, [{ field: "plannedEnd", code: "not_after_start" }]],
    ["end before start", { plannedEnd: "2026-12-02T09:00:00+01:00" }, [{ field: "plannedEnd", code: "not_after_start" }]],
    ["3 h and 1 s", { plannedEnd: "2026-12-02T13:00:01+01:00" }, [{ field: "plannedEnd", code: "too_long" }]],
    ["end missing", { plannedEnd: null }, [{ field: "plannedEnd", code: "required" }]],
    ["zone missing", { timeZone: undefined }, [{ field: "timeZone", code: "required" }]],
    ["zone unknown", { timeZone: "Mars/Olympus" }, [{ field: "timeZone", code: "invalid" }]],
    ["zone as an offset", { timeZone: "+01:00" }, [{ field: "timeZone", code: "invalid" }]],
    ["zone not a string", { timeZone: 1 }, [{ field: "timeZone", code: "invalid" }]],
    ["participants missing", { participants: undefined }, [{ field: "participants", code: "required" }]],
    ["participants not an array", { participants: {} }, [{ field: "participants", code: "invalid" }]],
    ["31 participants", { participants: users(31) }, [{ field: "participants", code: "too_many" }]],
    ["the creator listed", { participants: [{ kind: "user", userId: CREATOR }] }, [{ field: "participants[0].userId", code: "is_creator" }]],
    ["user without id", { participants: [{ kind: "user" }] }, [{ field: "participants[0].userId", code: "required" }]],
    ["same user twice", { participants: [...users(1), ...users(1)] }, [{ field: "participants[1].userId", code: "duplicate" }]],
    ["unknown kind", { participants: [{ kind: "robot" }] }, [{ field: "participants[0].kind", code: "invalid" }]],
    ["kind missing", { participants: [{ userId: "x" }] }, [{ field: "participants[0].kind", code: "required" }]],
    ["entry not an object", { participants: ["x"] }, [{ field: "participants[0]", code: "invalid" }]],
    ["external without email (AC-2.5, AC-7.3)", { participants: [{ kind: "external", name: "Ada" }] }, [{ field: "participants[0].email", code: "required" }]],
    ["external with blank email", { participants: [{ kind: "external", name: "Ada", email: " " }] }, [{ field: "participants[0].email", code: "required" }]],
    ["external with invalid email", { participants: [{ kind: "external", name: "Ada", email: "ada@" }] }, [{ field: "participants[0].email", code: "invalid" }]],
    ["email 255 long", { participants: [{ kind: "external", name: "Ada", email: `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(59)}.it` }] }, [{ field: "participants[0].email", code: "too_long" }]],
    ["external without name", { participants: [{ kind: "external", email: "a@b.example" }] }, [{ field: "participants[0].name", code: "required" }]],
    ["external name 101 long", { participants: [{ kind: "external", name: "n".repeat(101), email: "a@b.example" }] }, [{ field: "participants[0].name", code: "too_long" }]],
    ["organisation 101 long", { participants: [{ kind: "external", name: "N", organisation: "o".repeat(101), email: "a@b.example" }] }, [{ field: "participants[0].organisation", code: "too_long" }]],
    ["same email twice, case-insensitive", { participants: [
      { kind: "external", name: "A", email: "a@b.example" },
      { kind: "external", name: "B", email: " A@B.example " },
    ] }, [{ field: "participants[1].email", code: "duplicate" }]],
  ];
  it.each(cases)("%s", (_n, patch, expected) => {
    const r = run(patch);
    expect(r.ok).toBe(false);
    expect(errorsOf(r)).toEqual(expected);
  });

  const badEmails = [
    "plainaddress", "@b.example", "a@b", "a@@b.example", "a b@c.example", "a@b..example", "a@-b.example",
    "a@b.example\r\nBcc: x@y.example", "<a@b.example>", "\"a\"@b.example", "a@b.example,c@d.example",
    "a@[127.0.0.1]", "a@1.2.3.4", ".a@b.example", "a.@b.example", "a@bücher.example",
  ];
  it.each(badEmails)("refuses the email %j", (email) => {
    expect(errorsOf(run({ participants: [{ kind: "external", name: "A", email }] }))).toEqual([
      { field: "participants[0].email", code: "invalid" },
    ]);
  });

  it("reports several invalid fields at once, in a stable order", () => {
    const r = run({
      title: "",
      plannedStart: "2026-11-01T10:00:00Z",
      plannedEnd: "2026-11-01T09:00:00Z",
      timeZone: "Nope/Zone",
      participants: [
        { kind: "external", name: "", email: "bad" },
        { kind: "user", userId: CREATOR },
        { kind: "external", name: "Ok" },
      ],
    });
    expect(errorsOf(r)).toEqual([
      { field: "title", code: "required" },
      { field: "plannedStart", code: "not_in_future" },
      { field: "plannedEnd", code: "not_after_start" },
      { field: "timeZone", code: "invalid" },
      { field: "participants[0].name", code: "required" },
      { field: "participants[0].email", code: "invalid" },
      { field: "participants[1].userId", code: "is_creator" },
      { field: "participants[2].email", code: "required" },
    ]);
  });

  it("names the list and each bad entry when 31 are given", () => {
    const r = run({ participants: [...users(30), { kind: "user", userId: CREATOR }] });
    expect(errorsOf(r)).toEqual([
      { field: "participants", code: "too_many" },
      { field: "participants[30].userId", code: "is_creator" },
    ]);
  });

  it("refuses a body that is not an object", () => {
    for (const body of [null, undefined, "x", 3, []]) {
      expect(errorsOf(validateSchedule(body, ctx))).toEqual([{ field: "body", code: "invalid" }]);
    }
  });

  it("carries no message text, only field and code", () => {
    for (const e of errorsOf(run({ title: "" }))) expect(Object.keys(e).sort()).toEqual(["code", "field"]);
  });
});

describe("validateSchedule: the clock is injected", () => {
  it("judges the future against the injected now, not the wall clock", () => {
    const body = { ...valid(), plannedStart: "2026-12-02T10:00:00Z", plannedEnd: "2026-12-02T11:00:00Z" };
    const early = validateSchedule(body, { ...ctx, now: () => new Date("2026-12-02T09:59:59Z") });
    const late = validateSchedule(body, { ...ctx, now: () => new Date("2026-12-02T10:00:00Z") });
    expect(early.ok).toBe(true);
    expect(errorsOf(late)).toEqual([{ field: "plannedStart", code: "not_in_future" }]);
  });

  it("does not mutate its input", () => {
    const body = valid();
    const copy = structuredClone(body);
    validateSchedule(body, ctx);
    expect(body).toEqual(copy);
  });
});
