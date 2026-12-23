---
spec: 20261221
evaluated: 2026-12-23
rubric: default-v4
score: 83.2
verdict: PASS
revision: "ab8c5e7a277ee53f1b321e94840031de4807a2a2"
environment: "2.83.0/default-v4"
policy: evidence-v1
---
# Eval report: Service desk — desks and tickets on a project
<!-- revision/environment/policy bind this verdict to what it judged (WF-024): the done gate
     reuses it only while no input changed since `revision`; without them the legacy
     "newer than the last code change" rule applies. -->

Rubric: `~/.claude/plugins/cache/wellforge/wellforge/2.83.0/config/eval-rubric.yml` (the plugin's bundled copy; neither
`gates/configs/eval-rubric.yml` nor `.wellforge-gates/…` exists in this repo), `version: default-v4`. No `eval.md` override.
Feature diff judged: `c3186cb1..ab8c5e7a` (62 commits, 121 files). Between the QE/security revision `935a10d9` and HEAD only
`specs/20261221-service-desk/qe-report.md` (own output) and `.forge/qe/20261221-service-desk/mutation-935a10d9.json`
(class `trace`) changed (`git diff --name-status 935a10d9..HEAD`). Both are non-inputs under evidence-v1, so the QE PASS and the
security PASS at 935a10d9 apply to the tree judged here.

Conditional dimensions: `design_fidelity` applies (`design.md` present). `ui_craft` applies (the diff touches `.tsx` and
`tokens.css`).

| Dimension | Weight | Score (/5) | Floor | Weighted | Evidence |
|---|---|---|---|---|---|
| AC satisfaction | 35 | 4 | 4 | 28.0 | 26/26 ACs have passing tests (QE map); e2e `service-desk.spec.ts` 12/12; screen reader and Firefox checks run by a person. AC-1.5's first clause cannot be observed in this build (see Findings) |
| Spec fidelity | 20 | 4 | 3 | 16.0 | Scope additions D35–D38 approved again at gate 1; deviations from the plan's contracts recorded in decisions.md (T2, T7, T8, T9, T13) and harmless |
| Test quality | 20 | 4 | 3 | 16.0 | Board.tsx mutation 17/17 killed, 0 survived; backend race, refusal-order, non-vacuity and log-sentinel tests; no mutation evidence for projects-api, activities-api or projects-ui |
| Code quality | 15 | 4 | 3 | 12.0 | Follows the repo's lock order, CAS and RFC 7807 patterns; small nits and three LOW security notes |
| Design fidelity (UI) | 15 | 4 | 3 | 12.0 | design.md covers F1–F10, S1–S11, a11y and the component inventory; states walked in a browser; one open a11y item (name order) |
| UI craft | 10 | 5 | 2 | 10.0 | slop-check `--diff-base c3186cb1`: 26 findings, all on lines that predate the feature; 0 added |
| Trajectory | 10 | 5 | 2 | 10.0 | Run trace v3: PO → scout → architect → ADR ‖ designer → devs → security ‖ QE (FAIL) → fix round 1 → security delta ‖ QE (PASS) |
| **Total** | 125 (applicable) | | | **104.0 / 125 = 83.2/100** | |

**Verdict: PASS** — 83.2 ≥ 80, every applicable dimension at or above its floor (AC satisfaction exactly at its floor of 4).

## Evidence by dimension

