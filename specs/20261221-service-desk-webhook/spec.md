---
id: 20261221
slug: service-desk-webhook
status: approved
rigor: production
created: 2026-12-21
approved: 2026-12-21
depends-on: 20261221-service-desk
---

# Service desk webhook — an application opens tickets on a desk

Decision ledger: `../20261221-service-desk/ledger.md`

> **Origin.** One of four specs split from the original service desk spec on 2026-12-21; story and
> criterion ids are unchanged. It is a separate feature but **not a later phase** (D3, D22): it is
> built alongside the portal (`service-desk-portal`), right after the base spec (`service-desk`).

## Problem

Some applications wellD builds for its clients would like their users to report a problem without
leaving the application. Today such a user must leave, write an email and wait, and the request
reaches wellD as one more message in a mailbox, outside the project it concerns. The person who
manages a project's desk needs a way to let one application open tickets on that desk, for the
desk's listed guests only, without giving the application any other power over Operai.

## Domain language

Desk, guest, ticket, ticket owner and default assignee are defined in
`../20261221-service-desk/spec.md`.

- **webhook key** — the secret an application presents to open tickets on one desk (D23). A desk
  has one, shared by every application that calls it (D24); it is shown once, rotated with a
  24-hour overlap or revoked at once (D25).
- **rotation** — generating a new key while the previous one keeps working for 24 hours (D25).

## User stories

### US-7 An application opens tickets on a desk
As someone who manages a project, I want an application the client uses to open tickets on the
project's desk for its users, so that they can report a problem without leaving the application.

- AC-7.1 A manager generates the desk's webhook key; the key is shown once, when it is generated,
  and never again (D23).
- AC-7.2 Given a request with the desk's valid key that names an email address on the desk's list
  and a title, optionally with a description and attachments, then a ticket is created on that
  desk, owned by that guest, and assigned as in AC-5.4 (D21, A19). *(AC-5.4, in
  `service-desk-portal`, assigns a ticket to the desk's default assignee.)*
- AC-7.3 Given a request naming an email address not on the desk's list, then it is refused and
  nothing is created (D21).
- AC-7.4 Given a request with a missing, wrong or revoked key, then it is refused with one identical
  answer for the three cases and nothing is created (A20).
- AC-7.5 A key opens tickets on its own desk only, with their attachments; it reads, lists and
  changes nothing else (D23).
- AC-7.6 Given the desk is deactivated, or its project closed or cancelled, then a request is
  refused and nothing is created (A7, A9).
- AC-7.7 Given a desk's webhook requests exceed the per-desk limit, then the requests beyond it are
  refused and nothing is created for them (A20).
- AC-7.8 Outside a rotation, a desk has exactly one valid key, whatever the number of applications
  calling it (D24).
- AC-7.9 When a manager rotates the key, then a new key is shown once and the previous key keeps
  working for 24 hours (D25).
- AC-7.10 Given a rotation less than 24 hours old, then the desk page shows until when the previous
  key works (D25).
- AC-7.11 Given 24 hours have passed since a rotation, then the previous key is refused (D25).
- AC-7.12 When a manager revokes the key, then the current key and any key still within its 24 hours
  are refused at once (D25).
- AC-7.13 Given a person without the manage-projects capability for the project's entity, when they
  generate, rotate or revoke the desk's webhook key, then the action is refused and nothing changes
  (D8).

## Non-goals

- **Desks, their list, the default assignee and wellD-side tickets**: the base spec,
  `service-desk` (the desk, its list and the manage-projects rule are assumed here).
- **The guest's portal**: `service-desk-portal`. A webhook ticket appears there like any other.
- **Erasing a guest**: `service-desk-guest-erasure`.
- **A key per application**, or recording which application opened a ticket (D24).
- **The calling application's side**: its configuration, an "open a ticket" button, capturing the
  screenshot (A19).
- **Reading or listing anything through the key**: it opens tickets and their attachments and
  nothing else (AC-7.5).
- **Opening a ticket for an address that is not on the desk's list**: refused, never an unlisted
  reporter (D21).
- **Comments, and emails to the ticket's owner**: **S2** (D2, D14–D17, D19, D26–D28).

## Assumptions (from the ledger — strike any that is wrong)

A7, A9, A10, A19 and A20 as written in `ledger.md`. A webhook ticket carries the same fields as a
guest's ticket (A10, A19): a title, a description and attachments, the screenshot as an image or an
attachment.

## Constraints

Technical decisions taken by the user, recorded verbatim in substance:

- An application authenticates to a desk's webhook with a per-desk key generated by Operai (D23).
- Operai keeps only a hash of a webhook key (D23).
- The key holder may open a ticket in the name of any listed guest of that desk (D23, known trust).
- The webhook key (an application) is a new kind of principal: it needs an ADR at plan time. The
  key's wire format (a bearer secret, or a signed request with a timestamp) is decided in the plan
  (F4, D23).
- No calling application is named in the specs (user, 2026-12-21).

## Open questions

- None.
