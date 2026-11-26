---
spec: 20261126
status: draft
---

# Design: Meeting scheduling — plan a meeting in Google Calendar from a deal, a company, a project or a task

Sources read: `spec.md` (approved 2026-11-26, no plan yet), `specs/20261104-meetings/design.md` and its spec (A18, AC-5.1,
AC-11.x, US-14), `operai-ui/docs/building-pages.md`, `operai-ui/docs/design-system.md`, `operai-ui/src/index.ts`,
`meetings-ui` (`NewMeetingPage`, `MeetingPage` cards, `HostMeetings`, `ParticipantsCard`, `EditParticipantsDialog`,
`statusMeanings`, `MeetingsShell`, routers), `crm-ui` (`ActivityItem`, `MeetingsSection`, `CompanyDetailPage`),
`projects-ui` (`ProjectTaskItem`, `MyTasksPageRow`, `MeetingsSection`, `lib/meetings.ts`), `shell` (`UserMenu`),
`meetings-api/src/lib/notificationCopy.ts`.
Headless run: the visual companion was not enabled and no browser inspection was done; every layout decision is expressed in
library components and token utilities (ADR 20261031-one-styling-dialect-token-utilities). No colour is invented.

Visual direction: not applicable. Meetings is an existing tool inside the `@operai/ui` design system, so the system wins and
there is no `## Visual direction` section.

## Conventions used throughout

All conventions of `specs/20261104-meetings/design.md § Conventions` stand (page skeleton, state order 403 / loading / failed /
empty / loaded, `StatusBadge` for statuses and `Badge` for flags, date formatters only, `can` flags from the server and never
`usePermissions()` for control state, deep links `/my-meetings/m/<id>`). Additions for this feature:

- **Library**: `@operai/ui` on Vite + React + Tailwind 4 + TanStack Router (not Mantine). Source: `AGENTS.md`, `operai-ui/src/index.ts`.
- **"Scheduled" is a flag, not a status.** A scheduled meeting is a `draft` with a calendar event (spec: "stays `draft`"), so
  it shows its status badge (`draft`) AND a `Badge` "Scheduled" with the `calendar` icon (exists in `Icon`). One tiny helper
  `ScheduledBadge` is used by every meetings-ui surface so the mark is identical everywhere.
- **"Cancelled" is a status.** `DerivedStatus` gains `cancelled`, mapped in `statusMeanings.ts` to the dictionary meaning
  `voided` ("No longer counts: discarded, cancelled, ..."; muted tone, `ban` icon). Nothing new in the dictionary.
- **Invitee answer** is a status of the invitation: one map `ANSWER_MEANING` in `statusMeanings.ts`:
  `accepted -> active`, `declined -> failed`, `tentative -> info`, `noAnswer -> pending`. Label always in words and with the
  glyph; colour never carries it alone.
- **Time**: all times in the viewer's time zone through library formatters. The library has no time-only, range or weekday
  formatter, so three are added (see Component inventory); no `toLocaleString`, no hand formatting.
- **Google failure vocabulary** (one function `scheduleErrors.ts`, plan's error codes to a key): `calendar_unavailable`
  (Google unreachable) and `calendar_refused` (Google rejected the event) both read as a `Banner tone="danger"` that says
  nothing was created or changed and offers Try again; `calendar_not_available` (AC-1.9) reads as the account message below.
  Every form keeps what was typed on any of them (AC-1.5, AC-4.2).
- **Routes** (`./App`, base `/meetings`, gated by `meetings:access`): add `/schedule` (new scheduled meeting from a host),
  `/m/$id/schedule` (Add to calendar, and Edit schedule: the same page), `/calendar`. `./MyMeetings` gains no route: its
  meeting page reaches `/m/$id/schedule` through `navigateSuite`, like the existing "New meeting" entry. Search string of
  `/schedule`: `?hostApp&hostType&hostId&title&originApp&originTask` (the task fields only from a task); calendar:
  `?view=week|day&date=YYYY-MM-DD`.
- **Decision: new page, not an extension of `NewMeetingPage`.** The two forms share the host lookup, host problem frames
  (`not found`, `unavailable`, `forbidden`), the title / format / language fields and the radio helper, which are extracted
  from `NewMeetingPage` into shared pieces (`useHostLookup`, `HostProblemFrame`, `MeetingBasicsFields`) and used by both;
  `NewMeetingPage` behaviour does not change. A separate page is justified because the field sets differ materially: scheduling
  has no source and no agenda, adds an end time, a participant list with emails, a recording-notice preview and availability,
  and has three modes (new, add-to-calendar, edit). Forcing both into one component would put mode switches on every field.

---

## Flows

Entry points: (a) deal / company / project page, Meetings card; (b) a task row in CRM (timelines, Tasks page) or Projects (project
tasks, My tasks); (c) a draft meeting page ("Add to calendar", "Edit schedule"); (d) Calendar page (view only); (e) a notification.
Success exits are named; error exits are in § Screens & states.

### F1. Schedule from a deal, company or project (US-1 AC-1.1, AC-1.3 to AC-1.7, AC-1.9; US-2; US-3)
1. Host page, Meetings card (`HostMeetings`) -> **Schedule meeting** (only if `usePermissions()` has `meetings`; absent otherwise,
   AC-1.8). A real `<a href>` whose click calls `navigateSuite('/meetings/schedule?hostApp=..&hostType=..&hostId=..')`.
2. **Schedule meeting** page loads the host (`GET /hosts/...`, as the caller) and the scheduling preflight (calendar available for
   my account; recording notice text; see Needs from the plan). The form is usable as soon as the preflight answers; the host line
   shows a skeleton until the host answers. Title is prefilled with the host's title; "Linked to: Deal · <title>" is read-only.
3. The person fills Details, When, Participants. Participants: picks colleagues (live names), picks CRM contacts of the host's
   company (name, organisation, email copied), or types name + email (US-2). Availability of the Operai participants for the
   chosen day updates beside the list (F3).
4. **Schedule meeting** (primary) -> client validation (AC-1.3, AC-2.4) -> `POST` with an idempotency key held for the life of the
   form (AC-1.6) -> 201 -> navigate to the new meeting page with a `Saved` banner "Meeting scheduled. Google Calendar sends the
   invitations." and, if the response has `hostNotice.state = failed`, the existing host-notice banner.
- Exit AC-1.5: Google unreachable or refusing -> the form stays, with every field as typed, and the danger banner (S1 states).
- Exit AC-1.9: the account has no usable calendar -> the whole form is replaced by an explanation (S1 state "not available"),
  or, if it was only discovered at submit, the banner above the form with the same sentence; nothing is created either way.
- Exit: host not found / closed / unavailable -> the same frames as `NewMeetingPage` (identical copy for missing and closed),
  with the secondary action "Start a standalone meeting" REMOVED (a scheduled meeting needs a host, Non-goals) and only Back.
- Exit: `403` -> `PermissionDenied`. Double click or timeout retry -> same idempotency key, one meeting (AC-1.6).

### F2. Schedule from a task (US-1 AC-1.2; US-6 AC-6.6)
1. A task row (CRM `ActivityItem`, Projects `ProjectTaskItem`, My tasks `MyTasksPageRow`) -> **Schedule meeting** text link in the
   row's actions (same style and place as the existing project "Start meeting" link), only with `meetings` access and only when
   the row has a parent to host it: CRM pre-sales task -> its deal, else its company; project task -> its project. A task with no
   parent shows no link (see Gaps).
2. The link carries the parent as host, the task's subject as `title`, and the task as origin (`originApp`, `originTask`).
3. The page is F1, plus a read-only fact "From task: <task subject>" under "Linked to". Everything else is identical.
4. Success: the meeting page, as F1. The task row, when next rendered, shows the line "Scheduled meeting: <date-time>" (F10).

### F3. Pick participants and read availability (US-2; US-8 AC-8.4, AC-8.5)
1. Participants card: the caller is the first row, "You", with an "Organiser" badge, no Remove (AC-2.1).
2. **Add a colleague**: `PersonPicker` over the directory (as `EditParticipantsDialog`). **Add a contact of <Company>**: a second
   `PersonPicker` over the host company's contacts that have an email (loader injected; `Person.id` is the contact id used only
   as a list key, `email` shown as the secondary line); shown only when the host is a deal, a company, or a project with a client
   company (AC-2.2, AC-2.3); a project without one shows no contact picker and no message. **Add someone else**: Name (1-100) +
   Email + **Add** (AC-2.4). A contact lacking an email is simply not offered.