### AC satisfaction — 4
- Backend: `projects-api/src/desk/desk.routes.test.ts` covers AC-1.1, 1.3, 1.4, 1.6, 1.8, 1.9, 1.10, 1.11: closed/cancelled
  `it.each` at :76, :401–:458; the close-under-lock races at :84, :501, :509; refusal order at :119–:181 and :519–:560.
  `desk.guests.test.ts` covers AC-2.1, 2.2, 2.3, 2.7 (:98–:261), the order rules (:267–:317), AC-1.10 for the list
  (:325–:362, :616–:655) and the races (:400–:489).
  `activities-api/src/activities/activities.ticketOwner.test.ts` covers AC-6.5 and AC-6.6 (the DB trigger at :206),
  `rules.ticket.test.ts` covers AC-6.4 (the matrix asserts allowed and refused outcomes both, so it cannot pass vacuously), and
  `view.ticket.test.ts` covers AC-6.1, 6.2, 6.3, AC-1.8 and AC-2.7. The QE ran these suites green at 935a10d9 (projects-api
  1867/0, activities-api 978/0); the code is identical at HEAD. I did not re-run the backend suites: the compose Postgres was not
  up, and I changed no environment.
- Frontend: I re-ran the 10 feature test files of projects-ui under Node 24.22.1: **141/141 pass** (DeskCard, DeskGuests,
  TaskFormDialog.ticket, TasksCard.reveal, revealCard, ProjectDetailPage.desk, TaskDrawer.ticket, TaskCard.ticket,
  MyTasksPage.ticket, ProjectDetailPage.ticketFilter.qe).
- Observable behaviour: e2e `shell/e2e/service-desk.spec.ts` 12/12 (AC-1.1, 2.1, 6.1, 6.5, 6.9–6.13); the QE walked design states
  S1–S10 in a real browser; the S11 screen-reader check (AC-6.13) and the Firefox classic-scrollbar check (AC-6.10) were run by a
  person on 2026-12-23 (qe-report.md).
- Why 4, not 5: AC-1.5 says "tickets opened afterwards go to the new one". In this build no path assigns a ticket to the desk's
  default assignee: a wellD-opened ticket goes to the caller or to the person picked (T4, `activities.ticketOwner.test.ts:28`), and the
  guest and webhook paths belong to the specs that follow. Only "stored, and open tickets untouched" can be shown here
  (`desk.routes.test.ts:321`). The spec states this itself (the AC's italic note), so the AC is not unmet, but its evidence is
  partial. AC-6.4 and AC-6.6 have backend tests only, with no UI behaviour of their own to observe.

### Spec fidelity — 4
- Scope: the bounded board (AC-6.9–6.13) came in mid-build. The user re-opened gate 1 twice (spec.md amendments, D35, D37, D38) and
  the run trace records both drift events. The `@operai/ui` `Board` changes (`bounded`, `onMove`'s `source`, `canAutoScroll`,
  `operai-ui/src/board/Board.tsx`) are what T18 asks for, and the default `bounded = false` keeps My tasks and the CRM board as they
  were (a non-goal of the spec).
- Archiving `specs/20261103-project-collaboration` follows a ledger decision (commit 97c97a68), and the guest-erasure, portal and
  webhook plans come from the user's split.
- Recorded deviations from the plan's contracts, each harmless:
  - `HostRelated` is a real union, where the plan had an optional object (T2).
  - `related` is absent when the request names no project (T9).
  - An idempotent `{active}` repeat bumps the version (T7).
  - `createMany({skipDuplicates})` replaces the plan's raw `INSERT … RETURNING` (T8).
  - Save is blocked in `submit` rather than through a disabled button (T13).
  - The plan named `GET /activities/{id}`, which does not exist; the task text was corrected (drift event).
- Each is minor, but there are enough of them that the contracts are not "as planned" verbatim, which rules out 5.

### Test quality — 4
- Mutation evidence (`.forge/qe/20261221-service-desk/mutation-935a10d9.json`, changed lines): `operai-ui/src/board/Board.tsx`
  17 detected, 0 survived, 0 NoCoverage. The 83 NoCoverage mutants are all in `Board.stories.tsx`, accepted as "Storybook fixture,
  not shipped code". I checked that reason: the file is a story and is not exported from `operai-ui/src/board.ts`, so the reason
  holds.
- No mutation run covers projects-ui (Stryker cannot resolve `link:` `@operai/ui`), projects-api or activities-api (bun test has
  no supported tool). For most of the feature's logic (desk routes, guest writes, ticket view, the reveal logic in
  `TaskBoard.tsx:213`), this score rests on reading the tests.
