---
spec: 20261221
status: draft
---

# Design: Service desk portal

Two surfaces: **P** (`desk-portal/`, new, for people outside wellD, often on a phone) and **W**
(`projects-ui/`, additions to the base design's Desk card and ticket drawer). "Base design" is
`../20261221-service-desk/design.md`. It follows the plan as amended on 2026-12-23; `R-…` marks are
the plan's corrections.

**US-10 (the title guests see), amended 2026-12-23** (D50, D51, A28 to A32), is designed from the spec while the plan is being
amended; what these screens need from the plan is listed under *Gaps*. **The title** below means a desk's own title, else the
**default title** ("Service desk WellD" unless the deployment sets another). It replaces the fixed product name everywhere in
this document.

The portal keeps `@operai/ui` tokens, type and components, follows the system's light or dark
preference (no theme toggle; the stylesheet does it, no script) and carries no Operai chrome and no
link into Operai (AC-3.10). It serves its own fonts (D44) under a policy with no inline style or
script and no third-party font host, so the editor runs with `injectStyles={false}`.

## Flows

### US-3 Sign-in (P)

1. **Entry** any portal address without a session, or `/sign-in` (the access email links to the
   portal root). The wanted path is kept as `next` (accepted only if it starts with a single `/`).
2. **Email step** (S1): type the address, **Send code**. Every address gets the same answer and the
   same next screen (AC-3.1, AC-3.2). The address never goes in the URL or in web storage.
3. **Code step** (S2): type or paste the 8 digits, **Sign in**. Success: `next`, else the first desk
   by name. Every failure is one message (AC-3.3, 3.4, 3.5); **Send a new code** is beside it.
4. **Reload or evicted tab** (a phone user switching to the mail app): S1 offers **I already have a
   code**, which opens S2 with an editable address field. Without it the guest would ask again and
   end the code they just received.
5. **Already signed in** and opening `/sign-in`: go to `next` or the first desk.
6. **Session ends** (AC-3.6, any request answering `401 sign_in_required`): on a reading screen, go to S1 with "Your session has ended" and `next`
   set (the line shows only if this page had a signed-in `/me` before; a first visit gets no line).
   On New or Edit with typed content, stay: a dialog (S8) signs in again over the form, and
   nothing typed or chosen is lost.
7. **Sign out** (AC-3.7): header button. Success: clear everything held in memory, S1 with "You have
   signed out". Failure: stay, say the guest is **still signed in** (the cookie cannot be cleared by
   the page), offer retry. A page restored by the browser's Back cache re-checks `/me` first.
8. **No desk left** (AC-3.9, AC-1.7, AC-2.5): `/me` answers `no_desk`: S3. **Any** request
   answering `desk_not_found` (a read, a send, a save, a file) re-reads `/me` before a page is
   chosen (R-N8): `no_desk` gives S3; other desks left gives the "This desk is not available" panel
   with **Go to your desks** (AC-2.6). This replaces a form too: what was typed for that desk is
   dropped, with no discard confirm. A failed re-read shows "Something could not be loaded" with
   **Try again**, and the page underneath stays.

### US-4, US-6 Reading a desk (P)

1. `/` goes to the first desk by name. With two or more desks the header's desk menu switches
   (AC-3.8). `/me` is read again on each entry to S4, S5 or S6 and after `project_not_open`, so
   `acceptsTickets` and the desk list are not left from sign-in.
2. S4 lists **Not done** (open and in progress) or **Done** (AC-4.2), each row with title, state and
   date (AC-4.1).
3. A row opens S5 (AC-4.3). **Back to tickets** returns to the tab it came from.
4. Every entry to S4 or S5 reads again; no earlier state is shown as current (AC-6.7).
5. A ticket that is deleted, unknown or another desk's gives one identical panel (AC-4.5, AC-6.8).

### US-5 Opening and editing a ticket (P)

**New** (S4, **New ticket**, S6): title, description with screenshots, attachments, **Send ticket**.
**New ticket** is offered only when the desk's `acceptsTickets` is true (R-G2).

- Title empty: field error, focus moves to it, nothing is sent (AC-5.2). There is no other field
  (AC-5.3, AC-5.8).
- Accepted (201, or 200 on a retry): the files upload one by one ("Uploading 2 of 3"), then S5 opens
  with "Ticket sent". See *Sending a ticket once* and *Uploading* below.
- Refused (validation, limit, files cannot be saved, project closed): the form stays with its content.
- Outcome unknown (no answer, 5xx, `tickets_unavailable`): the form stays; pressing **Send ticket**
  again cannot open a second ticket.

#### Sending a ticket once (R-G4)

- The form draws one `ticketId` (UUID v4) and one `fileId` per chosen file, and **reuses them on
  every press of Send**. New ids per press would open a second ticket or answer `id_taken`.
- Declared files are the attachments plus only the pictures **still in the text**:
  `useDeferredFiles` keeps a picture that was deleted from the text, and it must be neither declared,
  uploaded nor counted towards the 10.
- 409 `id_taken`: read that ticket on this desk, then

| Found | Shows |
|---|---|
| mine, form as first sent | S5, "This ticket had already been sent." |
| mine, form changed since the first send | stay on the form, info `Banner` "This ticket had already been sent. What you changed after that is not in it." **Open the ticket** (no discard confirm); **Send ticket** `aria-disabled` with that reason. The typed text can be copied first |
| not found (or not mine) | draw new ids; danger `Banner` "Your ticket was not sent. Press Send ticket again." |
| the read fails | the "could not confirm" state |

#### Uploading (R-B4)

