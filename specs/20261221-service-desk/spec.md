---
id: 20261221
slug: service-desk
status: done
rigor: production
created: 2026-12-21
approved: 2026-12-22
done: 2026-12-23
envelope:
  preauthorized:
    - create and migrate local scratch databases projects_test, activities_test, notify_test, auth_test on the compose Postgres (:5435)
    - docker compose up -d postgres minio minio-createbucket (never down -v)
    - pnpm install in desk-portal/ and the apps it changes; bun install in the backends it changes
  budgets: { fix_rounds: 2, review_rounds: 1, usd: 20 }
---

# Service desk — desks and tickets on a project

Decision ledger: `ledger.md`

> **Origin.** A team meeting (CTRL + ALIGN) asked for a service desk per project; the idea was
> grilled on 2026-12-21 and every decision is in `ledger.md` (D = decided, A = assumed and
> strikeable, F = found in the repo, O = open). The ledger is shared by every spec of the service
> desk, which is **four specs built now** and **two built later**:
>
> - **`service-desk` (this one, the base)** — desks and wellD-side tickets: activating a desk, its
>   default assignee, its list of guests, and tickets among the project's tasks.
> - **`service-desk-portal`** — the guest's side: sign-in, what a guest sees, opening and editing a
>   ticket, language, and every criterion about what a guest is allowed or refused.
> - **`service-desk-webhook`** — an application opens tickets on a desk. A separate feature but not a
>   later phase (D3, D22): it is built alongside the portal, right after this spec.
> - **`service-desk-guest-erasure`** — an administrator erases a guest.
> - **S2** (later) — comments on project tasks and a ticket's emails to its guest.
> - **S3** (later) — the private link from a ticket to the internal tasks that resolve it.
>
> The four specs build on this one and were one 73-criterion spec until the user split it on
> 2026-12-21; every story and criterion kept its id. No calling application is named in these specs:
> any number of applications may use the webhook (A19).

> **Amendment 2026-12-22 (scope addition, gate 1 re-opened).** Requested by the user after
> approval: the project page's task board gets a bounded height with a scroll per lane (US-6,
> AC-6.9 to AC-6.11, D35), so that "Show older" and "Load more" no longer push the cards below
> the Tasks card far down the page. Re-approved by the user on 2026-12-22. Acceptance
> criteria: 21 to 24.
>
> **Further addition 2026-12-22 (D37, gate 1 re-opened again).** Requested by the user after the
> re-approval: on that same board, a card that has been moved is scrolled into view in its new lane,
> and after a keyboard drop the focus is on it (US-6, AC-6.12 and AC-6.13, D37). Acceptance
> criteria: 24 to 26. **Correction to AC-6.9** (not a scope change): its list of the sections below
> the Tasks card named "Hours, Meetings, Desk", but on the project page Hours, Team and Desk sit
> above the Tasks card; the sections below it are the Meetings card and the purchase order or terms
> card, and AC-6.9 now says so. Re-approved by the user on 2026-12-22. D38 (2026-12-22, user)
> narrows AC-6.12 and AC-6.13 to a moved card the lane has loaded.
>
> **Addition 2026-12-23 (code review, no change of behaviour).** AC-1.12 states what a deactivated
> desk refuses to its manager. The plan decided it (P12, R-N3) and the code does it, but no criterion
> said so. Acceptance criteria: 26 to 27.

## Problem

A project's client has no place to see whether a request they sent to wellD arrived and what
became of it. Requests come by email or phone, sit in one colleague's mailbox, and the person who
relays them for the client forgets them. On wellD's side the requests live outside the project they
concern, so nobody can see them next to the rest of the project's work or hand them to the right
person. This spec gives wellD the foundation: a project's desk, the list of client email addresses
it lets in, and client requests as tickets among the project's tasks. On its own it already lets
wellD activate a desk, manage its list, and open tickets on behalf of listed guests; the client's
own pages come with the portal spec.

## Domain language

- **service desk** (**desk**) — what a project gets when someone who manages it activates it: a
  list of client email addresses let in, a default assignee, and the project's tickets. At most
  one per project.
- **guest** — a person outside wellD, known only by an email address on a desk's list, who signs
  in to the desks that list them. A guest is never an Operai account (F4). One email is one guest,
  whatever the number of desks listing it (D7).
- **ticket** — a project task with the **external** mark: a request from a guest, or opened on a
  guest's behalf. It is a task in every respect (the project's board, the states open, in
  progress and done, one assignee) and the only kind of task a guest ever sees (D5). A task
  without the mark is an **internal task**.
- **ticket owner** — the guest who opened the ticket, or on whose behalf wellD or an application
  opened it (D13, D21).
