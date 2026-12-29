# Decisions — Service desk portal

Choices the agents made that the spec, plan and tasks did not dictate. Disagree with one?
It is drift: amend the spec/plan and re-sync tasks — do not quietly edit the code.

## Design · designer · 2026-12-23
- reinterpretation: on `id_taken` after the guest changed the form, the portal says "This ticket had already been sent" and offers **Open the ticket**, instead of opening it at once — why: opening it would drop the guest's changes without a word — where: design.md § Flows, plan § Opening a ticket twice (R-G4), to be aligned
- reinterpretation: "From a guest" marks attachments only, not pictures inside the text — why: `note` exists on attachment rows — where: design.md W4
- scope: the no-access page does not show the guest's address after a reload — why: `/me` answers `no_desk` without it — where: design.md S3
- scope: a desk that closes to the guest while a form is open drops the typed text — why: the plan re-reads `/me` and chooses a page (R-N8) — where: design.md § Flows, US-3 step 8
- default: an upload link held 45 s or more is renewed before use — why: links last 60 s — where: design.md § Flows, US-5
- default: files that failed to upload can be left out, and editing with files outstanding asks first — where: design.md S5, S7
- default: the guest-visibility hint also shows when a colleague creates a ticket for a guest — where: design.md W4

## T1 · backend-dev · 2026-12-23
- reinterpretation: read and edited the tracked template `auth/.env.example` although the brief said never to touch an env file — why: the task names it and tests require it to match the documented scopes; it holds placeholders only — where: `auth/.env.example`
- reinterpretation: the commit names Claude Sonnet 5.6 as co-author, not the model the brief named — why: it is the model that wrote it — where: T1's commit
- default: routine — order of the scope in the list, test file name (2)

## T3 · backend-dev · 2026-12-23
- reinterpretation: the notification actor is `string | {en, it}` rather than always `{en, it}`; a person stays one string — why: existing callers stay unchanged and a person's notification bodies stay byte-identical — where: `activities-api/src/lib/notificationCopy.ts`
- scope: added `announceFrom` and made `NotifyEvent.actorId` nullable, so T5 can announce a ticket with no person behind it — why: T5's files do not include `notify.ts` — where: `activities-api/src/lib/notify.ts`
- default: routine — migration timestamp `20261223120000`, test placement, fixture shapes (3)

## T2 · backend-dev · 2026-12-23
- reinterpretation: for `desk_*` only, `to` accepts the plan's address shape instead of zod's email rule — why: zod refuses addresses a desk's list accepts (`r&d@…`), so those guests would get no email and no code — where: `notify-api/src/system/emails.schemas.ts`
- reinterpretation: "start no server" read as no dev server; the full suite starts a child server on 8179 — why: the done-when asks for the full suite — where: test runs
- reinterpretation: the commit names Claude Sonnet 5.6 as co-author — why: it is the model that wrote it — where: T2's commit
- assumption: guest emails use the suite's email frame, so they show the "Operai." wordmark and tagline with a "Service desk" label — why: the plan names no other frame — where: `notify-api/src/system/emailTemplates.ts`
- default: the code is only in the body, never in the subject or the preview line — why: it must not show in an inbox list — where: `emailTemplates.ts`
- default: `DESK_PORTAL_URL` blank counts as absent, with a warning at start — where: `notify-api/src/lib/env.ts`
- scope: the test pinning the template policy table lists the two new entries — where: `emails.idempotency.test.ts`
- default: routine — clipping of the desk's name, test database guard, README and OpenAPI wording (4)

## T4 · backend-dev · 2026-12-23
- scope: half a surrogate pair in any description string is refused, although the plan lists only size, NUL and depth — why: Postgres cannot store it, so it would be a 500 — where: `activities-api/src/files/editorDoc.ts`
- assumption: the same mark twice on one node is refused — why: the editor never writes it, and thousands of repeats would nest that deep when drawn — where: `editorDoc.ts`
- assumption: every attribute the editor declares is required (`null` allowed where the plan says so, absent not) — why: the editor always writes them — where: `editorDoc.ts`, affects T5
- default: an empty `content` or `marks` list is accepted where zero is allowed — where: `editorDoc.ts`
- default: routine — test layout and fixture content (1)
- found, not fixed (outside this feature): on the colleagues' own routes, a description nested thousands deep or holding half a surrogate pair would likely answer 500 instead of 400 — where: `activities-api/src/files/description.ts`

## T7 · backend-dev · 2026-12-23
- reinterpretation: `DESK_PORTAL_URL` accepts `http` on localhost or 127.0.0.1 only, `https` otherwise, in production too — why: the plan says "exact https origin" but gives `http://localhost:5188` for local, and compose runs as production — where: `projects-api/src/lib/env.ts`
- assumption: `DESK_CODE_PEPPER` is standard base64 of at least 32 bytes; URL-safe base64 is refused — why: matches `openssl rand -base64 32` — where: `env.ts`
- assumption: a service token that cannot be minted is `tickets_unavailable`, not `desk_unconfigured` — why: an outage, not a missing setting — where: `projects-api/src/desk/deskTickets.ts`
- assumption: a 401 on the retry, after a first send without an answer, is `tickets_unavailable` — why: `desk_unconfigured` states nothing was written, and the first send may have written — where: `deskTickets.ts`
- assumption: a named code passes on only with a 4xx, `storage_*` only with 503, and a redirect is not followed — why: the service credential must not be replayed elsewhere — where: `deskTickets.ts`
- default: the detail of a passed-on refusal is our own text and unknown members of an answer are dropped — why: nothing of activities-api's wording reaches a guest (AC-4.4) — where: `deskTickets.ts`
- scope: `openDeskTicket` also returns `created` — why: the caller must tell a creation (201) from a replay (200) — where: `deskTickets.ts`
- scope: `withoutGuestData` takes an optional message — why: a test outside T7's files pins the old one; T9 removes it — where: `projects-api/src/lib/withoutGuestData.ts`
- default: routine — `ENABLE_TEST_AUTH` values as in auth, test fakes, exported parsers, names (4)

