---
id: 20261221
slug: service-desk-portal
status: approved
rigor: production
created: 2026-12-21
approved: 2026-12-21
depends-on: 20261221-service-desk
---

# Service desk portal — a guest signs in, sees their desk and opens tickets

Decision ledger: `../20261221-service-desk/ledger.md`

> **Origin.** One of four specs split from the original service desk spec on 2026-12-21
> (`service-desk`, this one, `service-desk-webhook`, `service-desk-guest-erasure`); story and
> criterion ids are unchanged. It builds on the base spec, `service-desk`, which holds desks, their
> lists and wellD-side tickets.

## Problem

A project's client has no place to see whether a request they sent to wellD arrived and what became
of it; they ask again by email or phone to learn its state. The base spec gives wellD a desk, a list
of client email addresses and tickets among the project's tasks, but the client still has no page of
their own. This spec gives the client's people, who are never Operai accounts, a place of their own:
they sign in with a code sent to their email address, see every ticket of the desks that list them,
open a ticket (with a screenshot or files) and correct it until wellD starts on it.

## Domain language

Desk, guest, ticket, ticket owner, default assignee and internal task are defined in
`../20261221-service-desk/spec.md`.

- **portal** — the guest's pages: their desks, a desk's tickets, one ticket. Not Operai's own
  screens (A4).
- **sign-in code** — the code emailed to a listed address that signs a guest in once (D6, A22).

## User stories

### From US-1 and US-2: a guest's access follows the desk and its list
As a guest, I want my access to a desk to follow whether the desk is active and whether my address
is on its list, so that only the client's own people reach its tickets.

