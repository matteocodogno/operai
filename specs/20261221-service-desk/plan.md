---
spec: 20261221
feature: 20261221-service-desk
status: approved
approved: 2026-12-21
---

# Plan: Service desk (base): desks and wellD-side tickets

Spec: `specs/20261221-service-desk/spec.md` (approved 2026-12-21; re-approved 2026-12-22 with AC-1.10 and AC-1.11, 21 ACs;
re-approved again 2026-12-22 with AC-6.9 to AC-6.11, 24 ACs, R-D35; re-approved once more 2026-12-22 with AC-6.12, AC-6.13
and the corrected AC-6.9, 26 ACs, R-D37).
Ledger: `ledger.md` (D1–D37, F1–F11, A1–A25).

**Amended in place on 2026-12-22** for two decisions the user took after the design review: ledger D32 (from the design's gap
G1) and D33 (from gap G2). Each change carries its tag, **R-D32** or **R-D33**. The status stays `approved`, because the user
decided both and this amendment only folds them in.

**Amended in place again on 2026-12-22** for the independent plan review. Five changes, each with its tag:
- **R-D34**: the user's decision D34 (review note 3). The lookup by id withholds a ticket owner's name and email.
- **R-B3**: env-doctor enforces `ALLOWED_SIGNUP_DOMAINS` on projects-api (required key, production template, shared value).
- **R-N1**: a guest's key carries its project wherever `related` items are merged or remembered, not only in `HostSession`.
- **R-N2**: the refusal order of the desk writes follows projects-api's code, where the capability guard runs before the body.
- **R-N3**: adding an entry re-checks the desk under its row lock, so a concurrent deactivation cannot let an entry onto a
  deactivated desk (new decision P12).

The status stays `approved`. D34 is the user's decision; the four findings, accepted by the caller, align the plan with the code
or close a race against a refusal the approved plan already states. None adds behaviour a person can see.

**Amended in place a third time on 2026-12-22 (R-D35)** for a scope addition the user re-approved at gate 1: ledger D35, the
spec's US-6 criteria AC-6.9, AC-6.10 and AC-6.11 and its two new non-goals (the spec's amendment of 2026-12-22, 21 → 24 ACs).
On the project page the task board gets a bounded height and each lane scrolls its own cards; My tasks and the CRM pipeline
board are unchanged. The box and its value are design.md's (S11, F10, D-10, written alongside this amendment); this plan adds
the contract, the drag and keyboard behaviour, the tests and the release. Every change carries the tag **R-D35**: decision P13,
the `Board` contract under § API contracts, § UI surface, three test rows, risks R22 to R29, delivery step 4, § Decisions and
§ Proposed spec amendment. The same pass makes one **correction**, marked as such: R-D34 and the AC-6.3 row named
`GET /activities/{id}`, a route activities-api does not have (decisions.md, T3). Approved by the user at gate 2 on
2026-12-22, with the bound `min(34rem, 60vh)` and `scrollbar-gutter: stable` (ledger D36).

**Amended in place a fourth time on 2026-12-22 (R-D37)** for a further scope addition the user re-approved at gate 1: ledger
D37, the spec's AC-6.12 and AC-6.13, its corrected AC-6.9 and its new non-goal "Other focus behaviour of the board" (the spec's
"Further addition 2026-12-22", 24 → 26 ACs). On the project page's bounded board, a card whose move the server accepted (pointer
drag, keyboard drag or the drawer's move action) is brought into view inside its new lane's list once the re-read draws it
there, and after a keyboard drop it takes the focus. The behaviour is design.md's (F10 steps 7 to 13, S11, D-11, written
alongside); this plan adds where the logic lives, the contract, the tests and the release. Every change carries the tag
**R-D37**: decision P14, `onMove`'s new argument in the `Board` contract and the projects-ui contract beside it under § API
contracts, § UI surface, two test rows, risk R27 (closed) and R30 to R35, delivery step 4, § Decisions and § Proposed spec
amendment. The status is unchanged; approved by the user at gate 2 on 2026-12-22 (with ledger D38).

Branch `feat/service-desk`, based on `feat/project-hours`. The plan follows the working tree as it is on that branch.

This is one of four plans split on 2026-12-21 from the single S1 plan reviewed at gate 2 (D31). The design is unchanged. Each
decision, contract, table and test now sits in the plan of the spec whose criteria need it:

| Plan | Spec | ACs | Build order |
|---|---|---|---|
| **this one** | `specs/20261221-service-desk` | 27 (26 before the code review of 2026-12-23, 24 before R-D37, 21 before R-D35, 19 before R-D32) | 1 |
| portal | `specs/20261221-service-desk-portal/plan.md` | 34 | 2, alongside the webhook |
| webhook | `specs/20261221-service-desk-webhook/plan.md` | 13 | 2, alongside the portal |
| guest erasure | `specs/20261221-service-desk-guest-erasure/plan.md` | 8 | 3, after the portal |

The words are the glossary's (`.claude/context/glossary.md` § Service desk): **desk**, **guest**, **ticket**, **internal task**,
**ticket owner**, **default assignee**, **former guest**. No calling application is named. The plans say "an external
application".

---

## Depends on

- Nothing of the other three service desk plans. This plan is shippable alone (spec Origin).
- Existing code: projects-api's `project:manage` check, `If-Match` and `onProject` (specs/20261103-projects, specs/20261126-teams);
  activities-api's host resolve and task model (specs/20261110-activities).

---

## Architecture

### Shape in one paragraph

**projects-api** owns the desk and everything about a guest. It holds the desk (0..1 per project), its list of guests, and the
guests' email addresses and names. The desk management routes sit next to its existing user-JWT routes, behind `project:manage`.
It answers activities-api's existing host resolve for a new related type, `guest`.

**activities-api** keeps tickets where every project task already lives. A ticket is a task with one new column,
`ticketGuestId`: an opaque guest id and nothing else, set at creation and frozen by a trigger. In this plan a ticket is opened
only by a colleague, through the ordinary `POST /activities`, on behalf of a listed guest (AC-6.5).

**projects-ui** gains the Desk card, the ticket mark and filter, and the ticket owner picker.

The guest's own pages and sign-in, the emails, the path through which a guest or an application opens a ticket, the webhook key
and the erasure are the other three plans. This plan touches neither auth nor notify-api.

### Components touched

| Component | Change | groma / owner id |
|---|---|---|
| `projects-api` | New `src/desk/` feature: desk, list, guests; resolve answers `related` of type `guest`; `ALLOWED_SIGNUP_DOMAINS`; 1 migration | projects-api (`groma/` not present in the tree: no ids to cite) |
| `activities-api` | `activity.ticketGuestId`, immutability trigger, `GET /tasks?ticket=only`, ticket owner in the view through the host's `related` (name and email withheld on `GET /activities?ids=`, R-D34), the guest keyed per project in `hosts/client.ts` and `HostSession` (R-N1), `ticketOwnerGuestId` on `POST /activities`; 1 migration | activities-api |
| `projects-ui` | Desk card on the project page (no key panel), ticket badge on TaskCard/TaskDrawer/My tasks, a "Tickets only" board filter, ticket owner picker in TaskFormDialog, strings en/it; (R-D35) `TaskBoard` passes `bounded` on the project page only (`mode === 'project'`); (R-D37) `TaskBoard` brings a moved card into view after its re-read and focuses it after a keyboard drop, project page only, `TaskDrawer`'s `onWritten` names the lane it moved the task to, new `src/lib/revealCard.ts` (P14) | projects-ui |
| `@operai/ui` (`operai-ui/`) | (R-D35) `Board` gains the optional `bounded` and leaves a lane's card list out of pointer auto-scroll; `src/styles/tokens.css` gains the `.board-bounded .board-cards` rules; a story, tests, `docs/design-system.md` § Board and `README.md` § Board (P13); (R-D37) `onMove` gains a third argument, `source: 'pointer' \| 'keyboard'` (P14) | operai-ui |
| `shell` | (R-D35) No source change. Rebuilt from the release commit, because the suite's one stylesheet, which carries `tokens.css`, is the shell's (§ Delivery order step 4) | shell |
| infra | `tools/env-doctor`: `ALLOWED_SIGNUP_DOMAINS` in `manifest.ts` `REQUIRED_KEYS["projects-api"]` and `SHARED_VARS` (auth, projects-api), and in `templates/production/projects-api.env` with auth's literal (R-B3, § Environment); `scripts/check-shared-copies.ts` group `allowedDomain`. No new app, service, compose service or Railway block. (R-D35) `infra/README.md` § Service desk release: the shell and `@operai/ui` now change | — |

### Flows

**wellD opens a ticket for a guest (AC-6.5)**

1. projects-ui calls the ordinary `POST /activities` with a new member `ticketOwnerGuestId`.
2. activities-api asks projects-api through the existing host resolve, as the caller. The guest arrives as a `related` item of
   new type `guest`, with the project as its parent.
3. Without a current entry on the project's active desk, the request is 422 `guest_not_on_desk`.
4. Every other rule of `POST /activities` is unchanged. This includes the assignee, which defaults to the caller (D18 covers
   only guest and application tickets; see the portal plan's P9).

**wellD sees a ticket (US-6)**

1. activities-api's view gains `ticket: {owner}`.
2. The owner's label comes from the same host resolve that already labels contacts and deals (`toViews` → `loadHostsFor`):
   the entry's name, else the email (AC-2.9), or "former guest" once the erasure plan erases a guest (AC-9.2 there).
3. Every right on a ticket is the task's right, unchanged (AC-6.4).
4. **R-D34:** the lookup by id (`GET /activities?ids=`), which hours-api and meetings-api call as the person to check a pointer,
   answers the owner's `guestId` and `state` only. `name` and `email` are null there (§ API contracts).

### Decisions and the alternatives rejected

**P1. The desk and the guest live in projects-api.** A desk is a sub-record of a project. Its rules are all project facts that
projects-api already holds in process: `project:manage` for the entity, `If-Match`, `onProject`, the project's state, the client
company. One transaction can erase a guest (A25, erasure plan). One single-replica process already runs in-memory limiters
(`projects-api/src/lib/rateLimiter.ts`, `scripts/check-single-replica.ts`), which the portal and webhook plans extend.
*Rejected:*
- **A new `desk-api` service.** It would add a service, a database, env-doctor entries and a Railway block. It would read every
  project fact over the network, and its erasure would span two stores.
- **Guests in auth.** That puts external principals into the identity service whose only users are allowed-domain people
  (ADR 20261105-access-only-by-invitation-waiting-list). It would need a second login method next to OAuth and a separate
  audience to keep a guest token from ever reaching an Operai resource server.

The guest as a principal (sign-in, session) is ADR candidate C1, recorded where it first lands: the portal plan.

**P3. A ticket is a project task with `ticketGuestId`, and that column is the external mark (D5, AC-6.6).** A ticket always has an
owner (glossary). An erased guest keeps their row, with the email null and `erasedAt` set, so the id and the mark both survive
the erasure. A `BEFORE UPDATE` trigger refuses any change of `ticketGuestId`, null to value included.
*Rejected:*
- **A boolean `external` plus a separate owner column.** Two columns that can disagree.
- **A new `ticket` table.** D5 forbids a new kind of record.

**P4. Only projects-api knows who a guest is.**
- activities-api stores the opaque `ticketGuestId` and never an address or a name.
- No log line, idempotency key or notification text names a guest.
- The same rule binds the later plans: activities-api's `uploadedByGuestId` and notify-api's address-free delivery log are in
  the portal plan.

Erasure (US-9, erasure plan) is therefore one projects-api transaction (AC-9.7).
*Rejected:*
- **activities-api copying the owner's email or name onto the task.** Erasure would span two databases with no shared
  transaction, and AC-9.7 could not be met.
- **notify-api keeping the address as it does for every other email.** Every erasure would also need a notify-api
  call (applied in the portal plan).

ADR candidate C3, first landing here: `docs/adr/20261221-a-guests-identity-lives-only-in-projects-api-and-other-services-hold-an-opaque-guest-id.md`.

**P8. The desk's list and the guest identity.**
- `desk_guest` holds one row per email (D7). The email is lower-cased and trimmed, and unique while not erased.
- `service_desk_entry` holds (desk, guest) with an optional `name` per desk (A8). Removing an entry sets `removedAt` and keeps
  the row, so a removed guest's tickets still show a name (AC-2.7, AC-2.9). Adding the guest back clears `removedAt` (the portal's
  AC-2.8 observes it).
- **A3:** projects-api refuses any address whose domain matches `ALLOWED_SIGNUP_DOMAINS` exactly, ignoring case, without
  subdomains (glossary § Access to the suite) → 422 `domain_not_allowed`. env-doctor requires the variable on projects-api and
  compares it with auth's (R-B3: `REQUIRED_KEYS`, the production template and `SHARED_VARS`; § Environment), so the two cannot
  drift. The matcher is a copy of auth's `isAllowedDomain`, registered in
  `scripts/check-shared-copies.ts`.