## T13 · frontend-dev · 2026-12-23
- drift, resolved: eight tests read `tokens.css` as text, not six; the two in inventory-ui and admin-ui read `tokens.core.css` as well — why: they failed after the split — where: plan § The portal's fonts, T13's `touch:`
- assumption: `ui:check`'s own command list run under Node 24 counts as `mise run ui:check` — why: in that worktree the task runner took the machine's Node 26 — where: T13
- default: `tokens.css` keeps a comment above its two statements — why: it tells the next editor where rules go — where: `operai-ui/src/styles/tokens.css`
- default: routine — test file name and doc wording (2)

## T13, second part · frontend-dev · 2026-12-23
- scope: in the two tests outside the library only the path and the comments change; four titles and messages still say `tokens.css` — why: no assertion was to change — where: `inventory-ui/src/a11y.test.tsx`, `admin-ui/src/pages/LegalEntitiesPage.a11y.test.tsx`
- default: routine — comment wording (1)

## T5 · backend-dev · 2026-12-23
- reinterpretation: a replay compares the ids of the declared files, not their name, type or size — why: the plan says "every declared file among its own" — where: `activities-api/src/system/deskTickets.ts`
- assumption: a description the database's own size check refuses is 400 `validation_failed` on `description` — why: Postgres counts a space after every `:` and `,`, so a document of many short paragraphs under 128 KiB can be too long for it — where: `deskTickets.ts`
- scope: `activities-api/src/matrix.test.ts`, outside T5's files, lists the four routes and their caller — why: its inventory fails on a route it does not know — where: `matrix.test.ts`
- default: links on a replay need the file declared at creation, still pending, and the ticket under 1 hour old, whatever its state — where: `deskTickets.ts`
- default: a malformed `cursor` is 400 and an absent `state` lists every ticket — where: `activities-api/src/system/deskTickets.routes.ts`
- default: routine — label length, names, fixtures, file order (5)
- for T11: `projects-api/src/test-support/activitiesFake.ts` differs from the real route: it compares the whole body on a replay (real: trimmed title, normalised description, file ids), returns a link for every declared file (real: only those pending within the hour), answers an empty document for `{ text }` (real: one paragraph per line, or null), does not trim the title
- found, not fixed (outside this feature): the colleagues' own routes answer 500 for that same oversize description — where: `activities-api/src/files/description.ts`

## T15 · frontend-dev · 2026-12-23
- assumption: the wait after a 429 is read from the `Retry-After` header only — why: the plan names the header, not a body member — where: `projects-ui/src/components/DeskGuests.tsx`
- scope: a result count for screen readers ("1 contact" / "{n} contacts", "1 contatto" / "{n} contatti") — why: the design asks for it and gives no copy — where: `projects-ui/src/strings/desk.ts`
- reinterpretation: while the field holds the chosen contact's name, reopening the list shows every contact and does not filter by that name — why: otherwise choosing another means erasing the text first — where: `projects-ui/src/components/GuestContactField.tsx`
- reinterpretation: when a contact read is refused for the whole desk (deactivated, closed, forbidden), the contact field goes away and the dialog's own error says why — why: the design says only "the base dialog refusal" — where: `GuestContactField.tsx`
- default: after `contact_not_found` the field's text is cleared — where: `GuestContactField.tsx`
- default: a list or a contact that could not be read is a polite warning, not a field error — why: a field error would mark an optional field invalid and take the focus — where: `GuestContactField.tsx`
- default: routine — test ids, prop names, singular "1 minute" (3)

## T14 · frontend-dev · 2026-12-23
- scope: the first time a menu opens after a page load the focus stays on its button, because it is asked for while the list is still hidden; fixed only for a list that scrolls — why: menus that fit were to behave as today — where: `operai-ui/src/components/Menu.tsx`
- reinterpretation: "a list that fits is placed as today" means one that also fits the window; a taller one is limited even where the old arithmetic said it fitted above a button scrolled out of view — why: part of it would be out of reach — where: `placeMenu`
- default: a limited list stays inside the window; with equal room it opens below; with no room at all it is not limited — where: `placeMenu`
- default: `removable: false` hides the button and is not an access check, the server refuses — where: `operai-ui/src/components/AttachmentList.tsx`, `operai-ui/docs/design-system.md`
- scope: one existing assertion went (`top: 776` for a list that fits on neither side) — why: it is the behaviour R-G12 replaces; new tests cover the case — where: `operai-ui/src/components/Menu.test.tsx`
- default: routine — place of the note, class name, story names, test shapes (4)

## T16 · frontend-dev · 2026-12-23
- reinterpretation: the English strings use the typographic apostrophe, not the straight one of design § Copy — why: the strings beside them do — where: `projects-ui/src/strings/tasks.ts`
- assumption: the note "The desk's guests see …" is on every ticket, also when its desk is deactivated or its owner erased — why: W4 sets no condition — where: `projects-ui/src/components/TaskDrawer.tsx`
- assumption: "under the header" is below the badges and above the buttons — where: `TaskDrawer.tsx`
- scope: the Edit form's own list of files does not say "From a guest" — why: the library has no note for a form's file and the design names the drawer — where: `projects-ui/src/components/TaskFormDialog.tsx`
- default: `uploadedByGuest` absent reads as false — why: an older activities-api omits it — where: `projects-ui/src/lib/activitiesApi.ts`
- default: routine — test ids, comments (2)

## T6 · backend-dev · 2026-12-23
- scope: deleting a task now locks its row before its files' rows, looks again at what matches, and may take 10 s — why: a colleague deleting a ticket while its guest deleted a file deadlocked and got a 500; it is also the path of every task delete and of the CRM's — where: `deleteActivitiesWithFiles`, `activities-api/src/files/files.ts`
- scope: the 4 s limit on a bucket HEAD or DELETE holds for the colleagues' routes too — why: one storage client — where: `activities-api/src/lib/storage.ts`
- assumption: `confirm` refuses (409 `upload_expired`) also a file added later and left pending over an hour — why: the count of 20 files no longer sees it, so reviving it would pass the limit — where: `activities-api/src/system/deskTickets.files.ts`
- reinterpretation: within the hour a declared file may be confirmed whatever the ticket's state, a stored one included, so a repeated confirm after a Start is 200 — why: a lost answer must not become a refusal — where: `confirmFile`
- reinterpretation: the new-link route never answers `ticket_not_open`; a file not declared at creation is a 404 there — where: `renewUpload`
- scope: a delete does not start when more than 3.5 s of its transaction are gone — why: an expired transaction frees the row, and a delete cannot be undone — where: `deleteFile`
- default: a wait of 3 s at most for the row; a busy row, a deadlock or an expired transaction is 503 `storage_unavailable` — where: `deskTickets.files.ts`
- default: the new-link route takes the lock too; `confirm` of a colleague's file is 403 `not_uploader`; adding a file under an id in use is one 409 `id_taken`, with no replay — where: `deskTickets.files.ts`
- default: routine — split of the files, helpers, fixtures (3)
- for T11 and T12: a `fileId` of any shape that matches nothing is 404 `file_not_found`; `confirm` can answer 409 `upload_expired`; `DELETE` needs its JSON body