- **default assignee** — the person on the project to whom a desk assigns every ticket a guest or
  an application opens (D18).

The portal, the webhook key and the former guest are defined by the specs that use them
(`service-desk-portal`, `service-desk-webhook`, `service-desk-guest-erasure`).

## User stories

### US-1 Activate a desk on a project
As someone who manages a project, I want to activate a service desk on it, so that the
project's client can send their requests there.

- AC-1.1 Given a project with a client company, neither closed nor cancelled, without a desk,
  when a holder of the manage-projects capability for the project's entity activates a desk and
  chooses a default assignee among the people on the project, then the project has an active
  desk with that default assignee (D8, D18).
- AC-1.2 When a desk is activated, the default assignee proposed is the project's project
  manager when it has one (D18).
- AC-1.3 Given a person without the manage-projects capability for the project's entity, when
  they activate, deactivate or reactivate a desk, change its list or its default assignee, then the
  action is refused and nothing changes (D8). (The webhook key's equivalent is the webhook spec's
  AC-7.13.)
- AC-1.4 Given an internal project (no client company), then no desk can be activated on it (A7).
- AC-1.5 Given an active desk, when a manager changes its default assignee to someone on the
  project, then tickets opened afterwards go to the new one and tickets already open keep their
  assignee. *(That tickets opened afterwards go to the new default assignee is observed when a guest
  or an application opens a ticket: see AC-5.4 in `service-desk-portal` and AC-7.2 in
  `service-desk-webhook`.)*
- AC-1.6 Given the default assignee is no longer on the project, then the desk keeps them as its
  default assignee and the desk page says they are no longer on the project, until a manager
  picks another (A16). *(On a closed or cancelled project no one can pick another: AC-1.10.)*
- AC-1.8 Given a deactivated desk, then its tickets stay on the project, unchanged (A9).
- AC-1.9 Given a deactivated desk, when a manager reactivates it, then the same list applies
  again (A9). *(That its guests can sign in to it again is observed through the portal: see
  AC-1.7 in `service-desk-portal`.)*
- AC-1.10 Given a closed or cancelled project with a desk, when a manager reactivates the desk,
  changes its default assignee or adds an entry to its list, then the action is refused and nothing
  changes (D32); an entry can still be removed (D39). *(Amended 2026-12-23: removal was refused too;
  built with `service-desk-portal`.)*
- AC-1.11 Given a closed or cancelled project with an active desk, when a manager deactivates the
  desk, then the desk is deactivated (D32).
- AC-1.12 Given a deactivated desk, when someone adds an entry to its list or opens a ticket for one
  of its guests, then the action is refused and nothing changes; an entry can still be removed,
  whatever the project's state (D39).

Deactivating a desk is its manager's action (AC-1.3); what a deactivated desk does to its guests
(AC-1.7) is a portal criterion.

### US-2 The desk's list of guests
As someone who manages a project, I want to choose which client email addresses may enter its
desk, so that only the client's own people see its tickets.

- AC-2.1 A manager adds an entry to a desk's list with an email address and, optionally, a name
  (A8).
- AC-2.2 Given an address of a domain whose people sign in to Operai itself (today welld.ch and
  welld.it), when a manager adds it, then it is refused (A3).
- AC-2.3 Given an address already on the same desk's list, compared ignoring case, when a manager
  adds it again, then it is refused.
- AC-2.7 Given a guest removed from a list, then the tickets they own stay on the project,
  unchanged (A6).
- AC-2.9 Wherever wellD sees a guest (a list entry, a ticket's owner), it shows the entry's name,
  or the email address when there is no name (A8).

The email that tells an added address how to sign in (AC-2.4) and what removal does to a guest's
access (AC-2.5, AC-2.6, AC-2.8) are portal criteria. On a closed or cancelled project an entry
can be removed from the list but not added to it (AC-1.10).

### US-6 Tickets among the project's tasks
As someone working on a project, I want client tickets among the project's tasks and marked as
tickets, so that they are handled like the rest of the project's work.

- AC-6.1 A ticket appears on the project's task board and in its assignee's My tasks like any
  project task, marked as a ticket (D5, A13).
- AC-6.2 The project's task board can be narrowed to tickets only (A13).
- AC-6.3 A ticket shows wellD its owner (AC-2.9).
- AC-6.4 Who may read, edit, reassign, start, stop, mark done, reopen or delete a ticket on wellD's
  side is exactly who may do so for any project task (specs/20261110-activities US-3, US-10) (D5).
- AC-6.5 Given a person who may create tasks on the project, when they open a ticket and choose a
  guest on the desk's list as its owner, then that guest owns the ticket (D13). *(That the guest
  sees it in the portal is covered by AC-4.1 in `service-desk-portal`, which shows every ticket of
  the desk whoever opened it.)*