3. Each pick adds a row (name, email for externals, "Colleague" / "Contact" / "External" mark, Remove). A picked contact becomes a
   plain external row: nothing in the row says it came from the CRM after it is added (D11).
4. The **Availability** card reads the chosen day: one row per Operai participant (the caller included) with a strip of busy
   intervals and a text verdict ("Free at that time" / "Busy at that time: 10:00-11:30" / "Availability unknown"). It reloads,
   debounced 500 ms, when the date, start, end or the set of colleagues changes; a polite live region says "2 of 3 free at that
   time". A busy colleague never blocks submitting (AC-8.5; Non-goals: no automatic time choice).
5. Focus after Remove moves to the next Remove button, else the colleague picker (as S4 of the meetings design).

### F4. Add an existing draft to the calendar (US-7)
1. Meeting page of a draft with a host and no event, creator -> header action **Add to calendar** (absent otherwise, AC-7.2).
2. `/meetings/m/$id/schedule`: the page loads the meeting and opens the F1 form with title, format, language, participants and host
   prefilled; the host is read-only; planned start / end are empty (default offered: next full hour, one hour).
3. Any external participant with no email shows an inline "Email needed" field in its row (or Remove); submit with any left empty
   is refused with the error summary naming each (AC-7.3).
4. Success: back on the meeting page, now scheduled. The origin-task link is not applicable (an existing meeting has none).

### F5. Change the schedule from Operai (US-4 AC-4.1, AC-4.2, AC-4.5, AC-4.6)
1. Meeting page, scheduled draft, creator -> header action **Edit schedule** (replaces "Edit details" for a scheduled draft;
   "Edit participants" on the Participants card opens the same page at its Participants card).
2. The same page as F4 in edit mode: title, planned time, format, language, participants, availability; host read-only. The
   AC-1.3 and US-2 rules apply (AC-4.1).
3. **Save changes** -> on success back to the meeting page with `Saved` "Schedule updated. Google sends the update to the invitees."
4. Exit AC-4.2: Google unavailable or refusing -> nothing changed, form kept, banner "The calendar could not be reached. Nothing was
   changed. Try again."
5. Exit stale (a Google-side change landed meanwhile, AC-5.1 to AC-5.3): `409`/`428` -> the existing `StaleWriteBanner` "This
   meeting changed in Google Calendar. Reload to see the latest version." The person reloads; their typed values are lost (named
   in the banner copy).
6. Not offered once the meeting leaves `draft` (AC-4.6), and never to anyone but the creator (AC-4.5): the controls follow the
   server's `can.editSchedule`.

### F6. Cancel a scheduled meeting (US-4 AC-4.3)
Meeting page -> **Cancel meeting** (secondary, danger text, creator, scheduled draft) -> `ConfirmDialog tone="danger"` with
`acknowledgeLabel` unnecessary (nothing is deleted) -> confirm -> the meeting becomes `cancelled`; the page stays, shows the
cancelled state (F9) and `Saved` "Meeting cancelled. Google told the invitees." Failure: the dialog stays open with "The calendar
could not be reached. The meeting was not cancelled. Try again." Focus after success goes to the page heading (the dialog's
opener has left the DOM).

### F7. Delete a scheduled meeting (US-4 AC-4.4; D14)
The existing delete flow (`DeleteMeetingDialog`) gains one line when the meeting is a scheduled draft whose planned end is in the
future: "Its calendar event is cancelled and Google tells the invitees." For a scheduled meeting whose planned end has passed, or
one no longer in `draft`, the line is absent and the dialog does not mention the calendar (the event is left as it is, AC-4.4).
Failure of the event cancellation blocks the delete with the inline "Nothing was deleted. The calendar could not be reached. Try
again." (assumption; see Gaps G6).

### F8. A change made in Google arrives (US-5 AC-5.1 to AC-5.4, AC-5.7)
No user action. On the meeting page the polling hook (`usePolling`, 60 s, only while the tab is visible, the meeting is a scheduled
`draft` and its planned end is not more than 1 day past) re-reads the meeting. When the planned time or title differ from what was
on screen, a polite live region says "The planned time changed in Google Calendar: <new range>" (no focus move, no toast). When the
status flips to `cancelled` the page switches to F9 and says so politely. Invitee answers update in place; the card shows "Answers
updated <relative time>" so a person who sees "No answer" for a colleague who just accepted can tell it can lag up to 5 minutes.
Added or removed invitees in Google change nothing (AC-5.5): no UI.

### F9. A cancelled meeting (US-4 AC-4.7; US-10 AC-10.1 to AC-10.3)
Reached by cancelling (F6), by cancellation in Google (AC-5.2) or by deactivation of the creator (AC-10.1). The page is read-only
(S2 "Cancelled"): status badge `Cancelled`, an info banner, details and participants visible, no capture panels, no tabs, no card
actions. The creator can Delete; those who could open it before can open it. It stays cancelled when a creator is reactivated
(AC-10.3): no UI.

### F10. The host and the task show the meeting (US-6)
- Host panels (deal, company, project): rows carry the planned start, the `Scheduled` mark, and `Cancelled` when so (S3).
- Company page gets its own Meetings card with "Start meeting" and "Schedule meeting" (AC-6.2); it lists only meetings whose host
  is that company, and says so in a one-line hint.
- CRM activity of a meeting shows `Cancelled` when its meeting is cancelled and stays in the timeline (AC-6.5, D12).
- A task row shows one line per meeting scheduled from it (AC-6.6, AC-6.7); the line goes away when the meeting is deleted.

### F11. The Calendar page (US-8 AC-8.1 to AC-8.3, AC-8.6, AC-8.7)
1. Entry: the **Calendar** tab of the Meetings tool, and **My calendar** in the user menu right after "My meetings" (for holders of
   `meetings:access`). Opens on the current week.
2. Previous / Today / Next and Week / Day switch (buttons); the date and view are in the URL, so back/forward and links work.
3. The person reads their own Google events; an Operai meeting is marked and links to the meeting and to its host.
4. Google unavailable: the fallback of S6 (AC-8.6). No create control anywhere (AC-8.7).

### F12. Reminders (US-9)
No screen. Two notifications through the existing notification center and push, text in S8. Opening one lands on the meeting page
(`/my-meetings/m/<id>`), where the draft's capture panels are.

---

## Screens & states

State legend as in the meetings design: **L** loading, **E** empty, **F** failed (retryable), **403**, **404**, **503**.
Every `403` is `PermissionDenied`; every `404` on a record is the identical "Meeting not found" `StatePanel`.

### S1. Schedule page (`/meetings/schedule`, `/meetings/m/$id/schedule`) — AC-1.1 to AC-1.9, AC-2.1 to AC-2.4, AC-3.1 (preview), AC-4.1, AC-4.2, AC-7.1, AC-7.3, AC-8.4, AC-8.5

`PageHeader` h2: "Schedule meeting" (new and add-to-calendar) or "Edit schedule" (edit). `back`: the host link "Back to Deal ·
<title>" when the host is open, else "Back to meetings"; in add/edit mode "Back to meeting". A page, not a dialog (more than 5 fields,
building-pages § 3). One column of `Card`s inside one `<form>`; footer: **Cancel** (ghost, left; returns where Back goes) and the
primary (**Schedule meeting** / **Save changes**), right. At the top, `ErrorSummary` when validation failed (focus moves to it, then
each link focuses its field, the existing `focusFirstInvalid` flow).

