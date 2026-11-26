# QE report: meeting scheduling (specs/20261126-meeting-scheduling)

Verified at `cefe11aa` (branch `wt/sched-qe`, the integrated feature) on 2026-11-26, against spec.md (62 ACs, A1 to A10),
plan.md (Test strategy), design.md and tasks.md. Every number below comes from a command run in this worktree on isolated
Postgres (`operai-sched-pg`, :5446; no DATABASE_URL from env files, `:5446` asserted before each command).

## QE verdict: FAIL

Two defects open (D1 a test-isolation regression introduced by this feature, D2 a designed state missing on the erase page), plus
three low items (D3 to D5) for the owner of each. All 62 ACs have an executed, passing check except where marked OWNER-ONLY.
No AC fails. The FAIL is held by D1 and D2; both are small. T1, T60, T62 (owasp pass, running in parallel), T63 and the live
e2e run remain open and are owner / reviewer steps (T64 cannot close without them).

| Check | Threshold | Actual | Result |
|---|---|---|---|
| AC coverage (executed test per AC) | 62/62 | 62/62 have a covering test that passed; 0 NOT-COVERED; live items below are additionally OWNER-ONLY | ✓ |
| meetings-api typecheck (`tsc` + evals tsconfig) | 0 errors | 0 | ✓ |
| meetings-api `bun test` (full) | 0 fail | 3503 pass, 30 skip, 0 fail (120 files, 1 of them the QE test) | ✓ |
| meetings-api, each test file run alone, vs main 225f0275 | no new failures | 2 NEW failures vs main: prepareAudio.refuse (1), upload.integrity (9) | ✗ (D1) |
| activities-api typecheck / `bun test` | 0 / 0 fail | 0 errors; 840 pass, 0 fail (3 consecutive runs). See environment faults E1, E2 | ✓ |
| crm-api typecheck / `bun test` | 0 / 0 fail | 0 errors; 2423 pass, 1 fail = `offerDrafts.preview.test.ts` LETTERHEAD env test, fails identically on main | ✓ (pre-existing) |
| projects-api typecheck / `bun test` | 0 / 0 fail | 0 errors; 1250 pass, 0 fail | ✓ |
| auth typecheck / `bun test` | 0 / 0 fail | 0 errors; 1565 pass, 0 fail (88 files) | ✓ |
| operai-ui lint / typecheck / test | 0 / 0 / 0 fail | 0 / 0 / 420 pass | ✓ |
| meetings-ui lint / build / test | 0 / ok / 0 fail | 0 / ok / 1750 pass (78 files) | ✓ |
| crm-ui lint / build / test | 0 / ok / 0 fail | 0 / ok / 1927 pass (103 files) | ✓ |
| projects-ui lint / build / test | 0 / ok / 0 fail | 0 / ok / 1033 pass + 2 expected-fail (53 files) | ✓ |
| shell lint / build / test | 0 / ok / 0 fail | 0 / ok / 762 pass (45 files); needs every remote installed, see E3 | ✓ |
| `mise run env:doctor` | all checks passed | all checks passed (meetings-api, auth, crm, projects, activities included) | ✓ |
| `mise run changeset:check` | OK | OK, 14 changesets matched | ✓ |
| `mise run shared:check` | in sync | 34 groups in sync (problem, logger, serviceToken, systemAuth, ...) | ✓ |
| `mise run react:skew` | one React | OK, 13 frontends one react/react-dom/router | ✓ |
| `bun test tools/env-doctor` | 0 fail | 299 pass, 1 fail = `push.test.ts`, fails identically on main | ✓ (pre-existing) |
| Playwright `--list` (shell/e2e) | specs parse | 285 tests in 60 files; scheduling specs listed (meetings-scheduling 26, calendar-page 8) | ✓ (run = OWNER-ONLY) |
| Coverage threshold / dependency audit | per repo config | none configured in any workflow or bunfig/vitest config; the feature adds no dependency (no package.json or lockfile change since main) | n/a |
| Design states (design.md) | all states present | calendar line missing in the erase page delete dialog (F7) | ✗ (D2) |
| Design component reuse (design.md inventory) | 7 NEW, 23 reuse | the 7 NEW exist (CalendarGrid/CalendarEvent/CalendarPage, SchedulePage, ParticipantsEditor, AvailabilityStrip, CancelMeetingDialog, ScheduledBadge, ScheduledMeetingLine x2, format helpers); no extra duplicate of an existing component found | ✓ |
| Accessibility (design.md) | keyboard + ARIA per design | component tests cover keyboard paging, live regions, ARIA, axe on CalendarGrid; live keyboard/axe e2e run is OWNER-ONLY; no axe run on SchedulePage (not required by design.md) | ✓ (live part OWNER-ONLY) |