- What the reading shows, which supports 4:
  - Concurrency is tested through held locks and parallel writes, for example `desk.guests.test.ts:401` (a) and :458 (c), and
    `desk.routes.test.ts:84`.
  - Refusal order is pinned by the R-N2 tests.
  - The AC-6.4 matrix carries a non-vacuity guard.
  - The PII sentinel runs with an injected database fault (`desk.guests.test.ts:704`).
  - The DB-level immutability trigger is tested (`activities.ticketOwner.test.ts:206`).
  - The AC-6.12 and AC-6.13 cases include races (out-of-order answers, Show older before the re-read, focus taken elsewhere) and
    the test at `TasksCard.reveal.test.tsx:263` states it fails on the code before the feature.
- What holds it below 5:
  - Most of the code has no measured kill rate.
  - `allowedDomains.ts` sits at 66.7% line coverage (accepted as a shared copy of auth's tested file).
  - The 409 `already_listed` focus is asserted only in jsdom.

### Code quality — 4
- Idiomatic for this codebase:
  - `requireCapability` runs before the body, then the entity check, then `If-Match` CAS through `updateIfVersion`.
  - Locks are taken project row first, then desk row: `desk.routes.ts:164`, `:226`; `desk.guests.ts:169` `FOR UPDATE`.
  - A unique violation maps to the domain code (`desk.routes.ts:171`).
  - The database's text is stripped from unexpected errors (`desk.guests.ts:87` `withoutGuestData`), and Prisma's error log is
    reduced to code and target (T17, `projects-api/src/lib/db.ts`).
  - `GET /activities?ids=` withholds the owner's name and email by construction (`activities.routes.ts:329`,
    `ticketOwner: "id_and_state"`).
  - A guest is refused only after the right to create is checked (`activities.routes.ts:509`).
  - The CHECK is added `NOT VALID`, then `VALIDATE`d, in the migration.
- No hallucinated API or dependency: the diff changes no manifest or lockfile.
- Nits that hold it at 4:
  - `projectNotFound` and `deskNotFound` are defined twice (`desk.routes.ts` and `desk.guests.ts`).
  - `desk.guests.ts:182` throws `desk_not_found` on a path that cannot be reached.
  - `projects-api/src/index.ts:106` (`console.error("[uncaught]", err)`) can print a raw Prisma message for any route that lets
    one escape. Not this feature's code, and not a current leak, since the desk routes rethrow without the message.
  - The security review's LOW notes (run trace `security.notes`) remain:
    - A09: no actor is recorded for a removal, deactivation or reactivation, and a re-add overwrites `addedById`.
    - A04: no cap on a list's size and an unpaged `GET /desk`.
    - A permissive email local part, to be fixed at the portal.

### Design fidelity — 4
- design.md is complete:
  - Flows F1–F10, with the data flow of the desk's version (D33).
  - States S1–S11, each with loading, empty and error.
  - A component inventory and copy in en and it.
  - § Accessibility with keyboard, focus and ARIA.
  - § Gaps and a self-critique.
- The build realises it:
  - QE round 2 walked none, active, deactivated, closed, off-project, reader and stale-closed in a browser.
  - Reuse was fixed in round 1: `DeskStatusBadge` in `Badges.tsx`, `assignable` in `lib/people.ts`, and the `LoadState`
    `Loading`/`Saved`/`StaleWriteBanner`.
  - A server refusal moves focus to the field it names (walked for Add guest, Activate and Ticket for).
  - axe reports 0 violations on the Desk card.
  - The S11 bounded-board values in `tokens.css` match the design (`max-height: min(34rem, 60vh)`, `scrollbar-gutter: stable`,
    `scroll-padding-block: 8px`).
