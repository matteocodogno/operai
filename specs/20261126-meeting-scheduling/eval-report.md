---
spec: 20261126
evaluated: 2026-11-26
rubric: default-v2            # central rubric; no specs/20261126-meeting-scheduling/eval.md overrides exist
score: 70.4
verdict: FAIL
---
# Eval report: Meeting scheduling — plan a meeting in Google Calendar from a deal, a company, a project or a task

Evaluated at `c7a5ac50` (branch `feat/calendar-scheduling`, 150 commits on `225f0275` = `main`, 392 files, +53 882 / −655).
Inputs: spec.md (62 ACs, A1–A10), plan.md (incl. Amendments during implementation 1–6), design.md, tasks.md (78 of 82 checked;
open: T1, T60, T63 owner-only, T64 close), qe-report.md (round 2 PASS at `023ed8b6`), owasp-report.md (PASS-WITH-FINDINGS,
F1–F7 CLOSED with named commits), the six new ADRs `docs/adr/20261126-*` and the amended
`docs/adr/20261104-meeting-host-contract-resolve-and-notices.md`, and `git diff 225f0275..HEAD`.
Rubric: central `wellforge~g2/config/eval-rubric.yml` (`default-v2`); `gates/configs/eval-rubric.yml` is not present in this repo.
`design.md` exists, so `design_fidelity` applies and the weight pool is 115.

The suites were NOT re-run by the evaluator: no `node_modules` in this worktree, the backend suites need an isolated Postgres, and the
evaluation was read-only. Test results below are QE round 2's executed numbers; test quality was judged by reading the tests.