## Defects (triaged)

1. **D1 (code, owner: dev (meetings-api), medium-low): test files that import the job runner fail when run on their own; a regression
   introduced by this feature.** `meetings-api/src/jobs/runner.ts:42` imports `../calendar/featureSwitch`, which imports
   `../auth/jwt.middleware`. A test file that imports the runner (directly or via `jobs/handlers/prepareAudio`) before its kit has
   installed the JWKS mock caches the real middleware, and every authenticated call answers 401.
   - Repro: `DATABASE_URL=<isolated> bun test src/jobs/handlers/prepareAudio.refuse.test.ts` (1 fail) and
     `bun test src/capture/upload.integrity.test.ts` (9 fail); both pass alone on main 225f0275 and both pass in the full suite
     (an earlier file installed the mock). Found by running all 120 meetings-api files individually on this branch and on main.
   - Root cause: static import chain runner.ts -> featureSwitch.ts -> jwt.middleware.ts (not a flake, not a timeout). Fix = import
     featureSwitch lazily in `runner.ts` (or split `assertJobKindEnabled` from the middleware) so the runner does not pull the
     middleware. Do not "fix" by reordering tests.
   - Failing test (marked known-failing with `it.failing`, flips red when fixed, then drop `.failing`):
     `meetings-api/src/test-support/standaloneFiles.qe.test.ts`.
   - Same handoff note already predicted it (T24 QE note); not yet fixed.
2. **D2 (design/plan gap, owner: architect for the contract, then dev (meetings-api + meetings-ui), medium-low): the erase page delete
   dialog never shows the calendar line.** design.md F7: the delete flow shows "Its calendar event is cancelled and Google tells the
   invitees." for a scheduled draft whose planned end is in the future, and A8 gives the same rule to `meeting:erase` holders.
   The erase list row has no scheduled fields (`meetings-ui/src/lib/types.ts:296` `EraseRow = {id,title,startsAt,creator}`;
   `meetings-api/src/erase/erase.routes.ts:103` builds rows without `status/scheduled/plannedEnd`), so
   `meetings-ui/src/pages/ErasePage.tsx:199` renders `DeleteMeetingDialog` without them. Behaviour is correct (event cancelled first,
   failure blocks the delete, API covered by schedule.cancel.test.ts A8 cases); only the warning is missing, so an erase holder
   deletes a meeting and Google emails the invitees with no notice. Needs a plan decision (erase list contract + must the erase
   screen reveal scheduling state, a privacy call: the erase screen deliberately shows title/date/creator only).
3. **D3 (design, owner: designer, low): design.md is self-contradictory on the add-to-calendar default time.** F4 (line 107) says
   planned start/end are "empty (default offered: next full hour, one hour)"; § When card (line 196) gives the next-full-hour default
   for "new" only; tasks.md T44 and `meetings-ui/src/pages/SchedulePage.tsx:430` implement empty for add mode. AC-7.1 says only
   "asks for the planned time", so the implementation satisfies the spec; designer to say which is intended.
4. **D4 (code, owner: dev, low, cosmetic): the problem title of a 412 is "Error".** `meetings-api/src/lib/problem.ts:19-35` `TITLES`
   has 428 but not 412, and the schedule PATCH answers 412 `stale` (`calendar/scheduleChange.ts:65`). Code and status are correct,
   the UI keys on them (`scheduleErrors.ts:46`). The `problem` file is a shared copy (`shared:check` group `problem`): change every copy.