These criteria come from the base spec's US-1 and US-2 because a test can observe their outcome
only through a guest's request (an email to a guest, or a guest refused). The guest side of
reactivating a desk (the base spec's AC-1.9: "the same list applies again") is verified here with
AC-3.1 and AC-3.8 on a reactivated desk's list.

- AC-1.7 Given an active desk, when a manager deactivates it, then each of its guests is refused
  on that desk from their next request on (A5, A9).
- AC-2.4 Given an address is added to the list of an active desk, then that address receives an
  email that names the desk and says how to sign in (D9).
- AC-2.5 Given a manager removes an entry, then that guest is refused on that desk from their next
  request on (A5).
- AC-2.6 Given a guest removed from one desk's list who is still on another desk's list, then
  their access to the other desk is unchanged (D7).
- AC-2.8 Given a removed address is added back to the same list, then the guest sees the tickets
  they own again (A6).

### From US-6: what wellD does to a ticket shows to the guest
As a guest, I want to see what wellD does to my ticket, so that I know what became of my request.

- AC-6.7 Given wellD changes a ticket's state, then the guest sees the new state the next time the
  desk or the ticket is loaded (D5).
- AC-6.8 Given wellD deletes a ticket, then no guest sees it any more.

### US-3 Guest sign-in
As a guest, I want to sign in with my email address and a code sent to it, so that I reach my
desks without an account or a password.

- AC-3.1 Given an email address on the list of at least one active desk, when a code is asked for
  that address, then a code is sent to it (D6).
- AC-3.2 Given an email address on no active desk's list, when a code is asked for it, then no
  email is sent and the answer is identical to AC-3.1's (A21).
- AC-3.3 A code signs in once: given a code already used, when it is entered again, then sign-in
  is refused (A22).
- AC-3.4 Given a code older than its validity window, when it is entered, then sign-in is refused
  (A22).
- AC-3.5 Given a wrong code entered more times than the allowed attempts, then that code stops
  working and a new one must be asked (A22).
- AC-3.6 A guest session lasts 24 hours from sign-in; given a session older than that, then the
  guest's next request is refused and they must sign in again with a new code (D6).
- AC-3.7 Given a signed-in guest who signs out, then their session ends at once.
- AC-3.8 Given an email address on the lists of several active desks, when the guest signs in,
  then they see every one of those desks and move between them without signing in again (D1, D7).
- AC-3.9 Given a guest's last desk is removed or deactivated during their session, then their
  next request is refused with a page saying they no longer have access to any desk (A5).
- AC-3.10 Signing in as a guest creates no Operai account and opens none of Operai's own screens
  (F4, A4).

### US-4 The guest sees their desk
As a guest, I want to see every ticket of my desk and its state, so that I know what my
organisation asked and what became of it.

- AC-4.1 Given a guest on a desk, then they see every ticket of that desk — whoever opened it:
  themselves, another guest, wellD or an application — each with its title, its state (open, in
  progress or done) and when it was opened (D10).
- AC-4.2 The guest can list a desk's tickets that are not done (open or in progress) and,
  separately, those that are done.
- AC-4.3 A ticket shows the guest its title, description, attachments, state, owner (name, else
  email address) and the date it was opened (A23).
- AC-4.4 A guest never sees an internal task, nor a ticket's assignee, participants, due date,
  blockers or hours (D4, D10, A23).
- AC-4.5 Given a ticket of a desk the guest is not on, when the guest asks for it, then the answer
  is identical to the answer for a ticket that does not exist.

### US-5 A guest opens and edits a ticket
As a guest, I want to open a ticket and correct it until wellD starts on it, so that my request
says what I need.

- AC-5.1 Given a guest on an active desk of a project neither closed nor cancelled, when they
  submit a title, optionally with a description (text with images, such as a screenshot) and
  attachments, then a ticket is created on the project, owned by that guest, in the state open
  (D5, A10).
- AC-5.2 Given a ticket submitted without a title, then it is refused and nothing is created
  (A10).
- AC-5.3 A guest sets nothing else on a ticket: no assignee, due date, participants or blockers
  (A10).
- AC-5.4 Given a ticket opened by a guest, then it is assigned to the desk's default assignee, who
  is notified as for any project task assigned to them (D18).
- AC-5.5 Given an open ticket the guest owns, when they change its title, description or
  attachments, then the change is saved (D11).
- AC-5.6 Given a ticket in progress or done, when its owner tries to change it, then it is refused
  and nothing changes (D11).
- AC-5.7 Given a ticket another guest owns, when a guest tries to change it, then it is refused and
  nothing changes (D10).
- AC-5.8 A guest never changes a ticket's state (D11).
- AC-5.9 Given the desk's project is closed or cancelled, then its guests still read the desk and
  its tickets (A7).
- AC-5.10 Given the desk's project is closed or cancelled, when a guest opens or changes a ticket,
  then it is refused and nothing changes (A7).

### US-8 Language
As a guest or a colleague, I want the desk in my language, so that I read it as the rest of
Operai.

- AC-8.1 Every portal page and every new Operai screen of the four service desk specs (the base,
  this one, the webhook and the guest erasure) exists in English and Italian (A1).
- AC-8.2 Every email to a guest carries its text in Italian and in English (A24).

## Non-goals

- **Desks, their list, the default assignee and wellD-side tickets**: the base spec,
  `service-desk`. This spec only observes them through a guest.
- **An application opening tickets on a desk**: `service-desk-webhook`. Its tickets appear in the
  portal like any other (AC-4.1).
- **Erasing a guest**: `service-desk-guest-erasure`.
- **Comments on tickets and a ticket's emails to its owner** (replies, internal notes, an email on
  each wellD reply and each state change, the assignee told of a guest's reply or edit): **S2**
  (D2, D14–D17, D19, D26–D28, A14). Here a guest receives only the access email (AC-2.4) and
  sign-in codes; state changes are seen in the portal.
- **The private link from a ticket to internal tasks**: **S3** (D20).
- **Priority** on tickets and **take-in-charge times**: later specs (D4, D12).
- **Guests moving tickets**: starting, closing or reopening one (D11).
- **Guest passwords or sign-in through Google or GitHub**: a guest signs in only with an emailed
  code (D6).
- **In-app notifications for guests**: a guest has no Operai inbox.

## Assumptions (from the ledger — strike any that is wrong)

A1, A2, A4–A7, A9, A10 and A21–A24 as written in `ledger.md`. A21–A24 were added while writing the
original spec, not asked:

- A21 Asking a code for an unlisted address looks exactly like asking one for a listed address
  (no email is sent), so the sign-in page never tells who is on a list.
- A22 A code is valid for 10 minutes, works once, and stops working after 5 wrong attempts.
- A23 The ticket owner's name (or email address) is shown to every guest of the desk, since every
  guest reads every ticket (D10).
- A24 Emails to guests are bilingual (Italian and English) because a guest's language is unknown
  before they first sign in.

## Constraints

Technical decisions taken by the user, recorded verbatim in substance:

- The guest is a new kind of principal, a person outside wellD's domains who is never an Operai
  account (F4): it needs an ADR at plan time.
- A ticket is a project task with an external mark (D5): a guest's ticket is a task in the same
  place as every project task.
- No calling application is named in the specs (user, 2026-12-21).

## Open questions

- None.
