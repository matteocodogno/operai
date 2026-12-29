# QE report: the service desk portal (specs/20261221-service-desk-portal)

## QE verdict: PASS (scope: full, measured at fbadab51)

Revision judged: `fbadab514fe794daaffc81d2b3b108a1ac638293`, feature base `a7182369`. Tier production, risk critical.
Re-verification after fix round 2 (T39 to T42, tests only), 2026-12-28, macOS. The commits after it hold only this report and
`.forge/` records.

No row fails or is blocked. The full pass left one row blocked (secret scan and SAST on this revision); a second run on the same
revision completed that row only. **The scan is a local run by an agent, not a CI run**, accepted by the user as its evidence.

## Blocked

None.

## Product code is unchanged since dab869b8

`git diff --name-only dab869b8..fbadab51`, leaving out tests, `.forge/` and this feature's spec folder, gives one file:
`desk-portal/src/test-support/newTicket.tsx`, test support that no product file imports. Rows marked "carried" rest on this.

## Gates

| Check | Threshold | Actual | Result | From |
|---|---|---|---|---|
| Install | frozen lockfile | operai-ui, desk-portal, projects-ui, projects-api, activities-api, notify-api: exit 0; no dependency file changed | pass | fbadab51 (the rest carried) |
| projects-api typecheck | 0 errors | 0 | pass | fbadab51 |
| projects-api suite | 0 fail | 2581 pass, 0 fail, 71 files (two halves on two databases, `teams.pageLimit.test.ts` alone) | pass | fbadab51 |
| desk-portal lint, build, suite | 0 errors, 0 fail | exit 0, exit 0, 1106 pass, 49 files | pass | fbadab51 |
| projects-ui lint, suite | 0 errors, 0 fail | exit 0; 2047 pass, 2 expected fail (older `it.fails`), 84 files | pass | fbadab51 |
| Shared copies | in sync | 41 groups | pass | fbadab51 |
| Typecheck auth, notify-api, activities-api | 0 errors | exit 0 | pass | carried, dab869b8 |
| Lint and build, the other frontends and operai-ui with Storybook | 0 errors | exit 0 | pass | carried, dab869b8 |
| auth, notify-api, activities-api suites | 0 fail | 1788 (36 skip), 898, 1158 | pass | carried, dab869b8 |
| Other frontend suites | 0 fail | operai-ui 467, shell 777, crm-ui 1902, hours-ui 3135, meetings-ui 1750, refund-ui 1467, admin-ui 1184, inventory-ui 1099; the other four exit 0 | pass | carried, dab869b8 |
| Script tests, single replica, react skew, env:doctor, changeset:check | ok | ok | pass | carried, dab869b8 |
| Dependency audit | no new production CVE | production audit clean | pass | carried, dab869b8 |
| Mutation, changed lines, desk-portal | 60 (central default) | **93.6%** over all of `src/components`, `src/pages`, `src/lib`: 3852 mutants, 232 survived, 13 without coverage, all 245 accepted | pass | fbadab51 |
| Mutation, changed lines, operai-ui | 60 | 60.9% (covered 91.8%): 7 survived, 43 without coverage, all 50 accepted | pass | carried, a9d645ef |
| Mutation, projects-ui and shell | advisory | not run, as before | ADVISORY | - |
| Backend hand mutants | survivors on named behaviour held | 35 new (projects-api 15, activities-api 15, notify-api 5), all killed; 60 in the record, 59 killed, 1 equivalent | pass | fbadab51 |
| e2e `desk-portal`, `service-desk`, real emailed code, older journeys | all pass | 29 passed; 1 passed; older pass | pass | carried, dab869b8 |
| e2e `activities-projects.spec.ts` :165, :215, :273 | pass | fail; spec, helper and `Board.tsx` unchanged by the feature | not this feature | carried |
| e2e `projects-teams.spec.ts` :215, :285, :346 | pass | need hours-api, not in the stack | environment | carried |
| Design states, automatic accessibility, keyboard and focus, component reuse | per design.md | walked in a browser; no markup, string, style or logic changed since | pass | carried, a9d645ef and dab869b8 |
| **CI-only checks: secret scan and SAST on fbadab51** | a CI run, or the same checks run by a person (the user accepted an agent's local run instead) | run by the QE agent on 2026-12-28 14:12, **not a CI run**: no leak; semgrep on 342 changed files, 0 high, 0 scan errors, 2 warnings; 3 test files not read, 2 read in part. The user accepted a local run by the agent as the evidence (2026-12-28) | pass | fbadab51 |
| Secret scan over the whole history | 0 findings | 41 findings, all before a7182369 (`.forge/qe/.../secret-scan-history.md`) | not this feature | carried |
| SAST over the whole repository | 0 high | not run (a guard refused it) | not run | carried |
| Line and branch coverage | no project threshold | not measured | informational | - |

### The scan row: what was run and what it does not cover

`scan2.sh` (in the session's scratchpad, which may not survive), with betterleaks 1.9.0, semgrep 1.173.0 and the gates' configs.
The orchestrating agent ran it at 14:11 (`.forge/qe/20261221-service-desk-portal/scan-fbadab51.md`) and the QE agent again at
14:12, with the same numbers. Asked whether to record the orchestrator's run, stated as run by the agent and accepted by the
user, the user answered "procedi" (relayed by the orchestrating agent). The user ran nothing on this revision.

- This feature's change only (`a7182369..fbadab51`, `specs/`, `docs/`, `.forge/` left out of SAST). Whole-repository SAST not run.
- Both warnings are `github-actions-mutable-action-tag`, `.github/workflows/changeset-check.yml` 90 and 97, on lines older than
  the feature.
- **semgrep read none of three test files** (a probe for `expect(...)` matches nothing in them), although its "files read 342"
  counts them: `desk-portal/src/pages/TicketPage.test.tsx`, `desk-portal/src/lib/boundaries.test.ts` (both new in this
  feature) and `admin-ui/src/pages/LegalEntitiesPage.a11y.test.tsx`. The scan record says "in part"; for these it is the whole file.
- `EditTicketForm.test.tsx` line 16 and `TicketFiles.test.tsx` line 11 (a typed dynamic import) are the only lines skipped in the
  other two.
- All five are tests, which do not ship, so no product code of the feature is missed. A text search of the three unread files for
  `eval`, `innerHTML`, process calls and credentials found only made-up test data in `TicketPage.test.tsx`; that search is not SAST.

## The new tests, attacked (all hand mutants restored afterwards)

| What was broken | Result |
|---|---|
| E1: each of the three conditions of the sign-in claim; the claim's result ignored; wrong entries counted past 5 | 5 of 5 fail the suite; each of the first three fails its own case |
| Timing of the forced cases | 30 runs of the 5 cases, under load, 30 clean. The order is forced by a row lock and `pg_blocking_pids`, not by sleeps |
| E2: the `no_desk` branch of `ended()`, emptied and removed | the AC-3.6 case fails both times |
| 32 lines behind T40, T41 and T42 (desk-portal and projects-ui), the evaluator's ten included | 32 of 32 fail a test (4 of them in another test file than the one named for the line) |
| Old tests that lost strength | none: the removed lines are helpers moved to test-support; one wait became stricter |
| Tests that hold O1 or O2 as right | none found |

## Mutation triage

desk-portal: 246 proposals. **245 accepted, none refused**, 1 no longer survives (`saveTicket.ts:201`). By class: 200
equivalent, 26 masked, 19 presentation. One reason was wrong and is replaced (`TicketPage.tsx:120`: the other read states
carry no `error`; the developer's text described the dialog). The record is
`.forge/qe/20261221-service-desk-portal/mutation-desk-portal.json`. `title.ts` was run again with its own test in place
(1 survivor, the context's default value).

`DeskMenu.tsx:31` (accepted): the router's `Link` writes `aria-current="page"` over the line's `'true'`, so the line is dead.
design.md asks only for `aria-current` on the current desk, which it has; on a ticket's page it also reads `page`.

operai-ui: all accepted. 43 without coverage are Storybook stories. 6 at `Menu.tsx:151` (an open menu always has an item, and
focusing a hidden one does nothing). 1 at `RichTextFilesField.tsx:119` (omitted `injectStyles` is the default, true).

## Defects

None that fails a row. No defect is new in this pass.

## Observations (not failing, unchanged)

- **O1, low (owner: product owner, then desk-portal).** The limit of 3 writes at once is worded as the hourly limit ("in the
  last hour"). Reproduce: lock three of the guest's ticket rows, `PATCH` them, then send a ticket.
- **O2, low (owner: desk-portal).** Sign out, then **Discard**: a save under way keeps writing until the sign-out is answered.
  Reproduce: hold `POST /sign-out` and the bucket upload of an edit's new file, press Sign out and Discard, release the upload.
- When `/me` answers 500 the page has no `h1` (best practice, not WCAG).
- The guest-ticket assignment notification (AC-5.4) is proven against a stub of notify-api; no journey sees it arrive.
- Dead or redundant lines the triage accepted (`DeskMenu.tsx:31`, `gate.ts`'s `erasedAt !== null`) can be removed any time.
- The eval's other points (the title rule written twice, L3 orphan bucket objects, the security LOW notes) are not tests'
  matter and stand as eval-report.md records them.

## Acceptance criteria (51): all proven

Server and frontend suites that hold a proof ran at fbadab51 (projects-api, desk-portal, projects-ui) or are carried from
dab869b8 (activities-api, notify-api, the journeys). Browser walks are carried from a9d645ef and dab869b8.

| AC | Result | Proof |
|---|---|---|
| AC-1.7 | proven | projects-api desk/portal/portal.gate.test.ts, portal.tickets.test.ts; hand mutant M3 (inactive desk listed) killed |
| AC-2.4 | proven | projects-api desk.guests.test.ts; notify-api emails.desk.test.ts; e2e emailed-code journey (access email read from the local mail sink) |
| AC-2.5 | proven | portal.gate.test.ts, portal.tickets.test.ts |
| AC-2.6 | proven | portal.gate.test.ts; desk-portal DeskPage.test.tsx |
| AC-2.8 | proven | portal.gate.test.ts, desk.guests.test.ts |
| AC-2.10 | proven | desk.contacts.test.ts; DeskGuests.test.tsx; GuestContactField.test.tsx (both announcements); shell e2e service-desk.spec.ts; M9, T42-k killed |
| AC-2.11 | proven | desk.guests.test.ts, desk.contacts.test.ts, DeskGuests.test.tsx |
| AC-2.12 | proven | desk.contacts.test.ts (503, then the typed add); DeskGuests.test.tsx |
| AC-2.13 | proven | desk.contacts.test.ts (one identical 404, refusals with no CRM call) |
| AC-2.14 | proven | desk.contacts.test.ts (contact changed, archived, erased) |
| AC-6.7 | proven | activities-api deskTickets.routes.test.ts; desk-portal TicketList/TicketPage.test.tsx; e2e desk-portal.spec.ts |
| AC-6.8 | proven | deskTickets.routes.test.ts, portal.tickets.test.ts, TicketPage.test.tsx |
| AC-3.1 | proven | portal.signIn.test.ts; emails.desk.test.ts; e2e real emailed code |
| AC-3.2 | proven | portal.signIn.test.ts |
| AC-3.3 | proven | portal.signIn.test.ts, with a claim held on the row while another entry takes the code; M7, E1-used killed |
| AC-3.4 | proven | portal.signIn.test.ts, with a claim held while the code ends; Q01, E1-expiry killed |
| AC-3.5 | proven | portal.signIn.test.ts "the 5th wrong entry committing while the right code is on its way: refused, no session, the code unused"; M6, E1-attempts, E1-wrong-unguarded killed |
| AC-3.6 | proven | portal.session.test.ts (server); desk-portal SessionProvider.test.tsx "leaves the no-access page for sign-in, saying the session has ended"; M2, Q04, E2 (branch emptied, and removed) killed |
| AC-3.7 | proven | portal.session.test.ts; e2e desk-portal.spec.ts; M8 killed |
| AC-3.8 | proven | portal.session.test.ts; DeskMenu/DeskPage.test.tsx; e2e desk-portal.spec.ts |
| AC-3.9 | proven | portal.gate.test.ts; NoAccessPage tests |
| AC-3.10 | proven | portal.signIn.test.ts; desk-portal router.test.tsx; e2e desk-portal.spec.ts |
| AC-3.11 | proven | desk-portal buildConfig.test.ts, router.test.tsx; e2e; browser walk (privacy link on every state walked); the header has no title until /me has answered: recorded and accepted in design.md |
| AC-4.1 | proven | portal.tickets.test.ts; e2e desk-portal.spec.ts |
| AC-4.2 | proven | portal.tickets.test.ts; TicketList.test.tsx; M15 killed |
| AC-4.3 | proven | portal.tickets.test.ts; TicketPage.test.tsx |
| AC-4.4 | proven | portal.tickets.test.ts, deskTickets.routes.test.ts; M11 killed |
| AC-4.5 | proven | portal.tickets.test.ts; TicketPage.test.tsx |
| AC-5.1 | proven | portal.tickets.test.ts, deskTickets.routes.test.ts; e2e desk-portal.spec.ts |
| AC-5.2 | proven | portal.tickets.test.ts; browser walk (field error, focus on the field) |
| AC-5.3 | proven | portal.tickets.test.ts |
| AC-5.4 | proven | deskTickets.routes.test.ts (assignee and notification); M14 killed; the guest-ticket notification is proven at activities-api against a stub of notify-api, not observed in a browser |
| AC-5.5 | proven | portal.tickets.test.ts; desk-portal editTicket.test.tsx |
| AC-5.6 | proven | deskTickets.routes.test.ts, portal.tickets.test.ts; M13 killed |
| AC-5.7 | proven | deskTickets.routes.test.ts, portal.tickets.test.ts; M4, M12 killed |
| AC-5.8 | proven | portal.routes.test.ts, portal.tickets.test.ts |
| AC-5.9 | proven | portal.tickets.test.ts, portal.signIn.test.ts |
| AC-5.10 | proven | portal.tickets.test.ts; editTicket.test.tsx; M5, M10 killed |
| AC-10.1 | proven | desk/deskTitle.test.ts, lib/env.test.ts, portal.title.test.ts |
| AC-10.2 | proven | desk.title.test.ts; DeskCard.title.test.tsx; browser walk W5 |
| AC-10.3 | proven | deskTitle.test.ts, desk.title.test.ts, DeskCard.title.test.tsx |
| AC-10.4 | proven | deskTitle.test.ts, desk.title.test.ts, emails.desk.test.ts; browser walk (61 characters refused) |
| AC-10.5 | proven | desk.title.test.ts; DeskCard.title.test.tsx |
| AC-10.6 | proven | desk.title.test.ts; DeskCard.title.test.tsx; browser walk W3 |
| AC-10.7 | proven | portal.title.test.ts; desk-portal router.test.tsx; e2e desk-portal.spec.ts |
| AC-10.8 | proven | emails.desk.test.ts, email.channel.resend.test.ts, desk.guests.test.ts |
| AC-10.9 | proven | emails.desk.test.ts, portal.title.test.ts, router.test.tsx; e2e real emailed code (default title as sender) |
| AC-10.10 | proven | DeskPage/TicketPage/editTicket.test.tsx; e2e desk-portal.spec.ts |
| AC-10.11 | proven | portal.title.test.ts; router.test.tsx |
| AC-8.1 | proven | desk-portal strings.test.ts and noHardcodedStrings.test.ts; projects-ui strings tests; browser walk in EN and IT |
| AC-8.2 | proven | emails.desk.test.ts; e2e emailed-code journey (bilingual subject) |

## For a person (listed, not failed)

| Check | Who | How |
|---|---|---|
| Screen reader | a developer or the designer | VoiceOver on macOS and iOS, NVDA on Windows: sign-in both steps, a failed code, the ticket list and a row's name, New ticket with a refusal, S8, W1's result count and "filled from contact" |
| Safari, desktop and iOS | a developer | sign in (the `__Host-desk_session` cookie is kept), Back after sign-out shows nothing, no zoom on focus of the editor and inputs, attach a picture from the phone |
| Two real emails | the owner of the go-live checklist (plan.md) | with Resend: add a guest and ask for a code; read sender name, subject, IT and EN text and the link in Gmail and Outlook, check spam placement and DKIM/SPF |

The security review's PASS was taken at dab869b8; the product code it judged is unchanged. No new owasp-reviewer pass is needed
for this round.