- AC-6.6 A task is marked external when it is created and the mark never changes: no internal task
  becomes a ticket and no ticket becomes internal (D13).
- AC-6.9 Given a project page whose task board has loaded more cards than the board's bound
  allows (after "Show older" or "Load more"), then the board's height stays at the bound the design
  states and does not grow with the number of loaded cards, and the sections of the page below the
  Tasks card (Meetings, and the purchase order or terms card) are reached by scrolling the page past the board, not past every
  loaded card (D35).
- AC-6.10 Given a lane of that board holding more cards than fit in it, then the cards beyond those
  in view are reached by scrolling inside the lane (wheel or keyboard focus moving through the
  cards), while the lane's title, its count, its header note (such as Done's "last 30 days") and its
  footer actions ("Load more", "Show older") stay in view without scrolling the lane (D35).
- AC-6.11 Given that board, when a card is dragged onto a lane, then it lands in that lane as it
  does today, and every move that is possible without dragging today stays possible without
  dragging (D35).
- AC-6.12 Given that board with a lane holding more cards than fit in it, when a card is moved to
  that lane and the server accepts the move, whether by dragging it with the pointer, by the board's
  keyboard drag (Space, ← or →, Space) or by the move action in the task's drawer, then the moved
  card is fully visible inside its new lane's scrolling area, scrolled there if it was not (D37).
  When the server refuses the move, the card stays in its lane and nothing more is required than
  today's refusal message.
  *(When the server's order puts the moved card beyond the cards its lane has loaded, it is reached
  with Load more, as today; nothing is revealed or focused (D38).)*
- AC-6.13 Given that board, when a card is dropped in a lane with the board's keyboard drag (Space,
  ← or →, Space) and the server accepts the move, then the keyboard focus is on the moved card in
  its new lane, when the lane has loaded that card (D37, D38). *(Separate from AC-6.12 because a card can be scrolled into view without being
  focused and the reverse; they are two outcomes, each tested alone. A drop with the pointer and the
  drawer's move action set no focus requirement.)*

What a guest sees when wellD changes or deletes a ticket (AC-6.7, AC-6.8) is a portal criterion.

## Non-goals

- **Everything a guest does or sees**: signing in, the portal's pages, opening and editing a
  ticket as a guest, the access email, what removal or deactivation does to a guest's access, and
  the guest-facing language: `service-desk-portal`.
- **An application opening tickets on a desk, and the webhook key**: `service-desk-webhook` (built
  alongside the portal, D22).
- **Erasing a guest**: `service-desk-guest-erasure` (D30).
- **Comments on tickets and a ticket's emails to its owner** (replies, internal notes, an email on
  each wellD reply and each state change, the assignee told of a guest's reply or edit): **S2**
  (D2, D14–D17, D19, D26–D28, A14).
- **The private link from a ticket to internal tasks**: **S3** (D20).
- **Priority** on tickets and **measuring take-in-charge times** against a project's SLA: later
  specs (D4, D12). Tickets opened before then carry no priority.
- **One board across several desks**: a later spec (D4).
- **Turning an internal task into a ticket** or a ticket into an internal task (D13).
- **A desk on an internal project** (A7), and **CRM pre-sales tasks** as tickets: a desk is a
  project's.
- **The My tasks page (`/projects/tasks`) and the CRM pipeline board**: their boards keep their
  present height behaviour; the bounded board with a scroll per lane is the project page's task
  board only (D35).
- **Changing what a lane shows or how a lane loads** (the Done lane's 30 days, "Show older", "Load
  more", the page sizes): only the height the loaded cards may take changes (D35).
- **Other focus behaviour of the board** is out of this feature: where focus goes when "Show older"
  is clicked and its button disappears, and the number of Tab stops a keyboard user passes through
  the cards of one lane before reaching the next. Only the moved card's visibility and the focus after
  a keyboard drop are in (AC-6.12, AC-6.13, D37).
- **Removing a guest from every list** is not an erasure: the guest is kept, and so is their
  ownership of tickets (A6, D30).

## Assumptions (from the ledger — strike any that is wrong)

A3, A6–A9, A13, A16 and A18 as written in `ledger.md`.

## Constraints

Technical decisions taken by the user, recorded verbatim in substance:

- A ticket is a project task with an external mark, in the same place as every project task, not a
  new kind of record (D5).
- Activating a desk and managing its list need what every other project write needs: the
  manage-projects capability for the project's entity, and no new permission (D8).
- No calling application is named in the specs (user, 2026-12-21).

## Open questions

- None.