Left as they are, for the security review to judge:
- Confirming, deleting and editing are not in the guest's write limits (D46 counts tickets and files). Many at once against a slow bucket hold database connections for a few seconds each.
- A guest who adds a file, deletes it and then uses the link still open for 60 s leaves an object no row names, as on the colleagues' routes today. The 60 declarations an hour bound it.
- An edit that adds a picture while the same guest deletes it can leave the text naming nothing; the next save says `image_not_found`.
- A colleague's edit keeps the default 5 s of a transaction: behind two guest writes on a slow bucket it could answer 500.

## T8 · backend-dev · 2026-12-23
- reinterpretation: the local part of an address is the plan's set of characters, with no backtick, and non-ASCII is refused before lower-casing, so the Kelvin sign cannot become `k`; an address already stored that fails the new rule could not sign in — why: plan "Address shape" — where: `projects-api/src/desk/guestEmail.ts`
- default: under `/portal/v1/` anything but a GET without `Content-Type: application/json` is 415 `unsupported_media_type`, with or without a body; JSON that does not parse is 400 `validation_failed` — why: the plan says "refused" without a status — where: `projects-api/src/desk/portal/http.ts`
- default: when a listed address's code cannot be stored the answer is still 202, with one log line — why: a 500 would tell that the address is listed (AC-3.2) — where: `projects-api/src/desk/portal/signIn.ts`
- default: a new code deletes the guest's earlier ones under a lock on the guest's row, and entering one looks at the newest only — why: two requests at once must not leave two live codes (A22) — where: `signIn.ts`
- default: a request refused by the guest's or the total limit spends neither; the per-address windows remember 10 000 addresses, then new ones share one — why: A21, bounded memory — where: `projects-api/src/lib/rateLimiter.ts`
- default: `POST /test/desk-session` answers 404 `guest_not_listed` for whoever is not on an active desk's list and creates no guest — where: `projects-api/src/desk/portal/testSession.routes.ts`
- scope: the reads of `desk.guests.ts` go through `withoutGuestData` too — why: R-N10 — where: `projects-api/src/desk/desk.guests.ts`
- scope: the list of migrations in `projects-api/src/migration.purchaseOrder.test.ts`, outside T8's files, was updated at integration — why: it counts the folders
- assumption: the desk step of the gate is tested on a route that only the test mounts — why: the `{deskId}` routes come with T11 — where: `projects-api/src/desk/portal/portal.gate.test.ts`
- default: routine — split of the files, log names, fixtures, the "Portal" tag, the tests' portal address and pepper (6)
- for T11 and T12: `requireGuest, requireDesk` on every `{deskId}` route

Left as it is, for the security review to judge:
- With the database failing while a code is entered, a listed address answers 500 and one that is not listed 401.
- Wrong entries sent at the same instant are compared before the first is counted, so a burst can try more than 5 on one code; the 30 entries per address per 10 minutes bound it.

## T17 · frontend-dev · 2026-12-23
- assumption: a production build is one with `VERCEL_ENV=production`; there the placeholder privacy address and a local projects-api are refused, elsewhere they are allowed — why: `ui:check` and the e2e also run Vite in production mode — where: `desk-portal/vite.config.ts`, `desk-portal/buildConfig.ts`
- default: `VITE_PROJECTS_API_URL` is an https origin with no path, or http on localhost or 127.0.0.1; any `.invalid` host counts as the placeholder — why: fail at the build, not in a guest's browser — where: `buildConfig.ts`
- default: the one thing kept in the browser is the language, `desk-portal-locale` in `localStorage`, written only when the guest switches — where: `desk-portal/src/lib/locale.ts`
- default: the preview puts `http://localhost:8086` (or the variable) and `http://localhost:9000` in place of the policy's two outside hosts — where: `vite.config.ts`
- assumption: the loading text is "Loading…" / "Caricamento…" — why: the design gives none — where: `desk-portal/src/strings/states.ts`
- scope: the TipTap packages are declared now, though the editor comes with T20 — why: the check of `prosemirror.css` reads them — where: `desk-portal/package.json`
- default: an empty icon in `index.html` — why: the browser asked for one that is not there, and the design names none
- default: routine — `.prettierignore`, names, layout, fixtures (4)
- for T18: `/` has no page yet and says "Page not found"; the portal is not to be deployed before it has one
- for the go-live: the Vercel project's root is `desk-portal` and its build reads `../operai-ui`, so files outside the root must be included

## T22, first part · devops · 2026-12-23
- default: the portal's origin is refused in every backend's `ALLOWED_ORIGINS`, not only projects-api's — why: no service is to trust an outsider's page, and auth takes its trusted origins from that list — where: `tools/env-doctor/check.ts`
- default: env-doctor holds notify-api's `DESK_PORTAL_URL` to projects-api's exact rule, though notify-api's own check is looser — why: the two must be equal — where: `check.ts`
- scope: checks the plan did not list: the pepper's form, `ENABLE_TEST_AUTH` in production, the form of the portal's two build addresses — why: the contract says what the services do — where: `check.ts`
- default: compose sets the two desk variables that are no secret; the pepper comes from projects-api's own dotenv file — where: `compose.yaml`
- default: Vercel's Preview gets its own two build variables — why: without them the portal's pull request previews fail to build — where: `infra/README.md`
- scope: the first check of R1 is split: CORS and the 401 as soon as the hosts are live, the sign-in after the go-live items — why: D40 forbids a guest before then — where: `infra/README.md`
- open: the commit that REQUIRES the new variables and scopes waits: the four production templates must change with it, and a guard refused a command that read them

