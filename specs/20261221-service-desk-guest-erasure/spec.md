---
id: 20261221
slug: service-desk-guest-erasure
status: approved
rigor: production
created: 2026-12-21
approved: 2026-12-21
depends-on: 20261221-service-desk
---

# Service desk guest erasure — an administrator erases a guest

Decision ledger: `../20261221-service-desk/ledger.md`

> **Origin.** One of four specs split from the original service desk spec on 2026-12-21; story and
> criterion ids are unchanged. Its guest-facing criteria (AC-9.2 to AC-9.4) are observed through the
> guest portal (`service-desk-portal`), so it is built after the portal as well as the base spec
> (`service-desk`).

## Problem

A guest is a person outside wellD whom Operai knows by an email address and, optionally, a name. A
guest may ask that Operai stop keeping them. Today nothing lets an administrator honour that
without also removing the tickets the guest opened, which are part of a project's history, or
without leaving the guest's address behind on some list or ticket. This spec lets an administrator
erase a guest's identity, finally and completely, while their tickets stay on the projects.

## Domain language

Desk, guest, ticket and ticket owner are defined in `../20261221-service-desk/spec.md`; the portal
and sign-in in `../20261221-service-desk-portal/spec.md`.

- **former guest** — what a ticket shows as its owner once its guest has been erased (D30).
- **erasure** — removing a guest's email address and name from Operai, finally (D30). Not the
  removal of a guest from a list, which keeps the guest (A6).

## User stories

### US-9 Erasing a guest
As an administrator, I want to erase a guest who asks for it, so that their email address and
name are no longer kept by Operai.

- AC-9.1 Given a guest, when an administrator erases them, then their email address and name no
  longer appear on any desk's list (D30).
- AC-9.2 Given an erased guest's tickets, then they stay on their projects, each showing "Former
  guest" as its owner, to wellD and to the desk's guests (D30).
- AC-9.3 Given an erased guest with an open session, then their next request is refused (D30); asking
  a code for their address then behaves as for any address on no list (AC-3.2).
- AC-9.4 Given an erased address added back to a list, then it is a new guest who owns none of the
  erased guest's tickets: they keep showing "Former guest" and the new guest cannot change them
  (D30).
- AC-9.5 An erasure is final: nothing restores the erased email address or name (D30).
- AC-9.6 Given a person who is not an administrator, when they erase a guest, then it is refused and
  nothing changes (D30).
- AC-9.7 Given Operai cannot remove every reference to the guest's email address and name, then the
  erasure is refused and the guest is unchanged (A25).
- AC-9.8 Erasing a guest leaves a ticket's title, description and attachments as written (A25).

## Non-goals

- **Desks, their list and wellD-side tickets**: the base spec, `service-desk`.
- **Sign-in and what a guest sees**: `service-desk-portal`. This spec relies on its behaviour for
  AC-9.2 and AC-9.3 (AC-3.2 is its criterion).
- **The webhook**: `service-desk-webhook`. A webhook ticket's owner is erased like any other.
- **Erasing what a guest wrote**: an erasure removes the guest's identity, not the text or files of
  their tickets (A25, AC-9.8).
- **Removing a guest from every list** is not an erasure: the guest is kept, and so is their
  ownership of tickets (A6, D30).
- **Restoring an erased guest**: an erasure is final (AC-9.5).

## Assumptions (from the ledger — strike any that is wrong)

A6 and A25 as written in `ledger.md`. A25 was added while writing the original spec, not asked:

- A25 Erasing a guest removes their identity (email address, name), not what they wrote: a ticket's
  title, description and attachments stay as written, even if they contain the guest's name; an
  erasure that cannot remove every reference is refused and changes nothing (activities AC-8.4
  posture).

## Constraints

Technical decisions taken by the user, recorded verbatim in substance:

- A guest can be erased on request by an administrator: their email address and name disappear
  everywhere (lists, ticket ownership, portal); their tickets stay on their projects, each showing
  "Former guest" as owner; the erasure is final; the same address added back later is a new guest
  who does not see the erased guest's tickets as their own (D30).
- No calling application is named in the specs (user, 2026-12-21).

## Open questions

- None. (O1, a guest's personal data on removal or erasure, was answered by D30.)