5. **D5 (plan, owner: architect, low): `participant_added` notification is sent after a schedule create/add/change** for added Operai
   colleagues (`calendar/scheduleService.ts:726`, `calendar/scheduleChange.ts:468`), as `core.routes.ts:160` and
   `participants.routes.ts:186` already do for ordinary meetings. Not in plan.md; not contrary to any AC (AC-2.5: externals are never
   notified, proven by `schedule.create.test.ts` "added colleagues told once; an external is never notified"). Ratify in the plan.

Other observations (no verdict impact): all six `docs/adr/20261126-*` ADRs are still `Proposed` (owner acceptance pending; handoff
notes say C7/C4/C6 text was written before T16 to T20, T26 to T28 landed and needs a refresh before done); OWASP's latent finding
D1-owasp (PrismaClient `log:["error"]` can print failed-call arguments, `meetings-api/src/lib/db.ts:16-19`, held as `it.failing`
in logPrivacy.test.ts) belongs to the owasp-reviewer's report.

## Environment faults (no owning dev agent; not defects)

- **E1: activities-api `scripts/*` tests hard-code the target database `activities_test`** (`scripts/import-crm-activities.test.ts:20`,
  `scripts/test-support/crmSource.test.ts:10`; untouched by this feature). With only `activities_qe_test` present: 16 fails
  (`relation "activity" does not exist`). Created and migrated `activities_test` on :5446: 23/23 pass. Not a regression.
- **E2: activities-api first-hook 5 s timeouts under load.** Three runs executed while other suites hammered the same Postgres
  gave 3 unnamed `beforeEach/afterEach hook timed out` fails in the scripts tests; 3 consecutive quiet runs: 840 pass, 0 fail.
  The class is documented in `scripts/test-support/crmSource.ts` (cold first hook). Main passed 780/780 on its run.
- **E3: the shell's `remoteVersionExposes.integration.test.ts` builds every remote**; with only the 5 feature UIs installed it fails
  (`Cannot find type definition file for 'node'` in estimai-ui). After `pnpm install` of the other 8 UIs: shell 762/762.