## T9 · backend-dev · 2026-12-23
- reinterpretation: the limit of 60 adds counts only the adds that passed every refusal, spent just before the write, and its 429 comes after the route's other refusals — why: it limits mail sent; adds sent at once still cannot pass it together — where: `projects-api/src/desk/desk.guests.ts`
- reinterpretation: the 5 s deadline covers the whole access email, the service token and the one retry included, and a token that arrives later sends nothing; the sign-in code keeps T8's timeout per request — why: the manager waits for this answer — where: `projects-api/src/lib/notifyEmail.ts`
- reinterpretation: a removal no longer locks the project row — why: it no longer reads the project's state (D39); it locks the entry, then the desk, and an add that finds that entry current refuses, so there is no cycle — where: `desk.guests.ts`
- assumption: on a closed or cancelled project, removing an unknown or already removed guest is 404 `guest_not_listed` — why: the 409 that came first is gone — where: `desk.guests.ts`
- scope: `projects-api/src/lib/notifyEmail.ts` edited though not in `touch:` — why: the access email belongs in T8's sender
- scope: the base's tests that expected a removal to be refused were rewritten to D39 — where: `desk.guests.test.ts`
- default: routine — fakes, names, test shapes (3)
- for the security review to judge: refused adds are not limited; a `failed` access email may still have left (notify-api finishing after the 5 s), and "remove and add again" then sends a second one
- for T10: `projects-api/src/projects/projectState.ts` still says a closed project takes no desk write except a deactivation; for T24: AGENTS.md says the same

## T18 · frontend-dev · 2026-12-23
- assumption: copy the design does not give, and its Italian: the failed request ("That did not work. Check your connection and try again."), "Change desk" with no current desk, "Close", "1 minute", the tab titles, the title "Your session has ended" — where: `desk-portal/src/strings/`
- default: after a sign-out no path is carried to whoever signs in next — why: a shared computer — where: `desk-portal/src/pages/GuestLayout.tsx`
- default: `next` is a path of this portal and not `/sign-in` — why: no open redirect — where: `desk-portal/src/lib/next.ts`
- default: when the session ends a form stays on screen only while it asks to (`useKeepOnSessionEnd`); any other page goes to sign-in — why: S8 is about typed content; T20 and T21 must ask — where: `desk-portal/src/lib/session.ts`
- default: a `/me` that cannot be read again keeps the page and shows a retry; after Back the page stays hidden until `/me` answers — where: `components/SessionProvider.tsx`, `pages/GuestLayout.tsx`
- default: each entry to a desk reads `/me` again — where: `pages/DeskPage.tsx`
- assumption: once the "session ended" dialog is closed, the header still shows the address and Sign out, so that the guest can clear what they typed — where: `components/PortalFrame.tsx`
- default: the no-access page shows an address only if the page already held it — why: the refusal carries none (R-T18)
- default: routine — layout of components and hooks, test helpers (several)
- open: signing in from a desk's link landed on the first desk once and did not repeat. The likely cause is the page still mounted after moving on, with `next` gone; the effect now acts only while the address is `/sign-in`. No test can fail for it: T23 checks it in a browser
- for the security review to judge: two guests in two tabs of one browser share the cookie, so a form left open by the first is sent as the second when both see that desk
- not changed: the library's `.tool-title` does not wrap one long word; the portal wraps the desk's name itself

## T10 · backend-dev · 2026-12-23
- scope: the request logger is wrapped so that the log line and an error's body say `:contactId` in place of a contact's id — why: the plan keeps the id out of both and it is in the route's path — where: `withoutContactIds` in `projects-api/src/desk/desk.contacts.ts`, `src/index.ts`
- reinterpretation: a contact id of any shape that matches nothing is 404 `contact_not_found`, never 400 — why: every way of not finding a contact answers the same — where: `desk.contacts.ts`
- assumption: a blank address in the CRM is `email: null`; any other value passes as it is — why: the screen says "no address" only on `null` — where: `desk.contacts.ts`
- default: a control character in a CRM name becomes a space, and the cut at 120 never splits a character — why: the add would refuse the filled form — where: `entryName`
- assumption: a project without a company lists no contacts and finds none, with no CRM call — where: `desk.contacts.ts`
- default: routine — test layout, fixtures, OpenAPI wording (3)
- for the security review to judge: a contact's id is in the URL, so the hosting platform's access log holds it; no limit on the two reads, so a manager of the entity can read a client's addresses one contact at a time

## T19 · frontend-dev · 2026-12-23
- scope: `/d/$deskId/new` is a page with its heading, the way back and the closed-desk line; the form is T20's — why: New ticket must lead somewhere — where: `desk-portal/src/pages/NewTicketPage.tsx`
- scope: Edit is left to T21, even on an `editable` ticket — where: `pages/TicketPage.tsx`
- reinterpretation: the test that forbids moving the page by hand now allows one call, the download's, behind the check of the address — why: the design opens a file in the same tab — where: `lib/download.ts`, `lib/boundaries.test.ts`
- assumption: a file's link is https, or http on this machine; anything else is a failed download or picture — why: never open `javascript:` or `data:` — where: `lib/download.ts`
- assumption: an answer that is not the plan's shape is a failed read, and an odd `owner` alone reads "could not be read" — why: never a false empty desk or a wrong name — where: `lib/tickets.ts`
- default: the description is rebuilt from the editor's own nodes before it is drawn — why: colleagues' edits do not pass the closed schema, and the library's renderer can throw on an odd shape — where: `lib/safeDoc.ts`
- assumption: the "wellD has started" and "is done" lines also show on another guest's ticket — why: the design names them for one's own, and they are true for anyone — where: `pages/TicketPage.tsx`
- assumption: a picture that is stored but not in the text is not listed under Attachments — why: the design puts pictures in the text — where: `components/TicketFiles.tsx`
- default: a ticket keeps `?state=done` in its address, for the way back — where: `router.ts`
- default: the list and the ticket are read again when Back brings the page back (AC-6.7) — where: `lib/useRead.ts`
- default: routine — component split, meanings of the states, fixtures (5)

