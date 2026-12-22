---
spec: 20261006
evaluated: 2026-12-22
date: 2026-12-22
rubric: default-v4
scope: full
score: 62.4
verdict: FAIL
revision: "9bd9aaf60cf6b5dde4031b58246ec2f17398bf52"
environment: "2.83.0"
policy: evidence-v1
---
# Eval report: Hardware inventory and depreciation register
<!-- revision/environment/policy bind this verdict to what it judged (WF-024): the done gate
     reuses it only while no input changed since `revision`; without them the legacy
     "newer than the last code change" rule applies. -->

Rubric: the bundled copy `~/.claude/plugins/cache/wellforge/wellforge/2.83.0/config/eval-rubric.yml`, `version: default-v4`.
Neither `gates/configs/eval-rubric.yml` nor `.wellforge-gates/gates/configs/eval-rubric.yml` exists in this repository. There is no
`specs/20261006-hardware-inventory/eval.md`, so no overrides apply. Judged from a `git archive` of `9bd9aaf6` in the session scratchpad.
The live tree's unrelated edits were not read.

Evidence still current at this revision: QE round 3 (PASS, full, `e8902f3b`) and security (PASS WITH NOTES, `2abe37eb`). The only changes
between those revisions and `9bd9aaf6` are `qe-report.md` and `.forge/runs/*`. Under evidence-v1 both count as non-inputs, so both verdicts
still apply. There is no `mutation.json`.

| Dimension | Weight | Score (/5) | Floor | Weighted | Evidence |
|---|---|---|---|---|---|
| AC satisfaction | 35 | 2 | 4 | 14.0 | 98/102 ACs pass with executed tests (qe-report round 3). **AC-15.4 is met only for concurrency.** The rule is "a reminder is never sent twice for the same turn", and the retry path can send it twice. `reminders.ts:92` states it outright: "the next one may repeat it: a duplicate reminder". `notify.ts:139-148` sends no `idempotencyKey` and gives up after 5 s. notify-api stores the row and then awaits the email before it answers `201` (`notify-api/src/system/notifications.routes.ts:259,273`). So a slow answer is given back and sent again on the next tick. The only test of the guarantee is `reminders.test.ts:118`, which covers two concurrent ticks. Also, a crash between claim and push records the reminder as sent without sending it (`reminders.ts:14`). AC-12.1 to 12.4 are pending-owner: they have not been run on the real register, and AC-12.4 waits on O3. |
| Spec fidelity / no drift | 20 | 3 | 3 | 12.0 | The spec still lists "Automatic confirmation or expiry of a pending assignment, and reminders about one" as a non-goal (spec.md:437), against the US-15 amendment. `plan.md` has no data model or contract for offices or reminders: `/offices`, `/assets/{id}/office-assignment`, `/assignments/{id}/remind`, `holderOfficeId`, `lastReminderAt` and `reminderCount` appear only in tasks T49/T51 and ADR 20261118. ADR 20261118 says "The cost is a possible duplicate reminder", which narrows AC-15.4 without amending the spec. AC-6.6 asks for "earliest imported purchase date" and the seed uses 2000-01-01 (decided in the plan, behaviour harmless). The security additions (`year_in_future`, `too_many_pending_uploads`, ETag recheck) are written up in the plan § Amendments 2026-10-08. |
| Test quality | 20 | 4 | 3 | 16.0 | No mutation evidence: inventory-api runs `bun test`, and the Stryker run on inventory-ui failed on `link:../operai-ui` (qe-report). This score rests on reading the tests. Strong parts: `matrix.test.ts` builds its rows from the live route table and checks status, body and the database's `asset_event` rows; `schedule-vectors.json` holds the spec's vectors; immutability is checked on real Postgres; 6/6 e2e journeys; 916 + 1099 + 1779 + 731 + 777 tests green. Gaps: nothing tests the AC-15.4 failure retries (timeout after acceptance, history-write failure); the AC-14.1 entity move has no happy-path test (`offices.test.ts:119` tests only the refusal); QE had to write the AC-14.3 dispose clause and the AC-14.4 fiscal-year-table clause itself (`offices.qe.test.ts`). |
| Code quality & conventions | 15 | 3 | 3 | 9.0 | Mostly idiomatic: RFC 7807, CAS transitions, advisory locks, fail-closed authz, `@operai/ui` adapters (`components/DataTable.tsx:1`, `ConfirmDialog.tsx:28`). It departs from suite patterns in places. The reminder push is a retried call with no `idempotencyKey`, although ADR 20261117 requires one and notify-api already accepts it. A permanent refusal is retried every 15 minutes with no back-off (security L5). The Tier 1 tables do not trap TRUNCATE, while auth's registry does (F4/L6). Office create, rename, move and archive leave no audit (security L4). `exceljs` is an unused runtime dependency of inventory-api (`package.json:25`; no import under `src`, QE F2). The push loop is duplicated in `notify.ts`. `auth/.env.example:169` still gives `inventory-api` only `notifications.push` (I3). |
| Design fidelity (UI) | 15 | 3 | 3 | 9.0 | The original design is complete and was realised: flows F1 to F16, screens T0 to T6 and D1, an error catalogue, an accessibility plan, reuse mapped. QE found axe 0 violations, a working focus trap and every designed state present. But design.md was never extended for US-14 or US-15. It has no flow, screen, state or a11y entry for the Offices page, assigning to an office, or the reminder line and Send reminder action. It still claims "no reminders … wording on pending assignments" (design.md:564). Those screens are well built (`OfficesPage.tsx` has loading, empty, error, 403 and labelled actions), but undesigned. |
| UI craft (no generated-UI tells) | 10 | 5 | 2 | 10.0 | `slop-check.py` (2.83.0 signs): "no signs in 45 file(s)" over `inventory-ui/src`. The whole remote is this feature's, so the full tree is its diff. Also "no signs in 3 file(s)" over the shell files that carry `/devices` and `MyDevices`. No `slop-ok` markers. |
| Trajectory | 10 | 4 | 2 | 8.0 | Run traces (wellforge-run/v3): the 2026-10-06 and 10-08 orchestrate runs show frontend-dev, devops, backend-dev, then quality-engineer (T44, T45) and owasp-reviewer in dependency order. QE and security both FAILed, the fixes landed (`da898e8`…`eb0f9a2`), and drift events were logged (one unresolved). On 2026-12-22, QE ran three full rounds and owasp-reviewer once; FAILs were not waived. Gap: no trace covers the US-14 and US-15 implementation (`e64a7744`, `58c62d30`, 2026-11-18), so who built them and what was checked before those commits is not observable. |
| **Total** | 125 applicable | | | **62.4/100** | (78.0 / 125) × 100 |

