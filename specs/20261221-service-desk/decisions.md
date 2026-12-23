# Decisions — Service desk base (desks and tickets on a project)

Choices the agents made that the spec, plan and tasks did not dictate. Disagree with one?
It is drift: amend the spec/plan and re-sync tasks — do not quietly edit the code.

## T1 · backend-dev · 2026-12-22
- default: routine — test fixture shapes, the rollback transaction trick for isolating the non-task case (2)
- default: schema.prisma carries the column only; the partial index and trigger live in the migration SQL because Prisma cannot express them (comment added in the schema) — where: `activities-api/prisma/schema.prisma`

## T5 · backend-dev · 2026-12-22
- scope: edited `projects-api/src/migration.purchaseOrder.test.ts`, outside T5's `touch:` list, to pin 5 migration directories (adding `[4] = 20261221120000_service_desk`) — why: it asserted exactly 4, so the full suite could not stay green otherwise; mechanical, mirrors how the previous migration was added — where: `projects-api/src/migration.purchaseOrder.test.ts`
- default: `desk_guest_email_shape` enforces `email = lower(btrim(email))` and length 3 to 254 as in the plan; `btrim` strips spaces only, not tabs or newlines, so any further normalisation stays in application code — where: the migration
- default: routine — scratch-schema rolled-back-transaction test pattern from `migration.attachedTeam.test.ts`, savepoint helper, fixture shapes (3)

## T2 · backend-dev · 2026-12-22
- default: `HostRelated` is a real TypeScript union (guest has `href: null` and a required `guest` object) instead of the plan's "optional `guest` object" — why: the wire union then maps one-to-one and T3 narrows on `type` — where: `activities-api/src/hosts/registry.ts`
- reinterpretation: an id counts as asked per (type, parent, id) over the `wanted` parents, and a load marks every `ask` parent for every related id it carried — why: the plan says "marked for every entity id the call asked", and this keeps the CRM single-ask behaviour — where: `activities-api/src/activities/access.ts`
- default: routine — name and email are plain `string | null` with no cap (projects-api caps them at the source), the `relatedKey` helper lives in `registry.ts` next to the types, a test replaced the old "never sends `related`" assertion for projects (3)

## T6 · backend-dev · 2026-12-22
- default: assignee standing uses `onProjectKnown` plus `teamReader.cached`, the decision path (D2), instead of the all-or-nothing `onProject()` — why: someone known to be the project manager or a member is on the project even if a team cannot be read; unknown is never "not on the project"; the GET view reuses it and answers `null` when it cannot tell — where: `projects-api/src/desk/deskView.ts` `standingOnProject`
- default: `lockProjectOpen(tx, id, what)` is a shared helper in `projectState.ts` (`SELECT "state" … FOR UPDATE` + re-check), ready for T7 and T8; the terms route keeps its own inline lock and `assertProjectOpen` wording — where: `projects-api/src/projects/projectState.ts`
- default: `desk_exists`, `internal_project`, `desk_not_found`, `project_not_found` and `teams_unavailable` are defined locally in `desk.routes.ts` (same wire shape as the shared `teamsUnavailable()`, no contract change) — where: `projects-api/src/desk/desk.routes.ts`
- default: routine — the `Service desk` OpenAPI tag, the `deskInclude` and `onProjectSelect` selects, the guest sort key (name else address, then address) (3)
- scope: the matrix snapshot is extended with the three desk tables — why: a refused desk write must be proven to change nothing (AC-1.3) — where: `projects-api/src/matrix.test.ts`

## T3 · backend-dev · 2026-12-22
- default: `relatedIdsOf` takes `ticketGuestId` as an optional field — why: T2's `access.test.ts` calls it with rows that lack the column — where: `activities-api/src/activities/view.ts`
- default: the mode option is `{ ticketOwner?: "full" | "id_and_state" }`, default `"full"`, so a new caller shows the name and email unless it opts out; plan R21: a route called by another service must pass `id_and_state` — where: `activities-api/src/activities/view.ts`
- default: `tasks.routes.test.ts` is a new file, as the done-when names it; `tasks.test.ts` untouched — where: `activities-api/src/tasks/tasks.routes.test.ts`
- default: routine — `ticket` query is `z.enum(["only"])` (any other value 422); test fixture shapes (2)
- reinterpretation: plan R-D34 and the AC-6.3 row name `GET /activities/{id}`, which activities-api does not have; the "other reads still carry both" check uses the `PATCH /activities/{id}` answer (default `full` mode) instead — plan wording to be corrected (drift, batched) — where: `activities-api/src/activities/view.ticket.test.ts`