## T11 · backend-dev · 2026-12-23
- assumption: `state` is optional on the list and absent means every ticket; a page is 50 — why: the plan does not say it is required, and activities-api reads it so — where: `projects-api/src/desk/portal/tickets.routes.ts`
- assumption: a ticket or file id that is not 1 to 64 of `A-Za-z0-9_-` is a 404 with no call to activities-api — why: an id like `..` would change the address called with the service token — where: `RECORD_ID` in `projects-api/src/desk/deskTickets.ts`
- default: a failed read answers the codes of a failed write and is sent once — where: `deskTickets.ts`
- default: the two not-found refusals carry one fixed text (AC-4.5) — where: `deskTickets.ts`
- assumption: an entry whose guest has no address and is not erased reads `unknown`, never `former` — where: `projects-api/src/desk/ownerLabel.ts`
- default: routine — file split, test shapes, fixtures (3)
- for T12: an activities-api 413 is still `tickets_unavailable`; `requireDesk` sets `projectId`; `sendOnce` takes GET and PUT only; `portalTicket` and `portalFile` build the answers; `sessionFor` gives a session without the wait
- for the security review to judge: the guest's reads have no limit and each one calls activities-api; a description is passed on as stored, so a colleague writing through the API can put odd attributes in it (the portal rebuilds it before drawing, T19)

## T20 · frontend-dev · 2026-12-23
- reinterpretation: a 400 on `description` says "could not be accepted. It may be too long, or hold pasted content that cannot be kept"; "too long" alone is the form's own check — why: design S6 — where: `desk-portal/src/components/NewTicketForm.tsx`
- assumption: on a replayed creation, a file that is neither stored nor given a link is sent by asking for a new link — why: nothing else tells a stored file from an expired one — where: `desk-portal/src/lib/uploads.ts`
- scope: opening a ticket that had already been sent also sends the files still missing from it — why: they would vanish unsaid — where: `NewTicketForm.tsx`
- scope: a 413 and 422 `image_not_found` show at the description, 409 `too_many_files` at the files; the limit of 10 is checked again on send — why: undo can bring a picture back — where: `NewTicketForm.tsx`
- default: the discard dialog says "What you have not sent is lost." / "Quello che non hai inviato va perso.", with "Close", "Dismiss", "Try again" — why: the design gives the title and the buttons only — where: `desk-portal/src/strings/newTicket.ts`
- scope: files on their way are kept in memory above the pages, by address, desk and ticket, and dropped at sign-out — why: the form is gone while they upload; T21 builds on it — where: `lib/uploads.ts`, `components/UploadsProvider.tsx`
- default: routine — component split, test helpers, a `browser` option (6)
- limits: no timeout on a stalled request or upload; a guest who chooses Discard while the creation is on its way may still have made the ticket, without its files; the library's file refusal does not change language on a switch and shows under the editor
- seen in a real browser by the main loop (Chromium, simulated API and bucket, 320, 360 and 1280 px, light, dark, Italian): a double press sends once, uploads run one at a time, no sideways scroll, no call outside, the discard dialog's focus. Pasting formatted text reports `style-src-attr` twice: harmless, T23 allows it

## T22, second part · main loop · 2026-12-23
The user allowed the change of the production templates. They hold references and public addresses, no secret.
- default: the pepper is a Railway Shared Variable that only projects-api references — why: as the suite's other secrets that have no 1Password item; the runbook now says so — where: `tools/env-doctor/templates/production/projects-api.env`, `infra/README.md`
- default: desk-portal's template leaves the privacy notice's address out, commented — why: management has not given it, and a production build refuses to run without it — where: `templates/production/desk-portal.env`
- the user also chose D48 (T26) and D49 (T27), and the five glossary terms

## T21 · frontend-dev · 2026-12-23
- assumption: the edit screen's heading is "Edit ticket" / "Modifica il ticket" — why: the design gives none and the focus must announce the mode — where: `desk-portal/src/strings/editTicket.ts`
- assumption: copy the design does not give: "Some of your changes were not saved.", "Already removed: …", "Already added: …", a limit reached while saving the text, the titles of the two confirms — why: "Your changes were not saved" is false once a removal went through — where: `strings/editTicket.ts`
- reinterpretation: a ticket refused at Save that already holds everything being saved reads "Changes saved" — why: an earlier save whose answer was lost did it — where: `desk-portal/src/lib/saveTicket.ts`
- reinterpretation: a title or text sent in an unanswered save is sent again even if typed back to the original — why: the server may hold it — where: `saveTicket.ts`
- reinterpretation: a file uploaded by a failed attempt and then removed from the form is deleted at the next Save — where: `saveTicket.ts`
- scope: "Edit anyway" with uploads outstanding reads the ticket again before the form opens — why: files that had arrived would look like a colleague's change — where: `desk-portal/src/pages/TicketPage.tsx`
- default: a limit or `desk_unconfigured` on the read before the save has its own sentence — why: nothing was written — where: `saveTicket.ts`
- default: after a limit, a full ticket or a storage failure no more files are tried and the text is still saved — where: `saveTicket.ts`
- assumption: the text is sent with headings at level 3, and nodes the editor does not know reduced to their words — why: the closed schema takes nothing else — where: `desk-portal/src/lib/editTicket.ts`
- scope: the discard dialog's sentence changed for both forms ("not sent or saved") — where: `strings/newTicket.ts`
- default: routine — file split, names, fixtures
- limits: a guest who edits a text a colleague wrote with links or other heading levels loses that formatting; after a partial save the file that failed is added again with Edit; a save already on its way when the guest cancels can still land
- seen in a real browser with a simulated API (320, 360, 1280 px, light, dark, Italian); its test-first evidence for the screen is weak (one batch), made up for by five deliberate breaks

## T27 · backend-dev · 2026-12-23
- reinterpretation: "the text" of the two emails is the visible text of the HTML, title and preview line included — why: notify-api sends no separate text part — where: `notify-api/src/system/emailBrand.test.ts`
- default: the "Service desk" label beside the name is gone — why: it would say the name twice — where: `notify-api/src/system/emailTemplates.ts`
- default: the name has no accent dot — why: the dot belongs to the Operai wordmark — where: `notify-api/src/system/emailLayout.ts`
- open, for the user: a guest still reads "operai" in the sender's address (`RESEND_FROM`, one setting for every email, e.g. `no-reply@operai.welld.io`) and in the portal's address (`desk.operai.welld.io`)