- **Adding to a deactivated desk is refused** (409 `desk_inactive`). That way every entry gets its access email when it is
  added (the portal's AC-2.4). Reactivating a desk sends no email (AC-1.9: "the same list applies again").
- **The erased shape is part of `desk_guest` from this migration** (`email` nullable, `erasedAt`, the partial unique index), and
  the `erased` state is part of the resolve and view contracts from this plan. Nothing in this plan sets it. Reason: activities-api
  parses the host's `related` answer with a strict `z.enum` (`activities-api/src/hosts/client.ts` `wireRelated`). A state added
  later would make every resolve that carries it fail to parse, which fails closed (503 `host_unavailable`), unless activities-api
  deployed first. Keeping the shape here also lets the portal and webhook gates refuse an erased guest from their first version.

**P9. The default assignee (D18, A16), as far as the base needs it.**
- Activation requires it to be `onProject` (project manager, listed member or counted member of an attached team). The read
  follows the teams plan (specs/20261126-teams): unknown → 503 `teams_unavailable`, never "not on the project".
- The UI proposes `project.projectManagerId` (AC-1.2).
- The desk view reports `defaultAssignee.onProject: true | false | null` (null = could not be read) so the card can warn (AC-1.6).
- Assigning a ticket opened by a guest or an application to the stored default assignee is the desk-ticket path. It is in the
  portal plan (§ P9 there), and the webhook uses the same path.

**P10. On a closed or cancelled project, deactivation is the only desk write allowed (R-D32; D32, AC-1.10, AC-1.11).**
- On a project whose `state` is `closed` or `cancelled`, every manager write on its desk is refused and nothing changes:
  - reactivating it (`PATCH {active: true}`);
  - changing its default assignee (`PATCH` with `defaultAssigneeId`);
  - adding a list entry (`POST …/guests`);
  - removing a list entry (`DELETE …/guests/{guestId}`).

  Activation was already refused there (AC-1.1). The one write still accepted is a `PATCH` whose body is exactly
  `{active: false}` (AC-1.11). Deactivation has to stay possible because `cancelled` is final (`cancelled: []` in
  `projects-api/src/projects/transitions.ts`): without it, an active desk on a cancelled project could never be switched off.
- **The rule reads the request body, not the desk.** On such a project, any `PATCH` body other than exactly `{active: false}` is
  refused as a whole. That includes a mixed `{active: false, defaultAssigneeId}` and an `{active: true}` sent to a desk that is
  already active. An `{active: false}` sent to a desk that is already deactivated gets the same answer it gets on an open
  project.
- **Which states count as closed.** The rule uses the two states projects-api already treats as taking no new work: `closed` and
  `cancelled` (`assertProjectOpen` in `src/terms/create.ts`, `READ_ONLY_STATES` in `src/activity-host/activity-host.routes.ts`).
  `planned` and `on_hold` count as open.
  - A `closed` project can be reopened (`closed → active`). From the moment it is reopened, every refused write works again on
    the desk as it was left: still active or deactivated, with the same list and the same default assignee.
  - A `cancelled` project is final. A desk deactivated on it stays deactivated.
- **The refusal on the wire** is `409` with code `project_not_open` and the member `state` (`"closed" | "cancelled"`). This is
  the body that `assertProjectOpen` already answers for terms: `conflict("project_not_open", detail, { state })`.
  - The function moves from `src/terms/create.ts` to `src/projects/projectState.ts` and takes a `detail` argument, so terms and
    the desk share one set of states and one code. Terms keep their wording.
  - Activation was refused with `project_closed` in the approved contract. It now uses `project_not_open` too: one fact, one
    code, in one service.
- **The race with a concurrent close.** The state is checked twice:
  1. once before the work, without a lock;
  2. again inside the write's own transaction, before the desk row is touched, by reading the project row with
     `SELECT "state" … FOR UPDATE`. This is what the terms create already does (`src/terms/terms.routes.ts`).

  A close or cancel that commits first makes the write refuse. A close that comes later waits on the project row until the desk
  write has committed, because transitions update that row (`updateProjectIfVersion`). The teams read for `defaultAssigneeId` is
  an HTTP call to auth, so it runs before the transaction and never while the row is held. Locks are always taken project row
  first, then desk row. Deactivation needs no project lock and takes none. Its compare-and-set `UPDATE` takes the desk row's
  lock alone, and that lock is what orders it against an add (R-N3, P12).
- *Rejected:*
  - **Keeping every desk action available on a closed project** (the approved base), **making the desk fully read-only, with
    deactivation refused as well**, and **deactivating the desk automatically when the project closes**, which would put desk
    logic into project transitions. The user rejected all three (D32).
  - **A new code `project_closed`**, as the designer suggested. projects-api already answers this fact with `project_not_open`;
    two codes for one state rule would need two mappings in projects-ui.
  - **A compare-and-set on the project's `version`** instead of the row lock. Every unrelated project edit would then make a desk
    write fail with a conflict that the person cannot resolve from the Desk card.
  - **The check without the lock.** A close that commits between the check and the write would let a refused action through.
    The terms route already closes this gap.

**P11. Adding or removing a guest answers the desk's new version (R-D33; D33).**
- `POST …/guests` and `DELETE …/guests/{guestId}` already bump `service_desk.version` (§ API contracts). Each now answers the
  version **its own write produced**: `UPDATE … SET "version" = "version" + 1 … RETURNING "version"`, inside the write's
  transaction. Reading the desk again afterwards could return a colleague's later write instead.
- Each answer also carries `ETag: "<version>"`, as every versioned answer of projects-api does (`etag()`; the CORS setup in
  `src/index.ts` already exposes `ETag`).
- The Desk card keeps that version, so its next `PATCH` carries a current `If-Match` without reading the desk again. `DELETE`
  therefore answers `200 {version}` instead of `204`.
- Two managers who add at the same moment get two successive versions. The card that holds the older one gets
  `409 version_conflict` on its next `PATCH`, and that conflict is correct.
- *(Amended 2026-12-23, code review.)* When the answered version is more than one ahead of the version the card holds, somebody
  else changed the desk in between. The card then shows the guest change, keeps the version it had, and reads the desk again, so
  their change appears and a `PATCH` sent before that read is refused instead of overwriting it.
- *(Amended 2026-12-23, code review.)* Neither guest route takes `If-Match`. An add is a create. A removal names one entry and
  answers 404 `guest_not_listed` when it is no longer current, so it has nothing to overwrite. This is a recorded exception to ADR
  20261103-projects-tool-shape-and-authorization point 6.
- *Rejected:*
  - **Guest writes leaving the desk's version alone.** A second open page would never learn that the list changed. The user
    rejected this (D33).
  - **The card reading the desk again after each guest write.** It costs an extra `GET` and leaves a window where the card's
    `If-Match` is stale. The user rejected this too (D33).
  - **`204` with the `ETag` header only.** Everywhere else the card reads the version from the body (`DeskView.version`), and
    one source is simpler.

**P12. Adding an entry re-checks the desk under the desk row's lock (R-N3).**
- `desk_inactive` and `already_listed` are first checked before the transaction, without a lock, so an ordinary refusal costs
  no lock. On its own, that check lets a deactivation that commits between the check and the insert put an entry on a
  deactivated desk. That breaks the refusal this plan gives AC-2.1 (§ Decisions, the first reinterpretation).
- Inside the add's transaction, in this order:
  1. the project-row re-check: `SELECT "state" … FOR UPDATE`, 409 `project_not_open` (P10);
  2. the desk row: `SELECT "active" FROM "service_desk" WHERE "id" = $desk FOR UPDATE`. `active = false` → 409 `desk_inactive`,
     nothing written;
  3. the current entry, read again under that lock: a current entry → 409 `already_listed`. The primary key
     `(deskId, guestId)` is the backstop. A unique violation on insert, or a re-open (`UPDATE … WHERE "removedAt" IS NOT NULL`)
     that changes no row, also answers 409 `already_listed`;
  4. the entry written (inserted, or re-opened in place), then the version bump `UPDATE … RETURNING "version"` (P11), under the
     lock already held.
- **Why a deactivation and an add are ordered, although deactivation takes no project lock (P10).** Deactivation is a
  compare-and-set `UPDATE` on the same desk row, so it takes that row's lock. Whichever takes the desk row first goes first:
  - *Deactivation first.* The add's `FOR UPDATE` waits for it, then reads the committed row (under `READ COMMITTED`, a row
    lock that waited reads the row's latest version). The add answers 409 `desk_inactive`.
  - *Add first.* The deactivation's `UPDATE … WHERE "version" = $expected` waits, then is evaluated again against the row the
    add committed. The add bumped the version, so the update changes no row and answers 409 `version_conflict`. This is the
    conflict P11 expects for a card holding the older version. The entry went onto an active desk, and the manager's retry
    deactivates the desk with the entry on it (AC-1.8, AC-1.9).
- Two adds on one desk already queue on the project row, which each holds for its whole transaction; the second then sees the
  first's entry and answers `already_listed`.
- **Lock order.** Every desk write that takes both locks takes the project row first, then the desk row: reactivation, a
  default-assignee change, an add, and a remove (whose version bump locks the desk row). Activation takes the project row and
  then inserts the desk. Deactivation takes the desk row only. No write takes the desk row first and the project row second, so
  two desk writes cannot deadlock.
- **A remove arbitrates the same way.** Its entry update is conditional on `"removedAt" IS NULL`. When no row changes, it answers
  404 `guest_not_listed` and bumps nothing.
- *Rejected:*
  - **The check before the transaction only** (the approved text). A deactivation that commits between the check and the insert
    lets the entry through.
  - **Taking the project row in deactivation too.** It would put a lock on the one write P10 keeps free in every project state,
    and the desk row's lock already orders the two.
  - **Bumping the version first, `… WHERE "active" RETURNING "version"`, as lock and check in one statement.** Same effect, but
    `already_listed` would then be decided after the bump, out of the table's order. The explicit `FOR UPDATE` keeps the order.

**P13. The project page's task board is bounded, and each lane scrolls its own cards (R-D35; D35, AC-6.9 to AC-6.11).**

What the code is today (read on this branch):
- `operai-ui/src/board/Board.tsx`: a `DndContext` around `div.board` (`role="region"`) around `div.board-lanes` (a grid, one
  column per lane, `minmax(minLaneWidth, 1fr)` inline). Each lane is a droppable `<section class="board-lane">`, a flex
  column: `header.board-lane-header` (title, count, the lane's `header` node), then `ul.board-cards` or `p.board-empty`, then
  the lane's `footer` node(s) as direct children. The dragged card is drawn by `DragOverlay`.
- `operai-ui/src/styles/tokens.css` (`@layer components`, ~line 1233): `.board { overflow-x: auto }`; `.board-lanes` is a grid
  under the comment "Lanes stretch to the tallest one, so a card can be dropped on any lane at any scroll position";
  `.board-lane` has `min-height: 16rem`; nothing bounds a lane or its list.
- `projects-ui/src/components/TaskBoard.tsx` renders the same `Board` for the project page (`TasksCard`, `mode="project"`) and
  for My tasks (`MyTasksPage`, `mode="my"`). The Open lane's footer is "Load more" (`MoreOf`, only while more exist); the Done
  lane's header is the "last 30 days" note and its footer "Load more" and "Show older". crm-ui's `PipelineBoard` passes
  `minLaneWidth` only.

The change:
- **One library switch, no new component.** `Board` gains one optional prop, `bounded?: boolean`, default `false` (design.md
  leaves the name to the plan). With it the board's root carries a second class (`board board-bounded`); nothing else of the DOM
  changes. Without it every board is as today: the CRM pipeline (`crm-ui/src/components/PipelineBoard.tsx`, not edited) and My
  tasks.
- **What is bounded and scrolls: each lane's card list, `ul.board-cards`.** Its box is design.md's (S11): `max-height: <B>`, where
  `<B>` is **the bound design.md states** (S11 and D-10 state `min(34rem, 60vh)` as this is written, with the open question Q1),
  vertical scroll only, the focus-ring room, `scrollbar-gutter: stable` (open question Q2) and `scroll-padding-block`. The values
  are copied from S11 into `tokens.css` once and are not chosen here. The lane's title, count and `header` node sit above the
  list and its `footer` nodes ("Load more", "Show older") below it, outside the scroll box, so they stay in view whatever the
  list's scroll position (AC-6.10), with no sticky positioning and no wrapper element: a footer stays exactly what the app passed.
- **Why the list and not the lane** (design.md S11's reason, which this plan takes): a bound on the lane would leave the list
  whatever height a footer of 0, 1 or 2 buttons and an error line leaves, so lanes would show different numbers of cards; on the
  list, every lane shows the same number and needs no flex rule (`flex`, `min-height: 0`, `flex-shrink`) to share the lane's
  height. The board's height is then the tallest lane's header, list and footer: it **does not grow with the number of loaded
  cards** (AC-6.9). It changes only when a lane's header note or footer does: after Show older the Done lane loses its note and
  its button, and the board gets shorter. This is how "the board's height stays at the bound the design states" is read
  (§ Decisions).
- **"Lanes stretch to the tallest one" stays as it is.** The grid is unchanged, so a lane whose list is under the bound is as tall
  as its scrolling neighbour and takes a drop anywhere in it (AC-6.11). The tokens.css comment gains "(on a bounded board, the
  tallest is at most its header, the bound and its footer)".
- **The focus ring.** A card's ring (`outline: 2px`, `outline-offset: 2px`: 4 px beyond the card) would be clipped by the scroll
  box, which clips at its padding edge. design.md S11 gives the list `padding: 4px` and `margin: -4px` (cards unmoved), and
  `scroll-padding-block` so that a card focus scrolls into view stops inside the edge with its ring whole. Padding alone would
  not do: it only helps at the two ends of the list.
- **One more rule, no visual effect:** `.board-bounded .board-cards > li { flex-shrink: 0 }`. The list is a flex column with a
  bounded height; a card already keeps its content height through a flex item's automatic minimum, and this rule states it, so
  no engine squashes a card instead of scrolling.
- **No new motion and no trap.** No transition and no `scroll-behavior` are added, so the reduced-motion block (~line 2007) is
  unchanged. `overscroll-behavior` stays at its default: a wheel over a lane scrolls its list, then the page once the list is at
  its end, so the page below the board stays reachable with the pointer over it (AC-6.9, R22; design.md F10 step 4).
- **Drag (AC-6.11): what `@dnd-kit/core` 6.3.1 does with a list that scrolls** (read in its `dist/core.esm.js`):
  - The droppable is the lane `<section>`. A list's scroll does not move it, and collisions (`rectIntersection`, the default) are
    measured against the sections' boxes, so a drop lands on the lane whatever either list's scroll position.
  - The dragged card is drawn by `DragOverlay`, which is `position: fixed`: the list it leaves does not clip it. The source card
    stays in its list, dimmed.
  - Pointer auto-scroll acts on the scrollable ancestors of the droppable under the pointer
    (`useScrollableAncestors(overNode ?? activeNode)`): over a lane these are `.board` (sideways) and the page, never a list,
    which is a child of the section. Only before the first collision is computed are they the dragged card's own ancestors, its
    list included, so a card pressed near the top or bottom fifth of a scrolled list could scroll that list under it. A card is
    dropped on a lane, never at a position inside a list (the board is not sortable), so a list has no reason to scroll during a
    drag: `Board` passes `autoScroll={{ canScroll: canAutoScroll }}` to `DndContext`, where
    `canAutoScroll(element) = !element.classList.contains('board-cards')`. On an unbounded board a list is never a scroll container,
    so this changes nothing there (the CRM pipeline, My tasks). design.md S11's drag row says "dragging near a list's edge
    auto-scrolls it"; with this choice no list scrolls during a drag (§ Decisions; reported for design.md to align).
  - Keyboard: dnd-kit's `KeyboardSensor` turns auto-scroll off and scrolls an ancestor only along the axis of the arrow pressed,
    when that ancestor can scroll that way. `laneCoordinates` answers only ← and →, and a list never scrolls sideways
    (`overflow-x: hidden`), so a keyboard move is what it is today. A card is reached with Tab (focus scrolls its list), picked up
    with Space (dnd-kit's `scrollIntoViewIfNeeded` acts only when the card is outside the window), moved with ←/→ and dropped with
    Space. With focus on a card and no drag running, ↑/↓ and Page Up/Down scroll the list (the browser's default; design.md's
    accessibility row).
  - Moves without dragging: the drawer's buttons are unchanged. What AC-6.11 needs from the board is that every card can still be
    reached and opened; AC-6.10's scroll gives that (Tab, wheel), and the e2e proves it on the last card of a scrolled lane.
- **Only the project page passes it.** `TaskBoard` passes `bounded={mode === 'project'}`. `TasksCard`, `MyTasksPage` and
  `PipelineBoard` are not edited.
- **A deploy in either order is harmless by construction.** `Board`'s code is compiled by each remote (the `@operai/ui/board`
  alias, README § Board); its `.board*` rules come from the **live** shell's sheet. The bound is a class whose rules are all in
  `tokens.css`, with no inline style. A projects-ui live before its shell adds a class the sheet does not know: today's board. A
  shell live before projects-ui has rules nothing uses: today's board. The bounded board appears once both are live (§ Delivery
  order step 4).
- *Rejected:*
  - **A length prop written as an inline `max-height`**, the `minLaneWidth` shape. Against a shell that predates the rules, the
    list would be capped with no overflow rule, and its cards drawn over the lane's footer and the cards below the board.
  - **A length prop written as an inline custom property** (`style={{ '--board-list-height': … }}`, read by `tokens.css`).
    Harmless in either deploy order, but it would be the suite's first inline custom property (a cast around `CSSProperties`),
    and it puts design.md's value in the app instead of beside the rules that read it. One board needs a bound today; a second
    bound is a second class when a second board needs one.
  - **The bound on the lane** (`max-height` on `.board-lane`, the list taking what is left). The first shape this plan drew; it
    makes the number of cards in view vary with each lane's footer, and needs three flex rules (design.md S11's reason, taken).
  - **The whole board scrolling as one** (a fixed-height box around `Board` in `TasksCard`), **older done tasks in a separate
    paginated list**, **only a "Show fewer" button**: rejected by the user (D35).
  - **projects-ui styling the library's classes** (a Tailwind arbitrary variant on `TasksCard` reaching `.board-cards`):
    design-system.md forbids restyling a library component from an app, and AGENTS.md puts a pattern into the library, with a
    story and a test.
  - **Loading fewer cards, or a virtualised list**: either changes what a lane shows or how it loads, a non-goal (D35).
  - **Leaving dnd-kit's auto-scroll as it is**: see § Decisions; the exclusion costs one option and removes the one way a list can
    move under a card.

