/**
 * Route-test kit for the calendar routes (specs/20261126-meeting-scheduling T16; extended only by the tasks after it: T18 added `formBody`,
 * `seedDraft` and `addToCalendar`; T19 added `scheduled` and `changeSchedule`; T20 added `cancel`; T26 added `openChannel` and `sync`).
 *
 * `createCalendarKit()` is `routeKit` plus everything the scheduling routes reach, each faked at its edge:
 *
 *   - Google:        `FakeGoogleCalendar` behind the real `CalendarAccess` (domain `x.test`, the address of the kit's tokens),
 *                    installed with `setCalendarAccessForTests`; `kit.google` is the CURRENT fake (a fresh one per `reset`)
 *   - auth directory `GET /authz/users/directory` answered by a `fetch` wrapper from `kit.roster` (user id -> address), with a mode
 *                    (`ok`, `down`, `malformed`) and a record of the Authorization header it was asked with
 *   - activities-api the fake of src/test-support/fakeActivities.ts. The production code asks `env.ACTIVITIES_API_URL`; the wrapper
 *                    sends exactly those requests to the fake, so the real default path is the one exercised. The task-notice outbox's
 *                    delivery is pointed at it too (`setTaskNoticeDepsForTests`)
 *   - the switch:    `MEETINGS_CALENDAR` on for the file
 *
 * Call `await createCalendarKit()` ONCE at the top of a test file, before importing any route or runner module (the JWT middleware
 * must be loaded after the auth mocks), then `await kit.reset()` in `beforeEach`. Nothing here reaches Google or any network but 127.0.0.1.
 */

import { afterAll } from "bun:test";
import type { FakeGoogleCalendar } from "../calendar/fakeGoogleCalendar";
import { createKit } from "./routeKit";
import { startFakeActivities, type FakeActivities } from "./fakeActivities";

export type DirectoryMode = "ok" | "down" | "malformed";

/** The kit's token for `sub` has the address `<sub>@x.test`: the domain every kit session is allowed. */
export const KIT_DOMAIN = "x.test";