1. **Details** card
   - Read-only `FactList`: *Linked to* "<Entity> · <title>" (skeleton while the host loads); *From task* "<task subject>" (F2 only).
   - `Field` Title (required, 1-200, prefilled with host/task/meeting title).
   - `RadioGroupField` Format: In person / Online, with the hint for Online "A video-call link is added to the invitation" (AC-1.7).
   - `RadioGroupField` Language: English / Italian, hint "The invitation text follows this language." Default `resolveLocale()`.
2. **When** card
   - `Field` + `DateTimeInput` **Starts** and **Ends** (viewer's time zone; `min` = now as a hint only, the rule is enforced on
     submit and by the server). Below them, a live line (`font-mono`): "Duration 1 h" through `formatDuration`; when over 3 h the
     line becomes the field error "A meeting can last at most 3 hours." (AC-1.3).
   - Defaults (new): next full hour, +1 h. Changing Starts moves Ends by the same amount while Ends has not been edited by hand
     (so the length is kept); once Ends is edited, it is left alone. The change is announced politely ("Ends moved to 11:30").
   - Hint: "Times are in your time zone (<IANA name>)."
   - Errors: start not in the future "Choose a start in the future."; end not after start "The end must be after the start."
3. **Participants** card (F3). Count line "n of 30" with the existing rule (see Gaps G2). At the limit the adders are `aria-disabled`
   and the limit text is shown. Rows are a `<ul>`; each external row shows name + email; a contact row from the CRM looks like any
   external row. In add-to-calendar mode a row without email shows a required `Field` "Email" inline. Contact picker states: **L**
   "Loading contacts..." inside its list; **E** none with email -> popup text "No contacts with an email address"; **F** the picker's
   own failed message and the rest of the form unaffected (a typed email still works).
4. **Availability** card (heading "Availability on <formatDate(start)>"; the window runs 07:00 to 20:00 and widens to contain the
   chosen time, so a meeting crossing midnight shows both sides). One row per Operai participant: name, strip, verdict text.
   States per row: **L** skeleton strip + "Checking..."; **free**; **busy** (verdict lists the intervals with `formatTime`, e.g.
   "Busy 10:00-11:30"); **unknown** "Availability unknown" (AC-8.5, any reason: no Google account, domain refuses, fetch failed;
   the reason is not disclosed). Whole card **F**: `Banner tone="warning"` "We can't read availability right now. You can still
   schedule." + Retry. **E** (only the caller): the caller's own row only. The strip is `aria-hidden`; the text is the content.
   No titles, places or invitees anywhere (AC-8.4). A one-line note: "Only busy times are shown, never what the events are."
5. **Invitation** card (read-only, `FactList`): *Invitees* "n people receive a Google Calendar invitation"; *Notice* the recording
   notice in the chosen language, shown as a quotation (text from the backend, never written in meetings-ui; AC-3.2); *Video call*
   "A link is added" for Online. A `Banner tone="info"` is NOT used; this card is the disclosure (AC-3.1 to AC-3.4 are the server's).

Page-level states, in order:
- **403** `PermissionDenied`.
- **404** (add/edit mode, meeting gone or not creator-visible): the identical "Meeting not found" panel.
- **Not available for my account** (AC-1.9; preflight says `calendar: unavailable`): `StatePanel` title "Calendar isn't available for
  your account", body "Your Google account can't be used to schedule meetings from Operai. Ask an administrator, or schedule the
  meeting in Google Calendar.", action Back. The form is not rendered. If the refusal only appears at submit, the same title and
  body show as a `Banner tone="danger"` above the form, and the typed values stay.
- **Host problems** (new mode): not found / closed -> `StatePanel` (identical copy as `NewMeetingPage`), Back only; unavailable
  (`503`) -> `Banner tone="warning"` + Retry, Back only. A scheduled meeting is never created without a host.
- **L** (preflight pending): `Loading` skeleton of the Details card; the form is not interactive until the preflight answers, so a
  refusal never appears after the person typed.
- **F** (preflight failed, not refused): `Banner tone="warning"` "We can't check the calendar right now" + Retry; submit stays
  possible only after a successful retry.
- **Submit busy**: primary shows "Scheduling..." / "Saving..." and ignores clicks; the form is not dismissible by Cancel while the
  request is in flight (the in-flight key makes a retry safe).
- **Google failure** (AC-1.5, AC-4.2): `Banner tone="danger"` above the form, focused: "The calendar could not be reached" / "Nothing
  was created. What you entered is still here. Try again." (edit mode: "Nothing was changed."). `calendar_refused` reads "Google
  Calendar did not accept the event" / "Nothing was created. Check the email addresses and try again." Retry resubmits.
- **Field errors** from `422`: placed on the field (title, startsAt, endsAt, participants[i].email names the row), plus summary.
- **Stale** (edit mode): `StaleWriteBanner` (F5).

### S2. Meeting page changes (`/meetings/m/$id`, `/my-meetings/m/$id`) — US-4, US-5 AC-5.4, US-7, AC-4.7

- **Header**: status `StatusBadge` as today; next to it `ScheduledBadge` for a scheduled meeting. `description` = "Format · <planned
  range via formatDateTimeRange> · Deal · <title>" (planned range replaces the single date-time). `actions` for the creator:
  - scheduled draft: **Edit schedule** (secondary link to F5), **Cancel meeting** (secondary), **Delete meeting** (danger). "Edit
    details" is not shown (its title / time / format / language / participants / host-link controls are all owned by the schedule
    page; see Gaps G5 for source and host link).
  - draft with host and no event: **Add to calendar** (secondary link to F4) next to the existing Edit details and Delete.
  - scheduled but no longer draft: no schedule actions; Delete as today.
  - cancelled: **Delete meeting** only.
  All gated by the server's `can` flags (`can.editSchedule`, `can.cancel`, `can.addToCalendar`, `can.deleteMeeting`).
- **Details** card (`FactList`): for a scheduled meeting the *Date and time* fact becomes *Planned time* (range) and a *Calendar* fact
  is added: "Google Calendar event, organised by <creator>". When the meeting has left `draft`, the Calendar fact adds "The event no
  longer follows this meeting." (AC-4.6). Cancelled: *Planned time* stays, *Calendar* reads "Event cancelled".
- **People and access** card (`ParticipantsCard`): each row of a scheduled meeting gets, after the name, the invitee answer
  `StatusBadge` (Accepted / Declined / Maybe / No answer) with a visually hidden prefix "Answer:"; the organiser row shows no answer;
  external rows show their email as a secondary line. Under the list, `text-xs text-soft` "Answers updated <formatRelative>" and
  "Invitees changed in Google Calendar are not added here." (AC-5.5; stated once, here). **Edit participants** for a scheduled draft
  opens the schedule page at this card; for an unscheduled draft it opens the existing dialog, which gains an optional Email field
  on the external form (so AC-7.3 has something to ask for). Count "n of 30" per G2.
- **Banners** (in the existing banner area, in this order after the existing ones): *Cancelled* `Banner tone="info"` with the
  `ban`-style `Icon` "This meeting was cancelled. Nothing can be recorded or changed. The creator can delete it."; *Google moved
  it* none (live-region only, F8); *stale* as today.
- **Status panels**: `draft` panels as today (a scheduled draft is captured exactly like any draft, AC-3.4 consent unchanged).
  New row in S3a of the meetings design: `cancelled` / everyone -> no panel, no tabs, no capture cards (the banner is the state).
- **Cards in a cancelled meeting**: agenda, notes, attachments, summaries and Ask are read-only or absent (AC-4.7); this is driven by
  the server's `can` flags all being false, so the plan must set them (Needs N5).
- **Dialogs** (S3c additions): **Cancel meeting** `ConfirmDialog tone="danger"` — title "Cancel this meeting?", body "The calendar event
  is cancelled and Google tells the invitees. The meeting stays here, read-only, until you delete it.", confirm "Cancel meeting",
  cancel "Keep meeting" (the verb "Cancel" is avoided on the dismiss button to keep the two apart); busy "Cancelling..."; error inline
  (F6). **Delete meeting** gains the one conditional line (F7).
