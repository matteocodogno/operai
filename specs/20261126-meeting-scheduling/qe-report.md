# QE report: meeting scheduling (specs/20261126-meeting-scheduling)

## Round 3 — after the 2026-11-27 rebase

Verified on `wt/sched-qe3`, first at `1b2ec048` (the rebased feature on origin/main `d865dec0`, 18 new upstream commits), then re-run
on the fixed tree at `69b80e7f` (adds `3e5da7ca`, the fix below, and `69b80e7f`, the T1 spike script). Isolated Postgres
`operai-sched-pg` (:5446), `DATABASE_URL` exported and `:5446` asserted before every bun command; fresh databases `q3_*`
(`_test` suffix where the service appends it; `activities_test` for the activities-api scripts tests). No `:5435`, no env-file URL.

### QE verdict: PASS (after one rebase defect, found and fixed)

| Check | Threshold | Actual | Result |
|---|---|---|---|
| Rebase-merge defect R3-D1 (`meetings-api/src/meetings/list.test.ts`) | none open | found at `1b2ec048`, FIXED by `3e5da7ca` (owner: orchestrator, rebase resolution); verified green at `69b80e7f` | ✓ (found-and-fixed) |
| Conflict markers in tree | 0 | 0 (`git grep` of `<<<<<<<` / `>>>>>>>`) | ✓ |
| meetings-api typecheck | 0 errors | `1b2ec048`: 1 error (`list.test.ts(488,1) TS1005 '}' expected`); `69b80e7f`: 0 | ✓ after fix |
| meetings-api `bun test` | 0 fail | `1b2ec048`: 3549 pass, 2 fail, 1 error (the parse error of `list.test.ts`, whose 37 tests did not run, plus one timing flake "an outage retried by the runner…" while three suites shared the CPU). Same tree plus the one-line fix, run alone: 3587 pass, 0 fail. `69b80e7f`: 3635 pass, 30 skip, 0 fail (127 files) | ✓ |
| `list.test.ts` static rule (list.routes.ts / rows.ts name none of `holds(`, `c.get("authz")`, `capabilities`, `callerOf`, `selfScoped`) | pass | passes with our T9/T10 edits; route on `jwtOnly`; the AC-6.1 and cancelled-filter tests pass | ✓ |
| activities-api typecheck / test | 0 / 0 fail | 0 errors; 906 pass, 0 fail (36 files; `activities_test` present). Migrations apply in order: `20261126120000_task_due_reminder` then `20261126130000_scheduled_meetings`, no column or constraint clash (the due-reminder CHECK is on `dueReminderSentFor`, ours on the two meeting flags) | ✓ |
| crm-api typecheck / test | 0 / 0 fail | 0 errors; 2464 pass, 4 skip, 1 fail = `offerDrafts.preview.test.ts` LETTERHEAD env test (E4) | ✓ (pre-existing: same failure on origin/main `d865dec0`, 2436 pass, 1 fail) |
| projects-api typecheck / test | 0 / 0 fail | 0 errors; 1562 pass, 0 fail (invitees route on `hostAuthzMiddleware`, matrix test passes with the teams-based `hostVisible`) | ✓ |
| auth typecheck / test | 0 / 0 fail | 0 errors; 1770 pass, 36 skip, 0 fail | ✓ |
| accounting-api typecheck / test | 0 / 0 fail | 0 errors; 674 pass, 1 skip, 0 fail (refund-api deps installed) | ✓ |
| hours-api typecheck / test | 0 / 0 fail | 0 errors; 1904 pass, 0 fail (first run hit a missing `q3_hours_test`: hours-api appends `_test`, a setup error of mine, not a defect) | ✓ |
| operai-ui lint / typecheck / test | 0 / 0 / 0 fail | 0 / 0 / 426 pass (35 files) | ✓ |
| meetings-ui lint / build / test | 0 / ok / 0 fail | 0 / ok / 1764 pass (78 files) | ✓ |
| crm-ui lint / build / test | 0 / ok / 0 fail | 0 / ok / 1927 pass (103 files) | ✓ |
| projects-ui lint / build / test | 0 / ok / 0 fail | 0 / ok / 1148 pass + 2 expected-fail (56 files) | ✓ |
| shell lint / build / test | 0 / ok / 0 fail | 0 / ok / 773 pass (47 files) | ✓ |
| admin-ui lint / build / test | 0 / ok / 0 fail | 0 / ok / 1184 pass (65 files) | ✓ |
| `mise run env:doctor` | all pass | all checks passed (both trees) | ✓ |
| `mise run changeset:check` | OK | OK; 17 changesets matched, all package names valid | ✓ |
| `bun scripts/check-shared-copies.ts` | in sync | 37 groups in sync | ✓ |
| `playwright test --list` (shell) | lists, 0 error | 308 tests in 64 files; not run live (owner step) | ✓ |
| Coverage / dependency audit | per repo config | none configured; the rebase changed no lockfile of ours | n/a |