- **E4: crm-api `offerDrafts.preview.test.ts` LETTERHEAD env test** fails alone on this branch and on main 225f0275 (same assertion,
  line 739). Also on main: a 5 s timeout in the letterhead memo test under load (2 fails on main's full run). The first crm-api run
  here (parallel with 4 other suites) showed 3 fails, the quiet rerun 1. Pre-existing.
- **E5: `tools/env-doctor/push.test.ts`** expects `PUSH_ENABLED=false`; the production template has been `true` since 2026-11-13.
  Fails identically on main. Stale test, separate change.
- **E6: meetings-api `title.test.ts` (4) and `attachments.test.ts` (13) fail when run alone, identically on main.** Pre-existing order
  fragility (handoff note T10). `summarize.test.ts` outage flake did not reproduce (passes in the full run and alone, branch and main).

## AC evidence

Legend: PASS = covering test(s) executed green in this QE run. OWNER-ONLY = additionally needs the live Workspace / live stack.
Paths are relative to the service dir named (m-api = meetings-api/src/calendar unless a path is given; m-ui = meetings-ui/src;
e2e = shell/e2e). e2e specs were verified by `playwright test --list` only; their live run is OWNER-ONLY.

| AC | Result | Evidence (file: what) |
|---|---|---|
| 1.1 | PASS | m-ui pages/SchedulePage.test.tsx (prefill title, "Deal · title"), host/HostMeetings.test.tsx (Schedule meeting action); e2e meetings-scheduling.spec.ts:116 |
| 1.2 | PASS | m-api schedule.create.test.ts "the origin task (AC-1.2)", originTask.test.ts; crm-ui ActivityItem.schedule.test.tsx; projects-ui ProjectTaskItem.schedule.test.tsx, MyTasksPageRow.schedule.test.tsx; e2e :220, :268 |
| 1.3 | PASS | validate.test.ts; schedule.create.test.ts "the form's fields"; m-ui components/schedule/WhenCard.test.tsx, lib/scheduleErrors.test.ts |
| 1.4 | PASS | schedule.create.test.ts "a valid form makes one meeting and one event" (organiser, time, title, attendees, notice+link) |
| 1.5 | PASS | schedule.create.test.ts "Google failures create nothing"; scheduleRecovery.test.ts; schedule.idempotency.test.ts; m-ui SchedulePage.test.tsx (form keeps values) |
| 1.6 | PASS | schedule.idempotency.test.ts (same key twice, concurrent pair, retry after timeout) |
| 1.7 | PASS | schedule.create.test.ts "`online` asks for a Meet ... `in_person` carries none"; schedule.change.test.ts (format change); googleCalendar.contract.test.ts |
| 1.8 | PASS | schedule.create.test.ts "who may schedule, and on what"; featureSwitch.test.ts; src/matrix.test.ts; m-ui HostMeetings.test.tsx; crm-ui/projects-ui task action tests |
| 1.9 | PASS | schedule.create.test.ts (`calendar_not_available` it.each); preflight.test.ts; access.test.ts |
| 2.1 | PASS | schedule.create.test.ts "30 participants are accepted ... 31 are refused"; m-ui ParticipantsEditor.test.tsx |
| 2.2 | PASS | schedule.create.test.ts "a picked CRM contact is stored as an external ... no contact id"; crm-api meeting-host/invitees.test.ts; m-api hosts/inviteeCandidates.test.ts |
| 2.3 | PASS | hosts/inviteeCandidates.test.ts; projects-api meeting-host/invitees.test.ts; crm-api invitees.test.ts (non-CRM reader gets none) |
| 2.4 | PASS | schedule.create.test.ts "the form's fields"; m-ui ParticipantsEditor.test.tsx, SchedulePage.participants.test.tsx |
| 2.5 | PASS | schedule.create.test.ts "an external is never notified"; isolation.test.ts; scheduledRules.test.ts |
| 2.6 | PASS | schedule.create.test.ts (never follows the contact); schema.calendar.test.ts (no contact reference); crm-api invitees.test.ts |
| 3.1 | PASS | schedule.create.test.ts, schedule.change.test.ts (rewritten on every change incl. language), recordingNotice.test.ts |
| 3.2 | PASS | recordingNotice.test.ts (exact O1 strings IT/EN, byte check); preflight.test.ts serves the same constant |
| 3.3 | PASS | schedule.create.test.ts (description equals notice + blank line + link, nothing else) |
| 3.4 | PASS | schedule.create.test.ts "recording cannot start ... without the consent attestation" |
| 4.1 | PASS | schedule.change.test.ts (patch with sendUpdates=all, shared validation); m-ui SchedulePage.modes.test.tsx |
| 4.2 | PASS | schedule.change.test.ts (Google failure leaves meeting unchanged, lease released, 412 -> 409 calendar_changed); SchedulePage.modes.test.tsx |
| 4.3 | PASS | schedule.cancel.test.ts; m-ui CancelMeetingDialog.test.tsx; e2e :346 |
| 4.4 | PASS | schedule.cancel.test.ts (delete branch, A3 failure, past end / not draft no Google call, erase holder A8); meetings/delete.test.ts; m-ui DeleteMeetingDialog.test.tsx. UI line on the erase page missing: D2 |
| 4.5 | PASS | scheduledRules.test.ts; schedule.change.test.ts; meetings/view.test.ts; m-ui MeetingPage.schedule.test.tsx |
| 4.6 | PASS | scheduledRules.test.ts; schedule.change.test.ts (409 not_draft, no Google call); meetings/delete.test.ts |
| 4.7 | PASS | meetings/cancelled.test.ts (every write 409 meeting_cancelled); meetings/view.test.ts; meetings/list.test.ts; m-ui MeetingPage.schedule.test.tsx, lib/statusMeanings.test.ts |
| 4.8 | PASS | scheduledRules.test.ts "the host of a scheduled meeting is locked"; hosts/hosts.routes.test.ts (linkable excludes scheduled); m-ui HostMeetings.test.tsx |
| 5.1 | PASS | sync.test.ts, merge.test.ts, webhook.test.ts (push queues sync due in 3 s), channels.test.ts; m-ui hooks/useScheduleState.test.tsx; fake clock < 5 min |
| 5.2 | PASS | sync.test.ts, merge.test.ts (cancelledVia google, host and task notices) |
| 5.3 | PASS | sync.test.ts, merge.test.ts |
| 5.4 | PASS | sync.test.ts, scheduleState.test.ts, channels.test.ts; m-ui MeetingPage.polling.test.tsx, MeetingPage.schedule.test.tsx |
| 5.5 | PASS | sync.test.ts, schedule.change.test.ts (next PATCH resets attendees); m-ui MeetingPage.schedule.test.tsx |
| 5.6 | PASS | sync.test.ts, merge.test.ts (non-draft untouched) |
| 5.7 | PASS | reconcile.test.ts (dropped push, 410 path), channels.test.ts, jobs/singletons.test.ts (cadence 20 min) |
| 5.8 | PASS | webhook.test.ts "unverifiable pushes: 204, no job, nothing changed" (unknown channel, wrong token, wrong resource, missing headers); logPrivacy.test.ts |
| 5.9 | PASS | merge.test.ts (older/equal ignored, replay and out of order), sync.test.ts (one host notice) |
| 6.1 | PASS | scheduledRules.test.ts, meetings/view.test.ts, meetings/list.test.ts; m-ui MeetingsListPage.test.tsx, HostMeetings.test.tsx; e2e :116 |
| 6.2 | PASS | hosts/hosts.routes.test.ts "a company as host" (company-hosted only, not the deals'); crm-ui MeetingsSection.test.tsx, CompanyDetailPage.meetings.test.tsx |
| 6.3 | PASS | crm-api meeting-host/resolve.test.ts ("hostVisible follows deal:financials alone", company open/closed/missing); m-api hosts/hosts.routes.test.ts, hosts/registry.test.ts |
| 6.4 | PASS | schedule.create.test.ts "what the same transaction writes"; crm-api meeting-host/notices.test.ts; sync.test.ts (follows changes); crm-ui ActivityItem.meeting.test.tsx; e2e :116 |
| 6.5 | PASS | schedule.cancel.test.ts, deactivation.test.ts; crm-api notices.test.ts; crm-ui ActivityItem.meeting.test.tsx (Cancelled badge) |
| 6.6 | PASS | taskNotices.test.ts; m-api lookup (meetings/lookup.test.ts: title only to openers); activities-api system/taskMeetings.test.ts, activities/scheduledMeetings.test.ts; crm-ui ScheduledMeetingLine.test.tsx, lib/meetingsLookup.test.ts; projects-ui ScheduledMeetingLine.test.tsx; e2e :220, :268 |
| 6.7 | PASS | activities-api scheduledMeetings.test.ts; crm-ui ActivityItem.schedule.test.tsx; projects-ui ProjectTaskItem.schedule.test.tsx |
| 6.8 | PASS | schedule.create.test.ts "a project host is told nothing and asked only to resolve"; projects-api invitees.test.ts; projects-ui ProjectTaskItem.schedule.test.tsx |
| 7.1 | PASS | schedule.addToCalendar.test.ts; m-ui SchedulePage.modes.test.tsx |
| 7.2 | PASS | schedule.addToCalendar.test.ts (standalone, not draft, not creator); m-ui MeetingPage.schedule.test.tsx |
| 7.3 | PASS | schedule.addToCalendar.test.ts, scheduledRules.test.ts (422 participants[i].email); m-ui SchedulePage.modes.test.tsx, ParticipantsEditor.test.tsx |
| 8.1 | PASS | featureSwitch.test.ts; m-ui pages/CalendarPage.test.tsx (tab/route gating A4, week/day in URL, keyboard paging); shell UserMenu.test.tsx; e2e calendar-page.spec.ts |
| 8.2 | PASS | events.test.ts (primary events, declined mark, working-location excluded A10); m-ui components/calendar/CalendarGrid.test.tsx |
| 8.3 | PASS | events.test.ts (operai with host / null when not openable); CalendarGrid.test.tsx |
| 8.4 | PASS | access.static.test.ts (primary only), events.test.ts, availability.test.ts (start/end only), logPrivacy.test.ts; m-ui AvailabilityCard.test.tsx |
| 8.5 | PASS | availability.test.ts (errors[], non-domain user, call failure -> unknown); m-ui AvailabilityCard.test.tsx, SchedulePage.participants.test.tsx |
| 8.6 | PASS | events.test.ts (`google: "unavailable"` + operaiMeetings); m-ui CalendarPage.test.tsx; e2e calendar-page.spec.ts |
| 8.7 | PASS | m-ui CalendarGrid.test.tsx, CalendarPage.test.tsx (no create control, link to host) |
| 9.1 | PASS | reminders.test.ts (start job -> notify meeting_starting, creator, link, idempotency key); lib/notificationCopy.test.ts |
| 9.2 | PASS | reminders.test.ts (end + 15 min, none when recorded meanwhile) |
| 9.3 | PASS | reminders.test.ts, schedule.cancel.test.ts, schedule.change.test.ts, sync.test.ts |
| 9.4 | PASS | lib/notificationCopy.test.ts (it/en parity, title clipped), reminders.test.ts (one key per planned time), lib/notify.test.ts |
| 9.5 | PASS | schedule.create.test.ts "no duration", meetings/view.test.ts (cancelled durationMs null); system hours route untouched (git diff: only list.routes.ts status enum) |
| 10.1 | PASS | deactivation.test.ts (future scheduled drafts cancelled, events deleted sendUpdates=all, unreachable Google account A7), lib/userStatus.test.ts; auth usersStatus.routes.test.ts, serviceClients.calendar.test.ts |
| 10.2 | PASS | deactivation.test.ts (host activity and task line cancelled, others frozen), meetings/list.test.ts |
| 10.3 | PASS | deactivation.test.ts, auth usersStatus.routes.test.ts (reactivated stays cancelled) |

Amendments A1 to A10 are covered by the rows above (A1: 6.6; A2: 2.1; A3: 4.3, 4.4; A4: 8.1; A5: 4.8, 1.2, 8.4, 8.2; A6: 2.3; A7: 10.1; A8: 4.4; A9: 5.1; A10: 8.2).

## OWNER-ONLY items (not executed, not claimed)

- **T1** R1/R2 spike against the real Workspace (scopes under delegation, watch channel on `meetings-api.operai.welld.io`).
- **T60** adopt the spike recordings into the contract fixtures; set the default scopes.
- **T63** manual smoke M against the real Workspace before `MEETINGS_CALENDAR=on` (online/in-person with an external address, move/cancel
  from a phone, answers, push latency, Meet link `createRequest.status`, whether Google resets RSVPs on a time change, scopes granted).
- **Live Playwright run** (shell/e2e, `meetings-scheduling.spec.ts`, `calendar-page.spec.ts`): needs the full local stack with fixed
  ports and 1Password secrets plus `MEETINGS_CALENDAR=on`, `MEETINGS_CALENDAR_PROVIDER=fake`, `MEETINGS_CALENDAR_DOMAINS` incl. `operai.test`.
  Specs parse (`--list`). The live exploratory pass of design.md (keyboard-only walk, loading/empty/error states in a browser) is part of it.
- **T62** owasp-reviewer pass at the frontier tier (running in parallel; recommended and mandatory per O3: yes).
- ADR acceptance (six ADRs `Proposed`).

## Tests added by QE

- `meetings-api/src/test-support/standaloneFiles.qe.test.ts`: two `it.failing` tests documenting D1 (they pass while D1 stands and turn
  red when it is fixed; then remove `.failing`). meetings-api suite after adding it: 3503 pass, 30 skip, 0 fail; typecheck clean.

## Cleanup

Base worktree `../operai-sched-qe-base` removed. The sandbox hook refused to delete the QE databases, so they are still on the
throwaway container `operai-sched-pg` (:5446) and need a manual removal (or removing the container): `meetings_qe_test`,
`activities_qe_test`, `crm_qe_test`, `projects_qe_test`, `auth_qe_test`, `activities_test`, `meetings_base_test`,
`activities_base_test`, `crm_base_test`. Nothing was created on :5435. The OWASP report (dfa4d800) landed after this run and
changes only docs; the code verified here is cefe11aa.