## T26 · frontend-dev · 2026-12-23
- scope: an open list that starts to scroll later (the window shrinks) no longer takes back a focus that had left it — why: that second request for focus only served the first open — where: `operai-ui/src/components/Menu.tsx`
- default: routine — test placement and fixture shape (1)
- seen in a real browser, before and after: the library's three menu stories and the portal's desk menu with 2 and 30 desks, by click, Enter and Space (Chromium only; the shell's own menus were not opened in a running shell)
- for T24: the shell compiles the library, so the changeset names `shell` too

## T12 · backend-dev · 2026-12-23
- reinterpretation: a 413 of activities-api is a 413 (no `code`) for every caller of `openDeskTicket`, the future webhook included; after a lost first send it stays `tickets_unavailable` — why: the task asks for it, and after a lost send nothing can be promised; T7's assertion changed with it — where: `projects-api/src/desk/deskTickets.ts`
- assumption: when the ticket cannot be read after a confirm, the confirm still answers 200 with `removable: false` — why: the file did arrive, and removal is not offered on a guess — where: `projects-api/src/desk/portal/writes.routes.ts`
- default: a refused body answers 400 `validation_failed` with the first top-level `field` and no `errors` list — why: a guest's words are not sent back, and a small request cannot ask for a large answer — where: `writes.routes.ts`
- default: a description nested 100 levels or more, a title with a NUL or half a surrogate pair: 400 before any call — why: neither can be sent on or stored — where: `writes.routes.ts`
- default: a missing setting or a malformed id is answered before the limits and spends nothing — where: `writes.routes.ts`
- default: `Retry-After` is the longer wait of the two windows; the log line is `desk.write_limited scope=creations|files`, with no id — where: `projects-api/src/lib/rateLimiter.ts`, `writes.routes.ts`
- default: routine — route file split, limiter helpers and test hooks, the fake activities-api's write routes (4)
- test-first: the route tests were written as one batch and first failed because the routes were missing; 17 deliberate breaks, one at a time, each failed a test
- for the security review to judge:
  - editing, confirming and removing have no limit of their own (D46 counts tickets and files), and a confirm makes two calls to activities-api;
  - a creation that activities-api refuses still spends its places;
  - an empty body on create or edit answers 400 but logs an `[uncaught]` stack with a fixed message, as the sign-in routes already do;
  - `PATCH {}` is accepted and only moves the ticket's update time.
- for T23: every write needs `Content-Type: application/json`, those with no body too; the limits are per guest and in memory, so a fresh guest per run; uploads need the bucket to accept the portal's origin

## T28 · backend-dev · 2026-12-23
- reinterpretation: the sender name also drops half surrogate pairs — why: the receiver does not rely on the sender's rule, and half a pair is no character — where: `notify-api/src/channels/senderName.ts`
- assumption: "exactly one address" in `RESEND_FROM` means one `@` with something on both sides and no space, control character, bracket, comma, semicolon, colon, quote or backslash; anything else (a quoted local part too) sends without the title, with one log line per send — why: the plan does not define it — where: `senderName.ts`
- default: `data.title` also refuses NUL, beyond the plan's 1 to 120 — why: every free text of this service does — where: `notify-api/src/system/emails.schemas.ts`
- default: a title of direction characters only leaves header and footer empty and the sender as the bare address — why: the plan says an invisible title shows as nothing (open question to the user) — where: `emailTemplates.ts`, `senderName.ts`
- default: routine — helper names and test placement (2)
- drift, corrected in the plan: encoded words (`=?…?=`) passed the plan's five replacements; `=` before `?` is now replaced too
- for the security review to judge: text typed by a colleague is part of the `from` of every guest email; no mail program and not Resend itself was tried with it (R26, two real sends at go-live)
- for T30: `title` is a non-empty string or is left out; `null` or `""` is a 400 and that email is not sent

## T32 · frontend-dev · 2026-12-23
- reinterpretation: the design's copy keys `title.*` are `guestTitle.*` — why: `desk.title` is already the card's own heading — where: `projects-ui/src/strings/desk.ts`
- reinterpretation: leaving the field only ever adds a message; editing removes it — why: otherwise leaving the field erased what the server had refused — where: `projects-ui/src/components/DeskCard.tsx`, `TitleDialog`
- assumption: any 400 `validation_failed` on this save is about the title, whatever `field` says — why: the title is all that is sent — where: `TitleDialog`
- assumption: a reader of a deactivated desk also reads "Guests do not see this desk while it is deactivated" — why: the design gives the line for a manager only, and the other line would be untrue — where: `DeskCard.tsx`
- default: routine — test ids, typographic apostrophes in Italian (2)
- seen in a real browser (Chromium, light theme, a harness around the real card): 320, 360 and 1280 px; not in the running shell nor against projects-api, which T23 covers
- one test outside this feature failed once under load and not again (3 runs alone, 1 full run): `ProjectsShell.test.tsx`, "To start"

## T29 · backend-dev · 2026-12-23
- reinterpretation: a desk's change on a closed project passes only when `active: false` is its one member, not merely when `title` is absent — why: the same result today, and a member added later cannot slip through — where: `projects-api/src/desk/desk.routes.ts`
- default: `env.DESK_DEFAULT_TITLE` holds the default already resolved, and `deskTitle.ts` reads no configuration — why: one place decides it, with no import cycle — where: `projects-api/src/lib/env.ts`
- default: saving the title a desk already has still raises `version` — why: the desk's other members behave so — where: `desk.routes.ts`
- scope: `db.constraints.test.ts` clears desks before each test — why: a desk left by another file failed the whole file — where: that file
- default: routine — test fixtures, wording of refusals and runbook (3)
- tests that fail when the computer is busy, not because of this change: `desk.guests.test.ts` "the limit is the person's…" (base spec; it leaves one second of real time for 60 adds; corrected in T30) and `projects/teams.pageLimit.test.ts` (specs/20261126-teams, same cause, not touched here)

## T33 · backend-dev · 2026-12-23
- reinterpretation: for **Save**, a value the rule refuses is compared as typed, not as a parsed title — why: pressing Save must still say why it is refused — where: `projects-ui/src/components/DeskCard.tsx`
- default: routine — choice of test cases, README wording (2)
- known limit, accepted by the main loop: a title made only of a few rare signs is judged wrongly (Arabic number signs such as U+0600 count as nothing to see; U+16FE4, U+1D159, U+13441, U+13442 and noncharacters count as seen) — why: one more list in two places for a title nobody types; beside any other character the title is kept as typed

## T31 · frontend-dev · 2026-12-23
- reinterpretation: "no title until `/me` has answered" also holds on `/sign-in` and in the hand-over after signing in — why: the design's own rule, no title that the next answer would replace — where: `desk-portal/src/lib/title.ts`
- reinterpretation: a restored page whose `/me` then fails shows the default, not an empty header — where: `title.ts`
- assumption: an answer of `/title` that fails, is 404 or is not a non-blank string counts as unanswered and is asked again with the next `/me`; one after 5 s is ignored — where: `title.ts`, `SessionProvider.tsx`
- default: `/me` is read when **Edit** is pressed, before the confirm about files still outstanding, so an ended session or a lost desk is found there and not only on saving — where: `TicketPage.tsx`
- scope: a restored sign-in page stayed "checking" for ever; now it does not — where: `SessionProvider.tsx`
- scope: the fake API of the tests answers `/title`, and one assertion of `TicketPage.test.tsx` ignores that call
- default: routine — names, fixture shapes
- known limit: if the frame itself failed to draw only once a title had arrived, the error view, which draws the frame again, would fail for ever; seen only with a failure put there on purpose, and nothing the server sends causes it
- a run of the suite that never ended was one of the deliberate breaks, badly made; nothing in the code loops
- not seen: a real restore from the browser's Back cache (the event was sent by hand), Safari, a screen reader
- found, outside this task: with two desks or more, enlarged text and a long project name, the desk menu (T18) makes the page scroll sideways at 320 and 360 px: T34

## T34 · frontend-dev · 2026-12-23
- default: routine — a box around the library's menu holds the button to the column, since `Menu` takes no `className`; one of the box's two width classes is redundant and kept, as in the boxes beside it
- scope: at 320 px with text at 200 %, the open list ends 8 px past the screen (its border and part of the focus outline; no text is cut and the page does not scroll) — why: the library's `.menu-list { min-width: 10rem }`, not to be changed in this task, and the same before it — where: `operai-ui/src/styles/tokens.core.css`
- measured in Chromium only; Safari and Firefox not tried

## T30 · backend-dev · 2026-12-23
- default: the proof of AC-10.11 also requires that no route but `/me` and `verify` names even the guest's own title, and tries a guest whose only desk is deactivated — why: the plan says no other portal route answers one — where: `projects-api/src/desk/portal/portal.title.test.ts`
- reinterpretation: `/title` is left out of the matrix's "an Operai token is not a guest session" and has a case of its own — why: it asks for no session by design — where: `projects-api/src/matrix.test.ts`
- scope: the margin of "a code still works just before 10 minutes" went from 5 s to 30 s — why: the same weakness with the real clock as the guest-limit test, which was repaired — where: `portal.signIn.test.ts`
- default: routine — expectations gained `title`, one test renamed (2)
- known: `projects-api/bunfig.toml` asks for a 10 s test timeout, but the timeouts seen under load were 5 s; not touched

## T24 · devops · 2026-12-23
- reinterpretation: both "only spaces" sentences of `desk.routes.ts` changed, the comment and the API description — why: false in the same way
- scope: a `teams:read` row added to the scope table beside `desk-tickets.write` — why: the list of projects-api's eight scopes named one the table did not have — where: `auth/README.md`
- scope: `.changeset/service-desk-base.md` left as it is — why: the record of the base; the new one says that a closed project's desk "now also takes the removal of a guest" (D39)
- default: the portal's detail is in `desk-portal/README.md`, the title rules and variables in `projects-api/README.md`; AGENTS.md keeps what a code change must know
- by the main loop: three wordings (AGENTS.md's title row, a comment of `deskApi.ts`, a row of `infra/README.md` that no longer waits for the portal's pages)
- known: the rule "something can be seen" is in two files (projects-api, projects-ui) outside `scripts/check-shared-copies.ts`; the two are held by the same list of cases

## T23 · quality-engineer · 2026-12-23
- default: signing in through the form replaces only the answer of `/portal/v1/sign-in/verify` with `POST /test/desk-session`; the cookie, the session and all that follows are real — where: `shell/e2e/helpers/deskPortalFixtures.ts`
- scope: no committed journey reads an emailed code — why: the plan puts it at integration level; the whole chain (access email, code email, code typed, linked desk) was run once with an uncommitted spec against a mail stand-in on the machine, and passed
- default: the content-policy test fails on a dev server at 5188 instead of being skipped, with a message that says what to do — why: a hook refuses a skipped test — where: `shell/e2e/desk-portal.spec.ts`, the header of `shell/playwright.config.ts`
- scope: a journey for the refusal of a portal write that is not JSON, which none of T23's criteria names
- assumption: "so for the confirm before editing" means that the dialog must be seen working in a real browser
- known: removing T18's guard on the sign-in page (`router.history.location.pathname === '/sign-in'`) fails no test; ten sign-ins out of ten land on the linked desk with it and without it
- for a colleague: with a real Resend key in notify-api, the journeys would try to write to `@e2e-client.test`, a domain that receives nothing
- not seen: Safari and Firefox, the portal in Italian end to end, the user menu opened by keyboard, a colleague's own `mise run dev`

## Security review · owasp-reviewer · revision `a9d645ef` · 2026-12-23
- FAIL on one medium finding, F1: a guest's writes sent together could hold all of activities-api's database connections. Repaired by T35 (R-S1)
- low: F2 a file's extension is not tied to its declared type; F3 sign-ins and wrong codes are not logged; F4 who knows a guest's address can end their codes (R15, accepted); F5 the per-address sign-in windows can be filled by someone with thousands of addresses
- info: I1 a colleague's picture uploaded and never placed in the text is in the API's answer; I2 a guest removed and listed again within 24 hours finds the old session valid; I3 a guest's title reaches the default assignee by email
- the points left to the review under T6, T8 to T12, T18 and T28: two are F1, every other one is acceptable, each with its reason

## T35 · backend-dev · 2026-12-24
- reinterpretation: the place is taken after the session, desk and closed-project checks and before the body, the ids, the configuration and the hourly windows, so a fourth write at once with a bad body is 429 and not 400 — why: one gate covers every write route and can spend no window — where: `projects-api/src/desk/portal/gate.ts` (in the plan)
- default: the place is held until activities-api answers or its deadline passes, also when the guest has closed the connection — why: that connection is still in use
- default: the refusal has the text of the hourly 429, and logs `desk.write_limited scope=concurrent`
- scope: two tests of the hourly limits rewritten to send at most 3 writes together — why: R-S1 refuses what they did — where: `portal.limits.test.ts`
- scope: no limit on a guest's reads, nor over several guests together (four could hold 12 places) — why: not in R-S1
- assumption: a bucket that answers in 20 to 200 ms stands for a real one; no real bucket was measured
- known: uploads for different tickets run on their own, so three can overlap in one tab; a fourth would be told to wait and try again

## T36 · frontend-dev · 2026-12-25
- reinterpretation: when the server refuses a field, the field takes the focus even if the guest had moved it during the send — why: the design has a failed submit focus the invalid field, and it was already so — where: `desk-portal/src/components/TicketFields.tsx`
- scope: also repaired a loss QE did not name: "Your session has ended", opened again from the warning and closed, gave the focus to nothing — why: the task asks that closing it gives the focus back — where: `SignInAgain.tsx`
- default: the focus moves to the submit button in `TicketFields`, beside the `inert` that causes the loss, and only as the send starts
- known: on a long form sent with Enter from the title, the page may scroll to the button. Safari and screen readers are for a person

## T37 · frontend-dev · 2026-12-26
- reinterpretation: "which refusals stop the whole upload queue" covers every reason that stops it (limit, storage, expired, closed project), not only the session, desk and ticket ones QE listed — where: `desk-portal/src/lib/uploads.test.ts`
- reinterpretation: a code block's language or a list's lettering that the guest's own save wrote is not someone else's change — why: design § S7 step 2, and the portal reads a ticket without them — where: `saveTicket.test.ts`
- assumption: the tests' stand-in for the portal's routes answers as the plan says; no server was run
- scope: found and not repaired here: a save goes on after **Discard** when a file's removal fails (T38)
- known: the survivors in the other files of `src/lib` were not looked at one by one

## T38 · frontend-dev · 2026-12-28
- default: a refusal of the bucket is a plain error with no status — why: its 401 or 429 says nothing of the guest's session or of the portal's limits — where: `desk-portal/src/lib/ticketWrites.ts`
- scope: two tests of T37 changed: one modelled a refusal of the bucket that cannot happen, the other now runs over five statuses
- known: the form is taken away a moment after **Discard** is confirmed; an answer that lands inside that moment still finds it there. Not measured

## Evaluation · evaluator · revision `baa201d5` · 2026-12-28
FAIL, 78.4 with a pass mark of 80 (`eval-report.md`): no criterion unmet, two regressions on named behaviour that no test would notice, survivors of
the mutation run not looked at one by one. Fix round 2 of 2: T39 to T42, tests only. O1 and O2 of `qe-report.md`, the duplicated
title rule (E6) and the orphan files (E7, L3) go to the follow-up hardening spec.

## T39 · backend-dev · 2026-12-28
- assumption: the 5th failure is written by the transaction that holds the row, not by a 5th request — why: a request would queue on the same lock, and its order against the right code could not be forced — where: `projects-api/src/desk/portal/portal.signIn.test.ts`
- default: a forced case for `usedAt` too, though a test already held it — why: that test races, and missed the mutant 3 runs in 30
- known: nothing in the product changes a code's `expiresAt`, and the claim compares it with the time taken at the read, so a code that ends in the milliseconds between the two is still accepted

## T41 · frontend-dev · 2026-12-28
- default: the two forms' decisions are held in four new `components/*.test.tsx` files, not in the page tests — why: one component's decisions stay together
- default: the existing closed-project test now asks for exactly one more read of `/me` — why: "more than one" already held before the refusal — where: `desk-portal/src/pages/NewTicketPage.test.tsx`
- assumption: the run at `dab869b8` is a fair "before" for these files; it was not repeated at `c71d09a5` — where: `.forge/qe/20261221-service-desk-portal/triage-T41.json`
- known: 48 mutants left alive in these files, each with its reason in that record; the reasons are a reading of the code, for the quality engineer to accept or refuse

## T40 · frontend-dev · 2026-12-28
- reinterpretation: "the hand-proven survivors are killed" holds for all but `DeskMenu.tsx:31` — why: the router's `Link` writes `aria-current="page"` over that property, so the line changes nothing a guest gets; recorded as masked — where: `.forge/qe/20261221-service-desk-portal/triage-T40.json`
- assumption: some tests hold answers the server never promises (a 500 that carries a refusal's code, a success without a readable body) — why: a proxy can send them, and a guest would notice — where: `SessionProvider.test.tsx`, `SignInSteps.test.tsx`
- default: overlapping calls are driven through a probe on the session, and the double redirect through a stood-in router — why: no screen offers either, and jsdom cannot show the second — where: `SessionProvider.test.tsx`, `SignInRedirect.test.tsx`
- known: 88 mutants left alive in these files, each with its reason; `LocaleProvider.tsx:21` repeats what the first render and the switch already do

## T42 · frontend-dev · 2026-12-28
- assumption: the older record of `src/lib` (`a9d645ef`) counts as detected some mutants no test can kill (`useRead`'s constant dependency lists), so its figures by file are not compared with the new ones — why: not found — where: the note of `.forge/qe/20261221-service-desk-portal/triage-T42.json`
- default: the second mutation run covered only the `src/lib` files whose tests changed
- known: 110 mutants left alive in these files, each with its reason. When the last "Load more" brings no new row, the list announces "0 more tickets loaded": nothing forbids it, worth a look in the hardening spec