### Rebase resolutions checked

| Area | Finding |
|---|---|
| meetings-api `list.test.ts` | R3-D1: the resolution spliced our "scheduled meetings in My meetings" describe into upstream's last `it("the route is on jwtOnly")`, dropping its `});` and the describe's `});`. Parse error: typecheck red, the file's tests silently not run. Fixed by `3e5da7ca` (3 lines). |
| meetings-api `hosts/client.test.ts`, `list.routes.ts`, `rows.ts` | Clean: typecheck and tests pass; our edits add no forbidden word (`LIST_STATUSES`, three row fields). |
| projects-api `meeting-host.routes.ts` | Invitees route uses `[jwtMiddleware, hostAuthzMiddleware]` like resolve; answers `closed` / `missing` / `none` / `via` from `projects:access` and the project row only. The teams-based `hostVisible` is a resolve-only concern (it needs a team read); invitees needs none. Consistent, tested. |
| auth `index.ts`, `serviceClients.ts`, `systemRateLimits.ts` (+ tests), example env, env-doctor production template | `teams:read` kept on projects-api, `users.status.read` + `task-meetings.write` on meetings-api in `KNOWN_SERVICE_SCOPES`, `DOCUMENTED_CLIENT_SCOPES`, example env and production template; both routers mounted; limits merged. env:doctor and auth tests green. |
| activities-api | Migration order ok (above). The due-reminder feature touches `type='task'` rows and its own column; our task-meeting tables and flags do not interact. |
| projects-ui | `ProjectTaskItem` / `MyTasksPageRow` gone; T86 re-homed the line on `TaskBoard` (one lookup per board), `TaskCard` (next non-cancelled date-time hint), `TaskDrawer` (all lines, Cancelled, "Schedule meeting"). Tests pass. |
| crm-ui | Pipeline on the library Board does not touch `ActivityItem` / `ScheduledMeetingLine`; 1927 tests pass. |
| meetings-ui `NewMeetingPage.tsx` | Upstream's change there was prettier-only; our extraction into `meetingForm/` kept. Lint, build, 1764 tests pass. |
| Specs | Base-spec amendments renumbered A21 to A29; no stale reference in `specs/20261126-meeting-scheduling`. |

### Observations (no verdict impact)

1. design.md of this feature still names `ProjectTaskItem` / `MyTasksPageRow` (line 12) and describes a row line; the built UI is the task board
   (card hint, drawer lines). AC-6.6 and AC-6.7 are met through the drawer; the card hint omits a cancelled meeting by design.
   Docs only (owner: designer).
2. Database clean-up: a hook blocks the SQL that removes a database in this environment. Left on :5446 for the owner to remove:
   `q3_meetings q3_crm q3_auth q3_acc q3_hours q3_hours_test q3_activities_test q3_projects_test activities_test q3b_crm`.
   The base worktree used for the pre-existing proof was removed.
3. Still OWNER-ONLY: live e2e, T63, owasp disposition, ADR acceptance (unchanged from round 2). owasp-reviewer: no new surface since round 2.


Round 2 (re-verification after fix rounds 1 and 2, T71 to T82). Verified at `023ed8b6` (branch `wt/sched-qe2`, the integrated feature)
on 2026-11-26 against spec.md (62 ACs, A1 to A10), plan.md (Test strategy, Amendments 1 to 6), design.md and tasks.md. Every number
comes from a command run in this worktree on isolated Postgres (`operai-sched-pg`, :5446; no env-file DATABASE_URL, `:5446` asserted
before every bun command; the name ends in `_test` for activities-api and projects-api).