## T4 · backend-dev · 2026-12-22
- default: the guest check runs after the create-right and writable checks, not before — why: a caller who may not create learns nothing about a guest — where: `activities-api/src/activities/activities.routes.ts`
- default: a non-task on a project is first refused by the existing 422 `type_not_allowed` (a project takes tasks only) rather than `field_not_allowed`; the test accepts either, and nothing is written in both — where: `activities-api/src/activities/activities.ticketOwner.test.ts`
- default: routine — `ticketOwnerGuestId` validated as 1 to 64 characters with `noNul`, a fixture helper per test file, the matrix personas (3)

## T7 · backend-dev · 2026-12-22
- default: `{active:true}` on an already active desk (open project) and `{active:false}` on an already inactive one are accepted and bump the version; `activatedAt` / `deactivatedAt` change only on a real transition — why: the plan names no special answer for an idempotent repeat — where: `projects-api/src/desk/desk.routes.ts`
- default: a reactivation sets `activatedAt = now` (the schema comment says "the last activation") — where: `projects-api/src/desk/desk.routes.ts`
- default: the answer's `defaultAssignee.onProject` is `true` when a new assignee was just checked; an exact deactivation reads no teams, so it is `true` only for the project manager or a listed member, else `null` (never `false`); a reactivation alone uses `standingOnProject` after the write — why: no teams read on a deactivation (AC-1.8, P10); the card re-reads on GET — where: `projects-api/src/desk/desk.routes.ts`
- default: the `project_not_open` detail for desk changes reads "A closed project takes no changes to a desk" (`assertProjectOpen(state, "changes to a desk")`) — where: `projects-api/src/desk/desk.routes.ts`
- default: the "no outbound call" assertions cover teams, CRM and service-token calls but not the identity-name lookup that labels the assignee in the answer — where: `projects-api/src/desk/desk.routes.test.ts`
- default: routine — `ChangeDeskSchema` placement, a `seedWithList` fixture, a `raceWithClose` helper, an OpenAPI summary (4)

## T10 · frontend-dev · 2026-12-22
- reinterpretation: the desk is read by `DeskProvider`/`useDeskResource` in `hooks/useDesk.ts`, not by a hook called in the page body — why: page-level state made an existing, timing-sensitive page test flaky; the provider keeps D-3 (one read, shared) without re-rendering the other cards; T12 and T13 join this provider — where: `projects-ui/src/hooks/useDesk.ts`, `projects-ui/src/pages/ProjectDetailPage.tsx`
- scope: `assignable` (people on the project minus deactivated) is a private helper in `DeskCard.tsx`, not extracted to `lib/people.ts` as design suggests (outside `touch:`; T13 can extract it) — where: `projects-ui/src/components/DeskCard.tsx`
- scope: the status badge (`active`/`voided`) is a local `DeskStatusBadge` in `DeskCard.tsx`, not in `Badges.tsx` (outside `touch:`) — where: `projects-ui/src/components/DeskCard.tsx`
- scope: the card has its own stale-write banner, Saved banner and loading block with `project-desk-*` test ids instead of the shared `StaleWriteBanner`, `Saved` and `Loading` — why: those carry page-level test ids and the Loading one caused the flakiness; `LoadState.tsx` is outside `touch:` — where: `projects-ui/src/components/DeskCard.tsx`
- scope: after Activate, focus goes to the Status heading, not to a "Guests" heading — T11 moves this focus target — where: `projects-ui/src/components/DeskCard.tsx`
- scope: no guest list in the card; Guests heading, count, Add and Remove are T11's; `DeskView.guests` is typed and carried in the desk state — where: `DeskCard.tsx`, `deskApi.ts`
- assumption: `409 project_not_open` is detected by `code` alone; `state` is not read (same alert text for closed and cancelled) — where: `projects-ui/src/lib/deskApi.ts`
- assumption: a desk-read failure never blocks the page; the card shows its own warning with Retry, or a denial for 403 — where: `projects-ui/src/components/DeskCard.tsx`
- default: routine — `project-desk-*` test ids, Italian copy for the new keys, the extra `desk.picker.incomplete` and `desk.errors.*` strings, a stale-write banner that reads the desk in place (4)

