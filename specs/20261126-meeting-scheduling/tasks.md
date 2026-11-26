---
spec: 20261126
generated: 2026-11-26
---

# Tasks: Meeting scheduling — plan a meeting in Google Calendar from a deal, a company, a project or a task

Contracts are `plan.md` (approved 2026-11-26): Architecture (Google client, Atomicity, Sync, Hosts, Tasks, Calendar page,
Reminders/deactivation, Deployment order R8), Data model, API contracts, the Test strategy rows each `done when:` below
quotes, Risks R1–R12 and Security. Screens, flows, states and copy are `design.md` (F1–F12, S1–S8, Component inventory with
the 7 NEW entries, Copy keys plan). The spec is approved with amendments A1–A10; the plan's PA-1 to PA-5 are A6–A10.
Decisions: ADR 20261126-calendar-events-are-made-as-the-caller-through-domain-wide-delegation-… (C1, Proposed) and the
C2–C7 ADRs of T57. Domain prefixes:
- `[BE]` = backend-dev (meetings-api, auth, activities-api, crm-api, projects-api);
- `[FE]` = frontend-dev (operai-ui, meetings-ui, crm-ui, projects-ui, shell);
- `[OPS]` = devops (files only, no real provisioning, no Railway change);
- `[QE]` = spike, e2e, manual smoke and the owasp-reviewer pass (T62);
- `[DOC]` = docs (main loop).

**Tests never reach Google.** Every meetings-api test runs on `FakeGoogleCalendar` (T3) through `CalendarAccess` (T7); the
real adapter (T4) is tested only against stubbed `fetch` fixtures, and T4's preload fails any test that calls a
`googleapis.com` URL. So everything except T1, T60 and T63 proceeds without the owner's Workspace step. The code ships dark:
`MEETINGS_CALENDAR` defaults to `off` (T5, T8) and is turned on by the owner only after T63 (plan § Deployment step 7).
"On `<db>_test`" means `DATABASE_URL=postgresql://postgres:postgres@localhost:<isolated port>/<db>_test` on a Postgres
container dedicated to this worktree, migrated with `bun run db:deploy` under that URL — never the shared dev database on
:5435 (backend tests truncate tables). Bun runs through `mise exec bun@latest -- bun …`. FE tasks test against their app's
`src/test-support/fakeApi.ts`, not a running API. Cross-service contracts (meetings-api ↔ crm-api, projects-api,
activities-api, auth) are fixed by plan § API contracts, so each side is built and tested against fakes of the other and the
pairs carry no `deps:` edge; the order that matters is the release order of plan § Deployment (R8), written into T59.

- [ ] T1: [QE] **OWNER-DEPENDENT** R1/R2 spike: a script that, as a Google test user of the wellD Workspace, runs every Calendar method the plan uses under each scope of the plan's table (preferred and fallback) and registers a watch channel on `meetings-api.operai.welld.io`; outcome recorded, scrubbed recordings kept for T60 — refs: AC-1.4, AC-1.7, AC-1.9, AC-5.1, AC-5.7, AC-8.4 — deps: none
  - touch: `meetings-api/scripts/spike-google-calendar.ts`, `meetings-api/scripts/spike-google-calendar.test.ts`, `meetings-api/test-fixtures/google-calendar/recorded/*`, `specs/20261126-meeting-scheduling/plan.md` (a dated note under § Risks R1/R2, via the orchestrator)
  - done when: `cd meetings-api && bun test scripts/spike-google-calendar.test.ts` passes offline (the script's scrubber removes every email, summary, token and id other than the test event's before writing a fixture; the method/scope matrix renders); then, owner run: the matrix `events.insert` (with `conferenceData.createRequest`) / `patch` / `delete` / `get` / `list` (syncToken, 410) / `watch` / `channels.stop` / `freebusy.query` (a colleague) × {`calendar.events.owned`, `calendar.events`} and {`calendar.events.freebusy`, `calendar.freebusy`} is filled with pass/fail, push delivery to the webhook host is observed (or the Search Console / domain step R2 named), and the chosen scope pair is written in the dated plan note
  - owner step: needs the service account with domain-wide delegation for the four candidate scopes on a test user (runbook T59 § Spike); nothing else in this list waits for it except T60 and T63 — every other task runs against `FakeGoogleCalendar` (T3)

- [x] T2: [BE] meetings-api migrations: `20261126120000_scheduling_enums` (only `ALTER TYPE … ADD VALUE`: `cancelled` on `MeetingStatus` and `NoticeEvent`, the seven job kinds) and `20261126120100_meeting_scheduling` (columns, `calendar_event`, `schedule_request`, `calendar_channel`, `task_meeting_notice`, the hand-written CHECKs and partial indexes) — one task: the two are one numbered series (plan § Data model) — refs: AC-1.4, AC-1.6, AC-2.5, AC-2.6, AC-4.3, AC-5.9, AC-6.6 — deps: none
  - touch: `meetings-api/prisma/schema.prisma`, `meetings-api/prisma/migrations/20261126120000_scheduling_enums/*`, `meetings-api/prisma/migrations/20261126120100_meeting_scheduling/*`, `meetings-api/src/schema.test.ts`, `meetings-api/src/calendar/schema.calendar.test.ts`, `meetings-api/src/meetings/derived.ts` (only the placeholder arm, see note), `meetings-api/src/hosts/registry.ts` (only `NoticeEventName` gains `cancelled`), `meetings-api/src/jobs/handlers/index.ts` (only throwing stub entries for the seven new job kinds, replaced by T8), `meetings-api/src/jobs/runner.test.ts` (only the expected job-kind key list)
  - done when: `cd meetings-api && bun run db:deploy && bun run typecheck && bun test src/schema.test.ts src/calendar/schema.calendar.test.ts` passes on `meetings_test`: migration 1's SQL holds only `ALTER TYPE … ADD VALUE` lines; both apply on an empty DB and on one at `20261117120000`; each CHECK / index refuses its case (cancelled without `cancelledAt`/`cancelledVia`, `plannedEndsAt <= startsAt`, an upper-case or `@`-less participant email, the same email twice on a meeting, two `active` channels for one organiser, a second queued `calendar_sync` for a channel, a second live job of a singleton kind, a `deleted` task notice with a `plannedStart`); the schema test pins that `meeting_participant` has no CRM-contact column (AC-2.6); `git diff --stat -- meetings-api/prisma/migrations` lists only the two new folders
  - note: if `typecheck` fails on an exhaustive `MeetingStatus` switch, the arm is added in T9 — T2 may add only a `// T9` `throw` arm in `meetings-api/src/meetings/derived.ts`, which T9 replaces
  - note (re-sync 2026-11-26, found at implementation): the new enum values break `typecheck` in `hosts/registry.ts` (`NoticeEventName`) and `jobs/handlers/index.ts` (`Record<JobKind, JobHandler>`); T2 makes only those two minimal edits so its done-when can pass. T8 (deps T2) writes the final handler registry; T12 owns notice behaviour.

- [x] T3: [BE] meetings-api `CalendarClient` interface (closed error set `not_available | refused | changed | unavailable`) and the in-memory `FakeGoogleCalendar` with deterministic etags/`updated`, sync tokens and 410, watch/stop, free/busy, recurrence, and failure injection per method — refs: AC-1.5, AC-1.6, AC-5.7, AC-5.9, AC-8.5 — deps: none
  - touch: `meetings-api/src/calendar/calendarClient.ts`, `meetings-api/src/calendar/fakeGoogleCalendar.ts`, `meetings-api/src/calendar/fakeGoogleCalendar.test.ts`
  - done when: `cd meetings-api && bun run typecheck && bun test src/calendar/fakeGoogleCalendar.test.ts` passes: insert with a chosen id then a second insert of it → `409 duplicate`; every write bumps `etag` and `updated` monotonically on an injectable clock; `list(syncToken)` returns only items changed since, `showDeleted` includes cancelled ones, an invalidated token → 410; patch with a stale `If-Match` → `changed`; `freebusy` returns busy intervals and per-calendar `errors[]`; an event can be made recurring, and then `list`/`get` return its `recurrence` (and an instance its `recurringEventId`); injections `unavailable`, `refused`, `not_available`, `committed-then-timeout` (the write lands, the call throws) and 412 each fire once on the named method; every call is recorded with its subject and calendar id

- [ ] T4: [BE] meetings-api real Google adapter `googleCalendar.ts` (google-auth-library `JWT` per `(subject, scopes)` in a 500-entry LRU, scopes per call, 8 s request / 10 s token timeout, no library retry, closed error mapping) with contract tests on stubbed `fetch` and hand-built fixtures, and a suite-wide guard that no test reaches `googleapis.com` — refs: AC-1.4, AC-1.7, AC-1.9, AC-8.4 — deps: T3
  - touch: `meetings-api/src/calendar/googleCalendar.ts`, `meetings-api/src/calendar/googleCalendar.contract.test.ts`, `meetings-api/test-fixtures/google-calendar/*.json`, `meetings-api/test-fixtures/google-calendar/README.md`, `meetings-api/src/test-support/noGoogleNetwork.ts`, `meetings-api/bunfig.toml`
  - done when: `cd meetings-api && bun run typecheck && bun test src/calendar/googleCalendar.contract.test.ts` passes: the insert body carries `sendUpdates=all`, `conferenceDataVersion=1` and `conferenceData.createRequest.conferenceSolutionKey.type = hangoutsMeet` for `online` and no `conferenceData` for `in_person`; the `fields` masks are the plan's (the sync's `events.list` and `events.get` masks include `recurrence` and `recurringEventId`); the JWT assertion's `sub` is the subject passed in and `scope` is only that call's set; every path is `calendars/primary/…`; each row of the plan's error table maps to its closed code and no Google message text appears in the thrown error; the `bunfig.toml` preload makes any `fetch` to a `googleapis.com` URL fail the test that made it (a self-test proves it)