## QE verdict: PASS

All five round-1 defects (D1 to D5) are closed or ratified; all 62 ACs still have an executed, passing check; every gate is green
except two failures that are pre-existing, untouched by this feature and listed as environment faults (E4, E5). One intermittent
timing flake in a test the feature did not touch (E7) is reported, not hidden. No new defect. Owner-only items remain (below):
T64 cannot close without T63, the live e2e run, the owasp disposition sign-off and ADR acceptance.

| Check | Threshold | Actual | Result |
|---|---|---|---|
| Round-1 defects D1 to D5 | all closed or ratified | D1 closed (2433c442), D2 closed (bec93755), D3 ratified (amendment 6), D4 closed (af8cc714), D5 ratified (amendment 6) | ✓ |
| AC coverage (executed test per AC) | 62/62 | 62/62 covering tests passed (table below); live items remain OWNER-ONLY | ✓ |
| meetings-api typecheck (`tsc` + evals tsconfig) | 0 errors | 0 | ✓ |
| meetings-api `bun test` (full) | 0 fail | run 1: 3551 pass, 30 skip, 1 fail (E7 flake); runs 2 and 3: 3552 pass, 30 skip, 0 fail (125 files) | ✓ (E7) |
| meetings-api, each of 123 test files run alone | no new failure vs round 1 | 120 clean; `attachments` (13) and `title` (4) fail alone as on main (E6, pre-existing); `summarize` 1 fail once, then 39/39 three times alone (E7) | ✓ |
| Previously order-fragile files alone | 0 fail | `prepareAudio.refuse` 9/9, `capture/upload.integrity` 19/19, `onError` 3/3, `calendar/sync` 50/50, `standaloneFiles.qe` 2/2 | ✓ |
| activities-api typecheck / `bun test` | 0 / 0 fail | 0 errors; 840 pass, 0 fail twice (with `activities_test` present, E1; without it 824 pass, 3 fail, all in `scripts/`) | ✓ |
| crm-api typecheck / `bun test` | 0 / 0 fail | 0 errors; 2423 pass, 4 skip, 1 fail = `offer-drafts/offerDrafts.preview.test.ts` LETTERHEAD env test (E4, unchanged file, fails alone) | ✓ (pre-existing) |
| projects-api typecheck / `bun test` | 0 / 0 fail | 0 errors; 1250 pass, 0 fail | ✓ |
| auth typecheck / `bun test` | 0 / 0 fail | 0 errors; 1565 pass, 36 skip, 0 fail (88 files) | ✓ |
| accounting-api typecheck / `bun test` (T78 problem.ts) | 0 / 0 fail | 0 errors; 658 pass, 1 skip, 0 fail | ✓ |
| hours-api typecheck / `bun test` (T78 problem.ts) | 0 / 0 fail | 0 errors; 1875 pass, 0 fail | ✓ |
| operai-ui lint / typecheck / test | 0 / 0 / 0 fail | 0 / 0 / 420 pass (34 files) | ✓ |
| meetings-ui lint / build / test | 0 / ok / 0 fail | 0 / ok / 1758 pass (78 files; was 1750) | ✓ |
| crm-ui lint / build / test | 0 / ok / 0 fail | 0 / ok / 1927 pass (103 files) | ✓ |
| projects-ui lint / build / test | 0 / ok / 0 fail | 0 / ok / 1033 pass + 2 expected-fail (53 files) | ✓ |
| shell lint / build / test | 0 / ok / 0 fail | 0 / ok / 762 pass (45 files), all 13 UIs installed (E3) | ✓ |
| `mise run env:doctor` | all checks passed | all checks passed (needs bun on PATH: run via `mise exec bun@latest --`) | ✓ |
| `mise run changeset:check` | OK | OK, 14 changesets matched; accounting-api, activities-api, auth, crm-api, crm-ui, hours-api, meetings-api, meetings-ui, operai-ui, projects-api, projects-ui, shell all listed as changed | ✓ (see note) |
| `bun scripts/check-shared-copies.ts` | in sync | 34 groups in sync, `problem` group (5 copies) included | ✓ |
| `bun test tools/env-doctor` | 0 fail | 299 pass, 1 fail = notify-api `PUSH_ENABLED` template test (E5, pre-existing) | ✓ (pre-existing) |
| Coverage threshold / dependency audit | per repo config | none configured; fix rounds changed no package.json or lockfile (stat of `2433c442^..HEAD`: none) | n/a |
| Design states (design.md) | all states present | erase dialog calendar line present for a future scheduled draft, absent for past / unscheduled / non-draft (ErasePage.test.tsx); rate-limit 429 has its own EN/IT sentence | ✓ |
| Design component reuse / accessibility | per design.md | unchanged by the fix rounds (only ErasePage props and one string); component and axe tests pass; live keyboard/axe run is OWNER-ONLY | ✓ (live part OWNER-ONLY) |