- One file at a time, from the `uploads` of the answer. A link held for 45 s or more (measured from
  its arrival, never against the phone's clock and `expiresAt`), or refused by the bucket, is renewed
  once through the file's `upload` route, then the run goes on. `already_stored` counts as uploaded;
  `upload_missing` on confirm is a failed upload.
- A failed run opens S5 with a persistent warning naming the files, with **Try again** (renews the
  links) and **Leave them out**. The files are in memory only. After the hour, or when the project
  closed, **Try again** goes (table in S5). A ticket wellD has started still takes its declared files.
- Pictures in the description: when the run ends, the ticket is read again and the picture nodes are
  remounted, or a picture that had arrived late would keep its "Image not available" tile.
- Leaving while files are uploading or outstanding asks "Discard your changes?"; so does sign out.
- 401 during the run: S8, then **Try again**.

#### Editing

**Edit** (S5, **Edit**, shown only when `editable`; S7):

1. On opening, pictures in the text whose file is not among the ticket's `files` are taken out, and
   the form says so (R-B4). This stripped text is the "as opened" value: it alone is not a change.
2. **Save** first reads the ticket again. No longer editable: refuse before anything is written
   (AC-5.6, AC-5.10). Title, description or files differ from what was opened: confirm "Save
   anyway". Neither a value that already equals what is being saved (a save whose answer was lost)
   nor a file this form itself uploaded or removed is someone else's change. The last save wins (D47); the confirm only narrows the window.
3. Then removals and uploads, then `PATCH` with **only the fields the guest changed**.
4. Success: read view with "Changes saved". Partial: the message lists what was and was not saved.
5. **Save pressed again** after a failure that kept the form (401, network, 5xx on `PATCH`) must not
   redo finished work: the portal remembers each chosen file's stored id and returns it from the
   `upload` callback without a request, and treats `file_not_found` on a removal as done. Otherwise
   every retry adds duplicates and spends the hourly limit.
6. A 401 during removals or uploads stops before the `PATCH`: S8, then Save again.
7. A ticket someone else owns has no Edit (AC-5.7).

Opening Edit while files from the send are still outstanding confirms first: editing drops the retry.

#### Closed project, unsaved content

**Closed or cancelled project** (AC-5.9, 5.10): reading is unchanged. `acceptsTickets` false: S4
shows a note and no **New ticket**. A form already open when the project closes gets
`project_not_open` and keeps its text.

**Leaving with unsaved content** (link, Back, desk menu, sign out): confirm "Discard your changes?".
Closing the tab uses the browser's own prompt.

### US-8 Language (P, W)

P starts from the browser's language (`resolveLocale`: Italian or else English). The header button
switches in place: no reload, typed text and chosen files are kept, `<html lang>` and the stored
choice are updated. W follows the suite as today.

### US-10 The title guests see (W, then P)

1. **Entry** the Desk card of a project with a desk: the **Title** section shows what guests see (W5). A new desk shows the
   default (AC-10.2); activating asks for nothing.
2. **Change** opens a dialog that says where the client reads the title, before anything is typed.
3. **Save** sets, changes or, with the field empty, removes the desk's own title. The card shows the new value and confirms;
   focus returns to **Change**.
4. A refusal keeps the dialog and the typed text, except a card that is out of date, which closes it (W5).
5. The guest sees it on the next page of that desk they open, or after a reload (AC-10.10, A32). Nothing is pushed, nothing
   typed is lost, nobody is signed out.

### US-2 A guest from the CRM, and the access email (W)

1. Desk card, **Add guest**: the dialog reads the client's contacts when it opens (AC-2.10).
2. Choosing one reads it and fills name and address, both editable (AC-2.11). No address: name
   filled, address **emptied**, the field says the CRM holds none.
3. No contacts or a failed read, of the list or of the one contact: one line, typed fields work
   (AC-2.12).
4. **Add guest**: the dialog closes, the card says whether the access email left (AC-2.4).
5. Refusals keep the dialog open, as in the base design.

### US-1/US-2 Remove on a closed project (W)

A closed or cancelled project keeps **Remove** (base AC-1.10, D39). Nothing else changes from the
base design: **Add guest** stays, `aria-disabled` and described by the closed note; reactivate and
change of assignee stay unavailable, and so does the change of title (AC-10.6). The confirmation says the
guest cannot be added back while the project stays closed.

### Ticket drawer (W)

A ticket shows that the desk's guests can read it, marks files a guest uploaded, and its delete
confirmation says guests lose it too.

## Screens & states

### Portal frame (all of P; AC-3.11, AC-10.7, AC-10.9)

`PortalFrame` is the root route's component, and the root's pending, error and not-found views render
**inside** it (a root error view that replaces the component would lose the title and the link).

- **Header** (`banner`): **the title**, where the fixed product name was and in the same style: plain text, not a link, not a
  heading, not a live region, the same in both languages; the desk menu (only with two or more desks; it and the h1 keep
  naming desks by **project name**); the signed-in address; language button; **Sign out**. Signed out: title and language
  button only.
- **Main**: one `<main>`, `ToolLayout width="narrow"` (40rem) on every screen, so the width never
  jumps. h1 is the desk name on desk screens, otherwise the screen's name.
- **Footer** (`contentinfo`), on every page and state, signed in or not: the link **Privacy notice** /
  **Informativa sulla privacy** to `VITE_PRIVACY_NOTICE_URL`, `target="_blank"`, `rel="noreferrer"`,
  with a visually hidden "opens in a new tab". It is in the flow after the content (not fixed over
  it); the page is at least the window's height, so on a short page it sits at the bottom.
- **Desk menu**: taller than the screen, it scrolls inside (R-G12).
- **Starting** (`/me` pending): `SkeletonRows` (title as in the table below). **`/me` failed** (network, 5xx): warning `Banner`
  with **Try again**. It never redirects to sign-in, which would read as being signed out.
- **Unknown address**: `StatePanel` "Page not found", **Go to your desks**.
- **Tab titles** hold no personal data and no ticket text: "{screen} · {title}" with the screen names as today ("Sign in",
  "Tickets", "New ticket", "Ticket"), so the screen stays readable when a long title is cut by the tab. No screen name on the
  no-access view: the title alone. The title in the tab is the one in the header (table below).

#### Which title, when

A title is shown only once it is the right one: the portal never shows one that the next answer would replace.

| What is on screen | Header | Tab |
|---|---|---|
| Sign-in page, both steps; any signed-out state | default, as soon as the server has said it, and the built-in "Service desk WellD" if it does not answer | "Sign in · {default}" |
| `/me` not yet answered, at `/` or at a desk's or ticket's address; `/` on its way to the first desk | **no title**, one line of height kept | left as the HTML has it (the default) |
| A desk's page (S4 to S7) for a desk `/me` lists: while its content loads, loaded, or failed (tickets cannot be shown, ticket not available) | that desk's title | "{screen} · {that title}" |
| Desk not available, no access to any desk, page not found (also under a desk's address), `/me` could not be read | default | "{screen} · {default}" or the default |
| Page brought back by Back or Forward, while `/me` is asked again | no title, as the address is hidden today | the default, the desk's title removed |
| Signing in again over a form (S8) | unchanged: the desk's | unchanged |
| A later read of `/me` fails with the page still shown | unchanged | unchanged |

- The title comes from the **desk page actually shown**, never from the address alone: `/d/{listed desk}/no-such-page` is
  "page not found" and shows the default.
- Moving to another desk shows that desk's title at once (`/me` already holds it). The title changes under the guest only when
  they move to another desk, lose access, or a manager changed it.
- **A new title** (AC-10.10) arrives with `/me`: it is read on each entry to a desk's page (as today), and also on switching
  between **Not done** and **Done** and on pressing **Edit**, which today read the tickets but not `/me`. Re-reading changes
  no key and remounts nothing, so typed text and chosen files stay.
- The HTML's own `<title>` is the built-in "Service desk WellD", so a sign-in tab changes only on a deployment that sets another default. On a reload of a desk's page the tab
  goes from the default to "{screen} · {title}", as it goes today from no screen name to one. Nothing about a desk is kept in
  browser storage to avoid this.

#### Long titles, and a title like the project's name

- The title wraps and is never truncated, clamped or scrolled (AC-10.3): it may break inside a word
  (`overflow-wrap: anywhere`) and its box may shrink below that word's width (`min-w-0 max-w-full`). The header has no fixed
  height and is not sticky, so it grows. Expected at 320 px: two or three lines for 60 characters, one unbroken word
  included; more with text enlarged to 200 %, still with no sideways scroll. The desk menu and the address, language and
  **Sign out** group drop to their own lines.
- Written inside `<bdi>`, so that a title holding right-to-left text or direction marks does not reorder what is beside it,
  and with `translate="no"`, so that a translating browser leaves it as written.
- **Title equal or close to the project's name:** both are shown, unchanged (AC-10.7). Header (16 px) and h1 (20 px) stay in
  their two rows. No comparison is made and nothing is hidden: any rule for "nearly the same" would sometimes hide a name the
  guest needs. The manager is told the project's name is shown under the title (W5).

**Narrow widths (360 px, and 320 px reflow without sideways scroll):** the header wraps (title, itself on
several lines when long; desk menu; address, language, sign out), the address truncates with its full text in `title` and in the
accessible text; the footer link stays, on its own line; tabs use `TabNav wrap`; page and form primary
buttons are full width below 30rem, Primary above Cancel; long titles and addresses wrap
(`overflow-wrap: anywhere`); attachment names are cut with an ellipsis by `AttachmentList`; dialogs use
`scrollBody`; zoom is never disabled.

**Touch screens** (`@media (pointer: coarse)` in the portal's sheet): inputs, selects, text areas and
the editor text are 16 px, so iOS does not zoom on focus (R-G11).

### S1 Sign-in, email step

h1 "Sign in"; one line saying what happens; `Field` **Email address** (`type=email`,
`autocomplete=email`, required); **Send code** (primary, busy "Sending…"); text button **I already
have a code**.

| State | Shows |
|---|---|
| Invalid address (client check, or `validation_failed`) | field error, focus on the field |
| Any accepted request | S2 (always identical) |
| Network or 5xx | danger `Banner`, address kept, the button retries |
| `desk_unconfigured` (code or verify) | warning `Banner` "Sign-in is not available right now" |
| Arrived from a lost session or sign-out | info line above the form |

### S2 Sign-in, code step

"If **{address}** has access to a service desk, we have sent it a code. It is valid for 10 minutes."
`Field` **Code** (`inputmode=numeric`, `autocomplete=one-time-code`, spaces and dashes stripped on
paste; hint "8 digits. Only the newest code works; after 5 wrong tries it stops working.");
**Sign in** (primary, busy "Signing in…"); **Send a new code**; **Use another address**. No
auto-submit.

| State | Shows |
|---|---|
| Not 8 digits | field error, nothing sent (no attempt spent) |
| `sign_in_failed` | one form error; code field selected; nothing says which cause |
| `too_many_requests` (verify only; asking for a code never says it) | error with minutes from `Retry-After`, rounded up, else "in a few minutes"; the button stays enabled, no countdown |
| New code asked | status "If this address has access, a new code is on its way. Use the newest one you received. If nothing arrives, wait 10 minutes before asking again." The same text whether or not a limit silently applied |
| Verified but `/me` answers 401 | danger `Banner` "Your browser did not keep you signed in. Allow cookies for this site and try again." (no redirect loop) |
| Network or 5xx | danger `Banner`, both fields kept |

### S3 No access to any desk

`StatePanel`, heading focused: "You no longer have access to any desk" and "If you expected access,
ask the person you work with at wellD." Header keeps the address, language and **Sign out**. No
ticket data from before remains on screen. `/me` answering `no_desk` carries no address, so the
header shows one only if the page already holds it; **Sign out** is always there.

### S4 Desk tickets (`/d/$deskId?state=open|done`)

- h1 desk name; `PageHeader` h2 "Tickets" with **New ticket** (primary, only when `acceptsTickets`).
- `TabNav` **Not done** (default) and **Done**: links, `aria-current`.
- `ListRows`, each row a link: title; `StatusBadge` (open `pending` "Open", in progress
  `IN_PROGRESS_MEANING` as projects-ui "In progress", done `settled` "Done"); meta "Opened
  {dd.mm.yyyy} by {owner}". Owner: "you" when the owner's address is the signed-in one, else name,
  else address. `former` and `unknown` have their own row sentences (Copy): "Former guest" says the
  guest was erased, `unknown` says only that the owner could not be read (R-A1), and neither stands for
  the other.
- `LoadMore` at the end.

| State | Shows |
|---|---|
| Loading | `SkeletonRows` + hidden live "Loading tickets" |
| Empty, Not done | `StatePanel` "No tickets waiting" + "Tickets that are open or in progress appear here." **New ticket** remains when `acceptsTickets` is true |
| Empty, Done | `StatePanel` "No done tickets yet" |
| Failed | warning `Banner`, **Try again** |
| Load more failed | `LoadMore` error; loaded rows stay |
| `acceptsTickets` false | info `Banner` "This desk no longer takes new tickets or changes. You can still read everything." No **New ticket** |
| `desk_not_found` | flow US-3 step 8 |
| `desk_unconfigured`, `tickets_unavailable` | warning `Banner` "Tickets cannot be shown right now" + **Try again** |

### S5 One ticket (`/d/$deskId/t/$ticketId`)

- Back link "Back to tickets"; h2 title; `StatusBadge`; **Edit** (secondary) when `editable`.
- `FactList`: **Opened by** (guest: as in S4; `former`: "Former guest"; `unknown`: "Owner could not
  be read" in `text-soft`), **Opened on**. Nothing else (AC-4.4).
- **Description**: read-only rich text (`RichTextView`, images included). **Attachments**:
  `AttachmentList`, download only.
- When there is no Edit, one `text-soft` line says why:

| Condition | Line |
|---|---|
| mine, in progress | "wellD has started on this ticket, so it can no longer be changed." |
| mine, done | "This ticket is done and can no longer be changed." |
| mine, open, not editable | "This desk no longer takes changes." |
| not mine, open | "Only the person who opened a ticket can change it." |

| State | Shows |
|---|---|
| Loading | `SkeletonRows` |
| `desk_not_found` | flow US-3 step 8 |
| `desk_unconfigured`, `tickets_unavailable` | warning `Banner` "Tickets cannot be shown right now" + **Try again** |
| `ticket_not_found` | `StatePanel` "This ticket is not available", back link. Same for deleted, unknown, another desk's |
| Failed | warning `Banner`, **Try again** |
| No description / no attachments | "No description" / section left out |
| Image cannot be loaded (also one that never arrived) | the library's tile, "Image not available" |
| Download failed or `storage_unavailable` | danger `Banner` under the list naming the file; text stays readable |
| Download answers `file_not_found` | "{name} is no longer on this ticket." and the ticket is read again |
| After create, files missing | warning `Banner`, persistent: "Your ticket was sent, but these files were not uploaded: {names}." **Try again**, **Leave them out** |
| … `too_many_requests` (60 files an hour) | the same, plus the wait from `Retry-After`; the run stops at the first refusal |
| … `storage_unavailable` | the same, plus "Files cannot be saved right now." |
| … `upload_expired` | no **Try again**: "Add them again with Edit." or, if not editable, "They can no longer be added." |
| … `project_not_open` | no **Try again**: "They can no longer be added." |
| Uploading after create | status "Uploading {n} of {total}. Keep this page open." |

Download: the address is asked on click and opened **in the same tab** (`location.assign`; the
response is an attachment). Opening a window after the wait is blocked by phone browsers.

### S6 New ticket (`/d/$deskId/new`)

h2 "New ticket". `Field` **Title** (required, max 200). `RichTextFilesField` **Description**, hint
"Add screenshots with the image button or by pasting them. Up to 10 files: images up to 10 MiB,
other files (PDF, Word, Excel, PowerPoint, text, CSV) up to 20 MiB.", no placeholder (R-G13),
`injectStyles={false}`, chosen files marked "sent with the ticket". Line: "Everyone with access to
this desk can read your ticket." (D10, A23). **Send ticket** (primary), **Cancel**.

The picture nodes carry the chosen `fileId`s in the create request (the library's `local:` ids never
leave the browser).

Opened by address on a desk with `acceptsTickets` false: the form is replaced by S4's info `Banner`
and the back link.

| State | Shows |
|---|---|
| File of a wrong type or size, or an 11th file | refused at once, message names the file, nothing else lost |
| `file_type_not_allowed`, `file_too_large`, `validation_failed` on files | error at the files: the server names no file, so "A file could not be accepted. Check its type and size." |
| Title empty (client, or `validation_failed` on `title`) | field error + focus |
| Description refused (client length, 413, or `validation_failed` on `description`) | field error on Description, "could not be accepted" (length or pasted content) |
| Sending | the fields' wrapper is `inert` (the files field has no read-only mode), button busy "Sending…", one request only |
| `too_many_requests` | warning `Banner` with the wait from `Retry-After`; nothing was written; button stays enabled, no countdown |
| `storage_unavailable` | danger `Banner` "Files cannot be saved right now, so nothing was sent." Removing the files sends the text alone |
| `project_not_open` | warning `Banner` "This desk no longer takes new tickets. Your text is still here so you can copy it." **Send ticket** `aria-disabled` with that reason |
| `desk_not_found` | flow US-3 step 8 |
| `desk_unconfigured` | warning `Banner` "Tickets cannot be opened right now. Try again later." |
| No answer, 5xx, `tickets_unavailable` | danger `Banner` "We could not confirm that your ticket was sent. Press Send ticket again: it will not be sent twice." Fields stay editable |
| `id_taken` | *Sending a ticket once* |
| 401 | S8; the same ids after signing in |

### S7 Edit ticket (same route, edit mode)

Same fields and limits, prefilled; 20 files per ticket; chosen files marked "uploaded when you save".
**Save changes** (primary), **Cancel**. An attachment offers **Remove** only when its `removable` is
true; on the others the button is absent, not disabled (R-G3), through `DeferredFile.removable`.
A colleague's picture may be taken out of the text: the file is not deleted. Removal is applied on
Save, not at once. A file added here has no link renewal: **Save** again declares it under a new id.

| State | Shows |
|---|---|
| Opened with pictures that never arrived | info `Banner` "Some pictures never arrived and were taken out of the text. Add them again if you need them." |
| Nothing changed | Save returns to the read view, no request |
| Ticket changed meanwhile | `ConfirmDialog` "This ticket was changed while you were editing. Saving replaces the parts you changed." **Save anyway** / **Keep editing** |
| `ticket_not_open`, `project_not_open`, `ticket_not_found`, `owner_only` | persistent warning with the reason, typed content kept, **Save** `aria-disabled`, button **Show the ticket** |
| Some files failed | read view + warning naming what was not uploaded or not removed (`not_uploader`, `image_in_use` included) |
| … `too_many_requests` | the warning adds the wait from `Retry-After` |
| … `too_many_files` | the warning adds "A ticket holds at most 20 files." |
| … `storage_unavailable` | the warning adds "Files cannot be saved right now." |
| `image_not_found` on `PATCH` | field error on Description, form kept |
| `validation_failed` on `PATCH` | as S6, on the named field |
| `desk_not_found` | flow US-3 step 8 |
| `desk_unconfigured` | warning `Banner` "Changes cannot be saved right now", form kept |
| Network, 5xx, `tickets_unavailable` | danger `Banner` "We could not confirm that your changes were saved. Press Save changes again.", form kept |
| 401 | S8 |

### S8 Sign in again (dialog over S6 or S7)

`Dialog` "Your session has ended": the S2 form for **the same address, read-only** (another person's
session must never send this content), starting with **Send code**. Success: dialog closes, focus
returns to the submit button, the guest presses it again. Closing the dialog keeps the form with a
`Banner` "You are signed out" and a **Sign in** button. It is mounted beside the ticket form, never
inside it (ADR 20261118).

### W1 Add-guest dialog (base S5, extended)

Field order: **CRM contact** (optional), **Email address**, **Name**. `Combobox` over the contacts
read on open, filtered in the browser by name and job title (which may be empty); an option shows name
and job title, never an address. The list opens on typing or arrow keys. Hint: "Optional. Fills the
address and name below; you can change them." Contacts stay in the component's memory and are dropped
on close. Initial focus is the contact field; if it is replaced by a sentence while focused, focus
moves to **Email address**.

| State | Shows |
|---|---|
| Loading contacts | hint "Loading the client's contacts…"; field disabled; typed fields usable |
| None | field replaced by "The CRM has no contacts for this client." |
| List read failed (`crm_unavailable`, network) | "The CRM contacts could not be read. Type the address instead." + **Try again** (`type="button"`) |
| `truncated` | hint adds "Only the first 500 contacts are listed. For others, type the address." |
| No match | "No contact matches" |
| Reading the chosen contact | hint "Reading the contact…"; submit disabled (`canSubmit` false); only the latest choice applies, and an answer arriving after the person typed in either field is dropped |
| The one read failed (`crm_unavailable`, network) | the list-failed sentence under the field; the two fields keep what they hold |
| Contact without address | name filled, address emptied, address hint "The CRM holds no address for this contact." |
| `contact_not_found` | "This contact is no longer in the CRM." and the list is read again |
| `desk_inactive`, `project_not_open`, `forbidden`, `out_of_scope` (reads or add) | the base design's dialog refusal (`useDeskWrite`) |
| `too_many_requests` on add | form error with the wait from `Retry-After`; values kept |
| Adding | busy "Adding…" (up to about 5 s while the email is sent) |

Clearing the combobox leaves the two fields as they are. Choosing another contact replaces both and
clears their errors.

**Enter and Escape in the contact field (R-G14).** The library's `Combobox` keeps Enter only when an
option is highlighted, so `GuestContactField` stops Enter's default action in its field **always**.

| Field state | Enter | Escape |
|---|---|---|
| List open, option highlighted | chooses it; no submit | closes the list only; text and both fields unchanged |
| List open, none highlighted (text typed, or "No contact matches") | nothing; list stays; no submit | closes the list only |
| List closed (also just after a choice), loading or disabled | nothing; no submit | closes the dialog (the base behaviour) |

For the test: put a **valid address in Email address first** (with it empty the submit button is
disabled and the test cannot fail); "no submit" means no `POST …/guests` and the dialog still open.
"Closes the list only" means a second Escape closes the dialog. Repeat in a real browser: jsdom does
not submit a form on Enter as a browser does.

### W2 Desk card after Add

| `accessEmail` | Card |
|---|---|
| `sent` | base `Saved` message: "Guest added. Access email sent." |
| `failed` | warning `Banner`, stays until dismissed, replaced by a later add, or that guest is removed: "{label} was added, but the access email could not be sent. Remove and add them again to retry." |
| `skipped` | same `Banner`: "{label} was added. No access email was sent: email is not set up." |
| absent (an older projects-api) | the base "Guest added." |

Focus stays as the base design has it: the new entry's label. The `Banner` is held by the card, so
reading the desk again does not drop it.

### W3 Desk card on a closed or cancelled project

**Remove** shows on each row for a manager. **Add guest** stays as the base has it (`aria-disabled`,
described by the closed note), and so does **Change** in the Title section (W5). The title stays shown: guests of a closed
project still read the desk under it (AC-5.9). `RemoveGuestDialog` uses the closed body. After removal, focus goes to
the **Guests** heading, as after any removal. Loading, empty, failed and reader states are the base
design's.

### W4 Ticket drawer and task form

- Under the header of a ticket: `Icon info` + "The desk's guests see this ticket's title,
  description and files." The same sentence joins the description's hint where a colleague could write
  something internal: the ticket's **Edit** form, and the create form once **Ticket for** holds a guest
  (addition beyond the plan).
- No author: the owner row (base S8) already answers who opened it; no author row is added, and no
  code may read `author.id` without a null check.
- An attachment with `uploadedByGuest` shows "From a guest" after its size (`AttachmentItem.note`,
  R-G7). The guest is not named again here. Pictures in the text carry no mark (see Gaps).
- Delete confirmation of a ticket adds "The desk's guests will no longer see it." (AC-6.8).
- Loading, empty and error states of the drawer are unchanged.

### W5 Desk card: Title (AC-10.2 to AC-10.6)

A fourth section of the existing card, between **Default assignee** and **Guests**: above the list whose access email carries
the title, leaving the two sections above where they are. Each setting of this card is a value with its own button and dialog,
saved alone; the title follows. No inline form, so there is no half-typed, unsaved value on the project page.

```
Title                                                    [Change]
Service desk WellD
This desk has no title of its own, so this is the default.
Guests see it on this desk's pages and on the access email.
```

- h4 **Title**; **Change** (`sm`, `aria-haspopup="dialog"`, accessible name "Change title"), for `may.manage` only.
- The value is text, never an input: the title guests see, `wrap-anywhere`, in `<bdi>`.
- Under it, `text-xs text-soft`: the default line only while the desk has no title of its own (this is what tells the default
  from a typed value; a manager who types the default's words gets an own title, without that line, which then stays if the
  deployment's default changes), then who sees it.

| Card state | Title section |
|---|---|
| Manager, desk active | value, lines above, **Change** |
| Manager, desk deactivated, project open | **Change** works (AC-10.6); the last line is "Guests do not see this desk while it is deactivated." |
| Manager, project closed or cancelled | **Change** `aria-disabled`, described by the closed note; pressing does nothing (D-9) |
| Reader (no manage-projects for the entity) | value and lines, no button (AC-10.5) |
| No desk, internal project | no section (no desk, no title) |
| Card loading, load failed, denied | the card's own states, unchanged; no section |
| `DeskView` without `defaultTitle` (an older projects-api) | no section |

**Dialog** "Change title" (`FormDialog`, mounted beside the card, ADR 20261118). Its description says who reads the title and
where. One `Field` **Title**: `type="text"`, not required, prefilled with the desk's own title or **empty**, no placeholder
(a placeholder in the box reads as a value), `autocomplete="off"`, focused on open. Its hint gives the limit and names the
default that an empty field gives. **Save**, **Cancel**.

- **No `maxLength` on the input:** it would cut a pasted title without a word (AC-10.4). The form checks instead.
- Check on submit and on blur of a changed field, the server's rule exactly: control characters are tested on the raw value,
  then the outer spaces are removed, then the characters are counted (an emoji is one, unlike `.length`), and `{n}` is that count.
  Refused as control characters: `\x00` to `\x1f`, `\x7f` to `\x9f`, U+2028 and U+2029 (plan § The title rule).
- **Save** is disabled while the trimmed text equals the desk's own title, or both are empty. Enter then does nothing, as in
  the assignee dialog. To empty an own title: clear the field, **Save**. There is no separate reset button.
- Sends `title` (the trimmed text, or `null` when empty) with the card's version (`If-Match`).

| Dialog state | Shows |
|---|---|
| Over 60 characters | field error naming the count, focus on the field, text kept, nothing sent |
| A control character (a pasted tab; see Gaps for line breaks) | field error, as above |
| Server refuses the title (`validation_failed`) | the same field, "This title could not be accepted…", text kept |
| Saving | fields disabled, **Saving…**, dialog not dismissible |
| Success | dialog closes, card shows the answer, `Saved` "Title saved." or "Title removed. Guests see the default title."; focus on **Change** |
| Card out of date (409 `version_conflict`, 428) | as every change of this card: dialog closes, `StaleWriteBanner` with **Reload**; nothing changed. The typed text is not kept; after reload the card shows the title as it now is |
| `project_not_open` | the card's existing message in the dialog, **Save** blocked; on close the card and project are read again, focus on **Status** |
| `forbidden`, `out_of_scope`, authorisation unavailable | the card's existing sentences, in the dialog, text kept |
| Network, other 5xx | the request's message in the dialog, text kept, **Save** again. If the first save had in fact happened, the retry meets the out-of-date case and the reload shows it |

## Component inventory

Library in use: **@operai/ui** 0.13.0 (`operai-ui/`, AGENTS.md), Tailwind 4 token utilities.
desk-portal bundles it itself (`link:`), with the `./rich-text` entry, `tokens.core.css` and its own
`fonts.css` and `prosemirror.css`.

| Element | Component |
|---|---|
| Page column, h1 | reuse `ToolLayout` `width="narrow"` |
| Screen heading, back link, actions | reuse `PageHeader` |
| Not done / Done | reuse `TabNav` with `wrap` |
| Ticket list, pagination | reuse `ListRows`, `LoadMore` |
| State badge | reuse `StatusBadge` |
| Ticket facts | reuse `FactList` |
| Desk menu | reuse `Menu` (link items, `aria-current`); **extend**: scrolls when taller than the window (R-G12) |
| Fields, errors, focus | reuse `Field`, `focusFirstInvalid` |
| Buttons | reuse `Button` |
| Title, description, files | reuse `RichTextFilesField`, `useDeferredFiles`, `commitDeferredFiles` (edit), `RichTextView`, `AttachmentList` |
| Confirms, re-sign-in | reuse `ConfirmDialog`, `Dialog` |
| Loading, empty, error | reuse `SkeletonRows`, `VisuallyHidden`, `StatePanel`, `Banner`, `Spinner` |
| Dates, locale | reuse `formatDate`, `resolveLocale`, `catalogGaps` |
| Portal header, `<main>`, footer with the privacy link, skip link | **NEW** `desk-portal` `PortalFrame`: every existing frame belongs to the shell and is Operai chrome (AC-3.10) |
| The title in the header and the tab (US-10) | change `PortalFrame`, `useTabTitle` and `index.html` in `desk-portal`; utilities only, no library change |
| Title section and its dialog (W5) | reuse `Button`, `FormDialog`, `Field`, `Saved`, `StaleWriteBanner`, `Banner` and `useDeskWrite`, inside `DeskCard.tsx`, the shape of the Default assignee section. **Nothing new** |
| Email and code steps | **NEW** `desk-portal` `SignInSteps`: no sign-in component in the library (Operai's is server-rendered by `auth`); used by S1/S2 and S8 |
| New and edit form | **NEW** `desk-portal` `TicketForm`: composition of the library fields, one form for S6 and S7 |
| Switching language in place | **NEW** `desk-portal` strings context: `selectStrings` resolves once at load and a reload would lose typed text |
| CRM contact field | reuse `Combobox`, wrapped as `projects-ui` `GuestContactField`. Not `ReferentPicker`'s native select: up to 500 entries need typing to find |
| Editor without injected styles | **extend** `RichTextEditor`, `RichTextFilesField` with `injectStyles` (R-G8) |
| No Remove on a colleague's file | **extend** `AttachmentItem` and `DeferredFile` with `removable` (R-G3) |
| Access-email result, closed-project Remove | reuse `Banner`, `Saved`, `DeskGuests`, `ConfirmDialog` (`projects-ui/src/components/`) |
| Drawer note | reuse `Icon` + text in `TaskDrawer.tsx` |
| "From a guest" | **extend** `AttachmentItem` with an optional `note` (R-G7) |

## Copy

`en` and `it: typeof en` in `desk-portal/src/strings/` and `projects-ui/src/strings/`; parity and
hardcoded-copy tests in both apps (AC-8.1). The library's editor and attachment labels are passed
from these catalogs. Errors are held as codes, so a language switch retranslates what is on screen.

### Portal

US-10 adds no portal string. The product name leaves the catalog: the default title, "Service desk WellD", is a deployment
setting, the same in both languages, and a desk's own title comes from the server, shown as written.

| English | Italiano |
|---|---|
| Privacy notice | Informativa sulla privacy |
| (opens in a new tab) | (si apre in una nuova scheda) |
| Skip to content | Vai al contenuto |
| Italiano (the button, shown in English) | English (the button, shown in Italian) |
| Sign out / Signing out… | Esci / Uscita… |
| Change desk, current: {name} | Cambia desk, attuale: {name} |
| Sign in | Accedi |
| Enter your email address. We send you a code to sign in; there is no password. | Inserisci il tuo indirizzo email. Ti mandiamo un codice per accedere; non c'è una password. |
| Email address | Indirizzo email |
| Enter a valid email address. | Inserisci un indirizzo email valido. |
| Send code / Sending… | Invia il codice / Invio… |
| I already have a code | Ho già un codice |
| If {email} has access to a service desk, we have sent it a code. It is valid for 10 minutes. | Se {email} ha accesso a un service desk, abbiamo mandato un codice a quell’indirizzo. È valido per 10 minuti. |
| Code | Codice |
| 8 digits. Only the newest code works; after 5 wrong tries it stops working. | 8 cifre. Vale solo il codice più recente; dopo 5 tentativi errati smette di funzionare. |
| Enter the 8 digits of the code. | Inserisci le 8 cifre del codice. |
| Signing in… | Accesso… |
| That code did not work. It may be wrong, already used or expired. Ask for a new code. | Il codice non ha funzionato. Può essere errato, già usato o scaduto. Chiedine uno nuovo. |
| Too many tries. Try again in {n} minutes. / in a few minutes. | Troppi tentativi. Riprova tra {n} minuti. / tra qualche minuto. |
| Send a new code | Invia un nuovo codice |
| If this address has access, a new code is on its way. Use the newest one you received. If nothing arrives, wait 10 minutes before asking again. | Se questo indirizzo ha accesso, un nuovo codice è in arrivo. Usa il più recente ricevuto. Se non arriva nulla, aspetta 10 minuti prima di richiederlo. |
| Use another address | Usa un altro indirizzo |
| Sign-in is not available right now. | L'accesso non è disponibile in questo momento. |
| Your browser did not keep you signed in. Allow cookies for this site and try again. | Il browser non ha mantenuto l'accesso. Consenti i cookie per questo sito e riprova. |
| Your session has ended. Sign in again. | La sessione è terminata. Accedi di nuovo. |
| You have signed out. | Sei uscito. |
| You are still signed in: signing out failed. Try again. | Sei ancora connesso: l'uscita non è riuscita. Riprova. |
| You are signed out. / Sign in | La sessione non è più attiva. / Accedi |
| You no longer have access to any desk | Non hai più accesso ad alcun desk |
| If you expected access, ask the person you work with at wellD. | Se ti aspettavi di averlo, chiedi alla persona di wellD con cui lavori. |
| This desk is not available / Go to your desks | Questo desk non è disponibile / Vai ai tuoi desk |
| Page not found | Pagina non trovata |
| Tickets / Not done / Done | Ticket / Da completare / Completati |
| New ticket | Nuovo ticket |
| Open / In progress / Done (state) | Aperto / In corso / Completato |
| Opened {date} by {owner} (list row) | Aperto il {date} da {owner} |
| Opened {date} by you | Aperto il {date} da te |
| Opened {date} by a former guest (list row) | Aperto il {date} da un ex ospite |
| Opened {date} · Owner could not be read (list row) | Aperto il {date} · Impossibile leggere il titolare |
| Former guest (ticket fact) | Ex ospite |
| Owner could not be read (ticket fact) | Impossibile leggere il titolare |
| Loading tickets | Caricamento dei ticket |
| Load more | Carica altri |
| No tickets waiting / Tickets that are open or in progress appear here. | Nessun ticket in attesa / Qui compaiono i ticket aperti o in corso. |
| No done tickets yet | Ancora nessun ticket completato |
| Something could not be loaded. / Try again | Non è stato possibile caricare. / Riprova |
| Tickets cannot be shown right now. | Non è possibile mostrare i ticket in questo momento. |
| This desk no longer takes new tickets or changes. You can still read everything. | Questo desk non accetta più nuovi ticket né modifiche. Puoi ancora leggere tutto. |
| Back to tickets | Torna ai ticket |
| Opened by / Opened on | Aperto da / Aperto il |
| Description / No description / Attachments | Descrizione / Nessuna descrizione / Allegati |
| This ticket is not available | Questo ticket non è disponibile |
| wellD has started on this ticket, so it can no longer be changed. | wellD ha iniziato a lavorare su questo ticket, quindi non si può più modificare. |
| This ticket is done and can no longer be changed. | Questo ticket è completato e non si può più modificare. |
| This desk no longer takes changes. | Questo desk non accetta più modifiche. |
| Only the person who opened a ticket can change it. | Solo chi ha aperto un ticket può modificarlo. |
| {name} could not be downloaded. | Non è stato possibile scaricare {name}. |
| Title / Enter a title. | Titolo / Inserisci un titolo. |
| Add screenshots with the image button or by pasting them. Up to 10 files: images up to 10 MiB, other files (PDF, Word, Excel, PowerPoint, text, CSV) up to 20 MiB. | Aggiungi schermate con il pulsante immagine o incollandole. Fino a 10 file: immagini fino a 10 MiB, altri file (PDF, Word, Excel, PowerPoint, testo, CSV) fino a 20 MiB. |
| Up to {n} files per ticket. (10 on New, 20 on Edit) | Fino a {n} file per ticket. |
| {name} is not a supported type. / {name} is too large. | {name} non è di un tipo supportato. / {name} è troppo grande. |
| The description is too long. | La descrizione è troppo lunga. |
| Everyone with access to this desk can read your ticket. | Chiunque abbia accesso a questo desk può leggere il tuo ticket. |
| Send ticket / Sending… / Cancel | Invia il ticket / Invio… / Annulla |
| Ticket sent. | Ticket inviato. |
| Uploading {n} of {total}. Keep this page open. | Caricamento {n} di {total}. Tieni aperta questa pagina. |
| Your ticket was sent, but these files were not uploaded: {names}. | Il ticket è stato inviato, ma questi file non sono stati caricati: {names}. |
| Add them again with Edit. / They can no longer be added. | Aggiungili di nuovo con Modifica. / Non si possono più aggiungere. |
| Tickets cannot be opened right now. Try again later. | Al momento non è possibile aprire ticket. Riprova più tardi. |
| This desk no longer takes new tickets. Your text is still here so you can copy it. | Questo desk non accetta più nuovi ticket. Il testo è ancora qui e puoi copiarlo. |
| We could not confirm that your ticket was sent. Press Send ticket again: it will not be sent twice. | Non è stato possibile confermare l'invio. Premi di nuovo Invia il ticket: non verrà inviato due volte. |
| This ticket had already been sent. / Open the ticket | Questo ticket era già stato inviato. / Apri il ticket |
| This ticket had already been sent. What you changed after that is not in it. | Questo ticket era già stato inviato. Le modifiche fatte dopo non ci sono. |
| Your ticket was not sent. Press Send ticket again. | Il ticket non è stato inviato. Premi di nuovo Invia il ticket. |
| You have sent many tickets or files in the last hour, so nothing was sent. Try again in {n} minutes. / in a few minutes. | Hai inviato molti ticket o file nell'ultima ora, quindi non è stato inviato nulla. Riprova tra {n} minuti. / tra qualche minuto. |
| Files cannot be saved right now, so nothing was sent. Try again later, or remove the files. | Al momento non è possibile salvare i file, quindi non è stato inviato nulla. Riprova più tardi o rimuovi i file. |
| A file could not be accepted. Check its type and size. | Un file non è stato accettato. Controlla tipo e dimensione. |
| The description could not be accepted. It may be too long, or hold pasted content that cannot be kept. | La descrizione non è stata accettata. Può essere troppo lunga o contenere testo incollato che non si può conservare. |
| You have reached the limit of files for this hour. Try again in {n} minutes. / in a few minutes. | Hai raggiunto il limite di file per quest'ora. Riprova tra {n} minuti. / tra qualche minuto. |
| A ticket holds at most 20 files. | Un ticket contiene al massimo 20 file. |
| Leave them out | Continua senza |
| Some files have not been uploaded. If you edit the ticket now, add them again. / Edit anyway / Stay here | Alcuni file non sono stati caricati. Se modifichi il ticket ora, dovrai aggiungerli di nuovo. / Modifica comunque / Resta qui |
| Some pictures never arrived and were taken out of the text. Add them again if you need them. | Alcune immagini non sono mai arrivate e sono state tolte dal testo. Se ti servono, aggiungile di nuovo. |
| {name} is no longer on this ticket. | {name} non è più in questo ticket. |
| A picture in the text is no longer available. Remove it and save again. | Un'immagine nel testo non è più disponibile. Rimuovila e salva di nuovo. |
| Changes cannot be saved right now. | Al momento non è possibile salvare le modifiche. |
| We could not confirm that your changes were saved. Press Save changes again. | Non è stato possibile confermare il salvataggio. Premi di nuovo Salva le modifiche. |
| Edit / Save changes / Saving… / Changes saved. | Modifica / Salva le modifiche / Salvataggio… / Modifiche salvate. |
| This ticket was changed while you were editing. Saving replaces the parts you changed. / Save anyway / Keep editing | Il ticket è stato modificato mentre scrivevi. Salvando sostituisci le parti che hai cambiato. / Salva comunque / Continua a modificare |
| Your changes were not saved. / Show the ticket | Le modifiche non sono state salvate. / Mostra il ticket |
| Some files were not saved: {names}. | Alcuni file non sono stati salvati: {names}. |
| Files cannot be saved right now. | Al momento non è possibile salvare i file. |
| Discard your changes? / Discard / Keep editing | Scartare le modifiche? / Scarta / Continua a modificare |

"The description is too long." above is the form's own length check; a server refusal uses the
"could not be accepted" sentence.

Library labels, the wording projects-ui already uses for task descriptions:

| Label | English | Italiano |
|---|---|---|
| editor toolbar; bold, italic, heading | Formatting; Bold, Italic, Heading | Formattazione; Grassetto, Corsivo, Titolo |
| bulletList, orderedList, taskList | Bulleted list, Numbered list, Checklist | Elenco puntato, Elenco numerato, Elenco di controllo |
| images insert, uploading, loading, unavailable | Insert image, Adding image…, Loading image…, Image not available | Inserisci immagine, Aggiunta immagine…, Caricamento immagine…, Immagine non disponibile |
| attachments title, add, adding | Attachments, Attach files, Uploading… | Allegati, Allega file, Caricamento… |
| download, remove | Download {name}, Remove {name} | Scarica {name}, Rimuovi {name} |
| pending, New | sent with the ticket | inviato con il ticket |
| pending, Edit | uploaded when you save | caricato al salvataggio |
| check marks | done, to do | fatto, da fare |

### projects-ui (new keys and changed ones)

| Key (`strings/desk.ts`) | English | Italiano |
|---|---|---|
| `status.closedActiveNote` (changed) | This project is closed or cancelled. Guests can be removed but not added, the default assignee and the title cannot be changed, and the desk can be deactivated. | Questo progetto è chiuso o annullato. Gli ospiti si possono rimuovere ma non aggiungere, l’assegnatario predefinito e il titolo non si possono cambiare e il desk si può disattivare. |
| `status.closedInactiveNote` (changed) | This project is closed or cancelled. The desk cannot be reactivated, and the default assignee and the title cannot be changed. Guests can still be removed. | Questo progetto è chiuso o annullato. Il desk non si può riattivare, e l’assegnatario predefinito e il titolo non si possono cambiare. Gli ospiti si possono ancora rimuovere. |
| `closed.announce` (changed) | This project is closed or cancelled. You can still remove guests and deactivate the desk. | Questo progetto è chiuso o annullato. Puoi ancora rimuovere ospiti e disattivare il desk. |
| `errors.projectClosedChange` (changed) | This project was closed or cancelled, so this change was not made. You can still remove guests and deactivate the desk. | Questo progetto è stato chiuso o annullato, quindi la modifica non è stata fatta. Puoi ancora rimuovere ospiti e disattivare il desk. |
| `removeDialog.body` (changed) | They lose access to this desk at their next request. Their tickets stay on the project, unchanged. You can add the address again. | Perdono l'accesso a questo desk alla prossima richiesta. I loro ticket restano sul progetto, invariati. Puoi aggiungere di nuovo l'indirizzo. |
| `removeDialog.closedBody` | They lose access to this desk at their next request. Their tickets stay on the project. While it is closed or cancelled you cannot add them again. | Perdono l'accesso a questo desk alla prossima richiesta. I loro ticket restano sul progetto. Finché è chiuso o annullato non potrai aggiungerli di nuovo. |
| `deactivateDialog.body` (changed) | Its guests lose access at their next request. Its tickets stay on the project, unchanged, and its list of guests is kept. You can reactivate it at any time. | I suoi ospiti perdono l’accesso alla prossima richiesta. I suoi ticket restano sul progetto, invariati, e la lista degli ospiti è conservata. Puoi riattivarlo in qualsiasi momento. |
| `deactivateDialog.closedBody` (changed) | Its guests lose access at their next request. Its tickets stay on the project, unchanged, and its list of guests is kept. While the project is closed or cancelled you cannot reactivate it. | I suoi ospiti perdono l’accesso alla prossima richiesta. I suoi ticket restano sul progetto, invariati, e la lista degli ospiti è conservata. Finché il progetto è chiuso o annullato non potrai riattivarlo. |
| `addDialog.contact` / `contactHint` | CRM contact / Optional. Fills the address and name below; you can change them. | Contatto CRM / Facoltativo. Compila indirizzo e nome qui sotto; puoi modificarli. |
| `addDialog.contactFilled` (announced) | Address and name filled from {name}. | Indirizzo e nome compilati da {name}. |
| `addDialog.contactsLoading` / `contactReading` | Loading the client's contacts… / Reading the contact… | Caricamento dei contatti del cliente… / Lettura del contatto… |
| `addDialog.noContacts` / `noMatch` | The CRM has no contacts for this client. / No contact matches. | Il CRM non ha contatti per questo cliente. / Nessun contatto corrisponde. |
| `addDialog.contactsFailed` / `retry` | The CRM contacts could not be read. Type the address instead. / Try again | Non è stato possibile leggere i contatti del CRM. Scrivi l'indirizzo. / Riprova |
| `addDialog.contactsTruncated` | Only the first 500 contacts are listed. For others, type the address. | Sono elencati solo i primi 500 contatti. Per gli altri, scrivi l'indirizzo. |
| `addDialog.noAddress` / `contactGone` | The CRM holds no address for this contact. / This contact is no longer in the CRM. | Il CRM non ha un indirizzo per questo contatto. / Questo contatto non è più nel CRM. |
| `addDialog.tooMany` | Too many guests added in a short time. Try again in {n} minutes. / in a few minutes. | Troppi ospiti aggiunti in poco tempo. Riprova tra {n} minuti. / tra qualche minuto. |
| `saved.guestAddedSent` | Guest added. Access email sent. | Ospite aggiunto. Email di accesso inviata. |
| `accessEmail.failed` | {label} was added, but the access email could not be sent. Remove and add them again to retry. | {label}: ospite aggiunto, ma non è stato possibile inviare l'email di accesso. Per riprovare, rimuovilo e aggiungilo di nuovo. |
| `accessEmail.skipped` | {label} was added. No access email was sent: email is not set up. | {label}: ospite aggiunto. Nessuna email di accesso inviata: l'email non è configurata. |
| `title.title` / `change` / `changeFor` | Title / Change / Change title | Titolo / Cambia / Cambia il titolo |
| `title.isDefault` | This desk has no title of its own, so this is the default. | Questo desk non ha un titolo proprio, quindi vale quello predefinito. |
| `title.seen` | Guests see it on this desk's pages and on the access email. | Gli ospiti lo vedono nelle pagine di questo desk e nell'email di accesso. |
| `title.unseen` | Guests do not see this desk while it is deactivated. | Finché il desk è disattivato, gli ospiti non lo vedono. |
| `titleDialog.title` | Change title | Cambia il titolo |
| `titleDialog.where` | The client's people read this title, so write only what they may read. Guests see it at the top of this desk's pages, in the browser tab and on the access email (sender name, header and footer). The sign-in page and the email with the code always show the default title. Emails already sent do not change. | Questo titolo lo leggono le persone del cliente: scrivi solo ciò che possono leggere. Gli ospiti lo vedono in cima alle pagine di questo desk, nella scheda del browser e nell'email di accesso (nome del mittente, intestazione e piè di pagina). La pagina di accesso e l'email con il codice mostrano sempre il titolo predefinito. Le email già inviate non cambiano. |
| `titleDialog.label` | Title | Titolo |
| `titleDialog.hint` | Up to 60 characters, shown as written in both languages. The project's name already appears under it in the portal. Leave it empty to use the default, “{default}”. | Massimo 60 caratteri, mostrati come li scrivi in entrambe le lingue. Nel portale, sotto, compare già il nome del progetto. Lascia vuoto per usare il titolo predefinito, “{default}”. |
| `titleDialog.submit` / `busy` | Save / Saving… | Salva / Salvataggio… |
| `titleDialog.tooLong` | The title can have at most 60 characters. This one has {n}. | Il titolo può avere al massimo 60 caratteri. Questo ne ha {n}. |
| `titleDialog.badCharacter` | The title holds a character that cannot be used, such as a tab or a line break. Type it again. | Il titolo contiene un carattere non ammesso, come una tabulazione o un a capo. Riscrivilo. |
| `titleDialog.refused` | This title could not be accepted. It can have up to 60 characters, with no tabs or line breaks. | Il titolo non è stato accettato. Può avere fino a 60 caratteri, senza tabulazioni né a capo. |
| `saved.title` | Title saved. | Titolo salvato. |
| `saved.titleRemoved` | Title removed. Guests see the default title. | Titolo rimosso. Gli ospiti vedono il titolo predefinito. |
| tasks: `ticket.guestsSee` | The desk's guests see this ticket's title, description and files. | Gli ospiti del desk vedono titolo, descrizione e file di questo ticket. |
| tasks: `ticket.fromGuest` | From a guest | Da un ospite |
| tasks: `ticket.deleteNote` | The desk's guests will no longer see it. | Gli ospiti del desk non lo vedranno più. |

## Accessibility

Target WCAG 2.2 AA. Tokens only; no `--muted` for readable text; state is always words, never colour
alone; reduced motion comes from the tokens.

| Screen | Keyboard and focus | Semantics and announcements | Contrast, size, reflow |
|---|---|---|---|
| Frame | skip link first; order: desk menu, language, sign out, main, privacy link (the title is not focusable); route change focuses the screen's h1 or h2 | `banner`, one `main`, `contentinfo`; the title is plain text in the banner, in `<bdi>`, not a heading and not announced when it changes; the privacy link says it opens a new tab; `<html lang>` follows the switch; the language button carries `lang` of the language it names | targets 24 px or more; no sideways scroll at 320 px or 200% zoom, a 60-character unbroken title included |
| S1, S2 | Enter submits; on step change focus the step's first field; on failure focus the code field with its text selected | `Field` labels, `aria-invalid`, error linked by description; "new code sent" polite, failures assertive | one single code input, not eight boxes; paste allowed |
| S3 | heading focused on arrival | `StatePanel` alert | as frame |
| Desk menu | menu-button pattern: Enter/Space/arrows open, Escape returns to trigger; choosing navigates (nothing changes on arrow movement) | current desk `aria-current`; trigger name includes the current desk | a list longer than the screen scrolls and focus brings the item into view |
| S4 | tabs are links; each row one tab stop; after **Load more** focus stays and the count is announced | `aria-current` on tab; list labelled with tab name; row name includes title, state, date, owner | rows wrap; badge has text |
| S5 | back link, Edit, downloads in order; after **Leave them out** focus the heading; after Edit/Save/Cancel focus the heading | "why not editable" is plain text after the facts; upload progress polite, failures assertive; download buttons named with the file | long names truncated visually, full in the accessible name |
| S6, S7 | Tab leaves the editor (no trap); toolbar buttons reachable; failed submit focuses the first invalid field; removing a file moves focus to the next file or **Add** | required title `aria-required`; while sending the fields are `inert` and the busy button says why; refusal `Banner` assertive; disabled Send/Save is `aria-disabled` and described by the reason; images need their file name as alternative | inputs and editor 16 px on coarse pointers |
| S8, confirms | focus trapped, Escape closes, focus returns to the button that opened it (or submit) | dialog labelled by its title | `scrollBody` so buttons stay above the on-screen keyboard |
| W1 | order: contact, email, name, Add; Enter and Escape as the W1 table | combobox roles; polite result count; "filled from contact" and "no address" announced | hint and error text in token text colours |
| W2 | focus on the new entry's label after close (base) | `sent` polite; `failed`/`skipped` polite persistent `Banner` with a dismiss button | tone plus words plus icon |
| W3 | focus on the Guests heading after removal | Remove named "Remove {label}" | unchanged |
| W5 | **Change** follows the assignee's in tab order; dialog focus on the field; Enter saves, Escape closes; focus returns to **Change**; on a closed project the button stays reachable | h4 "Title"; button "Change title" (holds its visible label); the dialog is described by the where-it-appears text, the field by its hint and error; `aria-invalid`; `Saved` polite; disabled button described by the closed note | `text-soft` lines; a long title wraps in the card |
| W4 | note is not focusable | "From a guest" is part of the file row's text; the form hint is linked to the description field | `text-soft` |

## Traceability

| AC | Where |
|---|---|
| 1.7, 2.5, 2.6, 2.8 | US-3 step 8, S3, S4; 2.8 needs no UI of its own |
| 2.4 | W2 (the email itself, title included, is notify-api's) |
| 2.10–2.13 | W1; 2.13's refusals are the dialog's |
| 2.14 | no UI: the list simply does not change |
| 3.1–3.5 | S1, S2 |
| 3.6, 3.7 | US-3 steps 6, 7; S8 |
| 3.8, 3.9 | desk menu; S3 |
| 3.10 | portal frame |
| 3.11 | portal frame: title in the header (left empty only while it is not yet known) and footer privacy link on every page and state, signed in or not, narrow widths included; S1, S2, S3, S4–S7, not found, loading, failed |
| 10.1 | no UI (deployment setting): the default on the sign-in page, W5's default line and dialog hint |
| 10.2 | W5: section, default line, nothing asked on activation |
| 10.3 | W5 dialog (trim, empty); frame § Long titles |
| 10.4 | W5 check and refusal states; title as text, never a link (frame) |
| 10.5 | W5 reader and out-of-date rows |
| 10.6 | W5 closed and deactivated rows; W3 |
| 10.7 | frame § Which title, when; desk menu and h1 unchanged |
| 10.8 | no screen (notify-api); W5 says so to the manager |
| 10.9 | frame § Which title, when (sign-in, no access, not available, not found, failed) |
| 10.10 | frame § Which title, when: the re-reads of `/me` |
| 10.11 | frame § Which title, when (signed out, restored page); nothing kept in storage |
| 4.1–4.5, 6.7, 6.8 | S4, S5, W4 |
| 5.1–5.3, 5.8 | S6 (no state control anywhere) |
| 5.4 | no UI (server assigns) |
| 5.5–5.7, 5.9, 5.10 | S5, S7, US-5 closed project |
| base 1.10 (D39) | W3 |
| 8.1 | Copy. 8.2 is the emails: no screen; the title is not translated |

Beyond the criteria, each small and removable: owner and "you" on list rows; the visibility line on
S6 and in the colleague's ticket form; "I already have a code"; the unsaved-changes and
changed-meanwhile confirms; **Leave them out** and the confirm before editing with files outstanding; for US-10, the extra
`/me` reads on switching tab and on **Edit**, and `translate="no"` on the title.

## Gaps

No design decision waits on the user: G1 to G14 are decided and worked in above. What remains:

**US-10: what these screens need from the plan**

- `DeskView` answers `title` (own, or `null`) and `defaultTitle`; the desk `PATCH` takes `title` (a string, or `null`), with
  `If-Match`. A refused title is `validation_failed`.
- Each desk of `/me` and `verify` answers the title guests see, resolved by the server. No answer to a request without a session
  holds a desk's own title (AC-10.11). Where the member is absent (an older server), the portal shows its default.
- The portal asks the server for the default title (`GET /portal/v1/title`, no session) and holds the built-in "Service desk
  WellD" for a server that does not answer. Not a build setting: two settings could differ without anything failing (plan § Where
  the default title lives).
- The client's length and control-character rule is the server's one (plan § The title rule), not a guest's name's.
- The two emails leave out the characters that reverse the reading direction; the pages isolate them with `<bdi>`.

**US-10: where the spec does not hold to the letter**

- **AC-3.11, "every page shows a title".** Until `/me` answers on a desk's address, none is shown: showing the default there
  would swap it for the desk's on every reload.
- **AC-10.2, "the Desk card has an optional field".** The card shows the value; the field is in its **Change** dialog, as for
  the card's other settings.
- **AC-10.4, a line break.** A one-line input cannot hold one: the browser removes it or turns it into a space when pasted,
  so the screen never gets to refuse it. The refusal is the server's, for any other caller. A tab is refused on screen.
- **A title with nothing to see** counts as empty since D52: **Save** sends `null`, is disabled when the desk has no title of its own, and
  the card shows the default.
- **AC-10.9, "a page that could not be loaded".** Read as: the portal does not know which desk. A desk's page whose tickets
  fail to load keeps the desk's title, or it would swap back on **Try again**. A page that breaks while drawing
  shows the default.
- **AC-10.11.** Two places still hold a title after the session: the browser's history, which records the tab titles that
  AC-10.7 asks for, and a page left open under S8 when the session ran out. Neither gives it to anyone who had not already
  been shown it on that browser; a shared computer is the case to know.

**Go-live, management (not a design question)**

- The address and text of wellD's privacy notice (AC-3.11). One `VITE_PRIVACY_NOTICE_URL` serves both
  languages, so the page behind it should carry both.

**Where the plan could not be followed to the letter.** Aligned on 2026-12-23: the plan now says the same
(R-T16, R-T18, R-T20).

- **Pictures carry no "From a guest".** The plan marks "a file a guest uploaded"; `note` is on
  attachment rows, and a picture lives in the text, in a ticket anyway owned by a guest. Built on
  attachments only.
- **`/me` `no_desk` carries no address**, so S3 cannot show it after a reload.
- **`id_taken` on a form the guest changed**: opening the existing ticket, as the plan says, would drop
  those changes without a word. The design adds one step (a message and **Open the ticket**).
- **`desk_not_found` on a form** drops what was typed, as the plan's re-read of `/me` chooses a page.
  Stated so nobody is surprised; keeping the text would need a different rule.

Not rendered: the portal does not exist yet and the Projects changes are not built. Checked against
the source of `operai-ui` and `projects-ui`.