## T12 · frontend-dev · 2026-12-22
- reinterpretation: the "Tickets only" checkbox lives in `TasksCard`, not `TaskBoard`, and `TasksCard` gets a `showTicketFilter` prop — why: design puts the bar in the Tasks card, and `TaskBoard` is shared with My tasks, which has no filter — where: `projects-ui/src/components/TasksCard.tsx`
- reinterpretation: the page decides whether to offer the filter, through a local `TasksSection` calling `useDeskResource()` and passing the pure `ticketFilterShown(project.type, desk)`; `useDesk.ts` unchanged — where: `projects-ui/src/pages/ProjectDetailPage.tsx`, `projects-ui/src/components/TaskModel.ts`
- assumption: while the desk read loads or has failed, the filter is offered and works (tickets come from activities-api, not from the desk read; design S9) — where: `ticketFilterShown`
- assumption: a ticket owner `listed` or `removed` with neither name nor email reads "Owner could not be read", and any unrecognised state reads the same (AC-2.9, design S8: never an empty value) — where: `ticketOwnerLabel`
- assumption: the filter-result announcement is a polite `sr-only` `role=status` line fired only after a change of the checkbox (design S9 "after the read") — where: `projects-ui/src/components/TasksCard.tsx`
- default: routine — Italian wording ("Titolare del ticket", "Ex ospite", "Solo ticket"), test ids, a mocked router `Link` in the drawer test (4)

## T11 · frontend-dev · 2026-12-22
- reinterpretation: `commonRefusal` (403 and auth-unavailable wording) moved from `DeskCard.tsx` into `lib/deskApi.ts` so the card's dialogs and the guest dialogs share it (a component file cannot also export a helper under the lint rule) — where: `projects-ui/src/lib/deskApi.ts`, `projects-ui/src/components/DeskCard.tsx`
- assumption: a reader, or a manager on a closed project, sees `desk.guests.emptyClosed` ("No guests on the list.") for an empty list instead of the manager's "Add the email addresses…" prompt; design gives no reader variant — where: `projects-ui/src/components/DeskGuests.tsx`
- assumption: after a successful add the new entry is put in label order locally (case-insensitive `localeCompare`) to match the server's sort, with no read — where: `projects-ui/src/components/DeskGuests.tsx`
- assumption: a 400 `validation_failed` on add maps to the email field unless the problem carries `extras.field === 'name'` (the plan does not pin the field member) — where: `projects-ui/src/components/DeskGuests.tsx`
- assumption: a guest answer without a numeric `version` makes the card re-read the desk instead of trusting it as the next precondition — where: `projects-ui/src/components/DeskGuests.tsx`
- scope: added `desk.guests.removeShort` ("Remove") for the visible button text; the accessible name stays `desk.guests.remove(label)` — where: `projects-ui/src/strings/desk.ts`
- scope: after Activate, focus moves to the Guests heading (handed over by T10) via a `focusToken` prop and a `guestsFocus` counter — where: `DeskCard.tsx`, `DeskGuests.tsx`
- default: routine — test ids use `guestId`, never the email (`project-desk-guest-*`), dialog test-id prefixes, the `data-guest-label` attribute (3)