Changeset note: the gate is satisfied by any matching changeset, and none of the 14 names `@operai/accounting-api` or `@operai/hours-api`.
T78 changed only their `src/lib/problem.ts` (three new problem titles plus `titleFor`; no route behaviour changes). A patch changeset
for those two (and for crm-api / activities-api, whose existing changesets describe other changes) would only add release notes; the
owner decides at T64. It is not a gate failure.

## Round-1 defects, re-verified against the code

| id | Round-1 finding | Closed by | Evidence now |
|---|---|---|---|
| D1 | runner.ts pulled the JWT middleware (standalone files 401) | 2433c442 (T71) | `jobs/runner.ts` imports `calendar/jobSwitch.ts` (no auth import; `featureSwitch.ts` re-exports); `prepareAudio.refuse` 9/9 and `upload.integrity` 19/19 alone; the two `it.failing` in `standaloneFiles.qe.test.ts` are plain `it` and pass. All 123 files run alone: no new failure |
| D2 | erase dialog never showed the calendar line | bec93755 (T72) | `erase/erase.routes.ts` rows carry `status`, `scheduled`, `plannedEnd`; `EraseRow` typed; ErasePage.test.tsx 4 cases; erase.test.ts asserts the exact row shape |
| D3 | design.md add-mode default time contradiction | ratified as built (plan amendment 6) | add mode stays empty; designer may tidy the design.md F4 line (docs only) |
| D4 | 412 problem title was "Error" | af8cc714 (T78) | `TITLES` has 412, 501, 504 and `titleFor` in all 5 copies (accounting, activities, crm, hours, meetings); shared-copies in sync; `lib/problemTitles.test.ts` |
| D5 | `participant_added` notification not in plan | ratified as built (plan amendment 6) | unchanged code, covered by schedule.create.test.ts |

## New observations (no verdict impact)

1. **Spec/plan text lags T72 (owner: architect, docs only).** The base spec `20261104-meetings` AC-4.7 says the erase screen shows "only
   title, date and creator"; the erase list route now also returns `status` (derived meeting status), `scheduled` and `plannedEnd` to any
   `meeting:erase` holder (`meetings-api/src/erase/erase.routes.ts:48-52, 98-132`; asserted in `erase.test.ts:40`). The page itself
   renders none of the three (only the dialog's calendar line uses them). The route's header comment is updated; plan.md and
   amendment 6 do not mention the wider row. Ratify it in the plan (D2 asked for exactly this decision), or the next reader sees drift.
2. **Cosmetic duplicate comment line** at `meetings-api/src/lib/db.ts:16-17` (T76 added the same comment twice). Dev, trivial.
3. **T77 stricter-than-plan deviation, confirmed in code:** PATCH counts against the write budget once If-Match and the participant
   list validate, before the service's other checks (`calendar/routes/scheduleChange.routes.ts`, `budgetFor`); a bad title, 412 or 409
   still costs a slot. Create and add to calendar count only a request that parses (valid body and Idempotency-Key). Stricter, not
   looser; document at close.
4. **Residual proxy assumption (owner):** F1's per-source key relies on the platform appending the client address as the last
   `X-Forwarded-For` element (OWASP I5); verify once on Railway (T63 smoke).

## Environment faults (no owning dev agent; not defects)

- **E1: activities-api `scripts/*` tests hard-code the database `activities_test`** (`scripts/test-support/crmSource.test.ts:10`,
  `scripts/import-crm-activities.test.ts:20`). Without it: 3 fails; with it created on :5446: 840/840, twice. Not a regression.
- **E3: shell `remoteVersionExposes.integration.test.ts` builds every remote**: needs `pnpm install` in all 13 UIs (done: 762/762).
- **E4: crm-api `offer-drafts/offerDrafts.preview.test.ts` "LETTERHEAD_SERVICE_ENABLED is read as the literal true"** fails (expected 1,
  received 0), also alone (31 pass, 1 fail). The file and `lib/env.ts` are untouched by this feature (no diff against 225f0275);
  it also failed in round 1 on main.
- **E5: `tools/env-doctor` notify-api production template test** expects push off; the template ships it on. Stale test, separate change.
- **E6: meetings-api `title.test.ts` (4) and `attachments.test.ts` (13) fail when run alone,** identically on main in round 1
  (import order caches the JWT middleware before the kit). Pre-existing; the feature did not worsen it (D1 was the part it caused).
- **E7: meetings-api `jobs/handlers/summarize.test.ts` "an outage retried by the runner ends in a failed summary only on the last
  attempt" is intermittent** (`condition not met in time`, `until(..., 4000)` at line 422; it fired in the first full run and in the
  run-each-file pass; green in 2 further full runs and 3 runs alone). The handoff notes record it as already seen on base; I did not
  re-run main. The test file and handler are untouched by the feature; `runner.ts` changed by 3 lines (the import swap), which does not
  touch claiming or backoff. Owner: dev, a later test-hardening ticket (do not raise the 4 s bound to hide it; wait on the runner's
  own signal).
