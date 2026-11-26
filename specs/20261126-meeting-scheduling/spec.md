---
id: 20261126
slug: meeting-scheduling
status: in-progress
rigor: production
created: 2026-11-26
approved: 2026-11-26
depends-on: 20261104-meetings, 20261110-activities, 20261111-push-notifications
---

# Meeting scheduling — plan a meeting in Google Calendar from a deal, a company, a project or a task

> **Origin and owner decisions.** Requested on 2026-11-25 ("creare degli eventi a calendario a
> partire da lead/deal/task/project e poter linkare un operai-meeting per prendere le note").
> The shape was settled with the owner in an interview on 2026-11-25 (decisions D1 to D10) and
> four follow-ups on 2026-11-26 (D11 to D14):
> - **D1** A scheduled event is a real event in the organiser's Google Calendar, with invitations;
>   Operai also has a **Calendar** page.
> - **D2** Operai acts on Google Calendar *as the person scheduling* (see Constraints).
> - **D3** The Calendar page shows the viewer's whole Google calendar, with Operai meetings marked;
>   of colleagues only free/busy, never event details.
> - **D4** Scheduling an event **is** creating a meeting: every calendar event made from Operai is
>   a `draft` meeting meant to be recorded. There is no event without a meeting.
> - **D5** A meeting scheduled from a task is linked to the task's parent (deal, company or
>   project); the task only shows the meeting. Company becomes a host.
> - **D6** Changes made in Google (time moved, event cancelled, invitee answers) come back to
>   Operai. A meeting that has been recorded is never changed by the calendar.
> - **D7** External invitees come from the host's CRM contacts or are typed as an email address.
>   Every invitation states that the meeting may be recorded.
> - **D8** An online event gets a video-call link automatically; the organiser is reminded to
>   record at the start and, if nothing was captured, after the end. An unrecorded meeting
>   suggests no hours.
> - **D9** Only for oneself; only the creator changes time and invitees; a deactivated creator's
>   future meetings are cancelled.
> - **D10** Non-goals and rigor as listed below.
> - **D11** Picking a CRM contact copies name and email onto the meeting; no link to the contact
>   is kept (the non-goal of specs/20261104-meetings stands).
> - **D12** A cancelled meeting's CRM activity stays in the timeline, marked cancelled.
> - **D13** An existing `draft` meeting with a host can be put in the calendar later.
> - **D14** Deleting a scheduled meeting in Operai cancels its event, and Google tells the invitees.

## Amendments

2026-11-26, source: design stage (design.md § Gaps G1 to G10), decided by the user the same day
after approval. The body below is already updated.

- **A1 (AC-6.6, G4).** A reader of the task who cannot open the meeting sees "Scheduled meeting:
  <date-time>" without the meeting's title or link; the title and link show only to those who can
  open the meeting.
- **A2 (AC-2.1, G2).** The participant limit is the existing one of specs/20261104-meetings
  AC-5.1: up to 30 people added, the creator not counted.
- **A3 (AC-4.3, AC-4.4, G6).** Cancelling or deleting a scheduled meeting whose event cannot be
  cancelled (Google unavailable or refusing) changes nothing; the creator is told to try again.
- **A4 (AC-8.1, G1).** The Calendar page is part of the gated Meetings tool (`meetings:access`),
  not of the ungated My meetings entry.
- **A5 (consequential, G3, G5, G7, G9, G10).** Amends list completed (AC-11.7, AC-5.1, US-14 of
  specs/20261104-meetings); a scheduled meeting cannot be unlinked or relinked (new AC-4.8); a
  task without a parent offers no scheduling (AC-1.2); availability covers every day the planned
  time touches (AC-8.4); declined events are shown, marked (AC-8.2).

2026-11-26, source: plan gate (plan.md § Proposed spec amendments PA-1 to PA-5), all five accepted
by the owner the same day. The body below is already updated.

- **A6 (AC-2.3, PA-1).** A project's client-company contacts are offered only to a person who can
  read the CRM; others type addresses.
- **A7 (AC-10.1, PA-2).** A creator whose Google account can no longer be acted on still has their
  future scheduled meetings cancelled in Operai; the event is left to Google and the failure is
  recorded for an administrator.
- **A8 (AC-4.4, PA-3).** Deletion by a holder of `meeting:erase` follows the same rule as the
  creator's: the event is cancelled first, and nothing is deleted if it cannot be.