- Why 4: one a11y item is open by the design itself. S7 sets the card's accessible name as subject then "ticket"
  (`TaskModel.ts:142`), while the badge is shown first. axe's `label-content-name-mismatch` fires on board cards. The QE proved it
  predates the feature (it fires on plain cards too) but left the name-versus-visible order to a designer.

### UI craft — 5
- `slop-check.py --diff-base c3186cb17ebbadd54106d795a944fc9035ab3fa0 --json` (run with pyyaml through `uv`) scanned 13 files
  and found 26 signs in 2 files: 24 off-grid spacing, 1 `transition: all` and 1 uppercase, all in `operai-ui/src/styles/tokens.css`
  and `projects-ui/src/components/TaskDrawer.tsx:48`. Checked against the diff's added lines, **none was added by this
  feature**.
- The new CSS uses 4 px multiples (`padding: 4px`, `margin: -4px`).
- The copy is product-specific ("Tickets only", "Owner could not be read", "Former guest").
- The ESLint token rules forbid raw colours in TSX.

### Trajectory — 5
- Run trace: `.forge/runs/2026-12-21T16-11-32Z-orchestrate-20261221-service-desk.json`, schema wellforge-run/v3, plugin 2.83.0.
- The pipeline, in order: grill ledger → PO (split into four specs) → gate 1 → scout → architect → gate 2 → ADR ‖ designer →
  tasks → backend-dev T1–T9, frontend-dev T10–T13 and T18, devops T15 and T17, QE T14 → owasp-reviewer PASS @6700bfbc ‖ QE FAIL
  (9 defects) → fix round 1 (1 of 2 allowed) → security delta PASS ‖ QE PASS @935a10d9.
- Git order respects every task dependency (T10→T11, T12→T13, T8→T9, T18→T14).
- Drift events are recorded, and gate 1 was re-approved for D35–D38.
- The base-commit run proving defect 6 pre-existing is recorded.
- The person-only checks were first waived, then run.
- One bookkeeping slip: the trace attributes T17 to devops while decisions.md has "T17 · backend-dev". It does not affect the
  trajectory.

## Findings
- **AC-1.5 (thin evidence, not a defect):** the default assignee's effect on new tickets can only be shown once the portal or the
  webhook opens tickets. Re-check it under `service-desk-portal` AC-5.4 and `service-desk-webhook` AC-7.2, which are named in the
  AC's note.
- **Mutation coverage gap (test_quality):** 0 of the backend and projects-ui changed lines were mutation-tested. Run Stryker on
  projects-ui once `link:` resolution works in its sandbox, or record a reading-based waiver per service.
- **Security LOWs, carried to follow-ups:**
  - Record the actor of a removal, deactivation and reactivation (A09).
  - Cap the list or page it, or rate-limit the add (A04).
  - Restrict the email local part before the portal sends mail.
- **Open designer item:** the card's accessible name order ("subject, ticket") against the badge shown first (label-in-name).
- **Out of scope, routed:** `shell/e2e/activities-projects.spec.ts:165` (defect 6) is proven pre-existing at c3186cb1. It needs a
  separate bugfix against specs/20261110-activities.
- **Not verified by me:** I did not re-run the backend suites (Postgres not up) or the e2e. I rely on the QE's runs at 935a10d9,
  whose code is byte-identical at HEAD.

## Recommended next step
- PASS → spec may move to `done` (T16), once `/wellforge:done`'s gate accepts this report at revision ab8c5e7a.

Self-critique: I scored AC satisfaction 4 because of AC-1.5's first clause. A reader could call that clause met, since the spec
defers it explicitly, and the score would then be 5 and the total 88.8. The verdict is PASS either way. The backend and e2e
evidence is the QE's, not mine: I only re-ran the projects-ui feature tests. Test quality could fairly be 3 if a reviewer holds
that unmeasured mutation over most of the logic outweighs the reading. The total would then be 80.0, exactly at the pass mark, so
the verdict is sensitive to that call.