- Operational note: `mise run env:doctor` fails with "bun: command not found" unless bun is on PATH (use `mise exec bun@latest --`).

## AC evidence

Round 1's table stands for every AC the fixes did not touch (all re-executed in the full-suite runs above, 0 new failures). The fixes
touched the ACs below; each row names the test that now carries it.

| AC | Result | Evidence (re-run at 023ed8b6) |
|---|---|---|
| 1.4 | PASS | `schedule.create.test.ts` valid create; `schedule.rateLimit.test.ts` (10/min and 60/h across create, add, change, cancel; 200 new external addresses per UTC day; DELETE never counted); `logPrivacy.test.ts` (no Prisma log outside development) |
| 1.5 | PASS | `schedule.create.test.ts` Google failures create nothing; `scheduleRecovery.test.ts` (payload-cleared pending row still recovered with sendUpdates=all, give-up line `request=<id>`); `schedule.idempotency.test.ts` (done rows pruned at 24 h, pending kept, pending payload nulled after 24 h and not at 23 h) |
| 1.6 | PASS | `schedule.idempotency.test.ts` same key twice, concurrent pair, retry after timeout, prune rules |
| 2.5 | PASS | `schedule.create.test.ts` external never notified; `meetings/view.test.ts` external email only for creator and Operai participant, `null` for host_reader with name and organisation kept; `calendar/scheduledRules.test.ts` host-reader case |
| 4.1 | PASS | `schedule.change.test.ts`; `schedule.rateLimit.test.ts` PATCH counted after If-Match and participants validate; `onError.test.ts` and `lib/problemTitles.test.ts` (412 title, `err.message` never echoed); m-ui `lib/scheduleErrors.test.ts` and `strings.test.ts` (429 sentence EN/IT, minutes rounded up) |
| 4.2 | PASS | `schedule.change.test.ts` Google failure leaves meeting unchanged |
| 4.3 | PASS | `schedule.cancel.test.ts`; cancel counted by the write budget (`schedule.rateLimit.test.ts`); `CancelMeetingDialog.test.tsx` |
| 4.4 | PASS | `schedule.cancel.test.ts` delete branch and erase holder (A8); `erase/erase.test.ts` row shape; m-ui `ErasePage.test.tsx`: calendar line shown for a future scheduled draft, hidden for past end, unscheduled, non-draft (closes round-1 D2) |
| 5.8 | PASS | `webhook.test.ts`: unverified pushes 204 and never spend the global window, per-source 120/min first, `ignored` line throttled to one per 10 s; `logPrivacy.test.ts` forged-push case with the clock advanced past the throttle |
| 6.3 | PASS | `meetings/view.test.ts` (host reader sees the meeting, address withheld); crm-api `meeting-host/resolve.test.ts`; `hosts/hosts.routes.test.ts` |
| 8.4 | PASS | `availability.test.ts`: `from` earlier than now - 24 h and `to` later than now + 366 d are 422 naming the field, 1 000 person-lookups per UTC day then 429 `availability_daily_limit` with `retryAfterSeconds`, one log line per day with user id and count only; `dailyCap.test.ts`; `access.static.test.ts` |
| 8.5 | PASS | `availability.test.ts` errors[], non-domain user, call failure unknown, cap refusal leaves scheduling possible (UI shows its "can't read availability" state); m-ui `AvailabilityCard.test.tsx` |