- [x] T5: [BE] meetings-api `env.ts` calendar group: `MEETINGS_CALENDAR=on|off` (default `off`), `MEETINGS_CALENDAR_PROVIDER=real|fake` (fake refused in production), `MEETINGS_CALENDAR_SA_KEY` (parsed with the `parseServiceAccountKey` posture, never echoed), `MEETINGS_CALENDAR_SCOPES` (only the plan's four), `MEETINGS_CALENDAR_DOMAINS`, `MEETINGS_CALENDAR_WEBHOOK_URL` / `_WEBHOOK_HOSTS`, `SUITE_PUBLIC_URL`, `ACTIVITIES_API_URL` — refs: AC-1.9, AC-5.8 — deps: none
  - touch: `meetings-api/src/lib/env.ts`, `meetings-api/src/lib/env.test.ts`, `meetings-api/src/test-support/testEnv.ts`
  - done when: `cd meetings-api && bun run typecheck && bun test src/lib/env.test.ts` passes: with nothing set the service starts with `MEETINGS_CALENDAR=off`; with `on` each missing variable of the group is named in the startup error; a scope outside the table, an `http:` webhook URL, a webhook host not in `_WEBHOOK_HOSTS`, and `PROVIDER=fake` with `NODE_ENV=production` are each refused; a malformed SA key is refused naming the variable and the error text contains no part of the value; default scopes are the preferred pair

- [x] T6: [BE] meetings-api recording notice (O1 wording, one constant per language) and the event description builder (notice + blank line + `<SUITE_PUBLIC_URL>/my-meetings/m/<id>`, nothing else) — refs: AC-3.1, AC-3.2, AC-3.3 — deps: none
  - touch: `meetings-api/src/calendar/recordingNotice.ts`, `meetings-api/src/calendar/recordingNotice.test.ts`
  - done when: `cd meetings-api && bun test src/calendar/recordingNotice.test.ts` passes: the IT and EN texts equal the spec's O1 strings byte for byte; `describe({ language, meetingId })` equals exactly `notice + "\n\n" + link` for both languages; a test feeds a meeting with host title, deal value, agenda and notes and asserts none appears in the output

- [ ] T7: [BE] meetings-api `CalendarAccess` — the only caller of the Google client: subject only from the verified JWT `email` (requests) or a stored `organiserEmail` (jobs), domain allowlist → `not_available` with no Google call, provider choice real/fake, per-subject semaphore (5 in flight), per-caller sliding windows, the directory email resolver (as the caller), and the static tests — refs: AC-1.9, AC-8.4, AC-8.5 — deps: T3, T4, T5
  - touch: `meetings-api/src/calendar/access.ts`, `meetings-api/src/calendar/access.test.ts`, `meetings-api/src/calendar/access.static.test.ts`, `meetings-api/src/calendar/rateLimit.ts`, `meetings-api/src/calendar/rateLimit.test.ts`, `meetings-api/src/calendar/directory.ts`, `meetings-api/src/calendar/directory.test.ts`
  - done when: `cd meetings-api && bun run typecheck && bun test src/calendar/access.test.ts src/calendar/access.static.test.ts src/calendar/rateLimit.test.ts src/calendar/directory.test.ts` passes: `access.static.test.ts` fails if any file under `src/` other than `access.ts` imports `googleCalendar.ts` or `google-auth-library`'s `JWT`, if any source builds a calendar id other than `primary`, or if any route module reads an email to impersonate from a body or query; an email outside `MEETINGS_CALENDAR_DOMAINS` → `not_available` and zero fake calls; the sixth concurrent call for one subject waits; the windows answer `retryAfter` past 20/min (availability) and 30/min (events); the directory resolver forwards the caller's Bearer, maps ids to lower-cased emails, returns `inactive` for an id outside the active roster and `identity_unavailable` when auth is down

- [ ] T8: [BE] meetings-api calendar scaffold: route groups as stubs (501) mounted through `calendar.routes.ts` behind the switch (`MEETINGS_CALENDAR=off` → 404 on every calendar route, no new job kind enqueued), the seven job-handler stubs registered, CORS `Idempotency-Key` / `If-None-Match`, the webhook's 1 KiB body limit, and the final auth-matrix rows of every new route — refs: AC-1.8, AC-5.8, AC-8.1 — deps: T2, T5
  - touch: `meetings-api/src/index.ts`, `meetings-api/src/meetings/meetings.routes.ts`, `meetings-api/src/calendar/calendar.routes.ts`, `meetings-api/src/calendar/featureSwitch.ts`, `meetings-api/src/calendar/featureSwitch.test.ts`, `meetings-api/src/calendar/routes/*.routes.ts`, `meetings-api/src/meetings/lookup.routes.ts`, `meetings-api/src/hosts/inviteeCandidates.routes.ts`, `meetings-api/src/jobs/handlers/index.ts`, `meetings-api/src/jobs/handlers/scheduleRecovery.ts`, `meetings-api/src/jobs/handlers/calendarSync.ts`, `meetings-api/src/jobs/handlers/calendarReconcile.ts`, `meetings-api/src/jobs/handlers/calendarChannels.ts`, `meetings-api/src/jobs/handlers/calendarDeactivation.ts`, `meetings-api/src/jobs/handlers/meetingReminder.ts`, `meetings-api/src/jobs/handlers/deliverTaskNotice.ts`, `meetings-api/src/matrix.test.ts`, `meetings-api/src/test-support/matrixKit.ts`, `meetings-api/src/jobs/runner.ts` (only the `assertJobKindEnabled(input.kind)` first statement of `enqueueJob`; re-sync 2026-11-26)
  - done when: `cd meetings-api && bun run typecheck && bun test src/matrix.test.ts src/calendar/featureSwitch.test.ts` passes on `meetings_test`: with `off`, each of `GET /calendar/v1/preflight`, `POST /meetings/schedule`, `POST|PATCH /meetings/{id}/schedule`, `POST /meetings/{id}/cancel`, `GET /meetings/{id}/schedule-state`, `GET /hosts/…/invitee-candidates`, `GET /calendar/v1/events`, `POST /calendar/v1/availability`, `POST /google/calendar/v1/notifications` answers 404 and `enqueueJob` refuses the new kinds; with `on` the matrix pins: user routes 401 without a JWT, 403 `meetings_access_required` without `meetings:access` (lookup: signed in only), the webhook reachable without Operai auth and outside the JWT middleware; a CORS preflight lists `Idempotency-Key` and `If-None-Match`; a 2 KiB webhook body → 413
  - note: every stub is replaced by its filler task (T11, T13, T14, T16–T30); fillers do not edit `matrix.test.ts`, `index.ts` or `jobs/handlers/index.ts` again

- [ ] T9: [BE] meetings-api `cancelled` status: derived status and view (`cancelled: { at, via }`, every `can.*` false except `deleteMeeting` for the creator), every capture / upload / text / agenda / attachment / transcript / summary / conversation / notes / title / participants / consent write → 409 `meeting_cancelled`, list status filter `cancelled`, `durationMs` null — refs: AC-4.7, AC-9.5, AC-10.2 — deps: T2
  - touch: `meetings-api/src/meetings/derived.ts`, `meetings-api/src/meetings/derived.test.ts`, `meetings-api/src/meetings/view.ts`, `meetings-api/src/meetings/view.test.ts`, `meetings-api/src/meetings/list.routes.ts`, `meetings-api/src/meetings/list.test.ts`, `meetings-api/src/meetings/rows.ts`, `meetings-api/src/meetings/cancelledGuard.ts`, `meetings-api/src/meetings/cancelled.test.ts`, `meetings-api/src/capture/*.routes.ts`, `meetings-api/src/agenda/agenda.routes.ts`, `meetings-api/src/attachments/attachments.routes.ts`, `meetings-api/src/transcript/transcript.routes.ts`, `meetings-api/src/summaries/summaries.routes.ts`, `meetings-api/src/conversation/conversation.routes.ts`, `meetings-api/src/notes/notes.routes.ts`, `meetings-api/src/meetings/title.routes.ts`, `meetings-api/src/meetings/core.routes.ts`, `meetings-api/src/meetings/participants.routes.ts`, `meetings-api/src/meetings/consent.routes.ts`
  - done when: `cd meetings-api && bun run typecheck && bun test src/meetings src/capture src/agenda src/attachments src/transcript src/summaries src/conversation src/notes` passes on `meetings_test`; `cancelled.test.ts` seeds a cancelled meeting and, table-driven over every write route, asserts 409 `meeting_cancelled` and no row changed; the creator's `DELETE` → 204; the creator, an Operai participant and a host reader still `GET` it (200); its view has `status: "cancelled"`, `cancelled.via`, `durationMs: null` and every `can.*` false except the creator's `deleteMeeting`; `GET /meetings?status=cancelled` lists it

- [ ] T10: [BE] meetings-api scheduled-meeting view and rule changes on existing routes: view `scheduled`, `schedule {…}` with `schedule.version` (= `scheduleVersion`, in the body because the UI cannot read `ETag`), participants' `email` (externals only) and `answer`, `ETag: "s<n>"`, `can.editSchedule|cancel|addToCalendar`, `can.link` false; rows `scheduled`, `plannedStart`, `plannedEnd`; `PATCH /meetings/{id}` → 409 `use_schedule` / `scheduled_host_locked`, title allowed after `draft` with no Google call; `PUT …/participants` → 409 `use_schedule`; `linkable-meetings` excludes scheduled; `POST /meetings` and the participants route accept an optional external `email` — refs: AC-2.5, AC-4.5, AC-4.6, AC-4.8, AC-6.1, AC-7.3 — deps: T9
  - touch: `meetings-api/src/meetings/view.ts`, `meetings-api/src/meetings/view.test.ts`, `meetings-api/src/meetings/rows.ts`, `meetings-api/src/meetings/schemas.ts`, `meetings-api/src/meetings/core.routes.ts`, `meetings-api/src/meetings/core.test.ts`, `meetings-api/src/meetings/participants.routes.ts`, `meetings-api/src/meetings/participants.test.ts`, `meetings-api/src/meetings/hostLink.test.ts`, `meetings-api/src/meetings/list.test.ts`, `meetings-api/src/hosts/hosts.routes.ts`, `meetings-api/src/hosts/hosts.routes.test.ts`, `meetings-api/src/calendar/scheduledRules.test.ts`, `meetings-api/src/test-support/routeKit.ts`
  - done when: `cd meetings-api && bun run typecheck && bun test src/meetings src/hosts src/calendar/scheduledRules.test.ts` passes on `meetings_test`: on a seeded scheduled draft `PATCH /meetings/{id}` with `title`, `startsAt`, `format` or `language` → 409 `use_schedule`, with `host` (set, change or null) → 409 `scheduled_host_locked` (also after `draft`); after recording started `PATCH` title → 200 and the fake Google records no call; `PUT …/participants` → 409 `use_schedule`; a participant and a host reader get `can.editSchedule/cancel/addToCalendar` false and the creator true; Operai participants' addresses never appear in the view; `schedule.version` equals the number in the `ETag: "s<n>"` header of the same response; `GET /hosts/…/linkable-meetings` omits a scheduled meeting; `POST /meetings` with an external `email` stores it lower-cased and an invalid one is 422 `participants[i].email`; host list and My meetings rows carry `scheduled`, `plannedStart`, `plannedEnd` under the existing visibility (a non-reader still sees nothing)

- [ ] T11: [BE] meetings-api hosts: registry entry `crm/company` (labels, visibility hint, `hostVisibleRequirement: deal:financials`, `notices`, `invitees`), `invitees: true` on `crm/deal` and `projects/project`, host client `invitees()` with at most one `via` hop to a registered host, `GET /hosts/{app}/{type}/{id}/invitee-candidates`, fake host gains company and invitees — refs: AC-1.1, AC-2.2, AC-2.3, AC-6.2, AC-6.3, AC-6.8 — deps: T8, T10
  - touch: `meetings-api/src/hosts/registry.ts`, `meetings-api/src/hosts/registry.test.ts`, `meetings-api/src/hosts/client.ts`, `meetings-api/src/hosts/client.test.ts`, `meetings-api/src/hosts/inviteeCandidates.routes.ts`, `meetings-api/src/hosts/inviteeCandidates.test.ts`, `meetings-api/src/hosts/hosts.routes.test.ts`, `meetings-api/src/test-support/fakeHost.ts`
  - done when: `cd meetings-api && bun run typecheck && bun test src/hosts` passes on `meetings_test`: production registry is exactly `crm/deal`, `crm/company`, `projects/project`, and `GET /hosts` lists the company with both languages' labels; a company-hosted host-visible meeting opens for a company reader with `meetings:access` and `deal:financials` and is 404 without `deal:financials`; `GET /hosts/crm/company/{id}/meetings` lists company-hosted meetings and not its deals'; invitee-candidates: deal/company → `ok` with only contacts that have an email, as `{ key, name, email }`; project `via` crm/company → the company's contacts; a second `via`, or a `via` to an unregistered host or one without `invitees` → `none`; `none` passes through; `closed`/`missing` → the identical 422; host down → 503 `host_unavailable`; the project host records only `resolve` and `invitees` calls (AC-6.8)

- [ ] T12: [BE] meetings-api host notices: event `cancelled` (title and `startsAt` null), `meeting.scheduled` on `linked`/`changed`, entity `company`, policy until-delivered for changes not made by the creator, and a `changed` notice only when title or planned start actually differ — refs: AC-5.9, AC-6.4, AC-6.5, AC-10.2 — deps: T2, T11
  - touch: `meetings-api/src/hosts/notices.ts`, `meetings-api/src/hosts/notices.test.ts`, `meetings-api/src/jobs/handlers/deliverHostNotice.ts`
  - done when: `cd meetings-api && bun run typecheck && bun test src/hosts/notices.test.ts` passes on `meetings_test`: the fake crm host receives `cancelled` with `meeting { id, title: null, startsAt: null, creatorId }` and the strict body keys of plan § Host contract additions; a company-hosted meeting's notices carry `entity.type: "company"`; `scheduled: true` rides `linked` and `changed`; a `changed` with an unchanged title and start writes no notice; a notice enqueued with `policy: untilDelivered` retries past the creator-path attempt budget; the project host still receives none

- [ ] T13: [BE] meetings-api origin task and task line: origin-task check as the caller (`GET {ACTIVITIES_API_URL}/activities/{taskId}`, host derived, fail closed), the `task_meeting_notice` outbox with its own `taskNoticeSeq`, the `deliver_task_notice` handler (`PUT`/`DELETE /system/v1/task-meetings/{meetingId}`, scope `task-meetings.write`, until delivered) and a fake activities-api — refs: AC-1.2, AC-6.6, AC-6.7, AC-10.2 — deps: T2, T8
  - touch: `meetings-api/src/calendar/originTask.ts`, `meetings-api/src/calendar/originTask.test.ts`, `meetings-api/src/calendar/taskNotices.ts`, `meetings-api/src/calendar/taskNotices.test.ts`, `meetings-api/src/jobs/handlers/deliverTaskNotice.ts`, `meetings-api/src/lib/serviceToken.ts`, `meetings-api/src/test-support/fakeActivities.ts`
  - done when: `cd meetings-api && bun run typecheck && bun test src/calendar/originTask.test.ts src/calendar/taskNotices.test.ts` passes on `meetings_test`: a pre-sales task with a deal → host `crm/deal/<deal>`, with only a company → `crm/company/<id>`, an operational task → `projects/project/<id>`; a mismatching request host → `origin_task_host_mismatch`, a parentless task → `origin_task_without_parent`, 404 → `origin_task_not_found`, activities-api down → `activities_unavailable` (never an allow), a non-task → `origin_task_not_found`; the caller's Bearer is forwarded; the outbox writes `linked/changed/cancelled/deleted` with increasing `seq` per meeting, the handler sends `{ seq, taskId, plannedStart, cancelled }` (`DELETE ?seq=` for deleted) with a service token holding `task-meetings.write`, retries on 5xx without limit of the creator budget, and settles on `200 { applied: false }`

- [ ] T14: [BE] meetings-api reminders: notification kinds `meeting_starting` / `meeting_not_recorded` (design S8 copy, EN+IT, meeting title clipped so the sentence stays whole), `enqueueReminders(meeting)` (two one-shot jobs at planned start and planned end + 15 min) and the `meeting_reminder` handler that re-derives due-ness and sends through notify-api with `idempotencyKey = meeting-reminder:<id>:<kind>:<plannedStart epoch>` — refs: AC-9.1, AC-9.2, AC-9.3, AC-9.4 — deps: T2, T8
  - touch: `meetings-api/src/lib/notificationCopy.ts`, `meetings-api/src/lib/notificationCopy.test.ts`, `meetings-api/src/lib/notify.ts`, `meetings-api/src/lib/notify.test.ts`, `meetings-api/src/calendar/reminders.ts`, `meetings-api/src/calendar/reminders.test.ts`, `meetings-api/src/jobs/handlers/meetingReminder.ts`
  - done when: `cd meetings-api && bun run typecheck && bun test src/lib/notificationCopy.test.ts src/lib/notify.test.ts src/calendar/reminders.test.ts` passes on `meetings_test`: both kinds exist in `NOTIFICATION_KINDS` and both languages (the parity test); a 200-character title is clipped with the call to action intact in both; the bodies carry nothing of the meeting; at planned start the fake notify receives `meeting_starting` for the creator with link `/my-meetings/m/<id>` and the key above; still `draft` at end + 15 min → `meeting_not_recorded`; recorded, cancelled, deleted, or planned start moved since enqueue → nothing sent and the job is done; the same job run twice (and on two workers) sends one key; `grep -n meetings notify-api/src` shows `meetings` is not an origin excluded from push (notify-api unchanged)

- [ ] T15: [BE] meetings-api schedule validator (pure, shared by create, add-to-calendar and change): title 1–200 trimmed, format, language, start in the future, end after start and ≤ 3 h later, IANA time zone, ≤ 30 participants (creator not counted and refused if listed), no duplicate user id or email, externals name 1–100 / organisation ≤ 100 / valid email ≤ 254, email required on every external — refs: AC-1.3, AC-2.1, AC-2.4, AC-2.5, AC-7.3 — deps: none
  - touch: `meetings-api/src/calendar/validate.ts`, `meetings-api/src/calendar/validate.test.ts`
  - done when: `cd meetings-api && bun test src/calendar/validate.test.ts` passes: a table of valid and invalid bodies yields the plan's `errors[{ field, code }]` naming each invalid field (`title`, `plannedStart`, `plannedEnd`, `timeZone`, `participants[i].email`, `participants[i].name`, `participants`), several at once; 30 participants pass and 31 fail; the creator's own id in the list fails; the clock is injected

- [ ] T16: [BE] meetings-api `POST /meetings/schedule`: validate, host and origin task as the caller, directory emails, `Idempotency-Key` + `schedule_request` claim with the caller-chosen meeting id and event id, Google `events.insert` first, the one creating transaction (meeting `draft`, `source=recorded`, participants with emails, `calendar_event`, `linked` host + task notices, reminders, channel wake-up), compensation on a failed transaction — refs: AC-1.2, AC-1.3, AC-1.4, AC-1.5, AC-1.6, AC-1.7, AC-1.8, AC-1.9, AC-2.1, AC-2.2, AC-2.4, AC-2.5, AC-2.6, AC-3.1, AC-3.3, AC-3.4, AC-6.4, AC-6.8, AC-9.5 — deps: T6, T7, T8, T10, T11, T12, T13, T14, T15
  - touch: `meetings-api/src/calendar/routes/schedule.routes.ts`, `meetings-api/src/calendar/scheduleService.ts`, `meetings-api/src/calendar/scheduleRequests.ts`, `meetings-api/src/calendar/schedule.create.test.ts`, `meetings-api/src/calendar/schedule.idempotency.test.ts`, `meetings-api/src/test-support/calendarKit.ts`
  - done when: `cd meetings-api && bun run typecheck && bun test src/calendar/schedule.create.test.ts src/calendar/schedule.idempotency.test.ts` passes on `meetings_test` on the fake Google: one meeting `draft` and one fake event with organiser = caller email, planned time, title, attendees (organiser, Operai participants' directory emails, externals with `displayName`), description = T6's output, `extendedProperties.private.operaiMeetingId`, Meet request only for `online`; refused / not_available / unavailable / committed-then-timeout-with-get-404 → no meeting row, no event, 502 `calendar_refused` / 422 `calendar_not_available` / 503 `calendar_unavailable`; an email outside the domains → 422 with zero Google calls; same key twice, a concurrent pair and a retry after a timeout → one meeting, one event (200 on the repeat, 409 `schedule_in_progress` + `Retry-After` while leased, 422 `idempotency_key_reused` on a different body); no `meetings:access` → 403 and an unreadable host → the identical 422 with no Google call; a DB failure after insert → `events.delete(sendUpdates=all)` and 503; a picked CRM contact is stored as an external with name/organisation/email and no contact id, unchanged after the fake host renames it (AC-2.6); the fake crm host gets `linked` with `scheduled: true` and `startsAt` = planned start; a project host gets no notice; recording start on the new draft without consent → refused as today (AC-3.4); its view has `durationMs: null`
  - note: `calendarKit.ts` (fake Google + fake activities + fake auth directory wired for route tests) is created here and extended only by tasks ordered after T16

- [ ] T17: [BE] meetings-api `schedule_recovery` job: a still-`pending` request with an expired lease and no meeting → `events.get` as the stored organiser, `events.delete(sendUpdates=all)` if it landed, request deleted; 3 attempts then `[calendar] orphan event NOT removed` — refs: AC-1.5, AC-1.6 — deps: T16
  - touch: `meetings-api/src/jobs/handlers/scheduleRecovery.ts`, `meetings-api/src/calendar/scheduleRecovery.test.ts`
  - done when: `cd meetings-api && bun test src/calendar/scheduleRecovery.test.ts` passes on `meetings_test`: a committed-then-timeout insert with no retry leaves an event; 3 minutes later (fake clock) the job deletes it with `sendUpdates=all` and the request row; a request whose meeting exists is deleted with no Google call; Google transient errors retry 3 times then log the closed line with no email, title or id

- [ ] T18: [BE] meetings-api `POST /meetings/{id}/schedule` (Add to calendar, US-7): creator, `draft`, host set, no event; same create path with the meeting's id — refs: AC-7.1, AC-7.2, AC-7.3 — deps: T16
  - touch: `meetings-api/src/calendar/routes/schedule.routes.ts`, `meetings-api/src/calendar/scheduleService.ts`, `meetings-api/src/calendar/schedule.addToCalendar.test.ts`, `meetings-api/src/test-support/calendarKit.ts`
  - done when: `cd meetings-api && bun test src/calendar/schedule.addToCalendar.test.ts` passes on `meetings_test`: a hosted draft becomes scheduled with one fake event under the create rules (notice, Meet, attendees); a standalone meeting → 409 `no_host`, not `draft` → 409 `not_draft`, already scheduled → 409 `already_scheduled`, a participant or host reader → 403 `creator_only`, a frozen creator → 403 `frozen`; an external without email → 422 `participants[i].email` `required` and no Google call; the same idempotency rules hold

- [ ] T19: [BE] meetings-api `PATCH /meetings/{id}/schedule` (`If-Match: "s<n>"`): creator control, `draft`, validation, write lease, Google `events.patch` with the stored etag (`sendUpdates=all`, attendees reset to participants, description in the possibly new language, conference added/removed), then the change transaction (version bump, `changed` notices, reminders re-enqueued) — refs: AC-1.7, AC-3.1, AC-4.1, AC-4.2, AC-4.5, AC-4.6, AC-5.5, AC-9.3 — deps: T18
  - touch: `meetings-api/src/calendar/routes/scheduleChange.routes.ts`, `meetings-api/src/calendar/scheduleChange.ts`, `meetings-api/src/calendar/scheduleService.ts`, `meetings-api/src/calendar/schedule.change.test.ts`, `meetings-api/src/test-support/calendarKit.ts`
  - done when: `cd meetings-api && bun test src/calendar/schedule.change.test.ts` passes on `meetings_test`: title/time/format/participants change the fake event the same way with `sendUpdates=all`; `in_person → online` adds a Meet request and back removes it; a language change rewrites the description; attendees added in Google are removed by the next PATCH (AC-5.5); fake unavailable/refused → 503/502, meeting unchanged, lease released; Google 412 → 409 `calendar_changed`; missing `If-Match` → 428, stale → 412 `stale`; not creator → 403, after recording start → 409 `not_draft` with no Google call; a moved start re-enqueues both reminders and the old ones no-op; AC-1.3 and US-2 rules reuse T15

- [ ] T20: [BE] meetings-api `POST /meetings/{id}/cancel` and the scheduled branch of `DELETE /meetings/{id}` (creator and `meeting:erase`, A8): Google `events.delete(sendUpdates=all)` first (404/410 = success), any failure → nothing changed or deleted; then `cancelled` (`cancelledVia=creator`) with `cancelled` host + task notices, or the delete transaction with `deleted` notices; no Google call for a past, non-draft or cancelled meeting — refs: AC-4.3, AC-4.4, AC-4.7, AC-6.5, AC-6.6, AC-9.3 — deps: T19, T9
  - touch: `meetings-api/src/calendar/routes/cancel.routes.ts`, `meetings-api/src/calendar/cancel.ts`, `meetings-api/src/calendar/scheduleService.ts`, `meetings-api/src/calendar/schedule.cancel.test.ts`, `meetings-api/src/meetings/delete.routes.ts`, `meetings-api/src/meetings/delete.test.ts`, `meetings-api/src/test-support/calendarKit.ts`
  - done when: `cd meetings-api && bun test src/calendar/schedule.cancel.test.ts src/meetings/delete.test.ts` passes on `meetings_test`: cancel → `cancelled`, `cancelledVia: creator`, the fake event deleted with `sendUpdates=all`, `cancelled` host and task notices written, reminders then no-op; Google failure on cancel → 503/502 and the meeting still `draft`; delete of a future scheduled draft by the creator and by an erase holder → event cancelled first, failure → 503/502 and the meeting still exists; delete of a past-end, non-draft or cancelled meeting → 204 with zero Google calls; `already_cancelled`, `not_scheduled`, `not_draft` → 409; a participant cannot cancel (403)

- [ ] T21: [BE] meetings-api `GET /calendar/v1/preflight` (calendar `available|unavailable`, recording notice in both languages from T6, cached 5 min per caller; 503 when the check itself fails) and `GET /meetings/{id}/schedule-state` (DB only, `ETag` + `If-None-Match` → 304) — refs: AC-1.9, AC-3.2, AC-5.4 — deps: T6, T7, T8, T10
  - touch: `meetings-api/src/calendar/routes/preflight.routes.ts`, `meetings-api/src/calendar/routes/scheduleState.routes.ts`, `meetings-api/src/calendar/preflight.test.ts`, `meetings-api/src/calendar/scheduleState.test.ts`
  - done when: `cd meetings-api && bun test src/calendar/preflight.test.ts src/calendar/scheduleState.test.ts` passes on `meetings_test`: an out-of-domain email and a fake `not_available` token → `unavailable`; token endpoint down → 503 `calendar_unavailable`; a second call within 5 min makes no Google call; `recordingNotice` equals T6's constants; schedule-state returns status, planned times, `scheduleVersion`, `lastSyncedAt` and per-participant answers, 304 on a matching `If-None-Match` built from the body (`"s<scheduleVersion>.<lastSyncedAt epoch ms>"`, `.0` when never synced) and 200 again after an answer changes `lastSyncedAt` with the version unchanged, the identical 404 to a non-reader, and never calls Google

- [ ] T22: [BE] meetings-api `POST /meetings/lookup { ids ≤ 50 }` → `{ id, title }` only for meetings the caller can open (the `openMeeting` rule), the others absent indistinguishably (A1) — refs: AC-6.6, AC-6.7 — deps: T8, T10
  - touch: `meetings-api/src/meetings/lookup.routes.ts`, `meetings-api/src/meetings/lookup.test.ts`
  - done when: `cd meetings-api && bun test src/meetings/lookup.test.ts` passes on `meetings_test`: the creator, an Operai participant and a host reader get the title; a reader of the task who cannot open the meeting, an unknown id and a deleted id are all simply absent with the same 200 shape and timing class (no host call for a non-candidate); 51 ids → 422; host resolver down → the host-reader items absent (fail closed)

- [ ] T23: [BE] meetings-api webhook `POST /google/calendar/v1/notifications`: verified only when channel id names an `active|stopping` channel, the SHA-256 of the token matches (`timingSafeEqual`) and the resource id matches; verified and not `sync` → one coalesced `calendar_sync` job (due in 3 s) and `lastNotifiedAt`; 204 in every case; 120/min per source and 600/min global → 429; one closed-reason log line, no header value — refs: AC-5.1, AC-5.8 — deps: T2, T7, T8
  - touch: `meetings-api/src/calendar/routes/webhook.routes.ts`, `meetings-api/src/calendar/webhook.test.ts`
  - done when: `cd meetings-api && bun test src/calendar/webhook.test.ts` passes on `meetings_test`: unknown channel, wrong token, wrong resource id, malformed UUID, missing headers and a `stopped` channel → 204, no job, nothing changed, one log line with a closed reason and none of the header values; a valid push → 204 and exactly one queued sync even after 10 pushes in a burst; `X-Goog-Resource-State: sync` → no job; the rate limits answer 429 past their budget; the body is never parsed

- [ ] T24: [BE] meetings-api watch channels and the self-rescheduling singleton helper: create (random UUID id, 32-byte token stored as SHA-256, ttl 7 days, initial sync token with an id-only `fields` mask), renew < 24 h before expiry (new first, then `channels.stop` the old), stop when no followed meeting, retry failed creations; `calendar_channels` hourly and on wake-up — refs: AC-5.1, AC-5.2, AC-5.3, AC-5.4, AC-5.7 — deps: T7, T8
  - touch: `meetings-api/src/calendar/channels.ts`, `meetings-api/src/calendar/channels.test.ts`, `meetings-api/src/jobs/singletons.ts`, `meetings-api/src/jobs/singletons.test.ts`, `meetings-api/src/jobs/handlers/calendarChannels.ts`
  - done when: `cd meetings-api && bun test src/calendar/channels.test.ts src/jobs/singletons.test.ts` passes on `meetings_test`: an organiser with a followed meeting gets one `active` channel, the token never stored in clear; 23 h before expiry the job creates the new channel then stops the old, both verifying during the overlap; an organiser with none left gets `channels.stop`; a failed creation is retried next run and logged; singletons: at most one live job per kind across two runners (the partial index), re-enqueued after success and after failure, started at boot only with `MEETINGS_CALENDAR=on`

- [ ] T25: [BE] meetings-api sync merge function (pure): given the stored meeting/event state and a Google item → the change to apply (ignore non-draft, ignore `updated` ≤ stored, cancelled, time and title as they are with title trimmed/clipped, answers by lower-cased email with `needsAction → no_answer`, attendees never added or removed, recurring → detached) — refs: AC-5.1, AC-5.2, AC-5.3, AC-5.4, AC-5.5, AC-5.6, AC-5.9 — deps: T3
  - touch: `meetings-api/src/calendar/merge.ts`, `meetings-api/src/calendar/merge.test.ts`
  - done when: `cd meetings-api && bun test src/calendar/merge.test.ts` passes: table cases for each rule; a time moved into the past or to 5 h is taken as it is; a replayed item and an older item return no change; out-of-order items applied in any order end in the latest version's state; a `recurrence` / `recurringEventId` item returns `detach`; an attendee not among participants is ignored; the organiser's own answer is not mapped

- [ ] T26: [BE] meetings-api `calendar_sync` job (one organiser): paginated incremental `events.list(syncToken, showDeleted)` as the stored organiser with the plan's `fields` mask (incl. `recurrence`, `recurringEventId`), non-Operai items dropped on the id check unread, T25 applied per meeting under `lockMeeting` in one transaction (cancel via T20's transaction with `cancelledVia=google`, time/title with `scheduleVersion + 1`, until-delivered `changed` notices only on real change, task notices, reminders), skip and re-queue in 30 s while a write lease is held, sync token saved after the last page, 410 → per-meeting `events.get` then a new token — refs: AC-5.1, AC-5.2, AC-5.3, AC-5.4, AC-5.5, AC-5.6, AC-5.9, AC-6.4, AC-9.3 — deps: T20, T24, T25
  - touch: `meetings-api/src/calendar/sync.ts`, `meetings-api/src/calendar/sync.test.ts`, `meetings-api/src/jobs/handlers/calendarSync.ts`, `meetings-api/src/test-support/calendarKit.ts`
  - done when: `cd meetings-api && bun test src/calendar/sync.test.ts` passes on `meetings_test`: the fake moves an event → push (T23) → job → planned time updated within the fake-clock 5 min, reminders moved; cancels or deletes → `cancelled` with `cancelledVia: google` and both notices; retitles → title follows with one `changed` notice; answers → participant `answer`, no answer → `no_answer`; attendees added/removed in Google → participants unchanged; a non-draft meeting is untouched by retitle/move/cancel; the same page replayed and pages out of order → final state = latest and one host notice; a meeting with a live write lease is skipped and re-queued; an event made recurring in the fake → nothing applied (T25 `detach`) and a closed-code log line; 410 → `events.get` per followed meeting and a new token; a personal event in the same page is neither stored nor logged (asserted on the log sink)

- [ ] T27: [BE] meetings-api `calendar_reconcile` singleton (every 20 minutes): runs the sync for every active channel and creates the missing channel of an organiser with a followed meeting — refs: AC-5.7 — deps: T26
  - touch: `meetings-api/src/jobs/handlers/calendarReconcile.ts`, `meetings-api/src/calendar/reconcile.test.ts`
  - done when: `cd meetings-api && bun test src/calendar/reconcile.test.ts` passes on `meetings_test`: a change whose push was dropped is applied by the next reconcile run; the job re-enqueues itself at +20 min (asserted cadence ≤ 20 min, so AC-5.7's 1 h holds with margin); an organiser whose channel creation failed gets one; a channel that cannot be created leaves the organiser on reconciliation (logged, no crash)

- [ ] T28: [BE] meetings-api deactivation (US-10): `calendar_deactivation` singleton every 20 minutes asks auth `POST /system/users/status` (service token `users.status.read`, batches of 100) about creators of future scheduled drafts; for each `deleted` creator: `events.delete(sendUpdates=all)` as the stored organiser, then `cancelled` (`cancelledVia=deactivation`) with notices, channel stopped; Google `not_available` → cancelled anyway, event left to Google, failure recorded for an administrator (A7); transient → next run — refs: AC-10.1, AC-10.2, AC-10.3 — deps: T13, T20, T24
  - touch: `meetings-api/src/calendar/deactivation.ts`, `meetings-api/src/calendar/deactivation.test.ts`, `meetings-api/src/jobs/handlers/calendarDeactivation.ts`, `meetings-api/src/lib/userStatus.ts`, `meetings-api/src/lib/userStatus.test.ts`, `meetings-api/src/lib/serviceToken.ts`, `meetings-api/src/test-support/testAuth.ts`
  - done when: `cd meetings-api && bun test src/calendar/deactivation.test.ts src/lib/userStatus.test.ts` passes on `meetings_test`: the fake auth says `deleted` → each of that creator's future scheduled drafts becomes `cancelled` with `cancelledVia: deactivation`, the fake event deleted with `sendUpdates=all`, host and task `cancelled` notices, channel stopped; past or non-draft meetings untouched and still frozen (403 `frozen` on a write); fake Google `not_available` → still cancelled, no retry, one `[calendar] deactivation: event left to Google` admin line with the meeting id only; `unavailable` → left `draft` and done next run; auth down → nothing changes; reactivation (`active` again) → the cancelled meetings stay cancelled; cadence ≤ 20 min asserted; the service token asks exactly `users.status.read`

- [ ] T29: [BE] meetings-api `GET /calendar/v1/events?from&to` (≤ 8 days): the caller's `primary` events (`singleEvents`, ≤ 4 pages, `eventType = workingLocation` dropped, `declined` from the `self` attendee), the Operai join by event id then `openMeeting` (no hint when not openable), `operaiMeetings` from the DB always, `google: ok|unavailable|not_available`; nothing stored or logged — refs: AC-8.2, AC-8.3, AC-8.4, AC-8.6, AC-8.7 — deps: T7, T8, T10
  - touch: `meetings-api/src/calendar/routes/events.routes.ts`, `meetings-api/src/calendar/events.ts`, `meetings-api/src/calendar/events.test.ts`
  - done when: `cd meetings-api && bun test src/calendar/events.test.ts` passes on `meetings_test`: the fake calendar's events come back with title and time; a self-declined event has `declined: true`; working-location entries are absent, out-of-office and focus time present; an event of a meeting the caller can open has `operai { meetingId, host }`, one they cannot open has `operai: null` and is otherwise identical; every fake call is `primary` of the caller's subject; fake unavailable → `google: "unavailable"` with `operaiMeetings` listing the caller's scheduled meetings of the period; an out-of-domain caller → `not_available` with no Google call; `to - from` > 8 days → 422; past 30/min → 429 + `Retry-After`

- [ ] T30: [BE] meetings-api `POST /calendar/v1/availability { from, to ≤ 50 h, whole days in the caller's time zone, userIds 1..31 }`: ids → emails through the directory as the caller, one `freebusy.query` as the caller, per user `known` with `[{start,end}]` only or `unknown` — refs: AC-8.4, AC-8.5 — deps: T7, T8
  - touch: `meetings-api/src/calendar/routes/availability.routes.ts`, `meetings-api/src/calendar/availability.ts`, `meetings-api/src/calendar/availability.test.ts`
  - done when: `cd meetings-api && bun test src/calendar/availability.test.ts` passes on `meetings_test`: one fake `freebusy` call whose subject is the caller and whose items are the users' emails; the answer objects have only `userId`, `state` and `busy[].start/end` (a deep-key assertion); a per-calendar `errors[]`, a non-domain user and a whole-call failure → `unknown` for those (or all) rows with 200; a window of 51 h, a window not on day boundaries, 32 ids → 422; directory down → 503 `identity_unavailable`; past 20/min → 429

- [ ] T31: [BE] meetings-api calendar privacy and isolation sweep: `logPrivacy.test.ts` extended to every calendar route and job (no email, title, token, header value or Google text in any log line), the no-network guard over the whole suite, and the static rules re-run over the finished module — refs: AC-5.8, AC-8.4, AC-2.5 — deps: T16, T17, T18, T19, T20, T21, T22, T23, T24, T26, T27, T28, T29, T30
  - touch: `meetings-api/src/logPrivacy.test.ts`, `meetings-api/src/calendar/isolation.test.ts`
  - done when: `cd meetings-api && bun run typecheck && bun test` passes on `meetings_test` (the whole suite, with the T4 guard active); `logPrivacy.test.ts` drives create, change, cancel, delete, webhook (valid and forged), sync with a personal event, availability, events page, reminders and deactivation and finds none of the seeded emails, titles, tokens, header values or Google error strings in the captured log; `isolation.test.ts` asserts no notify-api call ever names an external participant (AC-2.5) and that `access.static.test.ts` still passes

- [ ] T32: [BE] auth: scopes `users.status.read` and `task-meetings.write` in `KNOWN_SERVICE_SCOPES`; `DOCUMENTED_CLIENT_SCOPES["meetings-api"] = "notifications.push host-notices.send users.status.read task-meetings.write"`; new `POST /system/users/status` (sub allowlist `system:meetings-api`, ids 1..100, `active|deleted|unknown` only, per-service limits) — refs: AC-10.1, AC-10.3, AC-6.6 — deps: none
  - touch: `auth/src/system/serviceClients.ts`, `auth/src/system/serviceClients.test.ts`, `auth/src/system/serviceClients.calendar.test.ts`, `auth/src/system/usersStatus.routes.ts`, `auth/src/system/usersStatus.routes.test.ts`, `auth/src/system/systemRateLimits.ts`, `auth/src/system/systemRateLimits.test.ts`, `auth/src/index.ts`, `auth/.env.example`, `.changeset/auth-users-status.md`
  - done when: `cd auth && bun run typecheck && bun test src/system` passes on `auth_test`: a token for `meetings-api` holding each new scope is minted and an unknown scope still refused; the documented client string is exact; `/system/users/status` answers a soft-deleted user `deleted`, an active one `active`, an unknown id `unknown`, carries no name or email (deep-key assertion), refuses a user JWT, another service's token and a token without the scope (401/403), 101 ids → 422, and is limited per verified service like the other `/system` routes

- [x] T33: [BE] activities-api migration `20261126130000_scheduled_meetings` (`meetingScheduled`, `meetingCancelled`, `task_scheduled_meeting`, `task_meeting_state`, `activity_host_shape` relaxed for a company-hosted meeting, `activity_meeting_id_only_on_meetings` extended) and the meeting mirror: company host (no deal), `cancelled` keeps the row and sets the flag, `scheduled` stored; meeting view gains `scheduled`, `cancelled` — refs: AC-6.4, AC-6.5, AC-10.2 — deps: none
  - touch: `activities-api/prisma/schema.prisma`, `activities-api/prisma/migrations/20261126130000_scheduled_meetings/*`, `activities-api/src/db.constraints.test.ts`, `activities-api/src/system/meetingMirror.ts`, `activities-api/src/system/system.routes.ts`, `activities-api/src/system/system.test.ts`, `activities-api/src/activities/view.ts`, `.changeset/activities-api-scheduled-meetings.md`
  - done when: `cd activities-api && bun run db:deploy && bun run typecheck && bun test src/db.constraints.test.ts src/system` passes on `activities_test`: a `linked` with `company` and no deal creates the meeting activity on that company with `dealId = null` and occurred-at = `startsAt`; a deal host still files on the deal's company with the deal; `changed` moves title and occurred-at; `cancelled` keeps the row with `meetingCancelled = true`; `deleted`/`unlinked` remove it; the ordering guard drops a stale seq; the CHECKs refuse the two flags on a non-meeting row; the activity view exposes `meeting.scheduled` and `meeting.cancelled`

- [ ] T34: [BE] activities-api `PUT`/`DELETE /system/v1/task-meetings/{meetingId}` (scope `task-meetings.write`, sub `system:meetings-api`, seq + tombstone) and `scheduledMeetings: [{ meetingId, plannedStart, cancelled }]` on every task in every payload (`GET /tasks`, `GET /activities`, `GET /activities/{id}`, CRM, project, My tasks), ordered by planned start, no title — refs: AC-6.6, AC-6.7, AC-6.8, AC-10.2 — deps: T33
  - touch: `activities-api/src/system/taskMeetings.routes.ts`, `activities-api/src/system/taskMeetings.test.ts`, `activities-api/src/index.ts`, `activities-api/src/auth/systemAuth.middleware.ts`, `activities-api/src/activities/view.ts`, `activities-api/src/activities/load.ts`, `activities-api/src/activities/scheduledMeetings.test.ts`, `activities-api/src/tasks/tasks.routes.ts`, `activities-api/src/tasks/tasks.test.ts`, `activities-api/src/matrix.test.ts`, `activities-api/src/openapi/registry.ts`, `.changeset/activities-api-task-meetings.md`
  - done when: `cd activities-api && bun run typecheck && bun test` passes on `activities_test`: `PUT` creates the line, a lower or equal seq → `applied: false`, `DELETE` tombstones and a later `PUT` cannot resurrect it, a deleted task or a non-task → `applied: false` and settled; a user JWT, another service and a token without the scope are refused; two meetings from one task come back as two entries in planned order on every task route, to every reader of the task, with no `title` key anywhere (deep-key assertion); a project task carries its line and nothing is written to projects-api

- [x] T35: [BE] crm-api meeting host: `resolve` accepts `entityType: "company"` (`open` with name, `/crm/companies/<id>`, `hostVisible = deal:financials`; `closed`; `missing`); notices accept `entity.type: "company"`, event `cancelled` and `meeting.scheduled`, forwarded to the activities mirror as `{ company: { id } }` with no deal — refs: AC-6.2, AC-6.3, AC-6.4, AC-6.5 — deps: none
  - touch: `crm-api/src/meeting-host/resolve.routes.ts`, `crm-api/src/meeting-host/resolve.test.ts`, `crm-api/src/meeting-host/notices.routes.ts`, `crm-api/src/meeting-host/notices.test.ts`, `crm-api/src/lib/activities.ts`, `crm-api/src/lib/activities.test.ts`, `crm-api/src/test-support/world.ts`, `.changeset/crm-api-company-host.md`
  - done when: `cd crm-api && bun run typecheck && bun test src/meeting-host src/lib/activities.test.ts` passes on `crm_test`: company resolve for a `crm:access` holder → `open` with the company name, href and `hostVisible: "deal:financials"`, without → `closed`, unknown → `missing`; a `cancelled` notice with null title/startsAt is accepted and forwarded with `event: cancelled`; a company notice is forwarded with `company` and no `deal`; `scheduled` passes through; an unknown key is still refused (strict body)

- [ ] T36: [BE] crm-api `POST /meeting-host/v1/invitees` (caller's JWT) for `deal` and `company`: `ok` with organisation and up to 200 non-archived contacts that have an email, `closed`/`missing` otherwise — refs: AC-2.2, AC-2.3, AC-2.6 — deps: T35
  - touch: `crm-api/src/meeting-host/invitees.routes.ts`, `crm-api/src/meeting-host/invitees.test.ts`, `crm-api/src/index.ts`, `crm-api/src/matrix.test.ts`, `crm-api/src/test-support/world.ts`, `.changeset/crm-api-invitees.md`
  - done when: `cd crm-api && bun run typecheck && bun test src/meeting-host src/matrix.test.ts` passes on `crm_test`: a deal → its company's contacts with email only (a contact without email and an archived one absent), organisation = company name; a company → the same; a caller without `crm:access` → `closed`, unknown id → `missing`; at most 200; the matrix pins the route to a user JWT; nothing in crm-api references meetings participants (AC-2.6: an erased contact has no meetings path to follow)

- [ ] T37: [BE] projects-api `POST /meeting-host/v1/invitees` for `project`: `via crm/company/<companyId>` for an open project with a client company, `none` for an internal one, `closed`/`missing` as resolve — refs: AC-2.3, AC-6.8 — deps: none
  - touch: `projects-api/src/meeting-host/meeting-host.routes.ts`, `projects-api/src/meeting-host/invitees.test.ts`, `projects-api/src/matrix.test.ts`, `.changeset/projects-api-invitees.md`
  - done when: `cd projects-api && bun run typecheck && bun test src/meeting-host src/matrix.test.ts` passes on `projects_test`: a project with `companyId` the caller can open → `{ state: "via", host: { app: "crm", entityType: "company", entityId } }`; an internal project → `none`; unreadable → `closed`; unknown → `missing`; no contact data and no write

- [x] T38: [FE] operai-ui `formatTime`, `formatDateTimeRange` (same-day "27.11.2026 10:00–11:00", cross-day full), `formatWeekday` (story + tests, exported) — refs: AC-1.3, AC-6.6, AC-8.1, AC-8.2 — deps: none
  - touch: `operai-ui/src/lib/format.ts`, `operai-ui/src/lib/i18n-format.test.tsx`, `operai-ui/src/foundations/Formatting.stories.tsx`, `operai-ui/src/index.ts`, `.changeset/operai-ui-time-formatters.md`
  - done when: `mise run ui:check` passes, with tests under `lang=en` and `lang=it` for each formatter in a fixed time zone (incl. a range across midnight and a DST change day); all three exported from `src/index.ts`; the Formatting story shows them in both themes

- [x] T39: [FE] meetings-ui contracts and copy: `types.ts` and `meetingsApi.ts` for every new route (plan § API contracts), `fakeApi.ts` for them, `strings/schedule.ts` and `strings/calendar.ts` wired into `strings.ts` plus the additions to `nav`, `meeting`, `participants`, `host`, `list` (design § Copy keys, EN + IT), `statusMeanings.ts` `cancelled → voided` and `ANSWER_MEANING`, `scheduleErrors.ts`, `ScheduledBadge` — refs: AC-4.7, AC-5.4, AC-6.1, AC-1.5, AC-1.9 — deps: none
  - touch: `meetings-ui/src/lib/types.ts`, `meetings-ui/src/lib/meetingsApi.ts`, `meetings-ui/src/lib/meetingsApi.test.ts`, `meetings-ui/src/test-support/fakeApi.ts`, `meetings-ui/src/test-support/fakeApi.test.ts`, `meetings-ui/src/strings.ts`, `meetings-ui/src/strings/*`, `meetings-ui/src/strings.test.ts`, `meetings-ui/src/lib/statusMeanings.ts`, `meetings-ui/src/lib/statusMeanings.test.ts`, `meetings-ui/src/lib/scheduleErrors.ts`, `meetings-ui/src/lib/scheduleErrors.test.ts`, `meetings-ui/src/components/meeting/ScheduledBadge.tsx`, `meetings-ui/src/components/meeting/ScheduledBadge.test.tsx`, `.changeset/meetings-ui-scheduling.md`
  - done when: `cd meetings-ui && pnpm lint && pnpm build && pnpm test` pass: the `it: typeof en` parity and the wiring test cover `schedule` and `calendar`; every key of the design's copy table exists with its EN and IT text; `scheduleErrors` maps `calendar_unavailable`, `calendar_refused`, `calendar_not_available`, `stale`, `calendar_changed` to their keys; `statusMeanings` maps `cancelled` to `voided` and each answer to its meaning with a text label; the API client sends `Idempotency-Key` on both schedule POSTs and `If-Match: "s<schedule.version>"` on PATCH, built from the response body (never from a header); `types.ts` has `schedule.version: number` and the 422 shape `errors: [{ field, code }]`; `ScheduledBadge` renders the `calendar` glyph and the label
  - note: T39 writes the whole copy table; T40–T50 read `strings/*` and do not edit it — a missing key found later is a T39 drift, fixed by reopening T39 (serialized against any meetings-ui task in flight)

- [ ] T40: [FE] meetings-ui: extract `useHostLookup`, `HostProblemFrame` and `MeetingBasicsFields` from `NewMeetingPage` (behaviour unchanged; it becomes their first user) — refs: AC-1.1 — deps: none
  - touch: `meetings-ui/src/components/meetingForm/*`, `meetings-ui/src/pages/NewMeetingPage.tsx`, `meetings-ui/src/pages/NewMeetingPage.test.tsx`
  - done when: `cd meetings-ui && pnpm lint && pnpm build && pnpm test` pass with `NewMeetingPage.test.tsx` unchanged except imports; new unit tests for the three pieces (host not found / closed identical copy, unavailable + Retry, radio fields)

- [ ] T41: [FE] meetings-ui `AvailabilityStrip` (decorative, `aria-hidden`, token colours, chosen slot outlined) and the shared time-axis helper (07:00–20:00 widened to contain the slot) — refs: AC-8.4, AC-8.5 — deps: T38, T39
  - touch: `meetings-ui/src/components/schedule/AvailabilityStrip.tsx`, `meetings-ui/src/components/schedule/AvailabilityStrip.test.tsx`, `meetings-ui/src/lib/timeAxis.ts`, `meetings-ui/src/lib/timeAxis.test.ts`
  - done when: `cd meetings-ui && pnpm lint && pnpm build && pnpm test` pass: `timeAxis` widens for a slot at 21:30–23:00 and across midnight; the strip is `aria-hidden` and draws one segment per busy interval; nothing but start/end is accepted by its props type

- [ ] T42: [FE] meetings-ui `SchedulePage` new mode at `/schedule` (from a host, and from a task with `originApp/originTask`): Details (Linked to, From task, title, format, language), When (Starts/Ends, end follows start until edited, live duration, 3 h error, time zone hint), Invitation card (notice from the preflight), preflight states (L, not available, F), host problem frames with Back only, submit with a form-lifetime idempotency key, Google failure banners keeping values, field errors from 422 (`errors: [{ field, code }]`, each `code` mapped to its message) — refs: AC-1.1, AC-1.2, AC-1.3, AC-1.5, AC-1.6, AC-1.7, AC-1.8, AC-1.9, AC-3.2 — deps: T38, T39, T40
  - touch: `meetings-ui/src/pages/SchedulePage.tsx`, `meetings-ui/src/pages/SchedulePage.test.tsx`, `meetings-ui/src/components/schedule/WhenCard.tsx`, `meetings-ui/src/components/schedule/WhenCard.test.tsx`, `meetings-ui/src/components/schedule/InvitationCard.tsx`, `meetings-ui/src/router.tsx`, `meetings-ui/src/router.test.tsx`
  - done when: `cd meetings-ui && pnpm lint && pnpm build && pnpm test` pass, with tests against the fake API: title prefilled and "Deal · <title>" shown from `GET /hosts/...`; from a task, "From task" shown and `originTaskId` sent; past start / end before start / 3 h 15 → named errors and no request; `calendar_unavailable` and `calendar_refused` → focused danger banner, every field kept, retry reuses the same `Idempotency-Key` (and a double click sends one request); `calendar_not_available` at preflight replaces the form, at submit shows the banner; the notice shown is the preflight's text in the chosen language; Online shows the video-call line; a 422 `errors: [{ field, code }]` places each code's message on its field (incl. `participants[i].email`) and in the summary; 403 → `PermissionDenied`; `noHardcodedStrings` passes

- [ ] T43: [FE] meetings-ui `ParticipantsEditor` (You/Organiser row, colleague picker, "Add a contact of <Company>" over invitee-candidates, typed name + email, "n of 30" limit, Remove focus rules, "Email needed" rows) and the Availability card (debounced 500 ms, per-row free/busy/unknown verdicts, whole-card failure, live summary) — refs: AC-2.1, AC-2.2, AC-2.3, AC-2.4, AC-7.3, AC-8.4, AC-8.5 — deps: T41, T42
  - touch: `meetings-ui/src/components/schedule/ParticipantsEditor.tsx`, `meetings-ui/src/components/schedule/ParticipantsEditor.test.tsx`, `meetings-ui/src/components/schedule/AvailabilityCard.tsx`, `meetings-ui/src/components/schedule/AvailabilityCard.test.tsx`, `meetings-ui/src/pages/SchedulePage.tsx`, `meetings-ui/src/pages/SchedulePage.participants.test.tsx`
  - done when: `cd meetings-ui && pnpm lint && pnpm build && pnpm test` pass: the creator row has no Remove; the 31st add is `aria-disabled` with the limit text; a deal/company host offers contacts with email (name, email shown), a project `via` the same, `none` shows no contact picker and no message; a picked contact becomes a plain external row; an invalid typed email is named; availability rows show busy times via `formatTime`, "Availability unknown" for `unknown`, the whole-card warning on failure, and submit stays enabled with busy or unknown colleagues; the request spans every day the planned time touches; no title/place/invitee is ever rendered

- [ ] T44: [FE] meetings-ui `SchedulePage` add-to-calendar and edit modes at `/m/$id/schedule`: prefilled from the meeting, host read-only, planned time empty (add) or current (edit), `If-Match` on save, `StaleWriteBanner` on 409 `calendar_changed` / 412 / 428, "Nothing was changed" on Google failure, absent unless `can.addToCalendar` / `can.editSchedule` — refs: AC-4.1, AC-4.2, AC-4.5, AC-4.6, AC-7.1, AC-7.2, AC-7.3 — deps: T43
  - touch: `meetings-ui/src/pages/SchedulePage.tsx`, `meetings-ui/src/pages/SchedulePage.modes.test.tsx`, `meetings-ui/src/router.tsx`, `meetings-ui/src/router.test.tsx`
  - done when: `cd meetings-ui && pnpm lint && pnpm build && pnpm test` pass: add mode prefills title, format, language, participants, host and asks for the time; an external with no email blocks submit with the summary naming each; edit mode sends only changed fields with `If-Match: "s<n>"`; `calendar_changed` shows the stale banner; Google failure keeps values with the edit-mode copy; a meeting with `can.editSchedule: false` (participant, not draft) renders `PermissionDenied`/redirect per design, never the form

- [ ] T45: [FE] meetings-ui `CancelMeetingDialog` (ConfirmDialog wrapper calling `POST …/cancel`, Keep meeting, inline Google failure) and the `DeleteMeetingDialog` calendar line and failure copy — refs: AC-4.3, AC-4.4 — deps: T39
  - touch: `meetings-ui/src/components/meeting/CancelMeetingDialog.tsx`, `meetings-ui/src/components/meeting/CancelMeetingDialog.test.tsx`, `meetings-ui/src/components/meeting/DeleteMeetingDialog.tsx`, `meetings-ui/src/components/meeting/DeleteMeetingDialog.test.tsx`
  - done when: `cd meetings-ui && pnpm lint && pnpm build && pnpm test` pass: confirm calls cancel once and reports success; a 503/502 keeps the dialog open with "The meeting was not cancelled"; delete of a future scheduled draft shows the calendar line and on 503 "Nothing was deleted"; a past or non-draft scheduled meeting shows no calendar line

- [ ] T46: [FE] meetings-ui meeting page: `ScheduledBadge` and planned range in the header, actions by `can` (Edit schedule, Cancel meeting, Add to calendar, Delete), Details *Planned time* / *Calendar* facts ("no longer follows", "Event cancelled"), Participants answers + "Answers updated" + Google-invitees note + external emails, Edit participants routing, cancelled banner and read-only state (no panels, no tabs), Edit participants dialog optional email (S7) — refs: AC-2.5, AC-4.5, AC-4.6, AC-4.7, AC-5.4, AC-5.5, AC-7.2, AC-10.2 — deps: T39, T45
  - touch: `meetings-ui/src/pages/MeetingPage.tsx`, `meetings-ui/src/pages/MeetingPage.test.tsx`, `meetings-ui/src/pages/MeetingPage.schedule.test.tsx`, `meetings-ui/src/components/meeting/DetailsCard.tsx`, `meetings-ui/src/components/meeting/ParticipantsCard.tsx`, `meetings-ui/src/components/meeting/Participants.test.tsx`, `meetings-ui/src/components/meeting/StatusPanels.tsx`, `meetings-ui/src/components/meeting/EditParticipantsDialog.tsx`, `meetings-ui/src/components/meeting/EditParticipantsDialog.test.tsx`
  - done when: `cd meetings-ui && pnpm lint && pnpm build && pnpm test` pass: a scheduled draft shows Scheduled + Draft, Edit schedule and Cancel meeting for the creator only; a hosted unscheduled draft shows Add to calendar; a recorded scheduled meeting shows "The event no longer follows this meeting" and no schedule actions; a cancelled one shows the banner, no capture panels or tabs, only Delete for the creator; answers render as text + glyph with the hidden "Answer:" prefix and "No answer"; external emails show, Operai emails never; the dialog accepts an optional valid email

- [ ] T47: [FE] meetings-ui meeting page polling of `schedule-state` (60 s, visible tab, scheduled draft, ≤ 1 day past end, `If-None-Match`), polite announcements of a Google-made time/title change and of cancellation, warning after 3 failures — refs: AC-5.1, AC-5.2, AC-5.3, AC-5.4 — deps: T46
  - touch: `meetings-ui/src/hooks/useScheduleState.ts`, `meetings-ui/src/hooks/useScheduleState.test.tsx`, `meetings-ui/src/pages/MeetingPage.tsx`, `meetings-ui/src/pages/MeetingPage.polling.test.tsx`
  - done when: `cd meetings-ui && pnpm lint && pnpm build && pnpm test` pass with fake timers: a changed planned time is announced in the live region with the new range and moves no focus; `cancelled` switches to the cancelled state; a 304 changes nothing; polling stops when hidden, when a dialog is open, when not draft, and a day after the end; three failures show the warning with Retry

- [ ] T48: [FE] meetings-ui lists and host panel: Date column with planned start and `ScheduledBadge`, status filter Cancelled, `HostMeetings` Schedule meeting action (only with `meetings`), rows with planned start / Scheduled / Cancelled, empty state with both actions, company hint line — refs: AC-1.1, AC-1.8, AC-6.1, AC-6.2, AC-4.8 — deps: T39
  - touch: `meetings-ui/src/pages/MeetingsListPage.tsx`, `meetings-ui/src/pages/MeetingsListPage.test.tsx`, `meetings-ui/src/host/HostMeetings.tsx`, `meetings-ui/src/host/HostMeetings.test.tsx`, `meetings-ui/src/host/LinkMeetingDialog.tsx`
  - done when: `cd meetings-ui && pnpm lint && pnpm build && pnpm test` pass: Schedule meeting is a real link to `/meetings/schedule?hostApp&hostType&hostId` present with `meetings:access` and absent without; for `crm/company` the hint line shows; a scheduled row shows planned start and the badge, a cancelled one the `voided` badge; the Cancelled filter sends `status=cancelled`; the link dialog lists what the server returns (scheduled excluded server-side, T10)

- [ ] T49: [FE] meetings-ui `CalendarGrid` + `CalendarEvent`: day sections with h3 and a chronological `ul`, all-day row, current-time rule, overlaps side by side, min height, Declined badge, Operai meeting mark with title link and host link, stacked below `md`, no interactive slots — refs: AC-8.2, AC-8.3, AC-8.7 — deps: T38, T39, T41
  - touch: `meetings-ui/src/components/calendar/*`
  - done when: `cd meetings-ui && pnpm lint && pnpm build && pnpm test` pass: DOM order equals chronological order per day; a declined event shows the "Declined" status badge; an event with `operai` shows the mark, a title link to `/my-meetings/m/<id>` and a host link, one without is plain text and not focusable; no button or link exists on an empty slot; axe finds no violation on a week fixture

- [ ] T50: [FE] meetings-ui `CalendarPage` at `/calendar` and the Calendar tab: week (default current, Monday start) and day views in the URL, Previous/Today/Next named by view, live period label, Operai-only fallback on `google: unavailable` and `not_available`, empty, loading with the previous period kept, 403/503; no create control — refs: AC-8.1, AC-8.2, AC-8.6, AC-8.7, AC-1.9 — deps: T44, T49
  - touch: `meetings-ui/src/pages/CalendarPage.tsx`, `meetings-ui/src/pages/CalendarPage.test.tsx`, `meetings-ui/src/components/MeetingsShell.tsx`, `meetings-ui/src/router.tsx`, `meetings-ui/src/router.test.tsx`
  - done when: `cd meetings-ui && pnpm lint && pnpm build && pnpm test` pass: the tab and the route exist only inside the gated tool (a user without `meetings:access` gets `PermissionDenied`); `?view=day&date=…` round-trips; keyboard-only paging with Tab + Enter moves a week and a day and announces the period; `google: unavailable` shows the warning banner and the `operaiMeetings` in the grid with links intact; `not_available` the info banner; the page has no create control and shows the schedule hint

- [ ] T51: [FE] shell `UserMenu` "My calendar" after "My meetings", only for holders of `meetings:access`, linking `/meetings/calendar` — refs: AC-8.1 — deps: none
  - touch: `shell/src/components/UserMenu.tsx`, `shell/src/components/UserMenu.test.tsx`, `shell/src/strings.ts`, `shell/src/strings.test.ts`, `.changeset/shell-my-calendar.md`
  - done when: `cd shell && pnpm lint && pnpm build && pnpm test` pass: the item is absent until permissions resolve and without `meetings:access`, present right after My meetings with it, EN "My calendar" / IT "Il mio calendario"

- [ ] T52: [FE] crm-ui company page Meetings card: `MeetingsSection` generalised to `entityType: deal | company`, placed after Deals; `CompanyDetailPage.meetings.test.tsx` rewritten for the amended AC-11.7 — refs: AC-6.2 — deps: none
  - touch: `crm-ui/src/components/MeetingsSection.tsx`, `crm-ui/src/components/MeetingsSection.test.tsx`, `crm-ui/src/pages/CompanyDetailPage.tsx`, `crm-ui/src/pages/CompanyDetailPage.meetings.test.tsx`, `crm-ui/src/strings/companies.ts`, `crm-ui/src/strings/deals.ts`, `.changeset/crm-ui-company-meetings.md`
  - done when: `cd crm-ui && pnpm lint && pnpm build && pnpm test` pass: the company page mounts `meetings.hostMeetings` with `{ hostApp: crm, entityType: company, entityId }` and keeps the heading in loading / unavailable fallbacks; the deal page is unchanged; strings parity passes

- [ ] T53: [FE] crm-ui CRM meeting activity: "Cancelled" `StatusBadge voided` after the subject (no strikethrough), byline "Scheduled by <name> for <date-time>" for a scheduled meeting — refs: AC-6.4, AC-6.5, AC-10.2 — deps: none
  - touch: `crm-ui/src/components/ActivityItem.tsx`, `crm-ui/src/components/ActivityItem.meeting.test.tsx`, `crm-ui/src/lib/types.ts`, `crm-ui/src/strings/activities.ts`, `crm-ui/src/test-support/fakeApi.ts`, `.changeset/crm-ui-meeting-activity-cancelled.md`
  - done when: `cd crm-ui && pnpm lint && pnpm build && pnpm test` pass: a meeting activity with `meeting.cancelled` shows the badge with text and glyph and stays in the timeline; `meeting.scheduled` switches the byline (EN and IT); an unscheduled meeting keeps today's byline

- [ ] T54: [FE] crm-ui task line and action: `ScheduledMeetingLine` (date-time to every reader; title link only for ids `POST /meetings/lookup` returns; Cancelled badge; meetings-api down → no-title form) and the "Schedule meeting" first row action on a task with a parent (deal, else company), only with `meetings:access` — refs: AC-1.2, AC-1.8, AC-6.6, AC-6.7, AC-10.2 — deps: T53
  - touch: `crm-ui/src/components/ScheduledMeetingLine.tsx`, `crm-ui/src/components/ScheduledMeetingLine.test.tsx`, `crm-ui/src/lib/meetingsLookup.ts`, `crm-ui/src/lib/meetingsLookup.test.ts`, `crm-ui/src/lib/scheduleLinks.ts`, `crm-ui/src/components/ActivityItem.tsx`, `crm-ui/src/components/ActivityItem.schedule.test.tsx`, `crm-ui/src/lib/types.ts`, `crm-ui/src/strings/tasks.ts`, `crm-ui/src/federation/__stubs__/shellSession.ts`, `crm-ui/src/test-support/fakeApi.ts`, `.changeset/crm-ui-task-scheduled-meetings.md`
  - done when: `cd crm-ui && pnpm lint && pnpm build && pnpm test` pass: two `scheduledMeetings` → two lines in planned order, none truncated; a lookup returning one id → that line has the title link `/my-meetings/m/<id>`, the other plain text and not focusable; lookup failure → both plain; cancelled → badge; one batched lookup per rendered list (≤ 50 ids); the action links `/meetings/schedule?hostApp=crm&hostType=deal|company&hostId&title&originApp=crm&originTask` with accessible name "Schedule a meeting from <subject>", absent without `meetings:access` and on a parentless task

- [ ] T55: [FE] projects-ui task line and action: `ScheduledMeetingLine` (as T54) on `ProjectTaskItem` and `MyTasksPageRow`, and "Schedule meeting" next to "Start meeting" (host = the project) — refs: AC-1.2, AC-1.8, AC-6.6, AC-6.7, AC-6.8 — deps: none
  - touch: `projects-ui/src/components/ScheduledMeetingLine.tsx`, `projects-ui/src/components/ScheduledMeetingLine.test.tsx`, `projects-ui/src/lib/meetings.ts`, `projects-ui/src/lib/meetings.test.ts`, `projects-ui/src/components/ProjectTaskItem.tsx`, `projects-ui/src/components/ProjectTaskItem.schedule.test.tsx`, `projects-ui/src/pages/MyTasksPageRow.tsx`, `projects-ui/src/pages/MyTasksPageRow.schedule.test.tsx`, `projects-ui/src/lib/types.ts`, `projects-ui/src/strings/tasks.ts`, `projects-ui/src/federation/__stubs__/*`, `projects-ui/src/test-support/fakeApi.ts`, `.changeset/projects-ui-scheduling.md`
  - done when: `cd projects-ui && pnpm lint && pnpm build && pnpm test` pass with the same line cases as T54 on both rows; the action links `/meetings/schedule?hostApp=projects&hostType=project&hostId&title&originApp=projects&originTask` and is absent without `meetings:access`

- [ ] T56: [DOC] write the spec's Amends into the other specs, each with a reference to specs/20261126-meeting-scheduling: specs/20261104-meetings (Non-goals, Domain language `cancelled`, AC-1.3, AC-1.7, AC-5.1, AC-11.1, AC-11.7, AC-11.8, US-14), specs/20261101-crm (Non-goals "Email sync", company Meetings section), specs/20261110-activities (task shows its scheduled meetings) — refs: AC-1.3, AC-2.5, AC-4.8, AC-6.2, AC-6.4, AC-6.5, AC-6.6 — deps: none
  - touch: `specs/20261104-meetings/spec.md`, `specs/20261101-crm/spec.md`, `specs/20261110-activities/spec.md`
  - done when: each of the eleven Amends bullets has a matching dated amendment entry in its target spec citing this spec's AC; `git diff --stat` touches only the three files; `grep -n 'calendar integration' specs/20261104-meetings/spec.md` shows it no longer listed as a non-goal

- [ ] T57: [DOC] ADRs C2–C7 via the `adr-writer` agent: C2 as an amendment of ADR 20261104-meeting-host-contract-resolve-and-notices (company host, `cancelled`, `scheduled`, until-delivered, `invitees` with one `via`); new C3 origin-task line mirrored by meetings-api's outbox without title; C4 periodic duties as self-rescheduling singleton jobs, reminders re-derived; C5 auth `POST /system/users/status`; C6 invitee addresses as a snapshot (exception to ADR 20260807); C7 Google first with a caller-chosen event id, request row and compensation; AGENTS.md Meetings row mentions calendar scheduling — refs: AC-1.5, AC-1.6, AC-5.4, AC-5.7, AC-6.4, AC-6.6, AC-10.1 — deps: none
  - touch: `docs/adr/20261104-meeting-host-contract-resolve-and-notices.md`, `docs/adr/20261126-origin-task-*.md`, `docs/adr/20261126-periodic-*.md`, `docs/adr/20261126-auth-users-status-*.md`, `docs/adr/20261126-invitee-addresses-*.md`, `docs/adr/20261126-google-first-*.md`, `AGENTS.md`
  - done when: the five new ADR files exist with Status `Proposed`, Context / Decision / Rejected / Consequences sections and the plan's rejected alternatives; ADR 20261104-meeting-host-contract has a dated amendment section; each cites specs/20261126-meeting-scheduling and its plan section; C1 (already drafted) is untouched

- [ ] T58: [OPS] env wiring (files only): env-doctor manifest and production template gain `MEETINGS_CALENDAR=off`, `MEETINGS_CALENDAR_PROVIDER=real`, `MEETINGS_CALENDAR_SA_KEY` (secret, name only), `MEETINGS_CALENDAR_SCOPES`, `MEETINGS_CALENDAR_DOMAINS=welld.ch,welld.it`, `MEETINGS_CALENDAR_WEBHOOK_URL`, `MEETINGS_CALENDAR_WEBHOOK_HOSTS`, `SUITE_PUBLIC_URL`, `ACTIVITIES_API_URL`; auth's `SERVICE_CLIENTS` documentation gains meetings-api's two new scopes; meetings-api README variables table — refs: AC-1.9, AC-5.8, AC-10.1 — deps: T5, T32
  - touch: `tools/env-doctor/manifest.ts`, `tools/env-doctor/templates/production/meetings-api.env`, `tools/env-doctor/templates/production/auth.env`, `meetings-api/README.md`, `.changeset/meetings-api-calendar.md`
  - done when: `mise run env:doctor` and `mise run changeset:check` pass; `bun test tools/env-doctor` passes; the template sets `MEETINGS_CALENDAR=off` and holds no secret value; `.railway/railway.ts` and `infra/check.sh` are unchanged (`git diff --stat`)

- [ ] T59: [DOC] owner-steps runbook: service account creation (separate from the AI one), domain-wide delegation for exactly the two chosen scopes on `welld.ch` and `welld.it`, key base64 → Railway secret `MEETINGS_CALENDAR_SA_KEY`, variables, `SERVICE_CLIENTS` update after auth is live, the deployment order (auth → activities-api → crm-api + projects-api → meetings-api with `MEETINGS_CALENDAR=off` → owner Workspace step → smoke → `MEETINGS_CALENDAR=on` → UIs), R2 domain verification if needed, 90-day key rotation, deactivate in Operai before suspending in Workspace (R5), the spike procedure for T1 — refs: AC-1.9, AC-5.1, AC-10.1 — deps: T58
  - touch: `specs/20261126-meeting-scheduling/owner-steps.md`, `infra/README.md`
  - done when: `owner-steps.md` has one numbered checklist per deployment step with the exact variable and scope names of T58 and plan § Deployment and owner steps, a rollback line per step (`MEETINGS_CALENDAR=off`), and the M checklist pointer; `infra/README.md` links it under meetings-api; a grep of both files finds no secret value

- [ ] T60: [QE] **OWNER-DEPENDENT** adopt the spike (release gate): T1's scrubbed recordings replace the hand-built contract fixtures, the default `MEETINGS_CALENDAR_SCOPES` is set to the pair the spike passed, and the plan note is linked from the runbook — refs: AC-1.7, AC-1.9, AC-8.4 — deps: T1, T4, T5, T59
  - touch: `meetings-api/src/calendar/googleCalendar.contract.test.ts`, `meetings-api/test-fixtures/google-calendar/*.json`, `meetings-api/test-fixtures/google-calendar/README.md`, `meetings-api/src/lib/env.ts`, `meetings-api/src/lib/env.test.ts`, `specs/20261126-meeting-scheduling/owner-steps.md`
  - done when: `cd meetings-api && bun test src/calendar/googleCalendar.contract.test.ts src/lib/env.test.ts` passes on the recorded fixtures (no hand-built fixture left, per the README); the default scope pair equals the plan note's; `owner-steps.md` names the same pair

- [ ] T61: [QE] Playwright journeys in `shell/e2e` on the fake calendar provider: schedule from a deal (form → meeting page → host panel row → CRM activity), from a CRM task and a project task (task line with/without title for an opener/non-opener), cancel and delete, Google-side move via the fake → meeting page announcement, Calendar page keyboard paging and fallback, My calendar menu item; written and `--list`-verified by the agent, **run by the owner** — refs: AC-1.1, AC-1.2, AC-4.3, AC-4.4, AC-5.1, AC-6.1, AC-6.2, AC-6.4, AC-6.6, AC-8.1, AC-8.6 — deps: T16, T20, T26, T29, T34, T35, T36, T37, T44, T46, T47, T48, T50, T51, T52, T54, T55
  - touch: `shell/e2e/meetings-scheduling.spec.ts`, `shell/e2e/calendar-page.spec.ts`, `shell/e2e/helpers/schedulingFixtures.ts`, `shell/e2e/global-setup.ts`
  - done when: `cd shell && pnpm exec playwright test --list e2e/meetings-scheduling.spec.ts e2e/calendar-page.spec.ts` lists every journey; owner run: both files pass on the local stack with `MEETINGS_CALENDAR=on` and `MEETINGS_CALENDAR_PROVIDER=fake`
  - owner step: the e2e stack cannot run unattended (shared Postgres :5435, 1Password secrets)
  - touch: unknown — where the e2e stack sets meetings-api's `MEETINGS_CALENDAR=on` / `MEETINGS_CALENDAR_PROVIDER=fake` (direnv / 1Password, protected files): a person sets them; the agent edits nothing outside the list above

- [ ] T62: [QE] owasp-reviewer pass at the **frontier tier** (plan § Security, surfaces 1–8: delegated identity, webhook, scheduling routes, availability, Calendar page, disclosure routes incl. `invitees` and `lookup`, new service credentials, data at rest and logs), in parallel with QE; findings fixed or accepted by the owner — refs: AC-1.9, AC-2.3, AC-5.8, AC-6.6, AC-8.4 — deps: T31, T32, T34, T35, T36, T37, T54, T55
  - touch: `specs/20261126-meeting-scheduling/owasp-report.md`
  - done when: `owasp-report.md` verdict PASS (or each finding closed by a named fix commit or an owner acceptance line), covering every one of the eight surfaces

- [ ] T63: [QE] **OWNER-DEPENDENT** manual smoke **M** against the real Workspace before `MEETINGS_CALENDAR=on`: online and in-person with an external address, Meet link present, move/cancel from a phone, answer from another account, push latency, cancel and delete from Operai, a colleague's availability, Calendar page, the scopes actually granted, deactivation of a test user — refs: AC-1.4, AC-1.7, AC-3.1, AC-4.3, AC-5.1, AC-5.2, AC-5.4, AC-8.2, AC-8.4, AC-10.1 — deps: T59, T60, T61, T62
  - touch: `specs/20261126-meeting-scheduling/qe-manual.md`
  - done when: `qe-manual.md` records, dated, a pass for every M item with the observed push latency (≤ 5 min) and the granted scopes, and the owner's go for `MEETINGS_CALENDAR=on`

- [ ] T64: Close: all gates green (typecheck, lint, unit, e2e, `env:doctor`, `shared:check`, `changeset:check`), owasp PASS (T62), QE PASS, M done (T63), eval, spec status → done via `/wellforge:done` — refs: all — deps: T56, T57, T61, T62, T63
  - touch: `specs/20261126-meeting-scheduling/qe-report.md`, `specs/20261126-meeting-scheduling/eval-report.md`, `specs/20261126-meeting-scheduling/spec.md`
  - done when: `/wellforge:done 20261126-meeting-scheduling` accepts the transition

## Owner-dependent

- **T1** (spike R1/R2) — needs the service account with domain-wide delegation for the four candidate scopes and a test user
  in the wellD Workspace (procedure in T59 § Spike). Nothing waits for it except T60 → T63 → T64.
- **T60** (adopt the spike) — needs T1's recordings and outcome.
- **T63** (manual smoke **M**) — needs the real Workspace, a phone, a second account; gives the go for `MEETINGS_CALENDAR=on`.
- **T61** is written and `--list`-verified by the agent; its live run is an owner step (the e2e stack needs the shared
  Postgres and 1Password secrets).
- Releases, Railway variables, the Workspace Admin console grant and `MEETINGS_CALENDAR=on` are owner steps (T59), never tasks.

## Overlap check

Computed over every pair of `touch:` lists, globs included (`*` within a path segment, `**` across). The effective
order is `deps:` ∪ overlap. **43 overlapping pairs; every one is ordered by a `deps:` path; no unordered overlap remains.**
Resolutions:

**Merged (inseparable).** meetings-api's two migrations `20261126120000_scheduling_enums` and `20261126120100_meeting_scheduling`
(plan: Postgres cannot use an enum value in the transaction that adds it) are one numbered series in one task, T2, with
`schema.prisma`. activities-api's single migration and its mirror are T33.

**Scaffold-then-fill** (resolved by deps). T8 creates the stub route groups (`meetings-api/src/calendar/routes/*.routes.ts`,
`meetings/lookup.routes.ts`, `hosts/inviteeCandidates.routes.ts`) and the seven job-handler stubs, and writes the final
`index.ts`, `meetings.routes.ts`, `jobs/handlers/index.ts`, `matrix.test.ts` / `matrixKit.ts` rows; every filler depends on T8
and does not edit those registries again: T11, T13, T14, T16, T17, T18, T19, T20, T21, T22, T23, T24, T26, T27, T28, T29, T30.

**Same file, sequential edits** (resolved by deps):

| File(s) | Order |
|---|---|
| `meetings-api/src/meetings/derived.ts` (placeholder arm only in T2) | T2 → T9 |
| `meetings-api/src/meetings/{view.ts, view.test.ts, rows.ts, list.test.ts, core.routes.ts, participants.routes.ts}` | T9 → T10 |
| `meetings-api/src/hosts/hosts.routes.test.ts` | T10 → T11 |
| `meetings-api/src/lib/serviceToken.ts` (one scope each) | T13 → … → T28 |
| `meetings-api/src/calendar/scheduleService.ts`, `routes/schedule.routes.ts` | T16 → T18 → T19 → T20 |
| `meetings-api/src/test-support/calendarKit.ts` (created by T16) | T16 → T18 → T19 → T20 → T26 |
| `meetings-api/src/lib/env.ts`, `env.test.ts` | T5 → T60 |
| `meetings-api/src/calendar/googleCalendar.contract.test.ts`, `test-fixtures/google-calendar/*` | T4 → T60 |
| `activities-api/src/activities/view.ts` | T33 → T34 |
| `crm-api/src/test-support/world.ts` | T35 → T36 |
| `meetings-ui/src/pages/SchedulePage.tsx` | T42 → T43 → T44 |
| `meetings-ui/src/router.tsx`, `router.test.tsx` | T42 → T44 → T50 |
| `meetings-ui/src/pages/MeetingPage.tsx` | T46 → T47 |
| `crm-ui/src/components/ActivityItem.tsx`, `crm-ui/src/lib/types.ts`, `crm-ui/src/test-support/fakeApi.ts` | T53 → T54 |
| `specs/20261126-meeting-scheduling/owner-steps.md` | T59 → T60 |

**Shared registries, barrels and strings kept separate (no edge needed; noted).**
- `operai-ui/src/index.ts` (barrel) — T38 only in this list.
- `meetings-ui/src/strings.ts` and `meetings-ui/src/strings/*` — T39 only: it writes the whole design copy table; T40–T50 read
  them and do not edit them (a missing key is a T39 drift, reopened serially).
- crm-ui strings are split by file so the three crm-ui tasks never share one: `strings/companies.ts` + `strings/deals.ts`
  (T52), `strings/activities.ts` (T53), `strings/tasks.ts` (T54); the barrel `crm-ui/src/strings.ts` is not edited.
- Changesets are one file per task (`.changeset/<package>-<topic>.md`), so no two tasks share one; meetings-api's changeset is
  T58's, meetings-ui's T39's.
- `meetings-api/bunfig.toml` (preload) — T4 only. `auth/src/index.ts` — T32 only. `activities-api/src/index.ts` — T34 only.
  `crm-api/src/index.ts` — T36 only.

Pairs (all ordered):
- T2–T9: `meetings-api/src/meetings/derived.ts`
- T4–T60: `meetings-api/src/calendar/googleCalendar.contract.test.ts`; `meetings-api/test-fixtures/google-calendar/*.json`; `meetings-api/test-fixtures/google-calendar/README.md`
- T5–T60: `meetings-api/src/lib/env.ts`; `meetings-api/src/lib/env.test.ts`
- T8–T11: `meetings-api/src/hosts/inviteeCandidates.routes.ts`
- T8–T13: `meetings-api/src/jobs/handlers/deliverTaskNotice.ts`
- T8–T14: `meetings-api/src/jobs/handlers/meetingReminder.ts`
- T8–T16: `meetings-api/src/calendar/routes/*.routes.ts ~ meetings-api/src/calendar/routes/schedule.routes.ts`
- T8–T17: `meetings-api/src/jobs/handlers/scheduleRecovery.ts`
- T8–T18: `meetings-api/src/calendar/routes/*.routes.ts ~ meetings-api/src/calendar/routes/schedule.routes.ts`
- T8–T19: `meetings-api/src/calendar/routes/*.routes.ts ~ meetings-api/src/calendar/routes/scheduleChange.routes.ts`
- T8–T20: `meetings-api/src/calendar/routes/*.routes.ts ~ meetings-api/src/calendar/routes/cancel.routes.ts`
- T8–T21: `meetings-api/src/calendar/routes/*.routes.ts ~ meetings-api/src/calendar/routes/preflight.routes.ts`; `meetings-api/src/calendar/routes/*.routes.ts ~ meetings-api/src/calendar/routes/scheduleState.routes.ts`
- T8–T22: `meetings-api/src/meetings/lookup.routes.ts`
- T8–T23: `meetings-api/src/calendar/routes/*.routes.ts ~ meetings-api/src/calendar/routes/webhook.routes.ts`
- T8–T24: `meetings-api/src/jobs/handlers/calendarChannels.ts`
- T8–T26: `meetings-api/src/jobs/handlers/calendarSync.ts`
- T8–T27: `meetings-api/src/jobs/handlers/calendarReconcile.ts`
- T8–T28: `meetings-api/src/jobs/handlers/calendarDeactivation.ts`
- T8–T29: `meetings-api/src/calendar/routes/*.routes.ts ~ meetings-api/src/calendar/routes/events.routes.ts`
- T8–T30: `meetings-api/src/calendar/routes/*.routes.ts ~ meetings-api/src/calendar/routes/availability.routes.ts`
- T9–T10: `meetings-api/src/meetings/view.ts`; `meetings-api/src/meetings/view.test.ts`; `meetings-api/src/meetings/list.test.ts`; `meetings-api/src/meetings/rows.ts`; `meetings-api/src/meetings/core.routes.ts`; `meetings-api/src/meetings/participants.routes.ts`
- T10–T11: `meetings-api/src/hosts/hosts.routes.test.ts`
- T13–T28: `meetings-api/src/lib/serviceToken.ts`
- T16–T18: `meetings-api/src/calendar/routes/schedule.routes.ts`; `meetings-api/src/calendar/scheduleService.ts`; `meetings-api/src/test-support/calendarKit.ts`
- T16–T19: `meetings-api/src/calendar/scheduleService.ts`; `meetings-api/src/test-support/calendarKit.ts`
- T16–T20: `meetings-api/src/calendar/scheduleService.ts`; `meetings-api/src/test-support/calendarKit.ts`
- T16–T26: `meetings-api/src/test-support/calendarKit.ts`
- T18–T19: `meetings-api/src/calendar/scheduleService.ts`; `meetings-api/src/test-support/calendarKit.ts`
- T18–T20: `meetings-api/src/calendar/scheduleService.ts`; `meetings-api/src/test-support/calendarKit.ts`
- T18–T26: `meetings-api/src/test-support/calendarKit.ts`
- T19–T20: `meetings-api/src/calendar/scheduleService.ts`; `meetings-api/src/test-support/calendarKit.ts`
- T19–T26: `meetings-api/src/test-support/calendarKit.ts`
- T20–T26: `meetings-api/src/test-support/calendarKit.ts`
- T33–T34: `activities-api/src/activities/view.ts`
- T35–T36: `crm-api/src/test-support/world.ts`
- T42–T43: `meetings-ui/src/pages/SchedulePage.tsx`
- T42–T44: `meetings-ui/src/pages/SchedulePage.tsx`; `meetings-ui/src/router.tsx`; `meetings-ui/src/router.test.tsx`
- T42–T50: `meetings-ui/src/router.tsx`; `meetings-ui/src/router.test.tsx`
- T43–T44: `meetings-ui/src/pages/SchedulePage.tsx`
- T44–T50: `meetings-ui/src/router.tsx`; `meetings-ui/src/router.test.tsx`
- T46–T47: `meetings-ui/src/pages/MeetingPage.tsx`
- T53–T54: `crm-ui/src/components/ActivityItem.tsx`; `crm-ui/src/lib/types.ts`; `crm-ui/src/test-support/fakeApi.ts`
- T59–T60: `specs/20261126-meeting-scheduling/owner-steps.md`

## Coverage

AC → tasks (T64 closes every AC and is not listed). All 62 ACs (AC-1.1 … AC-10.3, including AC-4.8) are covered; every task
refs at least one AC. Tasks that serve an AC by enabling it rather than implementing it: T1, T60 (scope and push facts behind
AC-1.4, AC-1.7, AC-1.9, AC-5.x, AC-8.4), T2/T3 (schema and fake behind the ACs listed), T5, T8, T31, T56, T57, T58, T59
(docs, env and runbook for the ACs they ref), T62, T63 (review and manual proof).

| AC | Tasks |
|---|---|
| AC-1.1 | T11, T40, T42, T48, T61 |
| AC-1.2 | T13, T16, T42, T54, T55, T61 |
| AC-1.3 | T15, T16, T38, T42, T56 |
| AC-1.4 | T1, T2, T4, T16, T63 |
| AC-1.5 | T3, T16, T17, T39, T42, T57 |
| AC-1.6 | T2, T3, T16, T17, T42, T57 |
| AC-1.7 | T1, T4, T16, T19, T42, T60, T63 |
| AC-1.8 | T8, T16, T42, T48, T54, T55 |
| AC-1.9 | T1, T4, T5, T7, T16, T21, T39, T42, T50, T58, T59, T60, T62 |
| AC-2.1 | T15, T16, T43 |
| AC-2.2 | T11, T16, T36, T43 |
| AC-2.3 | T11, T36, T37, T43, T62 |
| AC-2.4 | T15, T16, T43 |
| AC-2.5 | T2, T10, T15, T16, T31, T46, T56 |
| AC-2.6 | T2, T16, T36 |
| AC-3.1 | T6, T16, T19, T63 |
| AC-3.2 | T6, T21, T42 |
| AC-3.3 | T6, T16 |
| AC-3.4 | T16 |
| AC-4.1 | T19, T44 |
| AC-4.2 | T19, T44 |
| AC-4.3 | T2, T20, T45, T61, T63 |
| AC-4.4 | T20, T45, T61 |
| AC-4.5 | T10, T19, T44, T46 |
| AC-4.6 | T10, T19, T44, T46 |
| AC-4.7 | T9, T20, T39, T46 |
| AC-4.8 | T10, T48, T56 |
| AC-5.1 | T1, T23, T24, T25, T26, T47, T59, T61, T63 |
| AC-5.2 | T24, T25, T26, T47, T63 |
| AC-5.3 | T24, T25, T26, T47 |
| AC-5.4 | T21, T24, T25, T26, T39, T46, T47, T57, T63 |
| AC-5.5 | T19, T25, T26, T46 |
| AC-5.6 | T25, T26 |
| AC-5.7 | T1, T3, T24, T27, T57 |
| AC-5.8 | T5, T8, T23, T31, T58, T62 |
| AC-5.9 | T2, T3, T12, T25, T26 |
| AC-6.1 | T10, T39, T48, T61 |
| AC-6.2 | T11, T35, T48, T52, T56, T61 |
| AC-6.3 | T11, T35 |
| AC-6.4 | T12, T16, T26, T33, T35, T53, T56, T57, T61 |
| AC-6.5 | T12, T20, T33, T35, T53, T56 |
| AC-6.6 | T2, T13, T20, T22, T32, T34, T38, T54, T55, T56, T57, T61, T62 |
| AC-6.7 | T13, T22, T34, T54, T55 |
| AC-6.8 | T11, T16, T34, T37, T55 |
| AC-7.1 | T18, T44 |
| AC-7.2 | T18, T44, T46 |
| AC-7.3 | T10, T15, T18, T43, T44 |
| AC-8.1 | T8, T38, T50, T51, T61 |
| AC-8.2 | T29, T38, T49, T50, T63 |
| AC-8.3 | T29, T49 |
| AC-8.4 | T1, T4, T7, T29, T30, T31, T41, T43, T60, T62, T63 |
| AC-8.5 | T3, T7, T30, T41, T43 |
| AC-8.6 | T29, T50, T61 |
| AC-8.7 | T29, T49, T50 |
| AC-9.1 | T14 |
| AC-9.2 | T14 |
| AC-9.3 | T14, T19, T20, T26 |
| AC-9.4 | T14 |
| AC-9.5 | T9, T16 |
| AC-10.1 | T28, T32, T57, T58, T59, T63 |
| AC-10.2 | T9, T12, T13, T28, T33, T34, T46, T53, T54 |
| AC-10.3 | T28, T32 |
