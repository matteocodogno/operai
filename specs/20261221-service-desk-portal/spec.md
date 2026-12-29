---
id: 20261221
slug: service-desk-portal
status: done
rigor: production
created: 2026-12-21
approved: 2026-12-23
done: 2026-12-28
depends-on: 20261221-service-desk
---

# Service desk portal — a guest signs in, sees their desk and opens tickets

Decision ledger: `../20261221-service-desk/ledger.md`

> **Origin.** One of four specs split from the original service desk spec on 2026-12-21
> (`service-desk`, this one, `service-desk-webhook`, `service-desk-guest-erasure`); story and
> criterion ids are unchanged. It builds on the base spec, `service-desk`, which holds desks, their
> lists and wellD-side tickets.

> **Amended 2026-12-23** (D43): US-2 gains AC-2.10 to AC-2.14, choosing a guest among the CRM's contacts (34 to 39 criteria).
> **Amended 2026-12-23** (D45): US-3 gains AC-3.11, the portal's name and the link to wellD's privacy notice (39 to 40 criteria).
> **Amended 2026-12-23** (D50, D51): the portal's fixed name becomes a title a desk may set; US-10 is added (AC-10.1 to AC-10.11), and AC-2.4, AC-3.11 and AC-8.2 change (40 to 51 criteria). The same day (D52): a title with nothing to see counts as empty (AC-10.1, AC-10.3).
> **Amended 2026-12-29** (D53), after the spec was done: the emails to guests are in English only; AC-8.2 changes and A24 no longer holds. No other criterion changes (51 criteria).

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
- **title** — the name guests see at the top of the portal and on their emails: a desk's **own
  title** when it has one, else the **default title** (D51). Not the title of a ticket.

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
  email that names the desk (by its project's name), carries the desk's title (AC-10.8) and says
  how to sign in (D9, D51).
- AC-2.5 Given a manager removes an entry, then that guest is refused on that desk from their next
  request on (A5).
- AC-2.6 Given a guest removed from one desk's list who is still on another desk's list, then
  their access to the other desk is unchanged (D7).
- AC-2.8 Given a removed address is added back to the same list, then the guest sees the tickets
  they own again (A6).

### US-2, continued: a guest chosen among the client's CRM contacts
As someone who manages a project, I want to pick a guest from the contacts the CRM already holds for
the project's client, so that I do not retype a name and an address we already have.

- AC-2.10 Given an active desk of a project neither closed nor cancelled, when a manager adds a guest,
  then they can choose one of the non-archived CRM contacts of the project's client company, and the
  form is filled with that contact's name and email address; a contact without an address fills the
  name only and the form says the CRM holds no address (D41, D42, A27).
- AC-2.11 Given a form filled from a contact, then the manager can still change the name and the
  address before adding, and the entry is one like any other: the same refusals (AC-2.2, AC-2.3) and
  the same access email (AC-2.4) (D41).
- AC-2.12 A guest can always be added by typing an address, also when the client has no contacts or
  the CRM cannot be read (D41).
- AC-2.13 A contact of another company is never offered nor read, and a person without the
  manage-projects capability for the project's entity is refused the contacts (D8, D42).
- AC-2.14 Given a guest added from a contact, when that contact is later changed, archived or erased in
  the CRM, then the desk's list is unchanged (D41, A26).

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
- AC-3.11 Every page of the portal, signed in or not, shows a title (the desk's or the default:
  AC-10.7, AC-10.9) and a link to wellD's privacy notice (D45, D51).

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

### US-10 The title guests see
As someone who manages a project, I want to give its desk a title of its own, so that the
client's people read a name that fits them.

- AC-10.1 The default title is "Service desk WellD", spelled so. A deployment can set another one,
  with no Operai screen, and it then applies wherever this spec says the default title. A setting
  that AC-10.3 counts as empty means "Service desk WellD"; one that AC-10.4 would refuse is
  refused when the deployment starts, and is never shown (D51, A28).
- AC-10.2 Given a project with a desk, then its Desk card has an optional field, "Title" ("Titolo"
  in Italian), where a holder of the manage-projects capability for the project's entity saves,
  changes or empties the desk's own title. While the desk has none, the card shows the default title
  as what guests see. A newly activated desk has none; activating asks for none (D8, D51, A29).
- AC-10.3 Spaces at the start and end of a title are removed before it is counted and saved. A title
  that is empty, or holds no character that can be seen (only spaces or invisible characters, D52),
  leaves the desk with no title of its own: the field reads empty and
  guests see the default title. A saved title is shown as written, the same in English and Italian,
  and in full on a portal page, also on a narrow phone screen (D51).
- AC-10.4 A title of 60 characters is accepted. One of more than 60, or one holding a line break or
  another control character, is refused: the manager is told why, the desk keeps the title it had,
  and nothing is cut short and saved. Any other characters are accepted; a title is never read as
  markup or turned into a link by Operai, and never changes an email's sending address or recipient
  (D51, A30).
- AC-10.5 Given a person who can read the Desk card but lacks the manage-projects capability for
  the project's entity, then the card shows them the title guests see and no way to change it; an
  attempt to change it is refused and nothing changes. As for the desk's other changes, one made
  from a card that is out of date is refused and nothing changes (D8, D51).
- AC-10.6 Given a closed or cancelled project, when a manager changes or empties a desk's title,
  then it is refused and nothing changes (D32). Given a deactivated desk of a project neither closed
  nor cancelled, then its title can be changed. Deactivating and reactivating a desk keep its title
  (A31).
- AC-10.7 Given a signed-in guest on a desk, then each page of that desk (its tickets, one ticket,
  a new ticket, editing a ticket), once loaded, shows that desk's title, or the default title, as the
  portal's name and in the browser tab's title. The project's name stays where it is today, beside
  the title, and the menu of desks still lists them by project name; moving to another desk shows
  that desk's title (D51).
- AC-10.8 Given an address is added to a desk's list, then the access email shows the title that
  desk has when the email is sent, or the default title, as its sender name and in its header and
  footer, in place of the fixed name "Service desk by wellD". The sending address is unchanged. A
  later change of title sends no email and alters none already sent (D50, D51).
- AC-10.9 The sign-in page (both steps), the email with the sign-in code (sender name, header and
  footer) and every portal page that is not a desk's (no access to any desk, desk not available,
  page not found, a page that could not be loaded) show the default title, also for a guest whose
  only desk has a title of its own (D50, D51).