- **A9 (AC-5.1, AC-1.3, PA-4).** A planned time changed in Google is taken as it is; an event made
  recurring in Google is no longer followed.
- **A10 (AC-8.2, PA-5).** Working-location entries are not shown on the Calendar page.

## Problem

Salespeople and project leads plan client meetings in Google Calendar and work the deal or the
project in Operai, so the two never meet. The meeting Operai can record and summarise has to be
created by hand, a second time, usually at the last minute or not at all, and then the meeting is
neither recorded nor filed on the deal or project it was about. When the meeting moves or is
cancelled in the calendar, Operai does not know. The people who most need the notes (the deal
owner, the project team) are the ones who most often lose them.

## Domain language

Terms of specs/20261104-meetings (meeting, creator, participant, Operai participant, external
participant, host, host reference, host notice, host-visible, frozen meeting, meeting activity,
meeting status) and specs/20261110-activities (activity, task) are reused as defined there.

- **scheduled meeting** — a meeting that has a **calendar event**. It is created in `draft`
  and stays `draft` until it is recorded, uploaded or typed (specs/20261104-meetings).
  _Avoid:_ appointment, booking.
- **calendar event** — the event in the creator's Google Calendar that belongs to exactly one
  scheduled meeting. The creator is its **organiser**.
- **planned time** — the start and end the creator chose for a scheduled meeting. Distinct from
  the duration of what was recorded.
- **invitee** — a person who receives the calendar event's invitation: each Operai participant
  and each external participant with an email address.
- **invitee answer** — what an invitee replied to the invitation: `accepted`, `declined`,
  `tentative`, or `no answer`.
- **recording notice** — the fixed sentence, in the meeting's language, that every invitation
  carries to say that the meeting may be recorded and transcribed.
- **availability** — for an Operai participant, the busy intervals of their calendar, without
  titles or any other detail.
- **cancelled** — a new meeting status: a scheduled meeting whose event was cancelled before
  anything was captured. A cancelled meeting is read-only.
- **origin task** — the task a meeting was scheduled from, if any. The task shows the meeting;
  the meeting's host is the task's parent.

## Constraints

Owner decisions recorded verbatim (2026-11-25); the plan works within them and does not reopen
them.

- "Evento vero su Google Calendar con inviti."
- "Identità: service account con domain-wide delegation che impersona il chiamante
  (organizzatore = chiamante). ADR + OWASP obbligatori; step console Workspace admin + chiave SA
  su Railway sono step dell'owner."
- "Sync bidirezionale via Google watch channels (webhook con token di verifica, rinnovo canali,
  riconciliazione periodica)."
- "Eventi online: link Meet automatico."
- "Tutto vive in meetings-api; nessun servizio nuovo." (D4)

Existing rules that bind this spec:

- Data residency, sign-in, tool access and live permission resolution as in
  specs/20261104-meetings (Constraints); a failure of the authorization service or of the
  identity service never turns into an allow.
- Copy exists in English and Italian (`it: typeof en` parity); dates, times and durations use the
  library formatters and the viewer's time zone; ids and date-times in API contracts are ISO 8601.
- The delegated access reaches every calendar of the domain. Operai may use it only for the
  caller's own calendar (create, change, cancel, read) and for the availability of the people
  the caller is scheduling with. Nothing else, ever (US-8).

## User stories

### US-1: Schedule a meeting from where I work
As a salesperson or project member with meetings access, I want to plan a meeting from the deal,
company, project or task I am working on, so that the calendar invitation and the Operai meeting
exist at once, filed in the right place.