| Dimension | Weight | Score (/5) | Floor | Weighted | Evidence |
|---|---|---|---|---|---|
| AC satisfaction | 35 | 3 | 4 | 21.0 | 62/62 ACs have an executed passing test (qe-report.md "AC coverage 62/62"; e.g. AC-3.2 ↔ `recordingNotice.test.ts` "equals the spec's O1 strings byte for byte"; AC-5.9 ↔ `merge.test.ts` permutation table `test.each(orders)`; AC-10.1/A7 ↔ `deactivation.test.ts:277`; AC-6.6/A1 ↔ `crm-ui/src/components/ScheduledMeetingLine.test.tsx`). But every test runs against `FakeGoogleCalendar` or hand-built fixtures; observable behaviour with real Google is absent for ≥10 ACs (T63 refs: AC-1.4, 1.7, 3.1, 4.3, 5.1, 5.2, 5.4, 8.2, 8.4, 10.1; plus 1.9 via T1/T60), and the Playwright journeys (`shell/e2e/meetings-scheduling.spec.ts`, `calendar-page.spec.ts`) were never executed. AC-5.1–5.4's "within 5 minutes" rests on push delivery that plan R2 says may need an owner Search Console step |
| Spec fidelity / no drift | 20 | 3 | 3 | 12.0 | Drift consistently routed through spec A1–A10 and plan amendments 1–6 (`2cdbcd9b`, `9172e3c8`, `97601eff`, `14afe448`, `1c343d67`). Residual drift documented only in qe-report/tasks, not in the plan contracts: erase list rows widened with `status`/`scheduled`/`plannedEnd` (`meetings-api/src/erase/erase.routes.ts:46-53`, T72; base spec 20261104 AC-4.7 says "only title, date and creator"); PATCH budget counted before the service's other checks (QE obs. 3, T77); deactivation maps `refused` (not only `not_available`) to "left to Google" (`calendar/deactivation.ts:141`), wider than A7's "suspended or deleted"; recurrence detach is stateless (`calendar/merge.ts` rule 2), so an event made non-recurring again is followed again, against A9's "no longer followed" |
| Test quality | 20 | 4 | 3 | 16.0 | Behavioural, adversarial tests: echo/stale/out-of-order cases kill an `<=`→`<` mutation in `merge.ts` (`merge.test.ts:425-437`); 8 delivery orders end in the latest state; A7 test asserts state, single delete, admin line, notices and idempotent re-run (`deactivation.test.ts:277-303`); log-privacy assertions on secrets (`deactivation.test.ts:306`); XSS/markup and href-encoding cases in `ScheduledMeetingLine.test.tsx`; keyboard paging in `CalendarPage.test.tsx:172,204`. Gaps: the Google contract tests assert against hand-built fixtures (`meetings-api/test-fixtures/google-calendar/*.json`, real recordings are T60), several "the source" tests assert code text (`deactivation.test.ts:536-548`), e2e not executed; reported mutation evidence is thin (one commit body, `6c5c4cab`) |
| Code quality & conventions | 15 | 4 | 3 | 12.0 | No new dependency (`google-auth-library` 10.9.1 pre-existing); closed error set never echoes Google text (`calendar/googleCalendar.ts:194-201`); one signer module with static tests (`access.static.test.ts`); 150/150 Conventional Commit subjects, 0 merge commits, every subject names the spec; shared `problem.ts` group updated in all five copies (`af8cc714`, shared-copies green). Nits: duplicated comment `meetings-api/src/lib/db.ts:16-17`; near-identical `ScheduledMeetingLine.tsx` in crm-ui and projects-ui (two-line diff, not a shared-copy group); large modules (`meetings-ui/src/pages/SchedulePage.tsx` 889 lines, `calendar/scheduleService.ts` 906); no changeset for `accounting-api`/`hours-api` although T78 changed their `src/lib/problem.ts` |
| Design fidelity (UI) | 15 | 4 | 3 | 12.0 | design.md is complete: flows F1–F12, screens/states S1–S8 (loading, empty, Google unavailable / not available, 403/429/503), a11y section incl. Calendar keyboard order (design.md:339, 435-478), component inventory with 7 NEW entries justified against `@operai/ui`, copy keys EN/IT, gaps G1–G10 fed back as A1–A5. Built and component-tested (`CalendarPage.test.tsx` states 221-408, `ErasePage.test.tsx` calendar line, `CancelMeetingDialog.test.tsx`). Thin: design.md F4 (line 107) still says "default offered: next full hour" after D3 was ratified as empty (plan amendment 6); the live keyboard/axe walk is owner-only, not done |
| Trajectory | 10 | 4 | 2 | 8.0 | No `.forge/runs/*.json` trace for 20261126 (latest traces are 20261124 and earlier). Git history alone shows the right order: spec approval `e6e014a7` → design + A1–A5 `1f99b3cc` → plan + A6–A10 `2cdbcd9b` → tasks `b5a1bb72` → batched task commits, each followed by a tasks.md re-sync → QE round 1 FAIL `f38ee5be` and OWASP `dfa4d800` on the same base `cefe11aa` → fix rounds T71–T82 with owner decisions as plan amendment 6 `1c343d67` → QE round 2 PASS `e72430e3` → T62 closure `c7a5ac50`. Drift was handled by amendments and re-syncs (e.g. `14afe448` → T69 `20488764`), not silent workarounds. Minor gap: no run trace, so which agent ran each step is unobservable |
| **Total** | 115 | | | **81.0 / 115 = 70.4/100** | |

**Verdict: FAIL**. The total is 70.4, below pass_score 80, and `ac_satisfaction` (3) is under its floor (4). No developer defect
causes the FAIL. The cause is that evidence for the ACs depending on Google exists only against the fake (owner steps T1, T60 and
T63, plus the live e2e run, are still open). Nothing points to an AC being wrong in code.

## Findings

- **AC satisfaction (3, floor 4).** For each of the 62 ACs there is a test that ran and passed (QE round 2). The ACs whose truth depends
  on the real Workspace have no observable behaviour, and the eval cannot judge them:
  - delegation and scopes actually granted (AC-1.4, AC-1.9, AC-8.4; plan R1: `calendar.events.owned` may not cover watch or
    `channels.stop`);
  - whether a Meet link is really created (AC-1.7, R12);
  - whether Google push is delivered to `meetings-api.operai.welld.io` (AC-5.1–5.4 within 5 minutes; R2). Without push, only the
    20-minute reconcile runs: that would meet AC-5.7 and not the 5-minute ACs;
  - invitations, updates and cancellations as received by invitees (AC-3.1, AC-4.1, AC-4.3, D14);
  - deactivation of a real Workspace user (AC-10.1, A7);
  - `X-Forwarded-For` behaviour on Railway (OWASP I5);
  - the UI journeys end-to-end (Playwright specs written in T61 `9b60292e`, never run).

  What raises it: run T1 → T60 → T63 and the live Playwright and axe walk, record the outcomes, then re-run the eval. If all pass,
  the score is 5.