## T8 · backend-dev · 2026-12-22
- default: email accepted only as printable ASCII, trimmed and lower-cased, one `@`, a dotted `[a-z0-9-]` domain, 3 to 254 characters (else 400 `validation_failed`) — why: the stored form must equal Postgres `lower()` for `desk_guest_email_shape`, and non-ASCII look-alike domains stay out (plan § Security 1) — where: `projects-api/src/desk/desk.guests.ts`
- default: a name is trimmed, empty becomes none, at most 120 characters, no control characters; `name: null` is a 400 — where: `projects-api/src/desk/desk.guests.ts`
- default: a re-add re-opens the entry in place and also refreshes `name` (null when none is given), `addedById` and `addedAt` — why: the plan fixes only "same guest id, `removedAt` cleared" — where: `projects-api/src/desk/desk.guests.ts`
- default: a missing guest row is created with `createMany({skipDuplicates})` (`ON CONFLICT DO NOTHING`) then read back, instead of the raw `INSERT … RETURNING` the plan names — why: the client generates the cuid and a unique violation does not abort the transaction — where: `projects-api/src/desk/desk.guests.ts`
- default: an unexpected failure inside a guest write is rethrown as "A desk guest write failed (<code>)" with no `cause` — why: the database's own text can quote the row (ADR 20261221 point 2) — where: `projects-api/src/desk/desk.guests.ts`
- default: the remove locks project row, then entry, then desk row (both writes take the project row first, so no deadlock) — where: `projects-api/src/desk/desk.guests.ts`
- default: `projectNotFound` and `deskNotFound` duplicated locally (`desk.routes.ts` outside `touch:`, not exported) — where: `projects-api/src/desk/desk.guests.ts`
- default: `scripts/check-shared-copies.ts` group `allowedDomain` uses whole-file mode (auth's file carries no shared-copy markers) — where: `scripts/check-shared-copies.ts`
- assumption: the `prisma:error` lines are excluded in the sentinel test's injected-fault case — why: they come from `lib/db.ts` (`log: ["error"]`), outside `touch:`; a CHECK violation's "Failing row contains (…)" can quote a guest's name or address under an injected fault (validation keeps normal use from reaching it) — routed as a defect against plan § Security / ADR 20261221 point 2, task T17 — where: `projects-api/src/desk/desk.guests.test.ts`
- default: routine — fixtures and helpers, the `holding()` lock helper, OpenAPI summaries, a trigger created and dropped inside one test to inject a real database fault; the value also added to the activities and legal-entities fixtures of `check.test.ts` (5)

## T13 · frontend-dev · 2026-12-22
- scope: `ProjectDetailPage.tsx` (outside `touch:`) gains one line in `TasksSection`, `desk={desk}`, passing the already-read desk to `TasksCard`; `TasksCard` and `TaskFormDialog` take it as an optional prop — why: `useDeskResource()` throws without a `DeskProvider`, and the existing tests and My tasks render without one — where: `projects-ui/src/pages/ProjectDetailPage.tsx`, `TasksCard.tsx`, `TaskFormDialog.tsx`
- reinterpretation: Save is blocked by refusing in `submit` (field error, no request), not by disabling the Save button — why: one guard for a 422 and for a guest gone after a re-read, and the form keeps focus — where: `projects-ui/src/components/TaskFormDialog.tsx`
- assumption: a chosen guest keeps the select enabled and visible even if the desk meanwhile goes inactive, empty or failed (read as "gone", blocked), so the person can still choose None; during a desk read error a chosen guest shows "no longer on the list" (safe, not exact) — where: `projects-ui/src/components/TaskFormDialog.tsx`
- assumption: only the Add form offers the field; Edit never offers it, a ticket's mark being fixed (AC-6.6) — where: `projects-ui/src/components/TaskFormDialog.tsx`
- scope: `assignable` not extracted from `DeskCard.tsx` (the picker lists desk entries, not people on the project) — where: T13
- default: routine — copy from design.md, `saved.ticketAdded` (distinct from `saved.added`, per T12), `ticket.form.entry(name, email)`, test ids `task-form-ticket-*` (3)

## T9 · backend-dev · 2026-12-22
- reinterpretation: `related` is absent when no project is asked (empty `ids`) and for a non-reader; present, possibly `[]`, for a reader with asked projects — why: an existing test pins the old `{reader, items}` shape, and activities-api reads an absent `related` as none — where: `projects-api/src/activity-host/activity-host.routes.ts`
- default: a removed-and-erased entry reports `erased` (erased wins, per the plan), and `email === null` is read as erased, matching the database CHECK — where: `projects-api/src/desk/ownerLabel.ts`
- default: routine — empty label fallback for a non-erased guest with neither name nor email (unreachable under the CHECK), `related` optional in the response schema, more than 100 guest ids is a 400 (3)

## T15 · devops · 2026-12-22
- assumption: the infra note mentions Railway `variables --kv` with a caution that it prints every variable; the dashboard is the primary way to confirm the variable — why: avoid leaking secrets while confirming one — where: `infra/README.md`
- scope: `projects-api/.env.example` was not edited and has no `ALLOWED_SIGNUP_DOMAINS` line, so a copy of it as it is leaves projects-api unable to start; the infra note says so — routed as a finding to the QE stage — where: `infra/README.md`
- default: routine — section placement and wording of the infra release note, changeset file names (3)

## T17 · backend-dev · 2026-12-22
- default: the log line is `prisma:error code=<c> target=<t>`, keeping the `prisma:error` prefix operators grep today, so the sentinel can assert the signal still exists — where: `projects-api/src/lib/db.ts`
- assumption: the code is taken by pattern from the event message (SQLSTATE, else a `P\\d{4}` code, else `unknown`) because Prisma's log event has no code field (verified by a probe: message, target, timestamp only); the message itself is never printed — where: `projects-api/src/lib/db.ts`
- scope: `projects-api/src/index.ts` global `onError` prints `console.error("[uncaught]", err)`, which reprints a raw Prisma message for any route that lets one escape; the desk routes rethrow a generic error (sentinel proves it) and no other route writes guest data today, so it is not a current leak; left for the security review to rule on — where: `projects-api/src/index.ts:106`
- default: routine — `$on` typing cast, test fixtures (2)

## T18 · frontend-dev · 2026-12-22
- reinterpretation: the `revealInList` tests set `scroll-padding-top` and `scroll-padding-bottom` inline instead of the shorthand `scroll-padding-block` the plan names, because jsdom does not expand the shorthand while a browser's computed style does; the helper reads the longhands — where: `projects-ui/src/lib/revealCard.test.ts`
- default: `focusMovedCard` scrolls the page only for a card that took the focus; its "wholly in the window" check covers all four edges, so in a window narrower than the lane it may also scroll the board sideways — where: `projects-ui/src/lib/revealCard.ts`
- default: `focusVisible` is passed through a locally typed `FocusOptions & { focusVisible?: boolean }` (not in TypeScript's lib) — where: `projects-ui/src/lib/revealCard.ts`
- default: the pointer-source library test drives dnd-kit with synthetic `MouseEvent`s carrying `isPrimary` (jsdom has no `PointerEvent`), the card focused first so the stubbed overlay sits over it — where: `operai-ui/src/board/Board.test.tsx`
- scope: the reveal test fixtures live in the test file itself, since a new `projects-ui/src/test-support/` file was not needed — where: `projects-ui/src/components/TasksCard.reveal.test.tsx`
- default: routine — names, story fixtures, test wording (3)

## T14 · quality-engineer · 2026-12-22
- reinterpretation: the page scroller is the shell's `<main>` (the frame is `h-screen overflow-hidden`, so `window.scrollY` is always 0); "page scrolled" and "in the window" are measured on `main`, the scroll-anchoring override is `html, body, main, main * { overflow-anchor: none }` (not inherited, so `html` alone would not reach the scroller), and pointer drops are released over the middle of the destination list, away from `main`'s top edge where dnd-kit's existing page auto-scroll would move it — where: `shell/e2e/service-desk.spec.ts`
- reinterpretation: AC-6.12 (e) runs after a pointer drop and a drawer move inside its own test, since every test seeds its own cards — where: `shell/e2e/service-desk.spec.ts`
- assumption: the 4 px ring margin of design S11 is asserted as at least 3.5 px (0.5 px of rounding) — where: `shell/e2e/service-desk.spec.ts`
- assumption: the client project is type `saas` with a company and no terms — where: `shell/e2e/helpers/serviceDeskFixtures.ts`
- default: each reveal test creates its own no-due-date cards and blockers through the API, so the serial tests do not depend on each other's board state; AC-6.1's My tasks check uses a seeded team member, not the shared admin, whose My tasks holds hundreds of earlier tasks; the keyboard drop waits 150 ms between keys so the sensor is listening — where: `shell/e2e/service-desk.spec.ts`
- scope: not automated — the screen-reader half of design check 11 (a person's check, R34), a card beyond "Load more" (covered by component case 4), the Firefox pass, design checks 4 and 6 (not T14 rows) — where: T14
- default: routine — persona sessions through the existing helpers with `cleanupPeople(runId)` in `afterAll`, fixture names, the Meetings card found by its region name (2)

## QE round 1 · orchestrator rulings · 2026-12-22
- scope: QE defect 5 (`projects-api/src/desk/allowedDomains.ts` 66.7% line coverage, the reserved-test-TLD helpers) accepted, no test added — why: the file is a byte-identical copy of auth's `src/signup/allowedDomains.ts` (shared-copy group `allowedDomain`), whose tests live in auth; projects-api's line coverage is 96.5% — where: `projects-api/src/desk/allowedDomains.ts`
- scope: QE defect 6 (`shell/e2e/activities-projects.spec.ts:165`, a reader's card is `aria-disabled`, so `openTaskCard`'s click waits) attributed to code before this feature and left out of it — why: the diff c3186cb1..6700bfbc changes neither `Board`'s `useDraggable({ disabled: !draggable })` and `{...attributes}`, nor any draggable or move condition in `TaskBoard.tsx` or `TaskCard.tsx`, nor the helper; to be proposed as a separate bugfix — where: `shell/e2e/helpers/taskBoard.ts`, `operai-ui/src/board/Board.tsx`
- reinterpretation: QE defect 8, `Board.stories.tsx` is out of the mutation scope (not shipped code, not a test); the `Board.tsx` survivors are in scope — where: operai-ui mutation row
- reinterpretation: QE defect 7 is resolved by making `mise run ui:check` match the plan and AGENTS.md (crm-ui and projects-ui added), not by amending the plan — where: `mise.toml`

## QE round 1 · devops · 2026-12-22
- scope: allowlisted a fifth hit (`specs/20261221-service-desk/qe-report.md:76`) beyond the four the QE listed — why: it quotes the same local compose placeholder and the range scan fails without it — where: `.betterleaksignore`
- reinterpretation: path-scoped `path:rule:line` entries instead of commit-scoped fingerprints — why: the file's own convention survives a rebase or squash — where: `.betterleaksignore`
- assumption: the 102 full-history hits in commits older than `c3186cb1` are out of scope and left alone — why: none touch the service desk and the base range is clean — where: `.betterleaksignore`
- default: no changeset added — why: an ignore list, an example env file and a mise task; `changeset:check` OK — where: `.changeset/`

## QE round 1 · frontend-dev · 2026-12-22
- reinterpretation: focus after a server refusal is an effect keyed on a fresh state object (runs after the render that re-enables the fieldset), not a `requestAnimationFrame` as in `ProjectFormDialog` — where: `projects-ui/src/components/DeskGuests.tsx`, `DeskCard.tsx`, `TaskFormDialog.tsx`
- assumption: only refusals that name a field take focus; dialog-level alerts (`project_not_open`, `teams_unavailable`, `desk_inactive`) are unchanged — why: design S4, S5 and S10 speak of the select and the first invalid field — where: same files
- scope: `Board.wiring.test.tsx` mocks `@dnd-kit/core`'s `DndContext` to read the props `Board` passes it (jsdom cannot show the auto-scroll wiring or a drop with no `onMove`) — where: `operai-ui/src/board/Board.wiring.test.tsx`
- default: no code change for QE defect 9 — why: measured in a real browser with the real `tokens.css`, the Ticket badge and owner row are at least 5.00:1 in both themes (the earlier finding was the drawer's animation); `label-content-name-mismatch` fires on every task card, plain ones included, because axe joins the card's span texts without spaces, so it predates the feature; the name's order ("subject, ticket") against the visible order (badge first) is left to the designer — where: `projects-ui/src/components/TaskModel.ts`
- default: routine — `testId` and `actions` props on `Loading`, `Saved` and `StaleWriteBanner` defaulting to today's values; `lib/people.ts` imports `recordHours.ts` (2)

## Code review · 2026-12-23
- reinterpretation: a guest write whose answered version is more than one ahead of the card's shows the guest change, keeps the card's own version and reads the desk again — why: taking the new version hid a colleague's change of default assignee, and the card's next `PATCH` could overwrite it; refines D33 (still no `GET` after an ordinary guest write) — where: `projects-ui/src/lib/desk.ts`, plan P11, design § Data flow
- default: `DELETE …/guests/{guestId}` keeps taking no `If-Match`, recorded as an exception — why: a removal names one entry and a second one is 404, so there is nothing to overwrite; asking for the version would refuse a removal because of an unrelated add — where: ADR 20261103-projects-tool-shape-and-authorization § Amendment 2026-12-23, plan P11, `schema.prisma`, AGENTS.md
- reinterpretation: supersedes T7's "never `false`": a deactivation's `onProject` is `false` when the project has no attached team, since its own rows then settle it, and still reads no team; the card keeps the standing it knew when the answer says `null` — where: `projects-api/src/desk/deskView.ts` `standingWithoutTeams`, `projects-ui/src/lib/desk.ts` `afterDeskWrite`
- scope: every desk answer is `Cache-Control: no-store`, as the answers with a referent are — why: it carries addresses and names of people outside wellD — where: `projects-api/src/desk/answers.ts`
- scope: AC-1.12 added to the spec for what a deactivated desk refuses; the behaviour (plan P12, R-N3) is unchanged — where: `spec.md` US-1
- scope: `useTaskLists`' `reload` acts on the list on screen when it runs — why: toggling Tickets only while a move was being saved left the board loading for good (AC-6.2) — where: `projects-ui/src/hooks/useTaskLists.ts`
- scope: duplicates of the same shapes in files this feature does not touch are left alone (`queue/take.routes.ts` unique violation, `TermsCard.tsx` and `lib/consumption.ts` closed states, `AttachedTeams.tsx` empty line)