- States on this page for a scheduled draft: **F** polling failure is silent (the last data stays; a `Banner tone="warning"` "We
  couldn't refresh the calendar answers" appears only after 3 consecutive failures, with Retry).

### S3. Lists and host panels — AC-6.1, AC-6.2, AC-6.3

- **Meetings list / My meetings** (`DataTable`): the Date column shows `formatDateTime` of the planned start for a scheduled meeting
  and, under it (`text-xs text-soft`), the `ScheduledBadge`. Status filter gains **Cancelled**. `Cancelled` rows use the `voided`
  badge; their title stays a link.
- **`HostMeetings` panel** (deal, company, project; one component, as today):
  - Card `action`: **Start meeting** (secondary `sm`), **Schedule meeting** (secondary `sm`, same visibility rule), **Link an existing
    meeting** (ghost `sm`, demoted so three actions fit; wraps on narrow cards). Link texts are unique.
  - Row: left, title and meta "<planned start via formatDateTime> · <creator>" (creation date for an unscheduled meeting, as today);
    right, `ScheduledBadge`, then the `StatusBadge` (`Cancelled` for cancelled), then "{n} summaries".
  - **E**: "No meetings yet" / "Meetings started or scheduled from this {entity} appear here." with action **Start meeting** (primary)
    and **Schedule meeting** (secondary).
  - **Company only**: a `text-xs text-soft` line under the list or empty text: "Meetings of this company's deals are listed on each deal."
    (AC-6.2 lists only the company's own).
  - **Link an existing meeting** dialog: scheduled meetings are not offered (assumption G5).
- **Company page (crm-ui `CompanyDetailPage`)**: a new Meetings `Card` after "Deals", before the activity timeline, the same
  `MeetingsSection` that the deal page uses, generalised to take `entityType` (`deal` | `company`); its fallbacks (loading,
  unavailable) are unchanged and keep the heading (AC-11.6 of the meetings spec). The existing test that asserts the company page
  has no Meetings extension (`CompanyDetailPage.meetings.test.tsx`, AC-11.7) is superseded and must be rewritten with this spec.
- The `hostVisible` checkbox and its hint for a company host come from the company's host registration (`labels.<lang>`), so no
  host wording lives in meetings-ui (Needs N8).

### S4. CRM activity of a meeting — AC-6.4, AC-6.5

`ActivityItem` non-task row (type badge `Meeting`, subject, body link "Open meeting"): when the activity's meeting is cancelled,
a `StatusBadge status="voided"` "Cancelled" follows the subject, and the row's subject text gets no strikethrough (colour and
text carry it). The byline changes from "by <name> on <date>" to "Scheduled by <name> for <date-time>" for a scheduled meeting,
because the occurred-at is the planned start and may be in the future (AC-6.4); an unscheduled meeting keeps today's byline. The
timeline order is unchanged (occurred-at descending), so a future meeting sits at the top. **E/F/L** are the timeline's own.

### S5. Task line — AC-6.6, AC-6.7

In `TaskRow`'s `meta` list (one `<p>` per meeting, after the existing facts), when the task has at least one scheduled meeting
(spec A1, owner 2026-11-26 — replaces the earlier `detailsHidden` proposal of G4):
- Reader who can open the meeting, open: "Scheduled meeting: 27.11.2026 10:00 · <title link>".
- Reader who can open the meeting, cancelled: "Scheduled meeting: 27.11.2026 10:00 · <title link> `StatusBadge voided` Cancelled".
- Reader who cannot open the meeting: "Scheduled meeting: 27.11.2026 10:00" (plus the Cancelled badge), with **no title and no
  link**; the line is plain text, not focusable.
The link is a plain `<a href="/my-meetings/m/<id>">` (the precedent of the CRM activity link; the href is built from the id). Several meetings -> several lines, in planned
order, none truncated (AC-6.7). Deleted meeting -> no line (data-driven). The component `ScheduledMeetingLine` is local to each of
crm-ui and projects-ui (the existing `RecordHoursAction` / `MeetingsSection` duplication precedent). **Schedule meeting** link in
the row actions: CRM `ActivityItem` (new, first action), Projects `ProjectTaskItem` and `MyTasksPageRow` (next to the existing
"Start meeting"; accessible name "Schedule a meeting from <task subject>").

### S6. Calendar page (`/meetings/calendar`) — AC-8.1 to AC-8.3, AC-8.6, AC-8.7

- `TabNav` of the Meetings tool becomes Meetings · **Calendar** · Templates · Erase. A **My calendar** `MenuItem` in the shell
  `UserMenu` follows "My meetings" for holders of `meetings:access`, linking `/meetings/calendar` (shell touch, see G1).
- `PageHeader` h2 "Calendar", description "Your Google calendar, with Operai meetings marked. Times are in your time zone (<IANA>)."
  Header actions: none (AC-8.7). A `text-xs text-soft` line: "To schedule a meeting, start from a deal, company, project or task."
- **Toolbar** (a `role="group"` named "Calendar controls"): **Previous**, **Today**, **Next** (secondary `sm`; names "Previous week" /
  "Next week" or "Previous day" / "Next day" by view), the period label (`<h3>` "23-29 November 2026" or "Thursday 26 November
  2026", also a polite live region so a screen reader hears the new period), and **Week** / **Day** `Button`s in a `role="group"`
  named "View" with `aria-pressed`. Week starts on Monday.
- **Grid** (NEW `CalendarGrid`): a column per day (7, or 1 in Day view) and an hour axis, in a scrollable `role="region"` named
  "Calendar" with `tabIndex={0}` (so the keyboard scrolls it), opened scrolled to 07:00. Each day column is a `<section>` with an
  `h3`-level heading ("Monday 23 November"; today carries "Today" text) holding a `<ul>` of that day's events in chronological
  order; the time-grid positioning is presentational CSS over that list. All-day events are a first row in the same list. Today
  gets a current-time rule, `aria-hidden`. Empty slots are not interactive (AC-8.7). Below the `md` breakpoint the week view
  renders the same lists stacked, with no time axis.
- **Event** (`li`): time range (`formatTimeRange` via the new formatters) and title as in Google, wrapped, never clipped; an event
  the viewer declined is shown with a `StatusBadge failed` "Declined" (spec A5; not colour or strikethrough alone); an event
  shorter than 40 minutes is drawn at the 40-minute height; overlapping events sit side by side. An ordinary Google event is
  plain text, not focusable. An Operai meeting the viewer can open is marked (AC-8.3): left accent border + `ScheduledBadge`-style
  `Badge` "Operai meeting" with the `calendar` glyph, the title as a link to `/my-meetings/m/<id>`, and the host line "Deal ·
  <title>" as a second link (to the host, through `navigateSuite`; plain text when the host is closed or unavailable). An Operai
  meeting the viewer cannot open is drawn as an ordinary event, indistinguishable (the server decides which, AC-8.3). Never any
  colleague's event (AC-8.4).
- **Keyboard**: Tab order is toolbar, then the grid region, then events in chronological order across days. Enter on a link opens it.
  No global shortcuts (they collide with assistive technology); Previous / Today / Next are the paging path.
- **States**:
  **L** `Loading` ("Loading your calendar...") skeleton columns; when paging, the previous period stays on screen, `aria-busy`, until
  the next arrives.
  **E** (no events in the period): the grid still shows; a visible `text-soft` line "Nothing in your calendar this week" and the
  same text in the live region.
  **F / Google unavailable** (AC-8.6): `Banner tone="warning"` "Google Calendar can't be loaded right now" / "Showing only the
  meetings scheduled from Operai." + Retry; the grid shows the viewer's scheduled Operai meetings of the period from Operai (same
  event markup, the "Operai meeting" mark and links intact).
  **Not available for my account**: `Banner tone="info"` with the AC-1.9 sentence plus the same Operai-only grid.
  **403** `PermissionDenied`; **503** the authorization banner + Retry (as the meetings design).
  **404** n/a.

### S7. Edit participants dialog delta — AC-2.5, AC-7.3

For an unscheduled draft, the external form gains **Email** (optional, valid address when given; error "Enter a valid email
address."), and each external row shows its email. For a scheduled meeting this dialog is not used (S2). Nothing else changes.

### S8. Reminder notifications (US-9) — text only

Through the existing notification center and push (`meetings-api/src/lib/notificationCopy.ts`; both languages sent, picked from
`<html lang>`). Two new kinds, added to `NOTIFICATION_KINDS` and to both languages (the `Record` types and the parity test enforce it):

| Kind | Severity | EN title | EN body | IT title | IT body |
|---|---|---|---|---|---|
| `meeting_starting` (AC-9.1) | info | `<title> starts now — start the recording` | `Open the meeting to start recording.` | `<title> inizia ora — avvia la registrazione` | `Apri la riunione per avviare la registrazione.` |
| `meeting_not_recorded` (AC-9.2) | warning | `<title> was not recorded — upload a file or type the notes` | `Nothing was captured. Open the meeting to upload a file or type the notes.` | `<title> non è stata registrata — carica un file o scrivi gli appunti` | `Non è stato acquisito nulla. Apri la riunione per caricare un file o scrivere gli appunti.` |

Link: `/my-meetings/m/<id>`. Content rule (AC-9.4): the body carries nothing of the meeting; the title carries only the meeting title.
Length rule: the existing `clip(text, MAX_TITLE)` would cut the call to action when the meeting title is long (title max 200 + the
sentence exceeds 200); these two titles must clip the MEETING TITLE to fit and keep the sentence whole. OS push shows the same title.

---

## Component inventory

Library in use: **`@operai/ui`** (`operai-ui/`, ADR 20261031-shared-ui-library-consumed-as-source) with Tailwind token utilities
(source: `AGENTS.md`, `operai-ui/src/index.ts`). Search for an existing calendar or week grid: none in `operai-ui/src`, none in any
`package.json` (`calendar|date-fns|fullcalendar` finds only the `Icon` `calendar` glyph and native date inputs).

| # | Element | Component | Reuse or NEW |
|---|---|---|---|
| 1 | Page frame, back link | `PageHeader`, `.link`, `Icon arrow-left` | reuse |
| 2 | Form sections, detail cards | `Card`, `FactList` | reuse |
| 3 | Fields | `Field`, `RadioGroupField`, `DateTimeInput`, `focusFirstInvalid` | reuse |
| 4 | Validation summary | `ErrorSummary` | reuse |
| 5 | Colleague and CRM-contact pickers | `PersonPicker` (`Person = {id, name, email}` fits a contact; two instances, own copy) | reuse |
| 6 | Buttons, link-as-button | `Button`, `buttonClassName` | reuse |
| 7 | All feedback (Google failure, preflight, polling) | `Banner`, `StatePanel`, `SkeletonRows`, `Skeleton`, `Spinner`, `VisuallyHidden live` | reuse |
| 8 | Cancel meeting, delete line | `ConfirmDialog` (cancel), existing `DeleteMeetingDialog` | reuse |
| 9 | Edit participants email | existing `EditParticipantsDialog` + `FormDialog`, `Field` | reuse (+ one field) |
| 10 | Status of a meeting incl. Cancelled | `StatusBadge` + `statusMeanings.ts` (`voided`) | reuse |
| 11 | Invitee answers | `StatusBadge` (`active`/`failed`/`info`/`pending`) | reuse |
| 12 | Marks ("Scheduled", "Operai meeting", Organiser, External) | `Badge` + `Icon calendar` | reuse |
| 13 | Meetings list, Status filter | `DataTable`, `Pagination` (meetings-ui) | reuse |
| 14 | Host panel rows and actions | `HostMeetings`, `ListRows`, `listRowClassName` | reuse |
| 15 | Company Meetings card | `MeetingsSection` (crm-ui, generalised), `HostExtension`, `ExtensionContain` | reuse |
| 16 | Task row line and action | `TaskRow` (`meta`, `actions`) | reuse |
| 17 | CRM meeting activity row | `ActivityItem` non-task branch | reuse |
| 18 | Calendar tab, user menu entry | `TabNav`, `tabLinkClassName`, `Menu`/`MenuItem` (shell `UserMenu`) | reuse |
| 19 | Calendar toolbar | `Button` (`aria-pressed`), `PageHeader`, `VisuallyHidden live` | reuse |
| 20 | Formatting | `formatDateTime`, `formatDate`, `formatDuration`, `formatRelative`, `selectStrings`, `useFocusOnMount`, `cx` | reuse |
| 21 | Page states, polling, host lookup, stale write | `LoadState` adapters, `useResource`, `usePolling`, `hostLinks`, `StaleWriteBanner`, `PermissionDenied` | reuse |
| 22 | Shared pieces of the two forms | `useHostLookup`, `HostProblemFrame`, `MeetingBasicsFields` | reuse (extracted from `NewMeetingPage`, which becomes their first user) |
| 23 | Notifications | `notificationCopy.ts` catalog, notification center, push | reuse |
| 24 | Time, range and weekday text | `formatTime`, `formatDateTimeRange`, `formatWeekday` in `operai-ui/src/lib/format.ts` | **NEW** (library) |
| 25 | Schedule page | `SchedulePage` (+ `ParticipantsEditor`) | **NEW** (meetings-ui) |
| 26 | Busy intervals of a day | `AvailabilityStrip` | **NEW** (meetings-ui) |
| 27 | Week / day grid | `CalendarPage`, `CalendarGrid`, `CalendarEvent` | **NEW** (meetings-ui) |
| 28 | Cancel dialog | `CancelMeetingDialog` (a `ConfirmDialog` wrapper that calls the API and maps its errors, as `SeparateSpeakerDialog`) | **NEW** (meetings-ui, thin) |
| 29 | "Scheduled" mark | `ScheduledBadge` (a `Badge` with the `calendar` glyph, one place for the label) | **NEW** (meetings-ui, tiny) |
| 30 | Task line | `ScheduledMeetingLine` (one in crm-ui, one in projects-ui) | **NEW** (app-local x2, precedent `RecordHoursAction`) |

**NEW justifications (one line each)**
- **24 formatters**: the library has date, date-time, relative, duration, month formatters but no time-only, same-day range
  ("27.11.2026 10:00-11:00") or weekday formatter; AGENTS forbids hand formatting and `toLocaleString`. Tests for both locales.
- **25 `SchedulePage`**: field set, three modes and availability differ from `NewMeetingPage` (see Conventions); built entirely from
  library parts and the three extracted shared pieces.
- **26 `AvailabilityStrip`**: nothing in the library draws time intervals; it is a decorative `aria-hidden` bar (token colours,
  busy = `bg-acc/…` with the chosen slot as an outline) whose text equivalent sits beside it and is the accessible content. Shares
  the time-axis helper with the grid.
- **27 `CalendarGrid`**: no calendar or week grid exists in the library or the dependencies. A third-party calendar was rejected: one
  styling dialect (tokens + Tailwind) cannot be themed onto it, its keyboard and i18n behaviour cannot be bound to our `strings`,
  and it would ship in a federated remote. The grid is a presentational layer over an accessible list (headings + `ul` per day),
  with no drag, no resize, no slot click. Only meetings-ui uses it; it moves to the library when a second consumer appears.
- **28 `CancelMeetingDialog`**: same pattern and reason as the existing `SeparateSpeakerDialog`; a plain `ConfirmDialog` cannot
  call the API or hold the Google-failure error.
- **29 `ScheduledBadge`**: the mark is used on five surfaces of meetings-ui; one place keeps the label and glyph identical.
- **30 `ScheduledMeetingLine`**: the library has no meeting concept; two apps need ~15 lines each and cannot import one another.

**Ratio:** 23 reuse entries, 7 NEW entries (1 library, 5 meetings-ui, 1 app-local pair). Nothing duplicates an existing component
under another name.

---

## Accessibility

Applies to every screen: one h1 (tool title from `ToolLayout`), one h2 per page (`PageHeader`), h3 for cards; the calendar's day
headings are h3 and the period label is a visually-levelled `p` with `aria-live` (not a second h3 above them). A page that replaces
content takes focus on its heading. Every icon-only button has an `aria-label`. Dialogs use the library's trap and return focus
to the opener (`aria-haspopup="dialog"` on openers). Motion stops under `prefers-reduced-motion` (no animated paging).

### Schedule page (AC-1.3, AC-1.5, AC-8.4)
- Every control is wrapped in `Field`; the summary links focus fields; Ends has `aria-describedby` pointing at the live duration line.
- Auto-moving Ends is announced politely; it never changes a field the person has edited.
- Availability: strip `aria-hidden`; each row's verdict is real text; the card has a polite live region ("2 of 3 free at that
  time"), updated only after the debounce, never on every keystroke. Colour is never the only carrier: busy has text and times.
- Google failure and "calendar not available" banners are `role="alert"` and take focus once; the form keeps its values and its
  focus order. Submit busy state is `aria-busy` on the button; the label changes ("Scheduling...").
- Participant rows are a `<ul>` with `aria-label`; Remove buttons are named "Remove <name>"; after a remove, focus goes to the next
  Remove, else the picker; after an add, focus stays in the picker (`clearOnSelect`) and the live region says "<name> added".
- The two pickers have visible labels distinct in words ("Add a colleague", "Add a contact of <Company>"); the typed-address
  group is a `fieldset` with a legend "Add someone else".

### Meeting page (AC-4.7, AC-5.4)
- Invitee answers: text + glyph, preceded by visually hidden "Answer:"; "No answer" is text, not an absence.
- A Google-driven change (time, title, cancellation) is announced in a polite region and moves no focus; polling pauses while a
  dialog is open and while the tab is hidden.
- After Cancel meeting succeeds, focus moves to the page heading (the dialog and its opener are gone); after Save in edit mode,
  the meeting page heading takes focus with the `Saved` banner.
- A cancelled meeting still has the heading as the first stop; read-only cards are not focus traps and expose no disabled-looking
  controls (they are absent, not `aria-disabled`).

### Lists, host panels, tasks, activity
- Panel buttons have unique names; "Schedule meeting" in a task row has `aria-label` "Schedule a meeting from <subject>".
- The task line reads in order "Scheduled meeting: <date-time>, <title link>, Cancelled"; the link text is the meeting title, so a
  links list is meaningful. For a reader who cannot open the meeting it reads "Scheduled meeting: <date-time>, Cancelled", no link.
- The Cancelled mark on a CRM activity is a badge with glyph and text, not strikethrough or colour.

### Calendar page (AC-8.1)
- The grid is a scrollable region with `tabIndex={0}` and an accessible name; DOM order is chronological within each day, so reading
  order, Tab order and visual order agree. No `role="grid"` is claimed (there is no cell navigation to honour).
- Paging buttons are named by view; the new period is announced in the live region; view and date are in the URL.
- Event text is never clipped or truncated behind a `title` attribute; marks are text + glyph + border.
- Contrast and focus: only library tokens; the library focus ring is kept on links inside events.
- Narrow screens (below `md`) fall back to stacked day lists, which are the same markup without the time axis.

---

## Copy keys plan (en + it)

New files `meetings-ui/src/strings/schedule.ts` and `strings/calendar.ts`, wired into `strings.ts` (the wiring test fails otherwise);
additions to `nav.ts`, `meeting.ts`, `participants.ts`, `host.ts`, `list.ts`; crm-ui and projects-ui add their own task-line and
action keys. `it: typeof en` parity. Key strings (not exhaustive; every string follows the pattern, none inline):

| Key | EN | IT |
|---|---|---|
| `nav.tabs.calendar` | Calendar | Calendario |
| `nav.userMenu.myCalendar` (shell) | My calendar | Il mio calendario |
| `host.panel.schedule` | Schedule meeting | Pianifica riunione |
| `schedule.heading.new` / `edit` | Schedule meeting / Edit schedule | Pianifica riunione / Modifica pianificazione |
| `schedule.addToCalendar` | Add to calendar | Aggiungi al calendario |
| `schedule.when.starts` / `ends` | Starts / Ends | Inizio / Fine |
| `schedule.when.duration(d)` | Duration {d} | Durata {d} |
| `schedule.when.timeZone(z)` | Times are in your time zone ({z}). | Gli orari sono nel tuo fuso orario ({z}). |
| `schedule.errors.startPast` | Choose a start in the future. | Scegli un inizio nel futuro. |
| `schedule.errors.endBeforeStart` | The end must be after the start. | La fine deve essere dopo l'inizio. |
| `schedule.errors.tooLong` | A meeting can last at most 3 hours. | Una riunione può durare al massimo 3 ore. |
| `schedule.errors.email` | Enter a valid email address. | Inserisci un indirizzo email valido. |
| `schedule.errors.emailNeeded(n)` | Add an email address for {n}, or remove them. | Aggiungi un indirizzo email per {n}, oppure rimuovi la persona. |
| `schedule.participants.addColleague` | Add a colleague | Aggiungi un collega |
| `schedule.participants.addContact(c)` | Add a contact of {c} | Aggiungi un contatto di {c} |
| `schedule.participants.addOther` | Add someone else | Aggiungi un'altra persona |
| `schedule.participants.you` | You | Tu |
| `schedule.participants.organiser` | Organiser | Organizzatore |
| `schedule.participants.noContactsWithEmail` | No contacts with an email address | Nessun contatto con un indirizzo email |
| `schedule.availability.title(d)` | Availability on {d} | Disponibilità il {d} |
| `schedule.availability.free` | Free at that time | Libero in quel momento |
| `schedule.availability.busy(i)` | Busy at that time: {i} | Occupato in quel momento: {i} |
| `schedule.availability.unknown` | Availability unknown | Disponibilità non nota |
| `schedule.availability.note` | Only busy times are shown, never what the events are. | Si vedono solo gli orari occupati, mai cosa sono gli eventi. |
| `schedule.availability.summary(f,n)` | {f} of {n} free at that time | {f} su {n} liberi in quel momento |
| `schedule.availability.failed` | We can't read availability right now. You can still schedule. | Al momento non riusciamo a leggere la disponibilità. Puoi comunque pianificare. |
| `schedule.invitation.title` | Invitation | Invito |
| `schedule.invitation.invitees(n)` | {n} people receive a Google Calendar invitation | {n} persone ricevono un invito di Google Calendar |
| `schedule.invitation.videoCall` | A video-call link is added | Viene aggiunto un link per la videochiamata |
| `schedule.submit` / `busy` | Schedule meeting / Scheduling... | Pianifica riunione / Pianificazione... |
| `schedule.save` / `busy` | Save changes / Saving... | Salva le modifiche / Salvataggio... |
| `schedule.saved.created` | Meeting scheduled. Google Calendar sends the invitations. | Riunione pianificata. Google Calendar invia gli inviti. |
| `schedule.saved.updated` | Schedule updated. Google sends the update to the invitees. | Pianificazione aggiornata. Google invia l'aggiornamento agli invitati. |
| `schedule.failure.unavailable.title` | The calendar could not be reached | Impossibile raggiungere il calendario |
| `schedule.failure.created` | Nothing was created. What you entered is still here. Try again. | Non è stato creato nulla. Quello che hai inserito è ancora qui. Riprova. |
| `schedule.failure.updated` | Nothing was changed. What you entered is still here. Try again. | Non è stato modificato nulla. Quello che hai inserito è ancora qui. Riprova. |
| `schedule.failure.refused.title` | Google Calendar did not accept the event | Google Calendar non ha accettato l'evento |
| `schedule.failure.refused.body` | Nothing was created. Check the email addresses and try again. | Non è stato creato nulla. Controlla gli indirizzi email e riprova. |
| `schedule.notAvailable.title` | Calendar isn't available for your account | Il calendario non è disponibile per il tuo account |
| `schedule.notAvailable.body` | Your Google account can't be used to schedule meetings from Operai. Ask an administrator, or schedule the meeting in Google Calendar. | Il tuo account Google non può essere usato per pianificare riunioni da Operai. Chiedi a un amministratore, oppure pianifica la riunione in Google Calendar. |
| `schedule.stale` | This meeting changed in Google Calendar. Reload to see the latest version; what you typed will be lost. | Questa riunione è cambiata in Google Calendar. Ricarica per vedere l'ultima versione; quello che hai scritto andrà perso. |
| `meeting.scheduled` | Scheduled | Pianificata |
| `meeting.status.cancelled` | Cancelled | Annullata |
| `meeting.details.plannedTime` | Planned time | Orario previsto |
| `meeting.details.calendar` | Calendar | Calendario |
| `meeting.details.calendarEvent(n)` | Google Calendar event, organised by {n} | Evento di Google Calendar, organizzato da {n} |
| `meeting.details.eventDetached` | The event no longer follows this meeting. | L'evento non segue più questa riunione. |
| `meeting.details.eventCancelled` | Event cancelled | Evento annullato |
| `meeting.cancelledBanner` | This meeting was cancelled. Nothing can be recorded or changed. The creator can delete it. | Questa riunione è stata annullata. Non si può registrare né modificare nulla. Chi l'ha creata può eliminarla. |
| `meeting.cancel.action` | Cancel meeting | Annulla riunione |
| `meeting.cancel.title` | Cancel this meeting? | Annullare questa riunione? |
| `meeting.cancel.body` | The calendar event is cancelled and Google tells the invitees. The meeting stays here, read-only, until you delete it. | L'evento in calendario viene annullato e Google avvisa gli invitati. La riunione resta qui, in sola lettura, finché non la elimini. |
| `meeting.cancel.keep` | Keep meeting | Mantieni la riunione |
| `meeting.cancel.saved` | Meeting cancelled. Google told the invitees. | Riunione annullata. Google ha avvisato gli invitati. |
| `meeting.cancel.failed` | The calendar could not be reached. The meeting was not cancelled. Try again. | Impossibile raggiungere il calendario. La riunione non è stata annullata. Riprova. |
| `meeting.delete.calendarLine` | Its calendar event is cancelled and Google tells the invitees. | Il suo evento in calendario viene annullato e Google avvisa gli invitati. |
| `meeting.delete.calendarFailed` | Nothing was deleted. The calendar could not be reached. Try again. | Non è stato eliminato nulla. Impossibile raggiungere il calendario. Riprova. |
| `participants.answer.prefix` | Answer: | Risposta: |
| `participants.answer.accepted` / `declined` / `tentative` / `none` | Accepted / Declined / Maybe / No answer | Accettato / Rifiutato / Forse / Nessuna risposta |
| `calendar.event.declined` | Declined | Rifiutato |
| `tasks.scheduledMeeting` | Scheduled meeting: {dateTime} | Meeting pianificato: {dateTime} |
| `participants.answersUpdated(r)` | Answers updated {r} | Risposte aggiornate {r} |
| `participants.googleInviteesNote` | Invitees changed in Google Calendar are not added here. | Gli invitati modificati in Google Calendar non vengono aggiunti qui. |
| `participants.email` | Email | Email |
| `host.panel.empty.body(e)` | Meetings started or scheduled from this {e} appear here. | Le riunioni avviate o pianificate da questo {e} compaiono qui. |
| `host.panel.companyHint` | Meetings of this company's deals are listed on each deal. | Le riunioni delle trattative di questa azienda sono elencate su ciascuna trattativa. |
| `activities.scheduledBy(n,d)` (crm-ui) | Scheduled by {n} for {d} | Pianificata da {n} per il {d} |
| `activities.cancelled` (crm-ui) | Cancelled | Annullata |
| `tasks.scheduledMeeting(d)` (crm-ui, projects-ui) | Scheduled meeting: {d} | Riunione pianificata: {d} |
| `tasks.scheduleMeeting` / `scheduleMeetingFor(s)` | Schedule meeting / Schedule a meeting from {s} | Pianifica riunione / Pianifica una riunione da {s} |
| `calendar.heading` | Calendar | Calendario |
| `calendar.description(z)` | Your Google calendar, with Operai meetings marked. Times are in your time zone ({z}). | Il tuo calendario Google, con le riunioni di Operai segnalate. Gli orari sono nel tuo fuso orario ({z}). |
| `calendar.scheduleHint` | To schedule a meeting, start from a deal, company, project or task. | Per pianificare una riunione, parti da una trattativa, un'azienda, un progetto o un'attività. |
| `calendar.view.week` / `day` | Week / Day | Settimana / Giorno |
| `calendar.nav.previousWeek` / `nextWeek` / `previousDay` / `nextDay` / `today` | Previous week / Next week / Previous day / Next day / Today | Settimana precedente / Settimana successiva / Giorno precedente / Giorno successivo / Oggi |
| `calendar.operaiMeeting` | Operai meeting | Riunione Operai |
| `calendar.empty.week` / `day` | Nothing in your calendar this week / today | Niente nel tuo calendario questa settimana / oggi |
| `calendar.unavailable.title` | Google Calendar can't be loaded right now | Impossibile caricare Google Calendar al momento |
| `calendar.unavailable.body` | Showing only the meetings scheduled from Operai. | Sono mostrate solo le riunioni pianificate da Operai. |

IT note: answer labels are past participles of the invitee (masculine neutral form, as the suite's other status labels). Navigation
and empty-state strings are separate keys per view rather than a template over a noun, because "settimana" and "giorno" differ in gender.

---

## AC coverage

| AC | Where |
|---|---|
| AC-1.1 | F1, S1 header + Details, S3 host panel button |
| AC-1.2 | F2, S1 (From task), S5 task action |
| AC-1.3 | S1 When card, errors, ErrorSummary |
| AC-1.4 | server; success exit F1 step 4 only |
| AC-1.5 | S1 Google failure, F1 exit |
| AC-1.6 | idempotency key held by the form, busy guard (S1) |
| AC-1.7 | S1 format hint and Invitation card (server creates the link) |
| AC-1.8 | F1 step 1 (absent), F2 step 1 |
| AC-1.9 | S1 "Not available for my account", Calendar fallback |
| AC-2.1 to AC-2.4 | F3, S1 Participants |
| AC-2.5, AC-2.6 | server; S7 (email field), S2 (email shown) |
| AC-3.1, AC-3.3 | server; S1 Invitation card previews the notice (read-only) |
| AC-3.2 | server owns the wording (O1); S1 shows it from the backend |
| AC-3.4 | no UI change (consent card unchanged on a scheduled draft) |
| AC-4.1, AC-4.2, AC-4.5, AC-4.6 | F5, S1 edit mode, S2 header |
| AC-4.3 | F6, S2 dialog |
| AC-4.4 | F7 |
| AC-4.7 | F9, S2 |
| AC-5.1 to AC-5.3 | F8 (live announcement), S2 |
| AC-5.4 | S2 Participants answers |
| AC-5.5 | S2 note (no behaviour) |
| AC-5.6 to AC-5.9 | server only |
| AC-6.1 | S3 lists and panel rows |
| AC-6.2, AC-6.3 | S3 company card; host registration labels |
| AC-6.4 | S4 byline (server creates the activity) |
| AC-6.5 | S4 Cancelled mark |
| AC-6.6, AC-6.7 | S5 |
| AC-6.8 | no UI (nothing written to Projects); S3 project panel, S5 task line |
| AC-7.1 to AC-7.3 | F4, S1, S2 header |
| AC-8.1 to AC-8.3 | F11, S6 |
| AC-8.4, AC-8.5 | F3, S1 Availability (Calendar page shows no colleague events) |
| AC-8.6, AC-8.7 | S6 fallback, no create control |
| AC-9.1 to AC-9.4 | S8 copy |
| AC-9.5 | server only |
| AC-10.1 | server; F9 |
| AC-10.2 | S3, S4, S5 show Cancelled |
| AC-10.3 | server only |

---

## Needs from the plan

Requirements the screens place on the backend; no endpoint is named or shaped here.

- **N1 Create / change a scheduled meeting.** One atomic operation that creates the meeting and the event (and the same for change),
  accepting an idempotency key supplied by the form and kept for the life of the form (reset only after a definite failure); returning
  field-level validation errors by field name (title, start, end, participant index + field); and distinguishing four failures the UI
  words differently: `calendar_unavailable`, `calendar_refused`, `calendar_not_available` (AC-1.9), and a stale-write (`409`/`428`)
  when the event or meeting changed since it was read.
- **N2 Scheduling preflight** answered before the form is interactive: whether the caller's calendar can be acted on
  (`available` / `unavailable` vs a failed check), and the recording notice text for each language, from the same source that writes
  the event description (so the preview cannot drift from AC-3.2).
- **N3 Host company contacts with email**, resolved as the caller: for a deal, a company, or a project's client company; name, email
  and organisation (company name); an explicit "this project has no client company" distinct from a failure; contacts with no
  email excluded server-side.
- **N4 Availability** for up to 30 Operai users for a given window (the day, widened to the planned time): per user either busy
  intervals (start, end only) or "unknown"; no titles or other detail; a bounded cost per call; an outcome for the caller too.
- **N5 Meeting resource**: planned start and end; `scheduled` flag; per participant `email` and invitee `answer`
  (`accepted` / `declined` / `tentative` / `noAnswer`); last calendar sync time; status `cancelled`; `can` flags `editSchedule`,
  `cancel`, `addToCalendar` (all of `can.*` false except delete for a cancelled meeting); an entity tag for stale-write
  detection that also changes when Google changes the meeting.
- **N6 Cancel** as its own action; **delete** of a scheduled draft whose planned end is in the future cancels the event first, with
  a definite failure outcome the UI can show (see G6).
- **N7 List rows and host-panel rows**: `scheduled`, planned start and end, status `cancelled`; the status filter accepts `cancelled`.
- **N8 Company host**: host registration for `company` with its `labels` (entity name and visibility hint in both languages),
  `GET /hosts` listing it; a company host list endpoint with the same shape as the deal's; the host-visible rule of AC-6.3.
- **N9 Tasks**: activities-api task payloads (CRM and project, including My tasks) carry the scheduled meetings of that task: id,
  planned start, cancelled, and, **only when the caller can open the meeting**, its title (spec A1: the title must never reach a
  reader who cannot open the meeting, so it is withheld server-side, not hidden in the UI). This amends specs/20261110-activities and reaches `ActivityItem`, `ProjectTaskItem` and
  `MyTasksPageRow`. CRM activity payloads for a meeting carry `scheduled`, `cancelled` and the planned start (crm-api).
- **N10 Calendar events** for a period: the viewer's own events with an Operai join (meeting id and host reference only when the
  viewer can open the meeting; otherwise an ordinary event with no hint), and a distinct "Google unavailable" and "not available
  for account" outcome, plus the viewer's scheduled Operai meetings of the same period for the fallback.
- **N11 Notification kinds** `meeting_starting` and `meeting_not_recorded` with the S8 text, clipping the meeting title and never the
  sentence.
- **N12 Source of a scheduled meeting.** Scheduling takes no source; the plan must give the meeting a default (`recorded`) that the
  existing F7b source switch can change (see G5).
- **N13 Linkable meetings** (`linkable-meetings`) excludes scheduled meetings, or the plan says what relinking a scheduled meeting
  does to its event, task lines and CRM activity (see G5).
- **N14 Polling cadence**: 60 s reads of the meeting are acceptable under AC-5.1 (5 minutes); the plan confirms the read is cheap
  and rate-limit-safe, or offers a `If-None-Match` style conditional read.

---

## Gaps found in the spec, and anything the UI cannot do as written

No AC is undesignable. Items below are contradictions, silences or scope notes for the caller.

**Resolved by the owner on 2026-11-26** (spec Amendments A1 to A5): G1 the Calendar stays in the gated tool (`meetings:access`);
the user-menu "My calendar" item is shown only to holders, as designed. G2 existing rule (30 added, creator excluded). G3 Amends
list completed. G4 the task line shows date-time only, without title or link, to readers who cannot open the meeting (S5, N9).
G5 a scheduled meeting cannot be unlinked or relinked (spec AC-4.8); N12 (source) stays for the plan. G6 cancel/delete blocked
when Google cannot cancel the event (spec AC-4.3, AC-4.4). G7 no Schedule link on a parentless task (spec AC-1.2). G9
availability covers every day the planned time touches (spec AC-8.4). G10 declined events shown, marked "Declined" (spec AC-8.2).
G8 remains a note only. The original notes are kept below for the record.

- **G1 AC-8.1 placement is ambiguous.** "The Meetings tool has a Calendar page, reached next to My meetings": the Calendar needs
  `meetings:access` and lives in the gated tool, while My meetings is the UNGATED shell entry in the user menu. Design decision:
  a Calendar tab in the Meetings tool (primary) plus a user-menu item "My calendar" after "My meetings" for holders (touches
  `shell/src/components/UserMenu.tsx` and its tests). If the owner wants one door, drop the user-menu item.
- **G2 Participant limit contradicts the meetings spec.** AC-2.1 says the caller plus 29 (30 in all) and cites
  specs/20261104-meetings AC-5.1, which says "add up to 30" (the creator is listed separately and not counted; the existing card
  shows "n of 30" over `participants` only). Design keeps the existing rule (30 added people, creator excluded) so scheduled and
  unscheduled meetings count the same; the spec must be corrected or the existing limit changed.
- **G3 The "Amends" list is incomplete.** It does not amend specs/20261104-meetings AC-11.7 (company page rolls up nothing; its
  test `CompanyDetailPage.meetings.test.tsx` asserts no extension) nor AC-5.1 (external participants have name and optional
  organisation, no email; "never notified" now coexists with Google invitations), nor AC-14 (meeting activity on the deal; now on
  the company referencing the deal). All three are needed for the designed screens.
- **G4 Task title and time disclosed to every task reader.** AC-6.6 shows "Scheduled meeting: <date-time>" with the meeting's title
  to any reader of the task, even one who cannot open the meeting (the link then says "not found"). A client meeting's title
  leaks to everyone who can read the task. Design shows the line as written but hides it when the task's own details are hidden
  (`detailsHidden`); the owner should confirm the leak is accepted or limit the line to meeting readers.
- **G5 Silent on the meeting's source and on relinking.** A meeting is created with a source (recorded / uploaded / text); the
  scheduling form has none (N12). The spec also says nothing on unlinking or relinking a scheduled meeting through "Edit details" or
  "Link an existing meeting" (it would orphan the task line and CRM activity). Design hides "Edit details" for a scheduled draft
  and excludes scheduled meetings from linking (N13); both need a spec decision.
- **G6 Delete / cancel when Google is unreachable.** AC-4.2 covers change, AC-1.5 covers create; AC-4.3 (cancel) and AC-4.4 (delete)
  do not say what happens if the event cannot be cancelled. Design blocks the cancel or delete and keeps the meeting (no orphan
  invitations), consistent with AC-4.2. A force-delete path is NOT designed.
- **G7 A task without a parent.** AC-1.2 sets the host to the task's parent; a task with no deal, company or project has none, and
  scheduling needs a host. Design shows no Schedule link for it. Confirm such tasks exist.
- **G8 Project tasks have "Start meeting", CRM tasks do not.** AC-1.2 asks for "Schedule meeting" on tasks in both; design adds it
  to CRM tasks without adding "Start meeting" there (not asked). Flagging the inconsistency, not designing it.
- **G9 Meetings crossing midnight.** AC-1.3 allows start/end up to 3 hours apart, including across midnight, but AC-8.4 says
  availability "over the chosen day". Design widens the window to contain the slot; the plan's availability call must accept it.
- **G10 Declined and tentative events on the Calendar page.** AC-8.2 shows "every event ... with its title and time as in Google";
  Google hides declined events by default. Design shows title and time only and no response mark; whether declined events should
  appear is not specified.

**UI the spec does not ask for (reported, not designed)**: a visible "Join video call" link or "Open in Google Calendar" link on the
meeting page (AC-1.7 creates the link but no AC shows it in Operai); a "Scheduled" filter on the lists; drag-to-reschedule or slot
click on the Calendar; month view; availability in the edit dialogs of unscheduled drafts; participant time zones.