**P14. After an accepted move on the project page's board, the moved card is brought into view in its new lane, and a keyboard
drop leaves the focus on it (R-D37; D37, AC-6.12, AC-6.13; design.md F10 steps 7 to 13, S11, D-11).**

What the code is today (read on this branch):
- `operai-ui/src/board/Board.tsx`: `onDragEnd` calls `onMove(item, lane)` and says nothing of how the card was dropped. During a
  keyboard drag the card keeps the focus (the `KeyboardSensor`'s activator is the focused card), so at the drop dnd-kit's
  `RestoreFocus` finds it still there and does nothing (`@dnd-kit/core` 6.3.1, `dist/core.esm.js`).
- `projects-ui/src/components/TaskBoard.tsx`: `move` → `moveTask` → on success `onSaved(message)` and `lists.reload()`; on a
  refusal the banner and, for stale flags, `lists.reload()`. `TaskDrawer`'s `run` calls the same `moveTask` and on success
  `onWritten(message)`, which `TaskBoard` answers with its notice and `lists.reload()`; `onWritten` has no other caller.
- `projects-ui/src/hooks/useTaskLists.ts`: `reload` reads both lists again (every page loaded so far), marks each `refreshing` and
  keeps the cards on screen; each list lands on its own. Open and In progress are drawn from the `active` list, Done from the
  `done` list, and a task both lists hold is drawn in Done only.
- A card keeps its element while it stays in its lane (keyed by id). A card that changes lane is in another `ul`, so React
  unmounts it and mounts a new element, and a focus that was on it falls to the body: today's "focus lost after a keyboard drop".
- The server's order (`activities-api/src/tasks/tasks.routes.ts` `orderOf`): open and in-progress tasks by due date, empty last,
  then creation; done tasks by completion, newest first. A moved card may land anywhere in its lane; a completed one lands at the
  top of Done.

The change:
- **The library says how a card was dropped, and nothing else.** `onMove(item, lane, source)`, `source: 'pointer' | 'keyboard'`
  (new exported type `BoardMoveSource`), taken from the drag's `activatorEvent` by `moveSource` (a `KeyboardEvent` is
  `'keyboard'`, anything else `'pointer'`). No new prop, element or class. A caller that takes two parameters is unchanged:
  crm-ui's `PipelineBoard` passes the pipeline page's `move(deal, stage)` through, and it ignores a third argument (neither file
  is edited). design.md D-11 names this argument as the one library addition the plan may need; it is needed, because `TaskBoard`
  cannot tell the two drops apart from outside (`onMove` is called the same way for both).
- **`TaskBoard` keeps one pending reveal**, on the project page only (`mode === 'project'`): `{ id, lane, focus, listsKey }`, held in a
  ref, because it needs no render of its own (the re-read renders) and a state cleared from an effect is what
  `eslint-plugin-react-hooks` 7 (`set-state-in-effect`) refuses. It is written in the callback that calls `lists.reload()`, when a
  move is accepted:
  - a board move: `focus` is `source === 'keyboard'`;
  - the drawer's move action: `focus` is `false`; `TaskDrawer`'s `onWritten(message, movedTo)` now names the lane `run` moved the
    task to, and the id is the drawer's task's;
  - `listsKey` records the lists it was made for (Tickets only, Show older); a re-read of other lists is not the move's.
  - **The latest move wins** (design.md F10 step 13), counted by a ref: a board move takes the next number when it starts and
    drops any pending reveal; at its acceptance it writes its reveal only if no move started since. A drawer acceptance takes the
    next number as it lands. Two writes answered out of order thus reveal the later move, and a refused move leaves nothing
    pending, so neither a refusal nor its stale re-read scrolls or focuses anything (step 10).
- **It is applied once, at the first commit after the write where both lists are settled** (`status === 'ready'` and not
  `refreshing`), by a `useLayoutEffect` of `TaskBoard`, which runs after `Board` has drawn the new lanes and before paint, so the
  list is never seen at its old position. It looks the card up in its new lane (the lane's `section` by
  `${testIdBase}-lane-${lane}`, the card inside it by `${cardTestIdPrefix}-${id}`, comparing `dataset.testid` as `close()`
  already does), reveals it, focuses it when asked, and drops the pending reveal whether it found the card or not. *Settled*
  rather than *first drawn*: a lane is drawn from one list, but the Done de-duplication can still remove a card above the moved
  one when the other list lands; once both have landed nothing above it moves. The cost: the reveal waits for the slower of two
  parallel reads.
- **Dropped with no effect at all:** a list in error (the board shows its failure; the read that Retry makes reveals nothing); the
  lists changed (Tickets only, Show older); a newer move; the card not in its lane at that commit, because it is beyond the lane's
  loaded pages or was deleted or moved elsewhere meanwhile. Nothing scrolls, nothing is focused, no message, no error (design.md
  F10 step 11 and its Q5; § Proposed spec amendment).