- AC-10.10 Given a guest has a page of a desk open, when a manager changes or empties that desk's
  title, then the next page of the desk the guest opens, or a reload, shows the new title; they stay
  signed in and nothing they have typed or chosen is lost (A32).
- AC-10.11 Nobody who has not signed in learns a desk's own title: to someone without a guest
  session, no portal page, browser tab title or answer of the portal to a request gives it, also at
  the address of a desk or a ticket, and neither does the email with the code. The one exception is
  the access email (AC-10.8), sent to an address added to that desk. A signed-in guest learns the
  titles only of active desks that list them (D51).

### US-8 Language
As a guest or a colleague, I want the desk in my language, so that I read it as the rest of
Operai.

- AC-8.1 Every portal page and every new Operai screen of the four service desk specs (the base,
  this one, the webhook and the guest erasure) exists in English and Italian (A1).
- AC-8.2 Every email to a guest has its text, subject included, in English only, whatever the
  desk, the guest or the portal's language (D53); the title is not translated (AC-10.3).

## Non-goals

- **Desks, their list, the default assignee and wellD-side tickets**: the base spec,
  `service-desk`. This spec only observes them through a guest, and adds to the Desk card the choice
  of a CRM contact when adding a guest (AC-2.10) and the desk's title (AC-10.2).
- **A lasting link between a guest and a CRM contact**: the choice only fills the form (D41). Erasing
  a person means erasing them in the CRM and as a guest (A26).
- **Contacts of other companies, and desks on internal projects** (D42).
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
- **An admin screen for the default title, or a title per language**: the default is a deployment
  setting, and a title is written once (D51).
- **Another sending address or domain for guest emails**, for all desks or per desk: only the sender
  name follows the title (D50).

## Assumptions (from the ledger — strike any that is wrong)

A1, A2, A4–A7, A9, A10, A21–A24, A26 and A27 as written in `ledger.md`. A21–A24 were added while writing the
original spec, not asked:

- A21 Asking a code for an unlisted address looks exactly like asking one for a listed address
  (no email is sent), so the sign-in page never tells who is on a list.
- A22 A code is valid for 10 minutes, works once, and stops working after 5 wrong attempts.
- A23 The ticket owner's name (or email address) is shown to every guest of the desk, since every
  guest reads every ticket (D10).
- ~~A24 Emails to guests are bilingual (Italian and English) because a guest's language is unknown
  before they first sign in.~~ Replaced by D53 on 2026-12-29: English only.

A28–A32 were added with the D50/D51 amendment, not asked:

- A28 The deployment's default title follows the limits of a desk's title; empty means "Service
  desk WellD".
- A29 A desk's title is set in the Desk card after activation, not while activating.
- A30 A title follows the rules of a guest's name (outer spaces removed, no control characters),
  with its own limit of 60; no other character or wording is refused.
- A31 A title is changed under the same conditions as the default assignee: not on a closed or
  cancelled project, but also on a deactivated desk of an open one.
- A32 A new title reaches an open page at the guest's next page or reload, as a ticket's new state
  does (AC-6.7); the page is not refreshed for it.

## Constraints

Technical decisions taken by the user, recorded verbatim in substance:

- The guest is a new kind of principal, a person outside wellD's domains who is never an Operai
  account (F4): it needs an ADR at plan time.
- A ticket is a project task with an external mark (D5): a guest's ticket is a task in the same
  place as every project task.
- No calling application is named in the specs (user, 2026-12-21).
- The portal's fonts are served by us, never by Google, so no guest's network address reaches
  Google (D44).
- A signed-in guest has write limits: 20 tickets and 60 files per hour, per guest (D46).
- When two people edit one ticket at the same time the last save wins, as for internal tasks
  today (D47).
- The default title is a deployment setting with no admin screen (D51).
- The guest emails keep their sending address; it and the portal's address keep "operai" in them
  (D50).
- Go-live item, owner management: the address and the text of wellD's privacy notice (AC-3.11)
  are supplied before go-live (D45).

## Open questions

- None.
