---
spec: 20261221
evaluated: 2026-12-28
rubric: default-v4
score: 81.6
verdict: PASS
revision: "d5cc82efe3e24e859a1d88c18d527f6e17835385"
environment: "2.83.0/default-v4"
policy: evidence-v1
---
# Eval report: Service desk portal
<!-- revision/environment/policy bind this verdict to what it judged (WF-024): the done gate
     reuses it only while no input changed since `revision`; without them the legacy
     "newer than the last code change" rule applies. -->

Second official evaluation. The first, at `baa201d5`, was FAIL 78.4.

- **Rubric:** `~/.claude/plugins/cache/wellforge/wellforge/2.83.0/config/eval-rubric.yml` (the plugin's bundled copy; neither
  `gates/configs/eval-rubric.yml` nor `.wellforge-gates/…` exists here), `version: default-v4`. No `eval.md` override.
- **Judged:** `a7182369..d5cc82ef`. After `fbadab51`, the revision of the QE and security PASS, only `qe-report.md` and files under
  `.forge/` changed. Both are non-inputs under evidence-v1, so those verdicts apply to the tree judged here.
- **Fix round 2** (`dab869b8..fbadab51`) changed tests, one test-support file, and records. No product line changed.
- **Conditional dimensions:** both apply (`design.md` is present; the diff touches `.tsx` and `.css`).

| Dimension | Weight | Score (/5) | Floor | Weighted | Evidence |
|---|---|---|---|---|---|
| AC satisfaction | 35 | 4 | 4 | 28.0 | No unmet AC found. qe-report.md maps each to passing tests; I re-ran the feature's suites, and none of my breaks on AC-named behaviour passed. Thin: AC-5.4's notification (stub only), and the emails of AC-2.4 and AC-10.8 (never sent by the real provider) |
| Spec fidelity | 20 | 4 | 3 | 16.0 | US-10, D45 and D52 went back through the user; design.md § Traceability lists the small additions beyond the criteria |
| Test quality | 20 | 4 | 3 | 16.0 | E1, E2 and E3 closed. 93.6% of 3852 desk-portal mutants detected, the other 245 accepted with reasons. 100 of my 105 new breaks caught. Not 5: three behaviours stated outside the criteria can be lost unseen (F1 to F3) |
| Code quality | 15 | 4 | 3 | 12.0 | Constant-time compare and compare-and-set claim in `signIn.ts`, row locks with bounded waits in `deskTickets.files.ts`; nits E4, E6, E7 and N1 open |
| Design fidelity (UI) | 15 | 4 | 3 | 12.0 | S1 to S8 and W1 to W5 designed and built; O1 (untrue wording) and O2 (a save goes on while signing out) still open |
| UI craft | 10 | 5 | 2 | 10.0 | slop-check: 28 findings, none a sign this feature introduced |
| Trajectory | 10 | 4 | 2 | 8.0 | Right order, QE and security at each round, QE BLOCKED rather than passed without a scan; T37 merged on 7 red tests, last scan is a local run |
| **Total** | 125 (applicable) | | | **102.0 / 125 = 81.6/100** | |

**Verdict: PASS**: 81.6 ≥ 80, and every dimension is at or above its floor.

**The margin is thin.** AC satisfaction sits on its floor. One point less on test quality, code quality or design fidelity would bring the
total under 80; one point less on trajectory would leave exactly 80.0.

## Evidence by dimension

### AC satisfaction: 4
- Run by me on a scratch copy of HEAD, all green:

| Package | Scope | Passed |
|---|---|---|
| desk-portal | whole suite, four times; lint and build clean | 1106 |
| projects-api | `src/desk` | 738 |
| projects-api | `src/lib`, `src/projects`, `src/crm`, `src/openapi`, matrix; typecheck clean | 1301 |
| activities-api | `src/system`, `src/files` | 302 |
| notify-api | whole suite | 898 |
| projects-ui | desk, guest, task tests | 416 |
| operai-ui | whole suite | 467 |

- Taken from qe-report.md, not repeated: the e2e journeys (29 passed), the emailed-code journey against a local sink, the browser
  walks, and the auth and other frontend suites. These date from `dab869b8` or `a9d645ef`; no product line has changed since.
- Why not 5: AC-5.4's notification to the assignee is proven against a stub and was never seen to arrive, and no email of AC-2.4 or
  AC-10.8 went through the real provider. Screen readers and Safari were not tried.

### Spec fidelity: 4
- The spec grew twice during the run (AC-3.11; US-10 with D50 to D52). Each time gate 1 was re-opened and a drift event recorded.
- design.md § Traceability lists what goes beyond the criteria; § Gaps lists where the spec is not met to the letter.

### Test quality: 4
- **Re-checks of the first evaluation.** 13 breaks, all caught now: the three guards of the sign-in claim, the no-access branch,
  and nine of the lines it had proven unheld.
- **New breaks of my own**, one line each:

| Package | Breaks | Caught | Not caught |
|---|---|---|---|
| projects-api | 34 | 33 | F2 |
| activities-api | 25 | 24 | one equivalent (a task never holds the `body` that `deskTickets.ts:356` clears) |
| notify-api | 6 | 6 | none |
| projects-ui | 11 | 10 | one masked (`reading` in the submit guard of `DeskGuests.tsx`; with the button's own guard removed too, a test fails) |
| desk-portal | 29 | 27 | F1, and one half of F3 |

- **Why not 3.** The rubric sets 3 or below for an unaccepted survivor on behaviour an AC names. I found none. F1 to F3 are
  promises of design.md, or of a comment, or need two lines broken at once.
- **Why not 5.** F1 is a real loss a user would notice: one guest's text left in front of another. I confirmed F1 and F3 with a
  temporary test each, green on the real code and red on the break; both were deleted.
- **The accepted survivors.** I read all 245 reasons and compared many with the source. I agree with the outcome of every one I
  compared, with two remarks:
  - `UploadsProvider.tsx:12` is classed "equivalent", but its own reason admits a difference on the path of O2.
  - `TicketDescription.tsx:31` and `TicketPage.tsx:279` each rest on the other: true one at a time, not together (F3).
- The new sign-in tests are stable: `portal.signIn.test.ts` ran three times, 60 of 60 each time.
- There is no mutation record for projects-ui (advisory, not run). The backend records are hand mutants, not a Stryker run.

### Code quality: 4
- The product code is what the first evaluation read. It is idiomatic, with realistic failure handling.
- Nits: E4, E6, E7 and N1 in the findings.

### Design fidelity: 4
- design.md covers flows, every state, copy in both languages, accessibility, reuse and traceability. The states I compared with the
  source are there.
- Two non-critical items are not right: O1 (E4) and O2 (E5).

### UI craft: 5
- `slop-check.py --diff-base a7182369`: 28 findings. 25 are rules moved unchanged from `tokens.css` to `tokens.core.css`. 2 are the
  design system's own Syne 800 face, declared again in the portal's `fonts.css:144,155` because it serves its fonts itself. 1 is on
  an older line of `projects-ui/src/components/TaskDrawer.tsx:61`.

### Trajectory: 4
- `.forge/runs/2026-12-23T10-48-00Z-orchestrate-20261221-service-desk-portal.json` shows plan review, design, developers, security and
  QE at each round, two fix rounds, and 8 drift events.
- Why not 5: T37 was merged while 7 tests were red (recorded, later green). T26 and T27 started from a wrong base.
- **The scan row.** The secret scan and SAST on `fbadab51` are a local run by an agent, not a CI run. The user accepted that, and the
  record says so. The first version of the record misread the coverage of five test files; the correction is in place. What remains
  unread is test code, so I accept the row. SAST over the whole repository was never run.

## Findings

No blocker, no high, no medium.

| # | Severity | Finding | Where |
|---|---|---|---|
| F1 | low | No test holds "Another address starts the pages anew". Without the `key`, the title one guest typed stands in the form of the next guest signed in on the same page; 1106 tests stay green. The product code is right | `desk-portal/src/pages/GuestLayout.tsx:36` |
| F2 | low | No test holds the order of desks by name, which decides the "first desk" that `/` opens (design.md:32, :53) | `projects-api/src/desk/portal/desks.ts:61` |
| F3 | low | With both lines broken, a picture that arrives after the ticket is drawn stays "unavailable", and no test notices | `desk-portal/src/pages/TicketPage.tsx:279`, `src/components/TicketDescription.tsx:31` |
| F4 | low | Two guests in two tabs of one browser share the cookie: a form left open by the first is sent as the second when both see that desk. The author left it for the security review; I found no verdict on it in the run trace | `decisions.md:177` |
| E4 | low, open | O1: the limit of 3 writes at once is worded as the hourly limit | `projects-api/src/desk/portal/gate.ts:72`; `desk-portal/src/strings/newTicket.ts:27`, `:89` |
| E5 | low, open | O2: a save goes on after Discard while the sign-out is unanswered | `desk-portal/src/components/PortalFrame.tsx:56-59` |
| E6 | low, open | The title rule is written twice, outside the shared-copy check | `projects-api/src/desk/deskTitle.ts:16-39`; `projects-ui/src/lib/desk.ts:26-51` |
| E7 | low, open | L3: deleting a pending file can leave an orphan object, its upload link being still valid | `activities-api/src/system/deskTickets.files.ts:197-214` |
| N1 | low, open | A code block's `language` takes any text (security note; it cites line 87, the line is 74) | `activities-api/src/files/editorDoc.ts:74` |

### What became of the first evaluation's findings
| # | Now |
|---|---|
| E1 attempt limit against a right code in flight (AC-3.5) | Closed by T39. Removing any of the three guards of the claim fails a test |
| E2 session ending on the no-access page (AC-3.6) | Closed by T40. Emptying the branch fails a test |
| E3 survivors not triaged | Closed. All 245 have a reason; the nine lines I repeated from its list all fail a test |
| E4, E5, E6, E7 | Open and unchanged, all low |
| E8 tests outside the branch | Closed. `UploadsProvider.test.tsx` is on the branch and holds the clear at sign-out |

## Recommended next step
- PASS: the spec may move to `done` once its closing task T25 is complete.
- Before the portal opens to clients: N1; the plan's go-live checks (Railway's `X-Real-IP` and IPv6, the real bucket, a real
  email, the deployed headers); and a security verdict on F4.
- Before the guest-erasure spec: E7.
- For the hardening spec the trace names: E4 to E6, and tests for F1 to F3.

Self-critique: the total rests on reading F1 as a design rule and not as a criterion. No AC says it, but a stricter reader who tied it to
AC-3.7 would score test quality 3 and the feature 78.4.