- **The reveal scrolls the card's list, nothing else** (`src/lib/revealCard.ts` `revealInList(card, lane)`; design.md S11: not the
  page, not another lane's list, not the board sideways). The list is the card's nearest ancestor inside the lane's `section`
  whose computed `overflow-y` is `auto` or `scroll`: the card list on a bounded board. The helper names no library class. The new
  `scrollTop` comes from the pure `scrollTopToReveal`, over the two boxes and the list's computed `scroll-padding-top` and
  `scroll-padding-bottom` (S11's `8px`, read, never repeated in TypeScript): the card wholly inside the padded box → no change;
  above it → its top on the padded top; below it → its bottom on the padded bottom; taller than the box → its top on the padded
  top (F10 step 7). The value is assigned to `scrollTop`, which is instant because nothing sets `scroll-behavior` (S11 checked
  `auto`), so reduced motion needs nothing. A list at or under the bound has nothing to scroll. Against a shell that predates the
  `.board-bounded` rules the list is not a scroll container: the helper finds none and does nothing (R25 still holds).
- **The focus, after a keyboard drop only** (`focusMovedCard(card)`):
  - It is given only while `document.activeElement` is `null` or the body, which is where the remount left it if the person did
    nothing meanwhile. Anything else keeps it (the drawer opened with Enter before the re-read, a dialog, a field or another card
    the person moved to), and the card is only revealed: design.md D-11's guard. The guard's other half, "still on the old card",
    cannot occur at that commit, because the render that drew the card in its new lane unmounted the old element.
  - `card.focus({ preventScroll: true, focusVisible: true })`, after the reveal, so the browser's own focus scroll never moves the
    list away from the nearest edge.
  - If the card is then not wholly inside the window (a list whose lower part is under the window's edge), the page moves the least
    that shows it: `card.scrollIntoView({ block: 'nearest', inline: 'nearest' })`, which leaves the list, already right, as it is.
    The focus is never off screen (WCAG 2.4.11). This is the one case where the page may move, and only after a keyboard drop;
    design.md S11 says only the list moves, reasoning that the lane is on screen already (reported for design.md to align,
    § Decisions).
  - A pointer drop and the drawer set no focus. When the drawer closes, `close()` returns the focus to the card in its new lane, as
    today.
- **Nothing else changes.** My tasks: `TaskBoard` writes no reveal in `mode === 'my'`. The CRM pipeline: above. No string and no
  live region (design.md F10 step 12): the drop's announcement, the polite confirmation and the focused card's name already speak.
- *Rejected:*
  - **`scrollIntoView({ block: 'nearest' })` as the reveal.** It scrolls every scrolling ancestor: the page (behind an open drawer
    too, which locks the page against the wheel, not against a script) and the board sideways; S11 keeps them still. Its
    `container: 'nearest'` option would keep it to the list, but not every browser the suite runs on has it as this is written,
    and a browser ignores an option it does not know, so there it would quietly move the page.
  - **A `reveal` prop on `Board`** (the board finds, scrolls and focuses a card the app names). Generic and testable in the
    library, but a prop, a type, an effect and a story more than D37 needs, while only the app knows when a write was accepted and
    its re-read has landed: the prop would move the timing away from the code that owns it. design.md D-11 places it in
    `TaskBoard`. Revisit when a second board wants it; it then goes into the library (AGENTS.md: a pattern a second app needs).
  - **Revealing at the drop or at the write's answer.** The card is still in its old lane then (no optimistic move, F10 step 7).
  - **Revealing at the first commit that draws the card in its lane**: see *settled* above.
  - **Reading more pages until the card is found** (a card beyond "Load more"): it changes how a lane loads, a non-goal (D35).
  - **Focusing always**, without the guard: a slow re-read would take the focus from the drawer, a dialog or the next field.
  - **`focus()` with the browser's own scroll**: Chromium centres an element it has to scroll to, a bigger jump than needed in the
    list and on the page.
  - **Dropping a pending reveal only when a later move is accepted** (step 13's literal "latest accepted"): the stale re-read of a
    refused second move would then reveal the first card while the refusal banner shows, against step 10 (§ Decisions).
  - **Revealing on My tasks too**: more than D37, which is the project page's board.

### ADRs cited

- 20260703-jwt-resource-server-remote-jwks and 20260713-jwt-audience-claim-enforcement: the user-JWT routes are unchanged.
- 20260807-optimistic-concurrency-version-if-match-cas-amends-0004 and 20261103-projects-tool-shape-and-authorization: `If-Match` on desk writes, 403 `out_of_scope`.
- 20261110-activities-service-access-delegated-to-host: the guest is a `related` item of the host resolve, asked as the caller (no amendment in this plan; C4 in the portal plan amends it).
- 20261126-teams-live-in-auth-grant-nothing-…: `onProject` for the default assignee.
- 20261119-data-that-moves-…: CHECKs `NOT VALID` then `VALIDATE`; an applied migration is never edited.
- (R-D35) 20261031-shared-ui-library-consumed-as-source and 20261114-operai-ui-shared-singleton-provided-by-the-shell: the bound
  goes into the library, and its rules reach every remote through the live shell's sheet. 20261031-one-styling-dialect-token-utilities:
  no inline style and no colour for the bound; the rules are library classes in `tokens.css`.
- (R-D37) 20261031-shared-ui-library-consumed-as-source: the library gains one argument, not the reveal; the reveal is one app's
  behaviour until a second board needs it (P14).

### Predicted ADR paths (see § ADR candidates)

`docs/adr/20261221-a-guests-identity-lives-only-in-projects-api-and-other-services-hold-an-opaque-guest-id.md` (C3).

---

## Data model

### projects-api: migration `20261221120000_service_desk`

```prisma
model ServiceDesk {
  id                String    @id @default(cuid())
  projectId         String    @unique
  project           Project   @relation(fields: [projectId], references: [id], onDelete: Restrict)
  active            Boolean   @default(true)
  defaultAssigneeId String                       // auth user id; may leave the project (A16)
  version           Int       @default(1)
  activatedAt       DateTime  @default(now())    // last activation
  deactivatedAt     DateTime?                    // set while inactive, cleared on reactivation
  createdById       String
  createdAt         DateTime  @default(now())
  updatedAt         DateTime  @updatedAt
  entries           ServiceDeskEntry[]
  @@map("service_desk")
}

model DeskGuest {
  id        String    @id @default(cuid())
  email     String?   // lower-cased, trimmed; NULL once erased (erasure plan)
  erasedAt  DateTime?
  createdAt DateTime  @default(now())
  entries   ServiceDeskEntry[]
  @@map("desk_guest")
}
// SQL: CREATE UNIQUE INDEX desk_guest_email_key ON desk_guest (email) WHERE email IS NOT NULL;
//      CHECK desk_guest_erased_shape: ("email" IS NULL) = ("erasedAt" IS NOT NULL)
//      CHECK desk_guest_email_shape: email IS NULL OR (email = lower(btrim(email)) AND length(email) BETWEEN 3 AND 254)

model ServiceDeskEntry {
  deskId    String
  guestId   String
  name      String?   // ≤ 120 chars, trimmed; NULL when absent or erased
  addedById String
  addedAt   DateTime  @default(now())
  removedAt DateTime? // removed or erased; the row stays (AC-2.7, AC-2.9)
  desk      ServiceDesk @relation(fields: [deskId], references: [id], onDelete: Restrict)
  guest     DeskGuest   @relation(fields: [guestId], references: [id], onDelete: Restrict)
  @@id([deskId, guestId])
  @@index([guestId])
  @@map("service_desk_entry")
}
```

Notes:
- Every `ON DELETE` here is `Restrict`. A project is never deleted, so a desk is never deleted.
- The portal plan adds `guest_sign_in_code` and `guest_session` (FK to `desk_guest`), the webhook plan `desk_webhook_key` and
  `desk_webhook_ticket` (FK to `service_desk`), each in its own later migration. Neither alters these three tables.

### activities-api: migration `20261221120000_desk_tickets`

```sql
ALTER TABLE activity ADD COLUMN "ticketGuestId" TEXT;
ALTER TABLE activity ADD CONSTRAINT activity_ticket_shape CHECK (
  "ticketGuestId" IS NULL
  OR ("hostApp" = 'projects' AND "hostType" = 'project' AND type = 'task'
      AND length("ticketGuestId") BETWEEN 1 AND 64)) NOT VALID;
ALTER TABLE activity VALIDATE CONSTRAINT activity_ticket_shape;
CREATE INDEX activity_ticket_list ON activity ("hostId", "createdAt" DESC) WHERE "ticketGuestId" IS NOT NULL;

CREATE FUNCTION activity_ticket_mark_immutable() RETURNS trigger AS $$
BEGIN
  IF NEW."ticketGuestId" IS DISTINCT FROM OLD."ticketGuestId" THEN
    RAISE EXCEPTION 'activity_ticket_mark_immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER activity_ticket_mark_immutable BEFORE UPDATE ON activity
  FOR EACH ROW EXECUTE FUNCTION activity_ticket_mark_immutable();
```

Notes:
- A ticket a colleague opens keeps the colleague as author (AC-6.5). `authorUserId` stays `NOT NULL` in this plan. A null author
  (a ticket a guest or an application opened) and a guest uploader are introduced by the portal plan's migration
  `…_desk_ticket_authors`, which is where they first occur.
- An existing migration is never edited. The CHECK uses `NOT VALID` then `VALIDATE` (ADR 20261119 data-move rule).

---

## API contracts

All errors are RFC 7807 with `code`. Request bodies are strict, so an unknown member is a validation error. projects-api answers
validation errors with **400 `validation_failed`**, and activities-api with **422** (each service's `validationHook`, unchanged).
Dates are ISO 8601.

### projects-api: desk management (user JWT; `projects:access` to read, `project:manage` for the entity to write)

```
GET    /projects/{id}/desk                       → 200 DeskView (ETag "<version>") | 404 desk_not_found | 404 project_not_found
POST   /projects/{id}/desk                       {defaultAssigneeId}                → 201 DeskView (ETag "<version>")
PATCH  /projects/{id}/desk         If-Match      {active?: boolean, defaultAssigneeId?: string} (≥ 1 member) → 200 DeskView (ETag "<version>")
POST   /projects/{id}/desk/guests                {email, name?}                     → 201 GuestAdded (ETag "<version>")      R-D33
DELETE /projects/{id}/desk/guests/{guestId}                                         → 200 GuestRemoved (ETag "<version>")    R-D33, was 204
```

```ts
type DeskView = {
  id: string; projectId: string; active: boolean;
  activatedAt: string; deactivatedAt: string | null;
  defaultAssignee: { id: string; name: string | null; onProject: boolean | null };   // AC-1.6
  guests: DeskEntry[];                         // current entries only, sorted by label (removed/erased are not listed)
  version: number;
  may: { manage: boolean };
};
type DeskEntry = { guestId: string; email: string; name: string | null; addedAt: string };
type GuestAdded = { entry: DeskEntry; version: number };     // R-D33: the desk's version after this add
type GuestRemoved = { version: number };                     // R-D33: the desk's version after this removal

// R-D32: any desk write except deactivation, on a closed or cancelled project (P10)
type ProjectNotOpen = {
  type: string; title: string; status: 409; detail: string; instance: string;
  code: "project_not_open"; state: "closed" | "cancelled";
};
```

R-D33: every desk answer that carries the desk's version also sets `ETag: "<version>"` (projects-api's `etag()`). The value is
the `version` in the body.

The portal plan adds `accessEmail` to the `POST …/guests` answer, beside `entry` and `version` (R-D33). The webhook plan adds the key member to `DeskView` and three key
routes. Both additions are additive response members, read only by the projects-ui of the same plan.

R-D32 rewrites this table so that each row gives the full order. Two things are new:
- `409 project_not_open` (P10).
- The strict body comes before anything the handler decides. projects-api's route schema refuses it (`validationHook`) before
  the handler reads anything, so `400 validation_failed` can never come after a `409`, as the earlier table suggested.

**R-N2: the common start follows the code.** Each desk write is declared as the terms routes are
(`middleware: [...authorized, requireCapability(PROJECT_MANAGE)]`, `src/terms/terms.routes.ts`). `@hono/zod-openapi` runs a
route's middleware before its validators (`this.on(method, path, ...middleware, ...validators, handler)`). So the capability
check comes before the body, and only the entity check sits in the handler. The earlier text put `forbidden` after the body
and the 404. Every write starts with, in order:
1. the guard stack `authorized`: 401 (no valid JWT); 503 `authz_unavailable` (auth cannot say); 403 `forbidden` without
   `projects:access`;
2. 403 `forbidden` when the caller holds `project:manage` for no entity (`requireCapability`, before the body is read);
3. 400 `validation_failed` (the path and the body; a `DELETE` has no body);
4. `PATCH` only: 428 `precondition_required` (`requireIfMatch`, before any read, as in `loadForWrite`);
5. 404 `project_not_found`. The desk routes give this 404 a code; projects-api's shared `notFound` carries none;
6. 403 `out_of_scope` when the caller's `project:manage` does not cover the project's entity (`assertCanManage`, in the
   handler; it answers `forbidden` if the grant covers no entity at all).

Each of them changes nothing (AC-1.3). Each route then continues as follows.

| Route | Then, in order |
|---|---|
| `POST desk` | 409 `desk_exists`; 422 `internal_project` (AC-1.4); 409 `project_not_open` (closed or cancelled, AC-1.1; R-D32: was `project_closed`); 422 `assignee_not_on_project`; 503 `teams_unavailable`. In the transaction: the project-row re-check (409 `project_not_open`), then the unique `projectId` (409 `desk_exists`) |
| `PATCH desk` | (428 `precondition_required` is step 4 above, R-N2.) After step 6: 404 `desk_not_found`; **409 `project_not_open` when the project is closed or cancelled and the body is anything other than exactly `{active: false}`** (R-D32, AC-1.10); 409 `version_conflict`; and only with `defaultAssigneeId`, 422 `assignee_not_on_project` and 503 `teams_unavailable`. In the transaction, except for a deactivation: the project-row re-check (409 `project_not_open`), then the compare-and-set on the desk's `version` (409 `version_conflict`). Deactivating is allowed whatever the project's state (AC-1.11). Reactivating is not (R-D32: the earlier "deactivate and reactivate are allowed whatever the project's state" is withdrawn) |
| `POST guests` | 404 `desk_not_found`; **409 `project_not_open`** (R-D32, AC-1.10); 409 `desk_inactive`; 422 `domain_not_allowed` (AC-2.2); 409 `already_listed` (current entry, compared ignoring case, AC-2.3). In the transaction (R-N3, P12): the project-row re-check (409 `project_not_open`); the desk row `FOR UPDATE` and `active` re-checked (409 `desk_inactive`); the current entry read again under that lock (409 `already_listed`; the primary key `(deskId, guestId)` is the backstop). A removed entry is re-opened in place (same guest id, `removedAt` cleared) |
| `DELETE guests/{guestId}` | 404 `desk_not_found`; **409 `project_not_open`** (R-D32, AC-1.10); 404 `guest_not_listed` (no current entry). In the transaction: the project-row re-check (409 `project_not_open`), then the entry update conditional on `removedAt IS NULL`, where no row changed is 404 `guest_not_listed` with nothing bumped (R-N3, P12) |

Why `project_not_open` comes where it does (R-D32):
- **After authorization**, so the order of AC-1.3 holds.
- **Before `version_conflict`.** No retry can succeed while the project stays closed, so a stale page is not sent through a
  reload only to be refused afterwards. The transaction runs its checks in the same order: project-row re-check, then
  compare-and-set. Closing a project does not change the desk's `version`, so a card loaded before the close still holds a
  current one, and this 409 is what such a card receives.
- **Before `desk_inactive`.** The remedy that `desk_inactive` implies, reactivating, is itself refused on such a project.
- **Before `guest_not_listed`.** It is the more general fact, and on a closed project the answer then says nothing about whether
  a given guest id is on the list.

Each write that changes `service_desk` bumps `version`, including adding and removing entries. The ETag then tells a second open
page that the list changed. A guest write answers the version it produced (R-D33, P11). A refused write bumps nothing (R-D32). Re-adding an address uses `INSERT … ON CONFLICT (email) WHERE email IS NOT NULL DO NOTHING RETURNING`, so an
address whose guest was erased becomes a new guest (the erasure plan's AC-9.4 relies on it).

### projects-api: `POST /activity-host/v1/resolve` (existing; for activities-api)

The request's `related` is now read (today ignored, `activity-host.test.ts` "ignores `related`"). Guest ids asked in
`related.guest` are answered, one item per asked project whose desk has an entry for the guest (R-N1, below), as:

```ts
related: [{ type: "guest", id, parentId, label: string, href: null,
            guest: { state: "listed" | "removed" | "erased", name: string | null, email: string | null } }]
```

- `listed` means a current entry on the project's **active** desk.
- `removed` means the entry was removed, or the desk is inactive.
- `erased` means the guest was erased: `label: ""`, name and email null. Set only once the erasure plan ships.
- An id with no entry on that project's desk is omitted. activities-api treats it as unknown.
- `label` is the entry's name on that project's desk, else the guest's email (AC-2.9).

On the wire (R-N1), the request names no parent for a related id. It is
`{entityType: "project", ids: [<projectId>, …], related: {guest: [<guestId>, …]}}`, as for the CRM's contacts and deals
(projects-api's resolve schema: `related: z.record(z.string(), z.array(IdSchema).max(100))`). projects-api answers one item per
asked guest and asked project whose desk has an entry for that guest. A guest on two asked projects is therefore two items with
the same `id` and two `parentId`s, in one answer.

### activities-api: changes to user routes (user JWT; unchanged access model)

- `POST /activities` gains optional `ticketOwnerGuestId: string` (1..64).
  - Allowed only with `projectId` and `type: "task"`, else 422 `field_not_allowed`.
  - activities-api asks the guest under the project in the resolve (`ids: [projectId]`, `related: {guest: [id]}`). It requires
    the item whose `parentId` is that project to have `guest.state === "listed"`, else 422 `guest_not_on_desk` and nothing is
    written (AC-6.5). R-N1: the item is picked by project, never by guest id alone.
  - A host that cannot answer gives 503 `host_unavailable`.
- `PATCH /activities/{id}` is unchanged and strict. `ticketOwnerGuestId` is not a member, so 422 (AC-6.6). The trigger is the
  second wall.
- `GET /tasks` and `GET /activities` gain `ticket=only` (A13, AC-6.2).
- `ActivityView` gains
  `ticket: { owner: { guestId: string, state: "listed"|"removed"|"erased"|"unknown", name: string|null, email: string|null } } | null`
  (AC-6.1, AC-6.3). The `author` and `FileView` changes for guest-opened tickets are in the portal plan.

**The lookup by id withholds the owner's name and email (R-D34; ledger D34).**
- `GET /activities?ids=` (`listByIds` in `src/activities/activities.routes.ts`) is the list that hours-api
  (`listActivitiesByIds`) and meetings-api (`src/calendar/originTask.ts`) call with the person's JWT, to check that a pointer
  still names an activity the person reads. There, every ticket answers `ticket.owner` as
  `{ guestId, state, name: null, email: null }`.
- The board, the drawer and the task reads keep both: `GET /tasks`, `GET /activities?projectId=` and the answer of every
  write, `PATCH /activities/{id}` included. *Correction (2026-12-22):* the approved text also named `GET /activities/{id}`,
  which activities-api does not have (its `/activities/{id}` routes are `PATCH` and `DELETE`); the drawer shows a task from
  the board's lists. `?companyId=`, `?contactId=` and `?dealId=` (hours-api's other call) list CRM activities, which are
  never tickets (CHECK `activity_ticket_shape`).
- How: `listByIds` calls `toViews(c, rows, session, { ticketOwner: "id_and_state" })`, and every other caller keeps the default
  `"full"`. In that mode the view builder writes `name: null` and `email: null` as literals and never reads them from the host's
  answer, so no field can carry them by accident.
- The host is still asked about the guest in that mode. `state` is the owner's answer, and D34 keeps it. The guest ids go in
  the resolve call that `listByIds` already makes to confirm each row's project (`session.load(host, projectIds, related)`),
  so no call or round is added (`LIST_HOST_ROUNDS` unchanged). The name and email reach activities-api, which ADR 20261221 point 2
  lets render them for the request, and go no further (§ Decisions).
- The schema does not change (`name` and `email` are already nullable), so neither hours-api nor meetings-api changes.
  ADR 20261221 point 3, "No other service receives a guest's address or name", holds as written.

**The guest's key carries its project everywhere (R-N1; R3).** One guest id under two projects carries two entry names, and
one resolve answer can hold both (§ the resolve, above). So the key is `type/parentId/id` (today `type/id`) in each of the three
places that merge or remember `related` items:
- `src/hosts/client.ts` `resolve()`, which merges the items of a resolve's calls into one map (``related.set(`${item.type}/${item.id}`, item)``,
  ~line 248). Keyed without the parent, the second project's item overwrites the first's, inside one answer.
- `src/activities/access.ts` `HostSession`'s `related` map. `relatedOf(type, id, parentId)` looks up `type/id` today, then
  compares the parent, so it misses the other project's item.
- `src/activities/access.ts` `askedRelated`. An id counts as asked per (parent, id), marked for every entity id the call
  asked. Today a guest asked under project A is not asked again under project B later in the same request, so its owner on B
  reads `unknown`. For the CRM nothing observable changes, because a contact or deal is asked with its own company;
  `LIST_HOST_ROUNDS` and `src/activities/hostRounds.test.ts` stay as they are.

`src/hosts/registry.ts`: the projects host gets `relatedTypes: ["guest"]`, `RelatedType` gains `"guest"`, and `HostRelated` gains
the optional `guest` object. The `wireRelated` schema in `src/hosts/client.ts` becomes a union on `type`: `contact` and `deal`
keep `href: z.string()`; `guest` has `href: z.null()` (a guest has no page in Operai) and the `guest` object. In `resolveCall`,
the `isSuitePath(item.href)` check (~line 186) runs before the type filter. It now applies to contacts and deals only, so a guest
item, whose `href` is `null` by the schema, never reaches it, and a contact or deal with a bad path still fails the whole answer,
exactly as today. A guest item with a string `href`, or a contact with `null`, does not parse, and the resolve is `unavailable`
(fail closed).

Consumers: `projects-ui/src/lib/activitiesApi.ts` types (`ticket`). crm-ui is unaffected: a CRM activity is never a ticket (CHECK).

### @operai/ui: `Board` and its classes (R-D35; P13)

Library contract, consumed by `projects-ui/src/components/TaskBoard.tsx` (and compiled, unchanged in behaviour, by crm-ui):

```ts
// operai-ui/src/board/Board.tsx: every existing member of BoardProps is unchanged
export type BoardProps<T, L extends string> = {
  // …
  /**
   * Each lane's card list no taller than the board's bound (tokens.css `.board-bounded`): the list scrolls while the
   * lane's title, count, header and footer stay in view. Default `false`: lanes grow with their cards.
   */
  bounded?: boolean
}

/** No list of cards scrolls during a pointer drag: a card is dropped on a lane, never placed inside a list. */
export function canAutoScroll(element: Element): boolean // !element.classList.contains('board-cards')

// in Board's render:
// <DndContext … autoScroll={{ canScroll: canAutoScroll }}>
//   <div className={bounded ? 'board board-bounded' : 'board'} role="region" aria-label={copy.label} data-testid={testId}>
```

`canAutoScroll` is exported from `Board.tsx` for its test, like `laneCoordinates`, and not added to the `@operai/ui/board` entry.

```css
/* operai-ui/src/styles/tokens.css, @layer components, beside the existing .board rules.
   Every value marked S11 is design.md's (§ S11, "The box"); a change there is a change here, nowhere else. */

/* Lanes stretch to the tallest one (on a bounded board, the tallest is at most its header, the bound and its footer), so a
   card can be dropped on any lane at any scroll position. */
.board-lanes { /* unchanged */ }

/* A bounded board (`bounded`; the project page's tasks): each lane's card list is at most the bound and scrolls; the
   lane's title, count, header and footer sit outside it and stay in view. */
.board-bounded .board-cards {
  max-height: <B>;               /* S11: the bound design.md states */
  overflow-x: hidden;            /* S11 */
  overflow-y: auto;              /* S11 */
  /* A card's focus ring reaches 4px beyond it and the scroll box clips it: room on every side, cards unmoved. */
  margin: -4px;                  /* S11 */
  padding: 4px;                  /* S11 */
  scrollbar-gutter: stable;      /* S11, open question Q2 */
  scroll-padding-block: <S11>;   /* S11 (8px as written) */
}

.board-bounded .board-cards > li {
  flex-shrink: 0;                /* the plan's: a card is never squashed instead of scrolled */
}
```

No token, colour, utility or transition is added. Copy: none (the lanes' strings are the app's, unchanged).

**design-system.md § Board** (written by the task that changes the library), one bullet added after "A card is one tab stop…":

> - **Bounded** (`bounded`), for a board with page sections below it: each lane's card list is at most the board's bound
>   (`.board-bounded` in tokens.css; the value the feature's design states) and scrolls, while the lane's title, count, header
>   and footer stay in view outside it; lanes still stretch to the tallest one, so a card drops anywhere in a lane, and no list
>   scrolls during a drag. Without it lanes grow with their cards (the CRM pipeline, My tasks). An app never puts a board in a
>   fixed-height box of its own: the page scrolls past a board, a lane scrolls its cards.

and the last sentence of the Keyboard bullet becomes "A narrow screen scrolls the board sideways, never the page; on a bounded
board, Tab to a card scrolls its list to it." **README.md § Board**: "Its classes (`.board*`, `.board-bounded` included) are in
`tokens.css`…" and "Today's consumers: crm-ui (the pipeline) and projects-ui (the tasks of a project, `bounded`; My tasks)."

**(R-D37; P14) How a card was dropped.** Every other member is as above:

```ts
// operai-ui/src/board/Board.tsx
/** How a card was dropped: dragged with the pointer, or with Space, the arrows and Space. */
export type BoardMoveSource = 'pointer' | 'keyboard'

// BoardProps<T, L>: `onMove` gains its third parameter (a two-parameter callback is still assignable)
  /** A card was dropped in another lane that accepts it, and how. The board moves nothing itself: the app writes. */
  onMove?: (item: T, lane: L, source: BoardMoveSource) => void

/** The drag's activator event → how the card was dropped (`KeyboardEvent` → 'keyboard'; anything else, null included → 'pointer'). */
export function moveSource(activatorEvent: Event | null): BoardMoveSource

// in onDragEnd, unchanged but for the argument:
//   onMove?.(item, target, moveSource(event.activatorEvent))
```

`BoardMoveSource` joins the type exports of `src/board.ts` (`@operai/ui/board`); `moveSource` is exported from `Board.tsx` for its
test only, like `canAutoScroll`. design-system.md § Board, in the bullet that says the board only reports the drop: "`onMove` also
says how the card was dropped (`'pointer'` or `'keyboard'`), so an app that brings the moved card into view after its write can
focus it after a keyboard drop."

### projects-ui: the moved card brought into view (R-D37; P14)

Internal to projects-ui; no request, answer or string changes.

```ts
// src/components/TaskDrawer.tsx: the one changed prop
  /** A move was accepted (Start, Stop, Mark done, Mark not done): confirm it here; the board reveals the card in `movedTo` and reads its lists again. */
  onWritten: (message: string, movedTo: TaskLane) => void

// src/components/TaskBoard.tsx (internal)
type PendingReveal = {
  id: string
  lane: TaskLane
  /** A keyboard drop: focus the card once revealed (AC-6.13). */
  focus: boolean
  /** The lists it was made for: `${ticketsOnly}/${lists.olderDone}`; other lists drop it. */
  listsKey: string
}
// const pending = useRef<PendingReveal | null>(null); const moves = useRef(0)
// move(task, lane, source): const n = ++moves.current; pending.current = null; moveTask(…).then(message => {
//   if (mode === 'project' && n === moves.current) pending.current = { id: task.id, lane, focus: source === 'keyboard', listsKey }
//   onSaved(message); lists.reload() }, …unchanged)
// drawer onWritten(message, movedTo): moves.current += 1; pending.current = mode === 'project' ? { id: openTask.id, lane: movedTo, focus: false, listsKey } : null; …unchanged
// useLayoutEffect (every commit): settled = both lists 'ready' and not refreshing
//   pending null → nothing; a list failed, or `listsKey` differs → drop; not settled → wait;
//   settled → card = lane section's card (dataset.testid) ; if card: revealInList(card, laneSection); if focus: focusMovedCard(card); drop.

// src/lib/revealCard.ts (new)
export type Box = { top: number; bottom: number }
/** The list's new scrollTop so that `card` is wholly inside its visible box less the scroll padding, or null when it already is. Pure. */
export function scrollTopToReveal(
  list: { top: number; clientTop: number; clientHeight: number; scrollTop: number; paddingTop: number; paddingBottom: number },
  card: Box,
): number | null
/** Scrolls the card's nearest vertically scrolling ancestor inside `within` (the lane) so the whole card shows; moves nothing else. */
export function revealInList(card: HTMLElement, within: HTMLElement): void
/** Focuses the card if the focus is nowhere (null or the body); if the card is then not wholly in the window, scrolls the page the least that shows it. */
export function focusMovedCard(card: HTMLElement): void
```

`scrollTopToReveal`, with `viewTop = top + clientTop + paddingTop` and `viewBottom = top + clientTop + clientHeight - paddingBottom`:
`null` when `card.top >= viewTop && card.bottom <= viewBottom`; `scrollTop + (card.top - viewTop)` when the card is above or taller
than `viewBottom - viewTop`; otherwise `scrollTop + (card.bottom - viewBottom)`. The paddings are the list's computed
`scroll-padding-top` and `scroll-padding-bottom` (`parseFloat`, `auto` read as 0).

### Environment (secrets only in each service's uncommitted dotenv file; `.envrc` holds `op read` references only)

| Service | Variable | Rule |
|---|---|---|
| projects-api | `ALLOWED_SIGNUP_DOMAINS` | Required at start (projects-api's `src/lib/env.ts`). Same value as auth's. Not a secret |

**How env-doctor enforces it (R-B3).** Three entries in `tools/env-doctor/`, because each catches a different mistake:
- `manifest.ts` `REQUIRED_KEYS["projects-api"]` gains `ALLOWED_SIGNUP_DOMAINS`. A missing value on projects-api is then an
  error, in production and locally, as it already is for auth.
- `templates/production/projects-api.env` gains `ALLOWED_SIGNUP_DOMAINS=welld.ch,welld.it`, the literal that
  `templates/production/auth.env` carries. The form must match: a literal on one side and a `${{shared.…}}` reference on the
  other makes `checkSharedVars` warn that it cannot compare them offline.
- `manifest.ts` `SHARED_VARS` gains `{ name: "ALLOWED_SIGNUP_DOMAINS", services: ["auth", "projects-api"] }`, so two different
  values are an error. It would not catch a missing value: `checkSharedVars` skips a variable that fewer than two services
  carry (`check.ts:141-145`, "missing is caught by Layer A"). That is the `REQUIRED_KEYS` entry's job.
- The reserved-test-domain check (`checkSignupDomains`, Layer B9) reads auth's value only. The equality carries it to
  projects-api.

---

## UI surface

**projects-ui** (loads `operai-ui/docs/building-pages.md` and `design-system.md` first; strings en + `it: typeof en`):
- **Desk card** on `ProjectDetailPage`, beside TeamCard and TasksCard:
  - Activate (FormDialog; default assignee picker over the project's people, PM proposed, AC-1.2).
  - State and Deactivate/Reactivate (ConfirmDialog).
  - Default assignee, with a warning Banner when `onProject === false` (AC-1.6).
  - Guest list with Add (email, optional name) and Remove; each entry shows its name, else its email (AC-2.9).
  - An internal project shows no Activate (AC-1.4).
  - Write controls follow `/scope` `manage`.
  - **R-D32:** on a closed or cancelled project, the only control the card offers is **Deactivate**, on an active desk.
    Reactivate, Change (the default assignee), Add guest and Remove are not offered, and the status shows the closed note.
    If the project closed while the card was open, a `409 project_not_open` shows an alert and the card reads the project and
    the desk again. The design maps this refusal by its wire code, which is `project_not_open` (P10), not `project_closed`.
  - **R-D33:** after Add or Remove, the card takes the desk's `version` from the answer instead of reading the desk again.
  - The key panel is added by the webhook plan, the access-email failure message by the portal plan.
- **Ticket mark:**
  - `StatusBadge`-style "Ticket" badge on TaskCard (board), TaskDrawer, TasksCard rows and My tasks rows (AC-6.1).
  - The drawer shows the owner: name, else email (AC-6.3, AC-2.9), or "Former guest" for the `erased` state (the label exists
    from this plan, because the contract has the state; the erasure plan proves it, AC-9.2).
- **Board filter:** "Tickets only" toggle, `ticket=only` (AC-6.2).
- **TaskFormDialog:**
  - when the project has an active desk, an optional "Ticket for" picker over the desk's current entries (AC-6.5);
  - when a ticket is edited, the picker is read-only (AC-6.6).
- **Task board on the project page (R-D35; AC-6.9 to AC-6.11, P13; design.md F10, S11):** the Tasks card's board is bounded
  (`Board` `bounded`). Each lane's card list is at most the bound design.md states and scrolls; the lane's title, count, header
  note ("last 30 days") and footer ("Load more", "Show older") stay in view, and the page scrolls past the board to the Meetings
  card and what follows. My tasks keeps a board that grows with its cards. What a lane shows and how it loads are unchanged. No
  new copy.
- **A moved card stays in sight (R-D37; AC-6.12, AC-6.13, P14; design.md F10 steps 7 to 13, S11, D-11):** after a move the server
  accepted (a pointer drag, a keyboard drag or the drawer's Start, Stop, Mark done or Mark not done), once the re-read draws the card
  in its new lane, that lane's list scrolls, instantly and only as far as needed, until the whole card is inside it; after a keyboard
  drop the card then has the focus, unless the person has already moved it elsewhere. A refused move, a card the re-read does not
  draw there and any other re-read do nothing. Project page only; no new copy, string or live region.

---

## Test strategy

**Scratch databases, never the dev ones.**
- projects-api forces `projects_test` (`src/test-support/env.ts`).
- activities-api forces `activities_test`.
- A root `bun test <filter>` is never used.
- Every DB-backed test file this plan adds asserts at load that the database name ends in `_test` (a small guard added where
  missing).
- The e2e runs against the dev stack, as every journey in `shell/e2e` does, and creates its own projects, desks and guests with
  `E2E …` names.

**Levels:**
- **unit:** pure functions (domain matcher, label rule).
- **integration:** Hono app + real Postgres `_test` + stubbed peers.
  - projects-api stubs auth (teams, authz) with in-process fakes that record calls.
  - activities-api uses the existing host stub with a projects host answering `related` guest.
- **contract:** byte-identical shared copies through `scripts/check-shared-copies.ts`.
- **component:** vitest + Testing Library in projects-ui.
- **e2e:** `shell/e2e/service-desk.spec.ts` covers the Operai side, and (R-D35) the bounded board in a `test.describe` of its
  own, on its own seeded project (§ Decisions); (R-D37) the moved card's reveal and focus are checks of the same block.

| AC | Level | Test file : what proves it |
|---|---|---|
| AC-1.1 | integration + e2e | `projects-api/src/desk/desk.routes.test.ts`: POST desk on client project → 201 active, assignee stored; (R-D32) closed and cancelled → 409 `project_not_open` with `state` and no desk row, also when the project is closed between the check and the insert (the held-lock pattern of `terms.test.ts`); `service-desk.spec.ts`: activate from the card |
| AC-1.2 | component | `projects-ui/src/components/DeskCard.test.tsx`: activate dialog preselects `projectManagerId` |
| AC-1.3 | integration | `desk.routes.test.ts`: each desk write (activate, deactivate, reactivate, change default assignee, add entry, remove entry) without `project:manage` → 403 `forbidden`, other entity → 403 `out_of_scope`; desk row, `version` and entries unchanged. (R-N2) The order the code runs: without `project:manage` for any entity, an invalid body → 403 `forbidden`, not 400 (the route's `requireCapability` runs before its validator); with `project:manage` for the other entity only, an invalid body → 400 `validation_failed` and a valid one → 403 `out_of_scope` (decided in the handler, after the 404). (The key writes are the webhook plan's AC-7.13) |
| AC-1.4 | integration + component | `desk.routes.test.ts`: internal project → 422 `internal_project`; `DeskCard.test.tsx`: no Activate |
| AC-1.5 | integration | `desk.routes.test.ts`: PATCH `defaultAssigneeId` to someone on the project → 200, stored, GET shows the new one; the PATCH makes no outbound write (tickets already open keep their assignee). "Tickets opened afterwards go to the new one" is proven where a desk opens tickets: the portal plan's AC-5.4 row and the webhook plan's AC-7.2 row (see § Proposed spec amendment) |
| AC-1.6 | integration + component | `desk.routes.test.ts`: assignee removed from team → GET shows `onProject:false`, stored id kept, `teams` down → `null`; `DeskCard.test.tsx`: banner. (The annotation, that nobody can pick another on a closed or cancelled project, is the AC-1.10 row's `defaultAssigneeId` test) |
| AC-1.8 | integration | `desk.routes.test.ts`: deactivate changes only the desk row and makes no outbound call; `activities-api/src/activities/view.ticket.test.ts`: host answers `removed` (inactive desk) → ticket still listed on the board with its mark, owner label and fields unchanged |
| AC-1.9 | integration | `desk.routes.test.ts`: deactivate then reactivate → the same current entries; the resolve answers them `listed` again. (The guest side is the portal plan's AC-3.1 and AC-3.8 rows, on a reactivated desk) |
| AC-1.10 | integration + component | (R-D32) `desk.routes.test.ts` and `desk.guests.test.ts`, `it.each` over `closed` and `cancelled`. **One test per refused action**, each answering 409 `project_not_open` with `state`, with the desk row, `version` and entries unchanged: (1) reactivate, `PATCH {active:true}` on a deactivated desk; (2) change the default assignee, `PATCH {defaultAssigneeId}` to someone on the project, which also makes no teams read; (3) add an entry, `POST …/guests`; (4) remove an entry, `DELETE …/guests/{guestId}`. **Order:** a stale `If-Match` on a closed project → `project_not_open`, not `version_conflict`; an add on a closed project's deactivated desk → `project_not_open`, not `desk_inactive`; a person without `project:manage` → 403 first (AC-1.3); a mixed `{active:false, defaultAssigneeId}` → 409 with nothing changed. **Race:** a close holding the project row between the check and the write → 409 with nothing changed (the `terms.test.ts` pattern), for the add and for the reactivation. **Reopen:** after `closed → active`, the same four writes succeed. `DeskCard.test.tsx`: on a closed project only Deactivate is offered; a 409 `project_not_open` shows the alert and the card reads the desk again |
| AC-1.11 | integration + component | (R-D32) `desk.routes.test.ts`, `it.each` over `closed` and `cancelled`: on an active desk, `PATCH {active:false}` with a current `If-Match` → 200 `active:false` and `version` + 1, with no teams read; the `PATCH {active:true}` that follows → 409 `project_not_open`. `DeskCard.test.tsx`: Deactivate is offered on a closed project's active desk |
| AC-1.12 | integration | (P12, R-N3) `desk.guests.test.ts`: add on a deactivated desk → 409 `desk_inactive`, nothing written; the race with a deactivation holding the desk row → the same; a removal on a deactivated desk of an open project → 200. `activity-host.test.ts`: every entry of an inactive desk is answered `removed`; `activities.ticketOwner.test.ts`: an owner who is `removed` → 422 `guest_not_on_desk`, no activity written |
| AC-2.1 | integration + e2e | `desk.guests.test.ts`: add with and without name → 201; add on a deactivated desk → 409 `desk_inactive`. (R-N3, P12) **Races**, with the held-lock pattern of `terms.test.ts`: (a) a transaction holds the desk row `FOR UPDATE`, sets `active = false` and commits only after the add has started → the add answers 409 `desk_inactive`, no entry row, the desk's `version` is the deactivation's; (b) a transaction holds the desk row and bumps its `version`, as an add does, and commits after a deactivation carrying the earlier `If-Match` has started → the deactivation answers 409 `version_conflict` and the desk stays active; (c) two concurrent adds of one address → one 201, one 409 `already_listed`, one entry. `service-desk.spec.ts` adds an entry |
| AC-2.2 | unit + integration | `projects-api/src/desk/domain.test.ts` (exact match, case, subdomain allowed); `desk.guests.test.ts`: welld.ch → 422 `domain_not_allowed` |
| AC-2.3 | integration | `desk.guests.test.ts`: `A@X.com` then `a@x.com` → 409 `already_listed` |
| AC-2.7 | integration | `desk.guests.test.ts`: removal writes only `removedAt` and makes no outbound call; the resolve answers the removed guest `state: removed` with the entry's name as label; `view.ticket.test.ts`: the removed owner's ticket unchanged |
| AC-2.9 | unit + integration + component | `projects-api/src/desk/ownerLabel.test.ts` (name, else email; erased → former); `desk.guests.test.ts`: resolve `label`; `projects-ui/src/components/TaskDrawer.ticket.test.tsx`; `DeskCard.test.tsx`: list entry label |
| AC-6.1 | integration + component + e2e | `activities-api/src/activities/view.ticket.test.ts`: `ticket` set on board and `/tasks?assignee=me`; `TaskCard.test.tsx` badge; `service-desk.spec.ts`: ticket on board and in My tasks |
| AC-6.2 | integration + component | `activities-api/src/tasks/tasks.routes.test.ts`: `ticket=only`; `TaskBoard.test.tsx` toggle |
| AC-6.3 | integration + component | `view.ticket.test.ts`, through the real host client and the HTTP host stub (`src/test-support/hosts.ts`), never a stubbed `HostSession`: the owner comes from the host's `related`. (R-N1, R3) One guest listed on two projects under two names, with a ticket on each, read in ONE request (`GET /tasks?assignee=me`). The stub's `resolves` shows a single projects call carrying both project ids and the guest once, and its answer holds the guest twice → each ticket shows its own desk's name. `src/activities/access.test.ts` (new; a `HostSession` over the real client and the same stub): `load(projects, [A], {guest: [g]})` then `load(projects, [B], {guest: [g]})` in one session → the second load asks `g` again, now under B, and `relatedOf("guest", g, B)` is B's item, not `undefined` (`unknown`). `src/hosts/client.test.ts`: one answer with the guest under two parents keeps both items; a guest item with `href: null` parses and never reaches the path check; a guest with a string `href`, or a contact with `null`, makes the resolve `unavailable`. (R-D34) `GET /activities?ids=` of those tickets → `ticket.owner` is `{guestId, state, name: null, email: null}`, and the raw response body contains neither the guest's name nor the email (sentinel values); the same tickets read through `GET /tasks` and `GET /activities?projectId=`, and the `PATCH /activities/{id}` answer, carry both (*correction, 2026-12-22:* the approved row named `GET /activities/{id}`, which does not exist; `view.ticket.test.ts` uses the write's answer); the `ids` lookup makes as many projects resolve calls as it would for plain tasks. `TaskDrawer.ticket.test.tsx` |
| AC-6.4 | integration | `activities-api/src/activities/rules.ticket.test.ts`: the activities US-3/US-10 matrix run on a ticket gives the same answers as on a task. (The portal plan re-runs it on a ticket with a null author, which first exists there) |
| AC-6.5 | integration + e2e | `activities-api/src/activities/activities.ticketOwner.test.ts`: listed → 201 with mark; removed/erased/unknown → 422 `guest_not_on_desk`; CRM → 422; `service-desk.spec.ts`: a colleague opens a ticket for a listed guest, who shows as its owner. (That the guest sees it is the portal plan's AC-4.1) |
| AC-6.6 | integration | `activities.ticketOwner.test.ts`: PATCH with `ticketOwnerGuestId` → 422; direct SQL UPDATE either way → trigger error |
| AC-6.9 | unit + component + e2e | (R-D35) `operai-ui/src/board/Board.test.tsx`: without `bounded` the board's root class is exactly `board` (what the CRM pipeline and My tasks get), with it `board board-bounded`; `tokens.css`, read as text as `src/foundations/paperTokens.test.ts` does, holds `.board-bounded .board-cards` with a `max-height`, `overflow-y: auto` and `scroll-padding-block`. `projects-ui/src/components/TasksCard.test.tsx`: the project page's board (`project-tasks-board`) carries `board-bounded`; `projects-ui/src/pages/MyTasksPage.test.tsx`: My tasks' board (`my-tasks-board`) does not. `shell/e2e/service-desk.spec.ts` › bounded task board, real browser: with 30 open and 30 done tasks seeded on one project, each lane's list has a computed `max-height` other than `none`, and the Open and Done lists overflow (`scrollHeight > clientHeight`, `clientHeight` equal to that `max-height` ± 1 px, so the bound is what limits them); the board's height is noted, 10 more open tasks are created through the API and the page reloaded → the board's height is the same ± 1 px (it does not grow with the cards); Show older → the board is not taller than before; the Tasks card (`project-tasks`) ends within 64 px of the board's bottom edge and the Meetings card (`project-meetings`) is the next card below it. On My tasks, the same person's lists compute `max-height: none` and no list scrolls |
| AC-6.10 | unit + e2e | (R-D35) `Board.test.tsx` with `bounded`: every card of a lane is inside its `ul.board-cards`, while the lane's title, count, `header` node and `footer` node are children of the lane outside that list (`list.contains(node)` false), so the list is the only part that can scroll. e2e: the page scrolled so the board's top is at the window's top; a wheel over the Open list scrolls the list (`scrollTop > 0`) while the board's top stays where it was, and the lane's title, count, Done's "last 30 days" note and Show older stay `toBeInViewport()`; keyboard: focus the Open lane's first card and Tab to its last → that card is focused and lies at least 4 px inside the list's visible box on every side (its ring whole), the list's `scrollTop > 0`, and the next Tab leaves the lane (its footer when present, else the next lane's first card) with no stop in between |
| AC-6.11 | unit + e2e | (R-D35) `Board.test.tsx` with `bounded` and `stubLayoutForBoard()`: the keyboard drag (Space, →, Space) reports `onMove` as on an unbounded board, and a refusing lane is still skipped; `canAutoScroll` refuses a `ul.board-cards` and accepts the board and any other element. The existing projects-ui keyboard drags (`dragCard`, e.g. `TaskBoard.ticket.test.tsx`) now run on the bounded project board and stay green. e2e: the Open list scrolled to its end, its topmost visible card dragged with the pointer (`page.mouse` down, moved in steps past 8 px, released over the In progress lane below its last card) → the card is in In progress after the re-read and the task is `in_progress` (`getTaskViaApi`), and the Open list's `scrollTop` is the same at the release as at the press (no list auto-scroll); a card reached by Tab in the scrolled Open list, then Space, →, Space → In progress; without dragging, the last card of the scrolled Done list opens on Enter and its drawer's Reopen puts it in Open |
| AC-6.12 | unit + component + e2e | (R-D37) **Library**, `Board.test.tsx`: the keyboard move reports `onMove(ITEMS[0], 'doing', 'keyboard')` (the existing exact assertion takes the third argument); `moveSource` maps a `KeyboardEvent` to `'keyboard'`, and a `MouseEvent` (the class `PointerEvent` extends) and `null` to `'pointer'`. **projects-ui**, `src/lib/revealCard.test.ts`: `scrollTopToReveal` vectors (wholly inside, and exactly on the 8 px line → `null`; below → its bottom on the padded bottom; above → its top on the padded top; taller than the box → its top; a padding of `auto` read as 0; `clientTop` counted); `revealInList` on a `section` › `ul` (inline `overflow-y: auto; scroll-padding-block: 8px`) › `li` › card with stubbed boxes sets the `ul`'s `scrollTop` (a defined getter and setter: jsdom keeps 0) to the vector's value and calls no `scrollIntoView` and no `window.scrollTo`, and with `overflow-y: visible` sets nothing. `src/components/TasksCard.reveal.test.tsx` (new; `fakeApi`, `stubLayoutForBoard()`, `revealInList` a spy through a partial `vi.mock('../lib/revealCard')`, `focusMovedCard` real): (1) a keyboard drop Open → In progress whose `POST …/start` answer is held → no call while it is held, nor while only one of the two re-reads has answered; once both have → exactly one call, with the card `project-task-<id>` found inside `project-tasks-lane-in_progress`, and that lane; (2) the drawer's Start → one call with the card in In progress; (3) a refusal (409 `task_blocked`, then its stale re-read) → no call; (4) the re-read answers the open list without the task (its `total` above what is loaded) → no call and no error, and the "Load more" that later brings it → still none; (5) the re-read fails → the failure banner, and Retry answering the task in its lane → no call; (6) Show older pressed before the re-read lands → no call; (7) two keyboard drops whose writes are answered in the reverse order → one call, for the later drop's card. `src/pages/MyTasksPage.reveal.test.tsx` (new): the same keyboard drop on My tasks → no call. **e2e**, `service-desk.spec.ts` › bounded task board, Chromium at 1280 × 720, the page scrolled so the board's top is at the window's top (every list wholly in the window). The test turns the page's scroll anchoring off (`html { overflow-anchor: none }` through `page.addStyleTag`), so that a confirmation or refusal banner inserted above the board cannot move the page by itself. Before each move `window.scrollY`, the board's `scrollLeft` and the third list's `scrollTop` (the lane that is neither source nor destination; the source list may shorten by the card it lost) are noted, and "nothing else changed" means these three; "in the list's box" means the card's box lies at least 4 px inside the list's visible box (`getBoundingClientRect` with `clientTop`, `clientLeft`, `clientHeight`, `clientWidth`) on every side. Added seeds: 14 of the block's tasks put in progress through the API (a `startTaskViaApi` helper beside `completeTaskViaApi`, due dates set), and the cards to move created with no due date (they sort last in In progress). (a) Pointer, downwards: the In progress list at its top, an Open card with no due date (the Open list scrolled to show it) dragged and released over In progress's title → after the re-read (`getTaskViaApi`: `in_progress`) the card is in the list's box, the list's `scrollTop` grew, and nothing else noted changed; sampled on every animation frame for 100 ms from the card's appearance, the list's `scrollTop` takes only its old and its new value (no smooth scroll). (b) Pointer, upwards: the Done list scrolled to its end, an Open card dragged and released over the Done list → it lands at the top of Done, in the list's box, `scrollTop` shrank, nothing else changed. (c) Drawer: the In progress list at its top, an Open card opened and Started → the card is in the list's box behind the drawer (box geometry, not `toBeInViewport`: the drawer covers the board) and `window.scrollY` is unchanged; closing the drawer focuses the card with no further `scrollTop` change. (d) Refusal: after the page loaded, a blocker added to an Open card through the API (`PATCH /activities/{id}` with `blockedByIds`); that card dragged with the pointer onto In progress → `project-tasks-move-error` shows, the card is still in Open, and once the stale re-read has landed no list's `scrollTop`, nor `scrollLeft` or `scrollY`, changed. (e) After (a) to (c), Show older: no card takes the focus, the Open and In progress lists' `scrollTop` unchanged. A card beyond its lane's loaded pages is not seeded (it needs over 100 tasks in one lane); component case (4) covers it, as design.md S11 check 11 allows |
| AC-6.13 | unit + component + e2e | (R-D37) `revealCard.test.ts`, `focusMovedCard`: the body focused → `document.activeElement` is the card; a button outside the board focused → the focus stays on it; a card wholly in the window → no `scrollIntoView`; a card whose box ends below `innerHeight` → `scrollIntoView` once, on the card, with exactly `{ block: 'nearest', inline: 'nearest' }` (no `behavior`). `TasksCard.reveal.test.tsx`: (1) after the keyboard drop and both re-reads `document.activeElement` is the card in In progress, a new element (until the re-read it was the card in Open; on today's code it ends on the body, so the case fails without the change); (2) after the drawer's Start the focus is still inside `task-drawer`; (8) a keyboard drop, then Enter on the still-focused card opens the drawer before the re-read lands → after it the focus is still in the drawer, and the card was revealed (one call); (9) a keyboard drop, then the focus moved to `project-tasks-add` before the re-read lands → it stays there, and the card was revealed; (3) a refused keyboard drop → the focus is on the same card element in Open as before the drop. `MyTasksPage.reveal.test.tsx`: after the re-read the focus is on the body (My tasks unchanged). **e2e**, same block: (f) the In progress list at its top, Tab to an Open card with no due date, Space, →, Space → after the re-read that card in In progress is `toBeFocused()`, matches `:focus-visible`, has a computed `outline-width` and `outline-offset` of 2px, lies in the list's box, the list's `scrollTop` grew and `window.scrollY` is unchanged; again with the Done list at its end, Space, →, →, Space → focused at the top of Done, `scrollTop` shrank; (g) a second Open card blocked through the API after the page loaded, reached by Tab, Space, →, Space → the refusal banner, the card in Open `toBeFocused()` (today's: its element is kept), no `scrollTop` changed. A pointer drop and the drawer assert no focus target (the AC sets none) beyond (c)'s "still in the drawer" |

**Mapped: 27 / 27** (R-D32 adds AC-1.10 and AC-1.11; R-D35 adds AC-6.9 to AC-6.11; R-D37 adds AC-6.12 and AC-6.13; the code
review of 2026-12-23 adds AC-1.12, which P12 and R-N3 already decided). Every AC has
at least one test that can fail.

**What only a real browser proves (R-D35).** jsdom lays nothing out (`stubLayoutForBoard()` gives fixed boxes), so the unit and
component rows prove the switch, the structure and the rules' presence, never their effect. The e2e rows prove: the computed
`max-height` and the lists' overflow; that the board does not grow with the cards; the page distance to the Meetings card; the
wheel scrolling a list and then the page; focus scrolling a card fully into view with its ring unclipped; a pointer drop on a lane
from a scrolled list, low in a lane with few cards, with no list auto-scroll; a keyboard drag from a scrolled card. They are
design.md S11's visible check, made repeatable. Seeding, in T14's fixture: `createProjectViaApi`, then 60 `createTaskViaApi` with
`E2E …` subjects and the seeded admin as assignee, 30 of them completed with `completeTaskViaApi` (done today, so inside the Done
lane's 30 days), and later the 10 more open tasks; 30 cards are several times any bound a page can hold, and the test asserts the
overflow instead of assuming it. The run uses Playwright's Chromium at its default window (1280 × 720, where `60vh` is the
smaller term of the bound as S11 states it).

**What only a real browser proves (R-D37).** jsdom lays nothing out and has no `scrollIntoView`, so the unit and component rows
prove the decision (which card, in which lane, at which commit, whether to focus), the arithmetic and the guard, never the scroll
itself. The e2e checks prove: the card ends inside its list's box in both directions with its ring's room; only that list moved
(not the page, the board sideways or another list); the jump is instant; the ring is drawn after the keyboard drop; behind the
drawer the list moved and the focus stayed; a refusal moves nothing. They are design.md S11's checks 7 to 10 and 12, made
repeatable. Check 11's screen-reader half stays a person's check in QE (R34).

Further checks:
- `scripts/check-shared-copies.ts` adds the group `allowedDomain` (auth ↔ projects-api).
- **R-D33** in `desk.guests.test.ts`:
  - `POST …/guests` answers `{entry, version}`, and `DELETE` answers `200 {version}`;
  - each answer's `ETag` is `"<version>"` and equals the next `GET`'s;
  - a `PATCH` with that version as `If-Match` → 200, not 409;
  - a refused add or remove bumps nothing.

  `DeskCard.test.tsx`: an Add followed by a Deactivate sends the add's version, with no `GET` in between.
- **R-D32**, the existing terms tests stay green after `assertProjectOpen` moves to `src/projects/projectState.ts`
  (`terms.test.ts` "refuses a %s project: 409 `project_not_open`").
- **R-B3**, `tools/env-doctor/check.test.ts`: the `projectsSuite()` fixture gains `ALLOWED_SIGNUP_DOMAINS`; without it on
  projects-api → `ALLOWED_SIGNUP_DOMAINS is missing`, in production and locally; a different value on projects-api →
  `ALLOWED_SIGNUP_DOMAINS is not identical`. `mise run env:doctor` stays green on the production templates, with the new
  template line.
- projects-ui `catalogGaps` and the hardcoded-copy scan stay green (repo convention; the criterion over every service desk screen,
  AC-8.1, is the portal plan's).
- **R-D35:** Storybook `Components/Board` gains a `Bounded` story (20 cards in Open, a Done header note and a footer button, a
  paragraph under the board), looked at by a person in both themes, with the pointer and the keyboard, in Chromium and Firefox
  (R26, R29). `mise run ui:check` is green: the library and every consumer build and test, crm-ui included, which compiles the
  new `Board` with `bounded` off.
- **R-D37:** `mise run ui:check` also compiles crm-ui against the three-parameter `onMove` (its two-parameter `move` stays
  assignable) and runs its tests unchanged. The `Bounded` story's `onMove` logs its `source` (Storybook actions), so the person
  checking the story sees `keyboard` and `pointer`.

---

## Risks

| # | Risk | Mitigation / early check |
|---|---|---|
| R3 | `related` keyed by `type/id` gives a guest under two projects the wrong label, or none | (R-N1) The key includes `parentId` in all three places that merge or remember `related`: `hosts/client.ts` `resolve()`, `HostSession`'s map, and `askedRelated`. Covered by the AC-6.3 test, which goes through the real client with both projects in one resolve call |
| R11 | *(split)* Entries added while only the base is live get no access email: the email (the portal's AC-2.4) is sent from the portal plan on, and only at add time | A decision for the user at the portal's plan gate; see the portal plan's R11. Until then, a manager who adds a guest knows no email is sent (the base's card says nothing about access) |
| R12 | *(split)* The default assignee has no ticket to receive until the portal or the webhook ships: a colleague's ticket defaults to the caller (D18) | Expected; the AC-1.5 annotation proposed below. The card still records and checks the assignee |
| R13 | The `erased` state and the erased `desk_guest` shape ship before anything sets them | Inert by construction (CHECK and partial index hold for non-erased rows); the reason is the strict `wireRelated` enum (P8) |
| R18 | *(split; R-D32; for the portal and webhook gates, not decided here)* Does a desk on a closed or cancelled project still take tickets from guests and applications? D32 covers only the managers' writes. What the repo shows: the portal's AC-5.10 and the webhook's AC-7.6 already refuse a guest's and an application's ticket there, and their plans answer `409 project_closed`. The base's manager routes now answer `409 project_not_open` (P10) | At the portal and webhook gates, confirm that AC-5.10 and AC-7.6 still hold under D32, and choose whether their guest and application routes keep `project_closed` or take `project_not_open`. The base keeps `project_not_open` for its manager routes, whichever they choose. The design's closed note ("the desk takes no new tickets") relies on those two ACs |
| R19 | *(split; R-D32; security; for the webhook gate, not decided here)* D32 names four manager writes. The webhook key's generate, rotate and revoke (webhook AC-7.12, AC-7.13) are not among them, and the webhook plan was written before D32. **Revoking a key must stay possible whatever the project's state.** A closed project can be reopened (`closed → active`), so a key that could not be revoked while the project was closed would open tickets again after the reopen. On a cancelled project, a manager who believes a key leaked must still be able to retire it | At the webhook gate: allow revocation in every project state, as deactivation is allowed (AC-1.11), and test it on a closed and on a cancelled project. Whether generating or rotating a key there is refused is left to that gate |
| R20 | *(split; R-D32; personal data; for the portal gate, not decided here)* D32 refuses removing a list entry on a closed or cancelled project, while the portal's AC-5.9 lets the desk's guests keep reading the desk and its tickets there. A guest who should lose access, for example because they left the client, can then be cut off only by deactivating the whole desk (AC-1.11 and the portal's AC-1.7, which cuts every guest) or by an erasure. On a cancelled project the deactivation is final | Recorded, not decided. At the portal gate, either accept this or ask the user to exempt removal from D32, which is a spec change |
| R21 | (R-D34; personal data) A later view field, or a new route that a service calls with a user JWT and that answers `ActivityView`, carries a ticket owner's name or email to another service | The mode is chosen in one place, where `listByIds` builds the view, and the builder writes the nulls as literals. The sentinel test of the AC-6.3 row fails on any leak through the `ids` lookup. A new route that a service calls must choose `"id_and_state"`, or show that only a browser reads it |
| R22 | (R-D35) Nested scroll: a wheel or trackpad over the board scrolls a list first, so the page can seem stuck | `overscroll-behavior` left at its default, so at a list's end the wheel scrolls the page; the bound's `60vh` term always leaves page to grab (design.md S11); the e2e scrolls a list and then reaches the Meetings card. The board never traps the wheel |
| R23 | (R-D35) The scroll box clips a card's focus ring, or scrolls a focused card flush with its edge and cuts the ring | 4 px padding, `margin: -4px` and `scroll-padding-block` (design.md S11; P13); the e2e asserts a card focused by Tab lies at least 4 px inside the list's visible box; the `Bounded` story is checked by hand |
| R24 | (R-D35) On a short window the bound's `60vh` term shows few cards (three plain cards at 640 px high) | Accepted by design.md S11 (the page must stay reachable); the count in each lane's header says how many cards it holds. Not a plan decision: Q1 there |
| R25 | (R-D35) The shell (the rules) and projects-ui (the class) go live at different times | The bound is a class with no inline style, so either one alone shows today's board (P13). Step 4 confirms the live sheet holds `board-bounded` before AC-6.9 to AC-6.11 are called live |
| R26 | (R-D35) With overlay scrollbars (the macOS default) a list holding more cards than it shows looks complete until scrolled | design.md S11: the bound is not a multiple of a card's height, so part of the next card always shows, and the lane's count says how many cards it holds. The `Bounded` story is reviewed for it |
| R27 | (R-D35; closed by R-D37) A card moved into a scrolled lane may land out of view there: the list keeps its scroll position and the server's order places the card | The user decided it (D37, AC-6.12, AC-6.13): P14 brings the card into view after its re-read and focuses it after a keyboard drop, in `TaskBoard` as this row foresaw, with one argument added to the library's `onMove`. Rows AC-6.12 and AC-6.13 |
| R28 | (R-D35) dnd-kit scrolls the source list under the card at the start of a pointer drag (before the first collision, the card's list is a scrollable ancestor) | `canAutoScroll` leaves every `.board-cards` out of auto-scroll (P13); the e2e drags the topmost visible card of a scrolled list and asserts the list's `scrollTop` is unchanged at the drop |
| R29 | (R-D35) A browser makes the scrolled list a tab stop of its own (Chromium does so only for a scroller without focusable content; Firefox has done so more widely) | A list holds focusable cards, and design.md keeps it without `tabindex`. The e2e (Chromium) asserts no stop between a lane's last card and what follows; the Firefox pass on the `Bounded` story checks it there. One extra stop per lane would be harmless (it takes the arrow keys) and is recorded if seen, not worked around |
| R30 | (R-D37) The focus is taken from the drawer, a dialog or a control the person moved to while the re-read ran | Focus is given only while it is nowhere (null or the body), and never for a pointer drop or the drawer (P14). Component cases (2), (8), (9) of AC-6.13 and e2e (c) assert it stays in the drawer or on the control |
| R31 | (R-D37) Two moves, or a move and another re-read, race: the wrong card is revealed, or a reveal lands on a later, unrelated read | One pending reveal; the latest started move owns it (a counter), the first settled commit applies or drops it, and a failed read or other lists (Tickets only, Show older) drop it. Component cases (5) to (7) of AC-6.12. A re-read started by another write after the move (a second drawer write) still reads after the move, so applying the reveal when it lands is right. Residual, accepted: a drawer move answered after a board move started (the drawer closed and a card dragged within one request's latency) is counted at its answer and wins |
| R32 | (R-D37) The card is not in its lane when the re-read lands: deleted or moved elsewhere by someone else, or beyond the lane's loaded pages | Looked up in its new lane at the settled commit; absent → nothing happens, the pending reveal is dropped, no error. Component case (4) of AC-6.12; the AC-6.12 annotation proposed below |
| R33 | (R-D37) The lookup reads test ids at runtime (`dataset.testid`), as `close()` already does, so a renamed test id silently turns the reveal off | The ids reach the lookup as `TaskBoard`'s props (`testIdBase`, `cardTestIdPrefix`), the same ones `Board` draws, never literals in the helper; the component rows go through `TasksCard` with the real ids, so a rename fails them |
| R34 | (R-D37) After a keyboard drop, the focus move cuts the polite confirmation ("Task started.") short for a screen reader | design.md F10 step 12 and S11 check 11: a person checks it with a real screen reader in QE. If it cuts, the remedy (order or delay) is a design decision, recorded then, not invented here |
| R35 | (R-D37) The focus ring is not drawn after the script's focus, in a browser that does not count it as keyboard focus | The last input is a key in every case, and `focusVisible: true` asks for the ring where supported; the e2e asserts `:focus-visible` and the outline in Chromium; the Firefox pass on the `Bounded` story (R26, R29) looks at a keyboard drop too |

---

## Security

**Security-sensitive: YES.** The base stores personal data of non-employees (a guest's email address and an optional name),
exposes it to every `projects:access` holder through the task view, and adds a refusal rule on email domains. It adds no external
principal, no cookie, no upload and no new scope.

Recommend an `owasp-reviewer` pass at the **standard** tier, in parallel with QE. The frontier review the S1 plan asked for covers
the external principals, which are in the portal and webhook plans. Surfaces:

1. `projects-api/src/desk/desk.routes.ts`, `desk.guests.ts`: `project:manage` and entity scope on every write, IDOR on `guestId`
   across desks and projects, `If-Match`, the domain matcher (case, subdomains, IDN look-alikes) and email normalisation.
2. `projects-api/src/activity-host/*`: the `related` guest answer (only the asked project's desk, no address for an id without an
   entry there).
3. `activities-api` `POST /activities` `ticketOwnerGuestId` (host check as the caller, fail closed), the immutability trigger, and
   the view's `ticket.owner` (no guest data on CRM activities). (R-D34) `GET /activities?ids=`, the lookup hours-api and
   meetings-api make as the person, answers no name and no email. (R-N1) A guest's label is keyed by its project in
   `hosts/client.ts` and `HostSession`, so a name typed on one desk never labels a ticket of another project.
4. (R-D32, R-D33) `desk.routes.ts`, `desk.guests.ts` again:
   - every manager write except deactivation refused on a closed or cancelled project;
   - the re-check under the project-row lock, so a concurrent close cannot let a refused write through;
   - the body rule that admits only an exact `{active: false}`;
   - the version answered by guest writes (`RETURNING`, never a re-read);
   - (R-N3) the desk row's lock and `active` re-check that keep an entry off a deactivated desk (P12).

   No new principal or data. R19 (revoking a webhook key in every project state) and R20 (a guest who cannot be removed on a
   closed project) go to the webhook and portal reviews.

(R-D35) The bounded board adds no surface: a layout rule in the library and one prop in projects-ui; no request, data, copy or
permission changes. The flag stays YES for the plan as a whole.

(R-D37) Bringing a moved card into view adds no surface either: a list's scroll position and a focus target, decided in the
browser after a write the server already decides; no request, data, copy or permission changes.

---

## Delivery order

Each step is green on its own.

1. **activities-api:** migration, view (`ticket`, with the `ids` mode that withholds name and email, R-D34), `ticket=only`,
   related guest (registry, `wireRelated` union, the key per project in `hosts/client.ts`, `HostSession` and `askedRelated`,
   R-N1), `ticketOwnerGuestId` on `POST /activities`. A projects-api that does not answer `related` yet makes every guest `unknown`, so
   `POST` with an owner answers 422 and nothing breaks.
2. **projects-api:** migration, desk routes, resolve `related`, `ALLOWED_SIGNUP_DOMAINS` (env-doctor `REQUIRED_KEYS`, the
   production template and `SHARED_VARS`, R-B3; shared copy `allowedDomain`). A person sets `ALLOWED_SIGNUP_DOMAINS` on
   production projects-api before this deploy, with auth's value (`welld.ch,welld.it`). The template line and the two manifest
   entries land in one commit, so `mise run env:doctor` on the production templates stays green. The routes include the
   closed-project rule with `assertProjectOpen` moved to `src/projects/projectState.ts` (R-D32), the versioned guest answers
   (R-D33), and the add's desk row re-check (R-N3, P12).
3. **projects-ui:** Desk card, mark, filter, owner picker. The card includes the closed-project controls (R-D32) and takes the
   version from the guest answers (R-D33). It ships after step 2, so it never meets a `204` from `DELETE …/guests`.
4. **(R-D35) `@operai/ui`, then `projects-ui`: the bounded board.** Independent of steps 1 to 3: no backend, no contract, no
   data. In one task, in this order:
   - the library: `Board`'s `bounded` and `canAutoScroll`, the `.board-bounded` rules (values from design.md S11) and the
     reworded comment in `tokens.css`, `Board.test.tsx`, the `Bounded` story, design-system.md § Board and README.md § Board
     (§ API contracts);
   - projects-ui: `TaskBoard` passes `bounded={mode === 'project'}`, with the `TasksCard.test.tsx` and `MyTasksPage.test.tsx`
     cases;
   - (R-D37) the library: `onMove`'s `source`, `moveSource` and the `BoardMoveSource` type export, the `Board.test.tsx` cases,
     design-system.md § Board's sentence (§ API contracts); in the same commit as the library part above;
   - (R-D37) projects-ui: `src/lib/revealCard.ts`, `TaskBoard`'s pending reveal, `TaskDrawer`'s `onWritten(message, movedTo)`, and
     the tests of rows AC-6.12 and AC-6.13;
   - **a changeset** of its own, beside `service-desk-base.md`: `@operai/ui: minor` (a new `Board` prop and its
     rules; `operai-ui` is a Changesets package in `lerna.json`), `@operai/shell: patch` (it now carries the rules; no source
     change) and `@operai/projects-ui: patch` (the project page's board is bounded); (R-D37) the same changeset, its lines now
     also saying `onMove` reports how a card was dropped (`@operai/ui`) and that a moved card is brought into view and, after a
     keyboard drop, focused (`@operai/projects-ui`). No second changeset: one task, one release;
   - **`infra/README.md` § Service desk release**, which says today that the shell and `@operai/ui` do not change: a `shell` row
     ("no source change; built from the release commit, whose `tokens.css` holds the bounded board's rules"), the confirm check
     below, one "What a wrong order does" row (either one live alone shows today's board) and one rollback line (either one rolled
     back alone returns today's board, nothing else).

   **Release.** The shell has no source change, but it must be built from the commit that changes
   `operai-ui/src/styles/tokens.css`, because the suite's one stylesheet is the shell's (as infra/README.md § Project hours
   release already states for the consumption bar). The shell and projects-ui may go live in either order (P13, R25); the bounded
   board appears once both are. Before AC-6.9 to AC-6.11 are called live, confirm the live sheet:

   ```bash
   for css in $(curl -s https://operai.welld.io/ | grep -oE '/assets/[^"]+\.css'); do curl -s "https://operai.welld.io$css"; done | grep -c 'board-bounded'   # 1 or more
   ```

   `0` means the live shell predates the rules: redeploy it from the release commit. crm-ui compiles the new `Board` at its next
   build and is unchanged in behaviour (`bounded` off; no list is ever a scroll container there).

   (R-D37) The reveal and the focus need nothing more from the shell: no rule is added to `tokens.css`, and `Board` is compiled
   into projects-ui (P13). With a shell that predates the R-D35 rules the lists do not scroll, so there is nothing to reveal, and the
   focus after a keyboard drop works anyway (P14). The confirm check above is unchanged, and AC-6.12 is called live with AC-6.9 to
   AC-6.11, after it: without the rules there is no list to scroll.

   The e2e rows go into T14, still open, which then also depends on this step. The task re-sync adds the step as a task and to
   T16's dependencies. (R-D37) It stays one task: AC-6.12 and AC-6.13 join this step's task and T14's bounded-board block, and no
   dependency changes.

Each app's changeset goes with its step.

---

## Decisions (delegated, recorded)

- **reinterpretation:** a desk refuses new entries while deactivated (409 `desk_inactive`) so that AC-2.4 (portal) holds for every
  entry.
- **reinterpretation:** a ticket a colleague opens for a guest (AC-6.5) needs the guest listed on an **active** desk.
- **assumption:** a guest's list name is per desk (A8). The owner label uses the entry on the ticket's own desk.
- **delegated (caller, 2026-12-22; R-D32):** the closed-project refusal uses projects-api's existing code `project_not_open`,
  not the designer's `project_closed`, and activation's refusal changes with it (P10).
- **reading (R-D32):** on a closed or cancelled project, a `PATCH` is accepted only when its body is exactly `{active: false}`. A
  mixed body is refused as a whole, so that "nothing changes" (AC-1.10) holds for each of its parts (P10).
- **reading (R-D34):** in the `ids` lookup, activities-api still asks projects-api about the guest, in the call that already
  confirms the project, because the `state` that D34 keeps is the owner's answer. The name and email stop at activities-api,
  which ADR 20261221 point 2 already lets hold them for the request. *Rejected:*
  - **Asking projects-api nothing about the guest in that mode**, which the review named as the ideal. `state` would then always
    read `unknown`, which ADR 20261221 and ADR 20261126 (a host says unknown) keep for an owner that could not answer, and D34
    promises the state.
  - **A resolve flag that asks projects-api for states without labels.** A second answer shape, for one consumer.
- **user (2026-12-22; R-D35):** the bounded board is built inside the desk branch, as step 4 of this plan, not as a separate change
  (the user's answer; D35 records the alternatives).
- **reading (R-D35):** "the board's height stays at the bound the design states and does not grow with the number of loaded
  cards" (AC-6.9) is read with design.md S11: the bound is each lane's card list's, and the board is the tallest lane's header,
  list and footer. It does not grow with the cards; it may shrink when a lane loses its header note or a footer button (Show
  older). The e2e asserts exactly that (equal after more cards, not taller after Show older).
- **choice (R-D35):** the bound is a class with its values in `tokens.css`, switched by `bounded?: boolean`, not a length prop
  (P13: either deploy order shows today's board; no inline style).
- **choice (R-D35):** a lane's card list is left out of pointer auto-scroll (`canAutoScroll`). *Rejected:* leaving dnd-kit's
  default, under which a press near the edge of a scrolled list can scroll that list under the card before the first collision
  (R28). A list never needs to scroll during a drag, because a card is dropped on a lane, not placed in a list. design.md S11's
  drag row ("dragging near a list's edge auto-scrolls it") describes the default this replaces; reported for design.md to align.
- **choice (R-D35):** the real-browser checks are a `test.describe` in T14's `shell/e2e/service-desk.spec.ts`, on a project
  seeded for them. *Rejected:* a new e2e file. This repo keeps one e2e file per spec (as `activities-projects.spec.ts` for
  specs/20261110-activities), T14 is still open, and the spec's QE gate runs that file.
- **not decided here (R-D35):** design.md's open questions Q1 (the value), Q2 (`scrollbar-gutter`) and Q3 (G9, scroll a moved card
  into view) are the user's through the design; the plan copies whatever S11 states for Q1 and Q2 and adds nothing for Q3 (R27).
  Q4 is the spec wording below. *(R-D37: Q1 and Q2 were closed by D36 at gate 2, Q3 by D37 at gate 1, folded in as P14; Q4 is in
  the spec. design.md S11 now says that no list scrolls during a pointer drag, so the R-D35 report above is closed.)*
- **user (2026-12-22; R-D37):** a moved card is brought into view in its new lane and focused after a keyboard drop, in this spec
  (gate 1 re-opened again, D37); the alternative, a follow-up after the desk, rejected.
- **choice (R-D37):** the reveal and the focus are `TaskBoard`'s; the library gains only `onMove`'s `source` (P14; design.md
  D-11). *Rejected:* a `reveal` prop on `Board`.
- **choice (R-D37):** the reveal sets the list's `scrollTop` from its own arithmetic and the list's computed scroll padding, not
  `scrollIntoView`, which would also move the page and the board (P14).
- **reading (R-D37; reported for design.md to align):** "the latest move wins" (F10 step 13) is read as the latest *started*
  move: a move drops any pending reveal when it starts. With "the latest accepted", a refused second move's stale re-read would
  reveal the first card while the refusal shows, against step 10. The cost: a first move whose re-read had not landed when a
  second, refused one started is not revealed.
- **choice (R-D37; reported for design.md to align):** after a keyboard drop, a revealed card that is not wholly in the window
  makes the page move the least that shows it (P14). S11 says only the list moves; this happens only when the list's lower part
  is under the window's edge, which S11 reasons away, and leaving the focus off screen there would fail WCAG 2.4.11. The e2e runs
  with every list in the window and asserts `scrollY` unchanged.
- **choice (R-D37):** the real-browser checks of AC-6.12 and AC-6.13 are more checks of T14's bounded-board block, and the work
  stays in delivery step 4's one task and changeset.

---

## Proposed spec amendment

- **AC-1.5 (annotation, as AC-1.9 has).** *The AC says:* "tickets opened afterwards go to the new one". *What the split shows:* in
  the base, the only tickets are opened by a colleague, whose assignee defaults to the caller (D18 covers guest and application
  tickets only). No base ticket is assigned by the desk, so this half cannot be observed in the base. *Proposed annotation:*
  "*(That tickets opened afterwards go to the new default assignee is observed when a guest or an application opens a ticket: see
  AC-5.4 in `service-desk-portal` and AC-7.2 in `service-desk-webhook`.)*" The plan tests that reading: the base proves the change
  is stored and touches no open ticket; the portal and webhook plans prove the assignment after a change.
  *Applied:* the spec carries this annotation since its re-approval on 2026-12-22.
- **AC-6.9 (wording, R-D35; design.md G8 and Q4 say the same).** *The AC says:* "the sections of the page below the Tasks card
  (Hours, Meetings, Desk)". *What the code shows:* on this branch the project page is Details, Hours, Team, Desk, Tasks, Meetings,
  then the purchase order or terms card (`projects-ui/src/pages/ProjectDetailPage.tsx`, one column). Hours and Desk are above the
  Tasks card; the sections below it are Meetings and the purchase order or terms card. The criterion's rule does not depend on
  the list, so the plan tests the sections actually below (the Meetings card, AC-6.9 row) and does not plan around the AC.
  *Proposed wording:* "(Meetings, and the purchase order or terms card)". *Applied (R-D37):* the spec's correction of 2026-12-22,
  re-approved with D37, uses this wording.
- **AC-6.12 (annotation, R-D37; design.md F10 step 11 and its Q5).** *The AC says:* "the moved card is fully visible inside its new
  lane's scrolling area". *What the code shows:* a lane draws only the pages it has loaded (100 cards each, then "Load more"), and
  the server's order can place the moved card beyond them, for example a reopened task whose due date sorts it after the hundredth
  open task. No card is drawn then, so none can be shown; reading pages until it is found would change how a lane loads, a D35
  non-goal. *Proposed annotation:* "*(When the server's order puts the moved card beyond the cards its lane has loaded, it is
  reached with "Load more", as today.)*" The plan tests that nothing happens then (row AC-6.12, component case 4) and does not
  plan around the AC. *Not applied:* the spec is the user's.

---

## Envelope

Accepted in the spec's frontmatter (`specs/20261221-service-desk/spec.md`, `envelope:`).

---

## ADR candidates

- **C3:** A guest's identity (email, name) lives only in projects-api; activities-api and notify-api hold an opaque guest id or
  nothing, so erasure is one transaction. *Rejected:*
  - copying the owner's email or name onto the task;
  - notify-api keeping the address in `email_delivery` for the guest templates.

  Path `docs/adr/20261221-a-guests-identity-lives-only-in-projects-api-and-other-services-hold-an-opaque-guest-id.md`. Plan § P4.
  It first lands here (activities-api's opaque `ticketGuestId`); the portal plan applies its notify-api half.

C1 (the guest principal), C4 (the system caller into activities-api) and C5 (the standalone portal) are in the portal plan, C2 (the
webhook key) in the webhook plan.

R-D35 adds no candidate. The bounded board is a variant of a library component, inside ADR 20261031 (the library), 20261114 (its
delivery through the shell) and 20261031 (one styling dialect); it constrains nothing beyond one optional prop, which a later
board may use or not. A second bound, or a board that must scroll as a whole, would be a library decision then, not an ADR now.

R-D37 adds none either: one optional argument of a library callback and one app's behaviour after its own write. A second board that
reveals its moved cards would move the behaviour into the library (P14), a library decision then.

## Glossary candidates

- **list entry**: one address on one desk's list, with an optional name per desk; removed, never deleted (A6, A8).

R-D35 adds none: "bounded" names a component variant, not a domain term. R-D37 adds none: "reveal" is a UI behaviour, not a domain
term.

## Self-critique

One pass with the plan.md checklist. Fixed:
- AC-1.5 had no base test for its "opened afterwards" half (the S1 test used a portal create). The base maps what it can observe
  and proposes an annotation instead of planning around the gap.
- AC-1.8 and AC-2.7 relied on an activities-api fake that projects-api no longer has in the base; they now assert "no outbound
  call" and check the ticket on the activities side.
- `wireRelated` declares `href: z.string()`; the guest item sends `href: null`, so the schema change now says `nullable()`.
- The `POST …/guests` answer is a schema, not prose (`{entry}` here, `accessEmail` added by the portal).

Kept deliberately: security flag YES (personal data of non-employees), at standard tier; the erased shape in the base migration.

Amendment pass (R-D32, R-D33, 2026-12-22), one pass over the changed sections:
- Fixed: the refusal table listed `400 validation_failed` after a `409`, which projects-api's route schema makes impossible. The
  order is now stated route by route.
- Fixed: the activation refusal and the new rule used different codes; both are now `project_not_open`.
- Fixed: a mixed `PATCH` body had no answer on a closed project; it is now refused as a whole.
- Kept deliberately: deactivation takes no project lock, because it is allowed in every state.
- Kept deliberately: the guest and application side of a closed project (R18), the webhook key (R19) and the guest who cannot be
  removed (R20) are recorded for their own gates, not decided here.

Review pass (R-B3, R-D34, R-N1, R-N2, R-N3, 2026-12-22), one pass over the changed sections:
- Fixed: the R-N1 fix first named the client's merge and `askedRelated`, but not the request's shape. The resolve section now
  states that the request carries no parent per related id, which is why one answer can hold a guest twice.
- Fixed: the R-N3 race tests first had the add hold the desk row, which a test cannot pause mid-request. They now hold the row
  in a test transaction, as `terms.test.ts` does, in both directions.
- Fixed: the R-N2 start named `forbidden` for the entity check; `assertCanManage` answers `out_of_scope` there, and `forbidden`
  only for a grant that covers no entity.
- Kept deliberately: the `ids` lookup still asks projects-api about the guest (§ Decisions, reading R-D34), against the review's
  "ideally none", because D34 keeps the state.
- Kept deliberately: P12 rejects locking the project row in deactivation; the desk row's lock orders the two.

Amendment pass (R-D35 and the correction, 2026-12-22), one pass over the changed sections:
- Fixed: the first shape was a length prop written as an inline `max-height` (the `minLaneWidth` shape). The remote compiles
  `Board` and the live shell supplies its rules, so against an older shell the box would be capped with no overflow rule and its
  cards drawn over what follows. The bound is now a class whose rules are all in `tokens.css` (P13, R25).
- Fixed: the plan first bounded the lane, with three flex rules. design.md S11, written alongside, bounds the list for a reason the
  plan did not weigh (the number of cards in view would vary with each lane's footer); the plan now takes the list and S11's box,
  and lists the lane as rejected.
- Fixed: the AC-6.9 e2e first asserted "the same height after Show older", which fails by design (Show older removes the Done
  lane's note and button); it now asserts "equal after more cards are loaded, not taller after Show older".
- Fixed: AC-6.11's e2e first dragged the last card of a scrolled list, where the list is already at its end and cannot scroll;
  it now drags the topmost visible card, where dnd-kit's auto-scroll would act, so R28's check can fail.
- Fixed: AC-6.9 names Hours and Desk as below the Tasks card; the code has them above. Reported as a wording amendment, and the
  test reads the Meetings card, which is below.
- Kept deliberately: no value is chosen here (design.md S11's, with its Q1 and Q2 open), and the plan departs from S11 in one
  place, the list's auto-scroll during a drag, stated in § Decisions for design.md to align.
- Kept deliberately: security NO for this amendment (no request, data or permission changes); the plan's flag stays YES.

Amendment pass (R-D37, 2026-12-22), one pass over the changed sections:
- Fixed: the first shape revealed the card with `scrollIntoView({ block: 'nearest' })`. It moves every scrolling ancestor, the
  page behind the drawer and the board sideways included, which design.md S11 forbids; the list's `scrollTop` is now set from the
  list's own boxes and computed scroll padding, and `scrollIntoView` is kept only for the keyboard case where the focused card is
  off the window.
- Fixed: the pending reveal was a state cleared from an effect, which `eslint-plugin-react-hooks` 7 refuses (`set-state-in-effect`);
  it is a ref, applied in a layout effect.
- Fixed: `Board.test.tsx` asserts `onMove` with `toHaveBeenCalledExactlyOnceWith(ITEMS[0], 'doing')`, which fails once a third
  argument is passed; the row now says the assertion takes it, and that crm-ui's two-parameter `move` stays assignable.
- Fixed: the reveal first ran at the first commit that drew the card in its lane; the Done de-duplication can still shift that lane
  when the second list lands, so it now waits until both lists are settled.
- Fixed: the AC-6.13 component case could have passed on today's code had it only checked "a card is focused"; it asserts the card
  in In progress, a new element, where today's code leaves the body.
- Fixed: the e2e first asserted `window.scrollY` and every other list unchanged. A confirmation or refusal banner inserted above the
  board moves the page through the browser's scroll anchoring, and the source list shortens by the card it lost, neither of them
  the reveal; the test turns the page's anchoring off and asserts the page, the board sideways and the third list.
- Kept deliberately: two departures from design.md, reported for it to align (§ Decisions): "latest move" read as latest started,
  and the page moved after a keyboard drop when the focused card is off the window.
- Kept deliberately: the runtime lookup by test id (R33), the pattern `close()` already uses, instead of a library prop.
- Kept deliberately: security NO for this amendment; the plan's flag stays YES.