**Verdict: FAIL.** 62.4 is below pass_score 80, and `ac_satisfaction` (2) is below its floor (4).

## Findings

- **AC satisfaction (2, floor 4).**
  - **What fails.** AC-15.4's second clause holds only against concurrent claims (`reminders.ts` CAS on `lastReminderAt`). It does not hold for the failure the AC is about: a delivery that inventory-api cannot confirm.
  - **How it happens.** notify-api writes the notification and then awaits the email lookup and send before it answers. inventory-api's 5 s timeout then reports `false`, gives the claim back, and the next tick sends again: a second in-app notification and a second email for the same turn. If notify-api is slow every time, the employee gets one every 15 minutes. The history-failure branch (`reminders.ts:88-93`) re-sends by design. A crash after the claim moves the clock without sending, so the reminder is "recorded as sent" when it was not.
  - **What would lift it to 4.**
    - Send `idempotencyKey: "reminder:<assignmentId>:<turn>"` on reminder pushes, keyed so a retry of the same turn reuses it.
    - Add a test where notify-api stores the notification but answers after the timeout, then assert one stored notification after the retry tick.
    - Either make the history-failure retry reuse the key, or have the spec owner amend AC-15.4 to what ADR 20261118 accepts.
    - Separately, AC-12.1 to 12.4 need the real-register import run with `--expected-opening-cents` once accounting answers O3. Until then they are unproven, not failed.
- **Spec fidelity (3).** The spec contradicts itself (the reminders non-goal against US-15). `plan.md` and `design.md` stop at the 2026-10-06 scope, and the office and reminder contracts exist only in tasks T49/T51 and an ADR. AC-15.4's guarantee was narrowed in ADR 20261118 instead of in the spec. To fix: amend the spec's non-goals and `amended:` frontmatter, add a plan section for US-14/US-15 (data model, routes, errors), and record the AC-15.4 decision in the spec.
- **Test quality (4).** No mutation evidence. Missing tests: the AC-15.4 retry cases, the AC-14.1 entity-move happy path, and the clauses QE had to backfill. Once Stryker can resolve the `link:` dependency, a mutation run over `inventory-ui` and `reminderClock`/`notify` logic would make this a measured score.
- **Code quality (3).** In order of value:
  1. The idempotency key and a back-off on reminder pushes (security L5, with I3 for the example scope).
  2. A `BEFORE TRUNCATE` trap on the four Tier 1 tables.
  3. An audit record for office changes.
  4. Remove `exceljs` from `inventory-api/package.json`.
  5. Fold `notifyAssignment` onto the shared `send` loop.
- **Design fidelity (3).** Extend design.md with the offices flow and screen (list, empty, error, 403, add/rename/move/archive/restore dialogs, the `office_in_use` and `office_name_taken` states), assign-to-office in the assign dialog, and the reminder line on the pending callout (copy, the `reminder_too_soon`/`reminder_not_sent` states, focus after send, a11y). Correct the line 564 claim. Then check the built screens against it.
- **Trajectory (4).** Record a run trace for the 2026-11-18 US-14/US-15 work, or at least name what verified it before those commits, so the trajectory is observable end to end.
- **Carried, not scored here.** Security lows L1 (closing the current year), L2 (future dates) and L3 (self-assignment) are open owner decisions. Spec questions O1, O2 and O4 to O6 are still unchecked.

## Recommended next step

FAIL. Route back through `/wellforge:implement`:

1. Fix AC-15.4 in `inventory-api/src/lib/notify.ts` and `inventory-api/src/assignments/reminders.ts`: idempotency key per turn and back-off, with tests for timeout-after-accept and history failure. If the owner prefers the ADR's trade-off, amend AC-15.4 in the spec first and re-sync tasks.
2. Reconcile the spec, plan and design with US-14/US-15: remove the reminders non-goal, add the plan contracts, extend design.md.
3. Small code items: TRUNCATE trap migration, office audit, drop `exceljs`, `auth/.env.example` scope.
4. Then re-run QE (targeted is enough for these files) and this eval.

AC-12.1 to 12.4 stay pending-owner until accounting answers O3 and the real import runs. The done gate should not treat them as met.