export async function createCalendarKit() {
  const kit = await createKit();
  const { env } = await import("../lib/env");
  const { setCalendarSwitchForTests } = await import("../calendar/featureSwitch");
  const { createCalendarAccess, setCalendarAccessForTests } = await import("../calendar/access");
  const { createFakeGoogleCalendar } = await import("../calendar/fakeGoogleCalendar");
  const { setTaskNoticeDepsForTests } = await import("../calendar/taskNotices");
  const { fakeServiceToken } = await import("./fakeActivities");

  const activities: FakeActivities = startFakeActivities();
  let google: FakeGoogleCalendar = createFakeGoogleCalendar();

  // ── the auth directory and activities-api, behind one fetch wrapper ─────────────────────────────────────────
  const roster = new Map<string, string>();
  const directory: { mode: DirectoryMode; calls: { authorization: string | null }[] } = { mode: "ok", calls: [] };
  const priorFetch = globalThis.fetch;
  const wrapper = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/authz/users/directory")) {
      directory.calls.push({ authorization: new Headers(init?.headers).get("authorization") });
      if (directory.mode === "down") return new Response("down", { status: 503 });
      if (directory.mode === "malformed") return Response.json({ users: [{ id: 5 }] });
      return Response.json({ users: [...roster].map(([id, email]) => ({ id, name: `Name ${id}`, email, entity: "welld" })) });
    }
    const activitiesBase = env.ACTIVITIES_API_URL?.replace(/\/+$/, "");
    if (activitiesBase && url.startsWith(`${activitiesBase}/`)) return priorFetch(`${activities.url}${url.slice(activitiesBase.length)}`, init);
    return priorFetch(input, init);
  }) as typeof fetch;
  globalThis.fetch = wrapper;

  afterAll(async () => {
    // Put the previous fetch back only if this wrapper is still the installed one: `routeKit`'s own afterAll restores the real fetch
    // from its spy, and putting the spy back AFTER that would leave a dead mock installed for every file that runs later.
    if (globalThis.fetch === wrapper) globalThis.fetch = priorFetch;
    setCalendarSwitchForTests(null);
    setCalendarAccessForTests(null);
    setTaskNoticeDepsForTests(null);
    await activities.stop();
  });

  const defaultRoster = (): void => {
    roster.clear();
    for (const id of ["ann", "bob", "carl", "dora"]) roster.set(id, `${id}@${KIT_DOMAIN}`);
  };

  /** The meeting host entities most tests start from: `crm/deal/d1`, `crm/company/c1`. */
  const seedHosts = (): void => {
    kit.fake.setEntity("deal", "d1", { title: "Big deal", href: "/crm/deals/d1" });
    kit.fake.setEntity("company", "c1", { title: "Acme", href: "/crm/companies/c1" });
  };

  /** A valid `POST /meetings/schedule` body: a deal-hosted, online, one-hour meeting tomorrow, no other participant. */
  function validBody(over: Record<string, unknown> = {}): Record<string, unknown> {
    const start = Date.now() + 24 * 3_600_000;
    return {
      host: { app: "crm", entityType: "deal", entityId: "d1" },
      title: "Quarterly review",
      format: "online",
      language: "en",
      plannedStart: new Date(start).toISOString(),
      plannedEnd: new Date(start + 3_600_000).toISOString(),
      timeZone: "Europe/Rome",
      participants: [],
      ...over,
    };
  }

  /**
   * `POST /meetings/schedule` as `sub` (null: no token). `key` is the `Idempotency-Key` (default: a fresh UUID; `null` sends none).
   * `headers` are added last, so a test can override anything.
   */
  async function schedule(
    sub: string | null,
    body: unknown,
    options: { key?: string | null; headers?: Record<string, string> } = {},
  ): Promise<Response> {
    const key = options.key === undefined ? crypto.randomUUID() : options.key;
    return kit.call(sub, "POST", "/meetings/schedule", body, { ...(key === null ? {} : { "Idempotency-Key": key }), ...options.headers });
  }

  /**
   * The form of `POST /meetings/{id}/schedule`: `validBody` without the host (the meeting's own stays) and without an origin task.
   * `over` is added last.
   */
  function formBody(over: Record<string, unknown> = {}): Record<string, unknown> {
    const { host: _host, ...rest } = validBody();
    return { ...rest, ...over };
  }

  /**
   * A hosted draft of `ann`, as `POST /meetings` makes it: `crm/deal/d1`, English, in person, titled so that no form value equals it,
   * planned for next week, no calendar event. `over` overrides the meeting's columns (a `null` host is a standalone meeting);
   * `participants` are the rows it already has (`{ userId }` or `{ name, organisation?, email? }`), each added by `ann`.
   */
  async function seedDraft(
    over: Record<string, unknown> = {},
    participants: { userId?: string; name?: string; organisation?: string; email?: string }[] = [],
  ) {
    return kit.db.meeting.create({
      data: {
        title: "Prep notes",
        format: "in_person",
        startsAt: new Date(Date.now() + 7 * 24 * 3_600_000),
        language: "en",
        source: "recorded",
        creatorUserId: "ann",
        hostApp: "crm",
        hostEntityType: "deal",
        hostEntityId: "d1",
        participants: {
          create: participants.map((p) => ({
            userId: p.userId ?? null,
            externalName: p.name ?? null,
            externalOrganisation: p.organisation ?? null,
            email: p.email ?? null,
            addedBy: "ann",
          })),
        },
        ...over,
      } as never,
    });
  }

  /**
   * `POST /meetings/{id}/schedule` as `sub` (null: no token). The `Idempotency-Key` header is `options.key` (default: a fresh UUID; `null`
   * sends none). `headers` are added last, so a test can override anything.
   */
  async function addToCalendar(
    sub: string | null,
    meetingId: string,
    body: unknown,
    options: { key?: string | null; headers?: Record<string, string> } = {},
  ): Promise<Response> {
    const idempotencyKey = options.key === undefined ? crypto.randomUUID() : options.key;
    return kit.call(sub, "POST", `/meetings/${meetingId}/schedule`, body, {
      ...(idempotencyKey === null ? {} : { "Idempotency-Key": idempotencyKey }),
      ...options.headers,
    });
  }

  /**
   * A scheduled meeting made the way the app makes one: `POST /meetings/schedule` as `sub` with `validBody(over)` (a deal-hosted, online,
   * one-hour meeting tomorrow). Returns the Meeting view (version 0); throws when the create was not a 201.
   */
  async function scheduled(over: Record<string, unknown> = {}, sub = "ann"): Promise<Record<string, any>> {
    const res = await schedule(sub, validBody(over));
    if (res.status !== 201) throw new Error(`the kit could not schedule a meeting: ${res.status} ${await res.text()}`);
    return (await res.json()) as Record<string, any>;
  }

  /**
   * `PATCH /meetings/{id}/schedule` as `sub` (null: no token). `If-Match` is `"s<options.version>"` (default 0, a meeting just scheduled;
   * `null` sends none). `headers` are added last, so a test can override anything.
   */
  async function changeSchedule(
    sub: string | null,
    meetingId: string,
    body: unknown,
    options: { version?: number | null; headers?: Record<string, string> } = {},
  ): Promise<Response> {
    const version = options.version === undefined ? 0 : options.version;
    return kit.call(sub, "PATCH", `/meetings/${meetingId}/schedule`, body, {
      ...(version === null ? {} : { "If-Match": `"s${version}"` }),
      ...options.headers,
    });
  }

  /** `POST /meetings/{id}/cancel` as `sub` (null: no token). `headers` are added last, so a test can override anything. */
  async function cancel(sub: string | null, meetingId: string, options: { headers?: Record<string, string> } = {}): Promise<Response> {
    return kit.call(sub, "POST", `/meetings/${meetingId}/cancel`, undefined, options.headers ?? {});
  }

  /**
   * `sub`'s watch channel, opened the way the channel job opens it (T24): the fake's first sync token is read BEFORE the channel is
   * created, so whatever happens in Google afterwards is in the next list. Returns the stored `calendar_channel` row.
   */
  async function openChannel(sub = "ann") {
    const { ensureChannel } = await import("../calendar/channels");
    const answer = await ensureChannel(
      { organiserUserId: sub, organiserEmail: `${sub}@${KIT_DOMAIN}` },
      { webhookUrl: "https://meetings-api.test.example/google/calendar/v1/notifications" },
    );
    if (answer === "failed") throw new Error(`the kit could not open a channel for ${sub}`);
    return kit.db.calendarChannel.findFirstOrThrow({ where: { organiserUserId: sub, state: "active" } });
  }

  /** One `calendar_sync` run for the channel (T26), as the job runs it, over the kit's fake Google. */
  async function sync(channelId: string, deps: { now?: () => Date; pageSize?: number } = {}) {
    const { syncChannel } = await import("../calendar/sync");
    return syncChannel(channelId, deps);
  }

  async function reset(): Promise<void> {
    await kit.reset();
    await kit.db.$executeRawUnsafe('TRUNCATE "schedule_request", "task_meeting_notice", "calendar_channel" CASCADE');
    google = createFakeGoogleCalendar();
    setCalendarAccessForTests(createCalendarAccess({ client: google, domains: [KIT_DOMAIN] }));
    setCalendarSwitchForTests(true);
    activities.reset();
    setTaskNoticeDepsForTests({
      baseUrl: activities.url,
      tokens: {
        async getToken() {
          return fakeServiceToken();
        },
        invalidate() {},
      },
    });
    defaultRoster();
    directory.mode = "ok";
    directory.calls.length = 0;
    seedHosts();
    for (const user of roster.keys()) kit.grant(user, "access");
  }

  return {
    ...kit,
    /** The current fake Google (replaced by every `reset`). */
    get google(): FakeGoogleCalendar {
      return google;
    },
    activities,
    /** Operai user id -> directory address (lower-case). `reset` restores ann, bob, carl and dora at `@x.test`. */
    roster,
    directory,
    validBody,
    formBody,
    seedDraft,
    schedule,
    addToCalendar,
    scheduled,
    changeSchedule,
    cancel,
    openChannel,
    sync,
    reset,
  };
}

export type CalendarKit = Awaited<ReturnType<typeof createCalendarKit>>;