- **Spec fidelity (3).** Four behaviours differ from the plan contracts and are recorded only in qe-report.md or code comments:
  1. the wider erase-row shape;
  2. the PATCH budget order;
  3. `refused` → left to Google on deactivation;
  4. the stateless recurrence detach.

  Items 1 and 2 are harmless. Items 3 and 4 are small semantic widenings of A7 and A9. None is silent, but the plan should own them.
  Writing them into the plan (or changing code for 3 and 4) raises this to 4.
- **Test quality (4).** This is strong work. It falls short of 5 because the adapter is validated against fixtures the team wrote
  (T60 replaces them with recordings), some tests check source text, and the e2e layer is unexecuted. A weakness I could not verify:
  the agents' claim of "mutation-checked" is recorded only in `6c5c4cab`. My own sample (the `merge.ts` ordering guard) found the
  tests do kill the mutation.
- **Code quality (4).** These are nits only: the duplicated `db.ts` comment, the duplicate `ScheduledMeetingLine`, two very large
  modules, and the missing changesets for accounting-api and hours-api. Also OWASP I2 is still open (there is no guard that the
  calendar service account differs from the AI one).
- **Design fidelity (4).** The design.md F4 line contradicts the ratified D3. The live a11y walk is not done.
- **Trajectory (4).** Strong evidence from git. The orchestrator wrote no run trace for this feature.

## Required fixes

| # | Fix | Owner | Blocking? |
|---|---|---|---|
| 1 | Run T1 (spike for R1/R2: scope matrix and push delivery to the webhook host), then T60 (replace the hand-built fixtures with scrubbed recordings, set the default `MEETINGS_CALENDAR_SCOPES`). | PO (owner), with QE | yes (AC floor) |
| 2 | Run T63, the manual smoke against the real Workspace, covering every point listed in tasks.md T63, plus the `X-Forwarded-For` check (OWASP I5). | PO (owner), with QE | yes (AC floor) |
| 3 | Run the live Playwright journeys (`shell/e2e/meetings-scheduling.spec.ts`, `calendar-page.spec.ts`) and the keyboard/axe walk of design.md § Accessibility. | PO (owner), with QE | yes (AC floor, design) |
| 4 | Ratify in plan.md: the erase-row fields `status`, `scheduled`, `plannedEnd` (T72; the base AC-4.7 screen is unchanged); the T77 PATCH budget order; deactivation's `refused` → left to Google; and either "detach is permanent" or "re-followed when no longer recurring". Also add "identifiers" to § Security 8 (OWASP I9). | architect | yes (spec fidelity → 4 is needed for the total) |
| 5 | If the architect decides A9 means permanent detach, persist a detached flag so a later non-recurring item is not applied (`meetings-api/src/calendar/merge.ts`, `sync.ts`), with a test. | dev | only if #4 decides so |
| 6 | Refresh design.md F4 (line 107) to "planned start and end start empty" (D3 ratified). | designer | no |
| 7 | Remove the duplicated comment at `meetings-api/src/lib/db.ts:16-17`. Add patch changesets for `@operai/accounting-api` and `@operai/hours-api` (T78 `problem.ts`), or record the owner's decision at T64. Optionally, an env guard that the calendar SA `client_email` differs from the AI SA (OWASP I2). | dev | no |
| 8 | Refresh ADRs C1–C7 against the code and set them `Accepted` at T64 (plan amendment 6; OWASP I3). | architect + PO | at close |
| 9 | Write a `wellforge-run/v1` trace for this feature's orchestration in `.forge/runs/`, so later evals can observe the trajectory. | orchestrator | no |

Projection: after fixes 1 to 4, if the live steps pass, `ac_satisfaction` is 5 and `spec_fidelity` is 4. That gives
35 + 16 + 16 + 12 + 12 + 8 = 99/115 = 86.1, a PASS.

## Recommended next step

- FAIL. No `/wellforge:implement` round is needed for code defects. Route fixes 1 to 3 to the owner (they are already tasks T1,
  T60 and T63, plus the live e2e). Route fix 4 to the architect, and fixes 5 to 7 to the dev and the designer as trivial follow-ups.
  Then re-run `/wellforge:eval` as part of T64, before the spec moves to `done`.