Unchanged ACs (1.1 to 1.3, 1.7 to 1.9, 2.1 to 2.4, 2.6, 3.x, 4.5 to 4.8, 5.1 to 5.7, 5.9, 6.1, 6.2, 6.4 to 6.8, 7.x, 8.1 to 8.3, 8.6,
8.7, 9.x, 10.x): no source file they depend on changed other than `problem.ts` (new titles), `runner.ts` (import path), `lib/db.ts`
(log option) and `index.ts` (title in onError); the full suites above (meetings-api 3552 pass, meetings-ui 1758, crm-ui 1927,
projects-ui 1033, shell 762, auth 1565, activities-api 840, crm-api 2423, projects-api 1250) re-executed their covering tests green.

## OWNER-ONLY items (not executed, not claimed)

- **T1 / T60** R1/R2 spike against the real Workspace; adopt recordings into the contract fixtures; default scopes.
- **T63** manual smoke M against the real Workspace before `MEETINGS_CALENDAR=on` (online / in-person with an external address, move and
  cancel from a phone, answers, push latency, Meet link status, whether Google resets RSVPs on a time change, scopes granted; also the
  `X-Forwarded-For` check of observation 4).
- **Live Playwright run** (`shell/e2e` `meetings-scheduling.spec.ts`, `calendar-page.spec.ts`) and the live keyboard/axe walk of design.md:
  needs the full local stack with 1Password secrets plus `MEETINGS_CALENDAR=on`, `MEETINGS_CALENDAR_PROVIDER=fake`,
  `MEETINGS_CALENDAR_DOMAINS` incl. `operai.test`. The fix rounds changed nothing under `shell/` (diff since cefe11aa: none).
- **ADR acceptance** (C1 to C7 refreshed against the code, then `Accepted`; amendment 6 approves them, T64 sets the status).
- **owasp-report disposition** sign-off (table appended to owasp-report.md).

## Tests added by QE in this round

None. Every fix carries its own tests, and no AC was found uncovered. (`standaloneFiles.qe.test.ts` from round 1 now asserts D1 stays fixed.)

## Cleanup

Databases created on the throwaway container `operai-sched-pg` (:5446) by this run (a hook blocks the SQL drop; remove the container
or drop by hand): `meetings_api_qe2_test`, `activities_api_qe2_test`, `activities_test`, `crm_api_qe2_test`, `projects_api_qe2_test`,
`auth_qe2_test`, `accounting_api_qe2_test`, `hours_api_qe2_test`, `meetings_each_qe2_test`, `meetings_full2_qe2_test`. Nothing was
created on :5435. node_modules were installed in the QE worktree only.

## Round 1 history (verdict FAIL at cefe11aa, 2026-11-26)

Round 1 ran against `cefe11aa` on `wt/sched-qe` and returned FAIL for two open defects: D1 (jobs/runner.ts pulled the JWT middleware, so
`prepareAudio.refuse.test.ts` and `capture/upload.integrity.test.ts` failed when run alone; a regression of this feature) and D2 (the
erase page's delete dialog never showed the calendar line because erase rows lacked scheduled fields), plus three low items: D3
(design.md contradicts itself on the add-mode default time), D4 (412 problem title "Error") and D5 (`participant_added` notification not
in the plan). All 62 ACs passed on executed checks; environment faults E1 to E6 were recorded. Fix round 1 (T71, T72) and round 2
(T73 to T82, after the owner decisions of plan amendment 6) followed; the table "Round-1 defects, re-verified" above is their closure.