**Acceptance criteria:**
- AC-1.1: Given a user with `meetings:access` who can open a deal, a company or a project, when
  they choose "Schedule meeting" on its page, then a scheduling form opens with the title
  prefilled (the deal's, company's or project's title) and the host set to that entity, shown as
  "<Entity> · <title>".
- AC-1.2: Given a task, when its viewer (holding `meetings:access` and able to open the task's
  parent) chooses "Schedule meeting" on it, then the form opens with the title prefilled with the
  task's title, the host set to the task's parent (the deal, else the company, of a pre-sales
  task; the project of a project task), and the task recorded as the origin task. A task with no
  parent offers no "Schedule meeting" (A5).
- AC-1.3: Given the form, then it asks for title (1-200 characters), format (`in_person` |
  `online`), language (Italian or English), planned start and planned end, and participants.
  The planned start must be in the future, the planned end after it and at most 3 hours later;
  otherwise nothing is created and the invalid fields are named.
- AC-1.4: Given a valid form, when it is submitted, then exactly one meeting is created in
  `draft` with the host, title, format, language, participants and planned time, and exactly one
  calendar event in the caller's calendar, with the caller as organiser, the planned time, the
  title, the invitees, the recording notice and a link to the meeting.
- AC-1.5: Given the calendar event cannot be created (Google is unavailable or refuses), then no
  meeting is created, the form keeps what was typed, and it says the calendar could not be
  reached and to try again. There is never a scheduled meeting without its event, nor an event
  without its meeting.
- AC-1.6: Given a submission repeated after a timeout or a double click, then at most one meeting
  and one event exist.
- AC-1.7: Given an `online` meeting, then its calendar event carries a video-call link created
  with it; given an `in_person` meeting, then it carries none.
- AC-1.8: Given a user without `meetings:access`, or who cannot open the host entity, then
  "Schedule meeting" is absent and a scheduling request is refused as in specs/20261104-meetings
  AC-1.4 and AC-1.5.
- AC-1.9: Given a caller whose Google calendar cannot be acted on (no account in the domain, or
  the domain does not permit it), then scheduling is refused with a message saying the calendar
  is not available for their account, and nothing is created.

### US-2: Who is invited
As the organiser, I want to invite colleagues and client contacts without retyping addresses, so
that the right people get the invitation.

**Acceptance criteria:**
- AC-2.1: Given the form, then the caller, as creator, is always an invitee, and can add up to 30
  participants, the creator not counted (specs/20261104-meetings AC-5.1, A2): active Operai users,
  picked by live name, and external participants.
- AC-2.2: Given a meeting whose host is a deal or a company, then the form offers the CRM
  contacts of that company that have an email address, by name and email. Picking one adds an
  external participant with that contact's name, organisation and email copied; no reference to
  the contact is kept (D11).
- AC-2.3: Given a meeting whose host is a project that has a client company in the CRM, then the
  form offers that company's contacts as in AC-2.2 to a person who can read the CRM; given a
  project without one, or a person who cannot read the CRM, it offers none (A6).
- AC-2.4: Given the form, then an external participant can also be added by typing a name (1-100
  characters) and an email address; an invalid address is named and nothing is created.
- AC-2.5: Given a scheduled meeting, then every external participant has an email address and is
  an invitee. External participants are still never accounts, are never notified by Operai and can
  see nothing in Operai (specs/20261104-meetings AC-5.1).
- AC-2.6: Given the CRM contact a participant was copied from is later changed or erased, then
  the meeting's participant is unchanged (the two erasure paths stay separate, D11).

### US-3: The invitation says the meeting may be recorded
As wellD, I want every invited person to know beforehand that the meeting may be recorded, so
that no client learns it only when the recording starts.

**Acceptance criteria:**
- AC-3.1: Given any calendar event created or changed by Operai, then its description starts with
  the recording notice in the meeting's language, followed by the link to the meeting.
- AC-3.2: Given the recording notice, then its text is exactly the owner's approved wording (O1),
  in Italian and in English, and it is the same for every meeting.
- AC-3.3: Given the description, then it contains nothing else from Operai: no host name, no deal
  value, no agenda, no note.
- AC-3.4: Given the recording notice, then it does not replace the consent attestation: recording
  a scheduled meeting still requires it (specs/20261104-meetings AC-4.1).

### US-4: Change, cancel or delete from Operai
As the organiser, I want to move, change or cancel the meeting in Operai and have the invitation
follow, so that I do not edit two places.

**Acceptance criteria:**
- AC-4.1: Given a scheduled meeting in `draft`, when its creator changes the title, planned time,
  format or participants, then the calendar event is changed the same way and the invitees get
  Google's update. The rules of AC-1.3 and US-2 apply to the change.
- AC-4.2: Given the event cannot be changed (Google is unavailable or refuses), then the meeting
  is not changed either and the creator is told to try again.
- AC-4.3: Given a scheduled meeting in `draft`, when its creator cancels it, then it becomes
  `cancelled` and its calendar event is cancelled, and Google sends the cancellation to the
  invitees (D14). Given the event cannot be cancelled (Google is unavailable or refuses), then the
  meeting is not changed and the creator is told to try again (A3).
- AC-4.4: Given a scheduled meeting in `draft` whose planned end is in the future, when its
  creator deletes it, then its calendar event is cancelled as in AC-4.3 before the meeting is
  deleted (specs/20261104-meetings AC-4.6); if the event cannot be cancelled, nothing is deleted
  and the creator is told to try again (A3). A holder of `meeting:erase` deleting such a meeting
  follows the same rule (A8). Given one whose planned end has passed, or a meeting
  no longer in `draft`, when it is deleted, then its calendar event is left as it is.
- AC-4.5: Given a scheduled meeting, then only its creator can change its title, planned time,
  format and participants, or cancel it; Operai participants can edit its agenda as today
  (specs/20261104-meetings), and nothing else about it.
- AC-4.6: Given a meeting that has left `draft` (recording started, file uploaded or text typed),
  then Operai never changes its calendar event again, and its planned time can no longer be
  changed.
- AC-4.7: Given a `cancelled` meeting, then it can be read and deleted by its creator and opened
  by those who could open it before, and nothing else: it cannot be recorded, uploaded to, edited
  or rescheduled.
- AC-4.8: Given a scheduled meeting, then its host reference cannot be removed or changed, and it
  is not offered when linking an existing meeting to a host; a meeting must be cancelled or
  deleted to leave its host (A5).

### US-5: Changes made in Google come back to Operai
As the organiser, I want a meeting I move or cancel from my phone's calendar to be moved or
cancelled in Operai too, so that Operai never shows a meeting that is not happening.

**Acceptance criteria:**
- AC-5.1: Given a scheduled meeting in `draft`, when its calendar event's start or end is changed
  in Google, then the meeting's planned time takes the new values within 5 minutes,
  as they are, even if in the past or longer than 3 hours (the rules of AC-1.3 apply to changes
  made in Operai). An event made recurring in Google is no longer followed (A9).
- AC-5.2: Given a scheduled meeting in `draft`, when its calendar event is cancelled or deleted in
  Google, then the meeting becomes `cancelled` within 5 minutes.
- AC-5.3: Given a scheduled meeting in `draft`, when its event's title is changed in Google, then
  the meeting's title follows within 5 minutes.
- AC-5.4: Given an invitee answers the invitation, then the meeting shows that answer next to the
  participant within 5 minutes; a participant with no answer shows "No answer".
- AC-5.5: Given invitees added or removed in Google, then the meeting's participants are not
  changed, and the next change made from Operai (AC-4.1) sets the event's invitees to the
  meeting's participants again (Operai is the record of who takes part).
- AC-5.6: Given a meeting that has left `draft`, then no change in Google alters it: not its
  title, not its time, not its status.
- AC-5.7: Given a change in Google that Operai was not told about at once (a lost or delayed
  message), then it is still applied within 1 hour.
- AC-5.8: Given a message claiming to come from Google that cannot be verified, then nothing is
  changed.
- AC-5.9: Given the same change reported more than once or out of order, then the meeting ends in
  the state of the latest version of the event, and no host notice is sent twice for it.

### US-6: The task and the host see the meeting
As someone working the deal, company, project or task, I want the scheduled meeting to appear
there, so that the next step with the client is visible.

**Acceptance criteria:**
- AC-6.1: Given a scheduled meeting, then it appears in its host's Meetings section and in My
  meetings with its planned start, a "Scheduled" mark and its status, under the existing
  visibility rules (specs/20261104-meetings AC-5.2, AC-11.2).
- AC-6.2: Given a company, then its page has a Meetings section listing the meetings whose host is
  that company (not its deals' meetings, specs/20261104-meetings AC-11.7), with "Schedule
  meeting" and "Start meeting" as for a deal.
- AC-6.3: Given a meeting whose host is a company, when it is host-visible, then it can be opened
  by those who can open the company and hold `meetings:access` and `deal:financials` (as for a
  deal, specs/20261104-meetings AC-5.6).
- AC-6.4: Given a meeting with a deal or a company as host, then the CRM meeting activity of
  specs/20261104-meetings US-14 is created on the company (referencing the deal, if the host is a
  deal) with the planned start as occurred-at, and follows changes of title and planned time.
- AC-6.5: Given that meeting becomes `cancelled`, then its CRM activity stays and shows
  "Cancelled" (D12); it is removed only when the meeting is deleted or unlinked, as today.
- AC-6.6: Given a meeting with an origin task, then the task shows "Scheduled meeting: <date-time>",
  and "Cancelled" when it is cancelled. To a reader who can open the meeting, the line also shows
  the meeting's title as a link to it; to a reader who cannot, it shows neither title nor link
  (A1). The line disappears when the meeting is deleted.
- AC-6.7: Given one task, then several meetings may be scheduled from it; each is shown.
- AC-6.8: Given a meeting with a project as host, then nothing is written to Projects
  (specs/20261104-meetings A18 stands); the project's Meetings section and the origin task show it.

### US-7: Put an existing meeting in the calendar
As a creator, I want to give a calendar event to a meeting I already started preparing, so that I
do not create it again.

**Acceptance criteria:**
- AC-7.1: Given a meeting in `draft` that has a host and no calendar event, when its creator
  chooses "Add to calendar", then the scheduling form opens with its title, format, language,
  participants and host, asks for the planned time, and on submit the meeting becomes a scheduled
  meeting under the rules of US-1 to US-3.
- AC-7.2: Given a standalone meeting, a meeting no longer in `draft`, or a caller who is not its
  creator, then "Add to calendar" is absent and the request is refused.
- AC-7.3: Given a meeting whose external participants lack an email address, then the form asks
  for one for each, or for their removal, before it can be submitted (AC-2.5).

### US-8: The Calendar page
As an employee with meetings access, I want to see my week in Operai with the Operai meetings
standing out, and to see when my colleagues are free while scheduling, so that I plan without
switching to another tab.

**Acceptance criteria:**
- AC-8.1: Given a user with `meetings:access`, then the Meetings tool has a Calendar page, reached
  next to My meetings; a user without it has no Calendar page (A4). It shows a week (default: the current one) and a day view, navigable by week
  and by day, from the keyboard.
- AC-8.2: Given the Calendar page, then it shows every event of the viewer's own primary Google
  calendar in the shown period, with its title and time as in Google; an event the viewer declined
  is shown marked "Declined" (A5). Working-location entries are not shown (A10).
- AC-8.3: Given an event that is the calendar event of a scheduled meeting the viewer can open,
  then it is marked as an Operai meeting, shows its host ("Deal · <title>") and links to the
  meeting; an Operai meeting the viewer cannot open is shown as an ordinary Google event.
- AC-8.4: Given the Calendar page, then it never shows any other person's events. Given the
  scheduling form, then for each Operai participant it shows their availability over every day the
  planned time touches (A5), as busy intervals without title, place, invitees or any other detail.
- AC-8.5: Given a colleague whose availability cannot be read, then they are shown as
  "Availability unknown" and scheduling is still possible.
- AC-8.6: Given Google is unavailable, then the Calendar page says the calendar cannot be loaded,
  and still lists the viewer's scheduled meetings of the period from Operai.
- AC-8.7: Given the Calendar page, then scheduling from it is not offered (scheduling needs a host,
  see Non-goals); each Operai meeting links to its host.

### US-9: Reminded to record
As an organiser, I want Operai to remind me when the meeting starts, so that a scheduled meeting is
actually recorded.

**Acceptance criteria:**
- AC-9.1: Given a scheduled meeting in `draft`, when its planned start arrives, then its creator
  receives a notification "<title> starts now — start the recording", linking to the meeting,
  in-app and as a push where they enabled pushes (specs/20261111-push-notifications).
- AC-9.2: Given that meeting is still `draft` 15 minutes after its planned end, then its creator
  receives one more notification "<title> was not recorded — upload a file or type the notes",
  linking to the meeting.
- AC-9.3: Given a meeting that is `cancelled`, deleted or no longer `draft`, then neither
  reminder is sent; a meeting rescheduled before a reminder is due is reminded at its new time.
- AC-9.4: Given each reminder, then it is sent at most once per planned time, and its text exists
  in English and Italian, carrying the title and nothing else of the meeting.
- AC-9.5: Given a meeting that stays `draft` or becomes `cancelled`, then it suggests no hours
  (specs/20261112-meeting-hours AC-1.2 stands; the planned time is never used as a duration).

### US-10: A deactivated creator leaves no orphan invitations
As wellD, I want the future meetings of someone who leaves to be cancelled, so that clients are not
left with invitations nobody will attend.

**Acceptance criteria:**
- AC-10.1: Given a creator whose account is deactivated, then each of their scheduled meetings in
  `draft` whose planned start is in the future becomes `cancelled` and its calendar event is
  cancelled with Google's cancellation to the invitees, within 1 hour of the deactivation. If the
  creator's Google account can no longer be acted on (suspended or deleted in Google Workspace),
  the meeting still becomes `cancelled`, its event is left to Google, and the failure is recorded
  for an administrator (A7).
- AC-10.2: Given those meetings, then their hosts and origin tasks show them as cancelled
  (AC-6.5, AC-6.6), and the creator's other meetings are frozen as today
  (specs/20261104-meetings AC-5.11).
- AC-10.3: Given the account is reactivated, then the cancelled meetings stay cancelled.

## Amends

When this spec is approved, the following change in other specs (to be written into them at
implementation, with a reference to this spec):

- **specs/20261104-meetings, Non-goals**: "calendar integration" no longer holds; meeting bots and
  Zoom/Teams/Meet apps stay out.
- **specs/20261104-meetings, AC-11.1**: the registered hosts are the CRM (`deal`, `company`) and
  Projects (`project`); the company host receives host notices, like the deal.
- **specs/20261104-meetings, AC-11.8**: host notices also report a meeting becoming `cancelled`,
  carrying meeting id, event and creator id.
- **specs/20261104-meetings, Domain language**: meeting status gains `cancelled`.
- **specs/20261104-meetings, AC-11.7**: a company page lists the meetings whose host is that
  company (still not its deals' meetings).
- **specs/20261104-meetings, AC-5.1**: an external participant may carry an email address; on a
  scheduled meeting it must, and Google (not Operai) sends them the invitation.
- **specs/20261104-meetings, US-14**: the meeting activity is also created for a meeting whose host
  is a company (on that company, no deal), and shows "Cancelled" for a cancelled meeting.
- **specs/20261104-meetings, AC-1.7**: the host reference of a scheduled meeting cannot be removed
  or changed (AC-4.8).
- **specs/20261104-meetings, AC-1.3**: the date-time may be in the past except for a scheduled
  meeting (AC-1.3 of this spec).
- **specs/20261101-crm, Non-goals**: "Email/calendar sync" becomes "Email sync"; the company page
  gains a Meetings section (AC-6.2).
- **specs/20261110-activities**: a task shows the meetings scheduled from it (AC-6.6).

## Non-goals

- **Recurring meetings.** Each occurrence would need its own meeting, recording and sync (D10).
- **Scheduling without a host**, including from the Calendar page (D10).
- **Turning events created in Google into Operai meetings.** The Calendar page shows them; a
  meeting is born only in Operai (D10).
- **Rooms and resources** (D10).
- **Choosing the time automatically.** Availability is shown; the person picks (D10).
- **Calendars other than Google** (Outlook, iCloud) (D10).
- **Scheduling on someone else's behalf.** The organiser is always the caller (D9).
- **Seeing a colleague's events**, titles or details; only availability (D3).
- **Linking external participants to CRM contacts.** Names and emails are copied (D11).
- **Taking invitee changes made in Google into Operai** (AC-5.5).
- **Emails from Operai.** Invitations, updates and cancellations are Google's; Operai sends none.
- **Hours from a meeting that was not recorded** (D8, AC-9.5).
- **Scheduling meetings longer than 3 hours** (the recording limit of specs/20261104-meetings).

## Open questions

All closed by the owner on 2026-11-26, at approval.

- [x] O1 The exact recording notice (AC-3.2): the owner closed it accepting the working text as
  the wording. IT: "Questo incontro potrà essere registrato e trascritto da WellD per la presa di
  note." EN: "This meeting may be recorded and transcribed by WellD for note-taking."
  — owner: user
- [x] O2 `welld.ch` and `welld.it` are in the same Google Workspace: the delegated access covers
  both domains (AC-1.9). — owner: user
- [x] O3 The owner accepts that the delegated access reaches every calendar of the domain, used
  only as Constraints and US-8 allow; the ADR and the OWASP review remain mandatory deliverables
  of the plan and of QE. — owner: user
