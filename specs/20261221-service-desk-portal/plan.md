---
spec: 20261221
feature: 20261221-service-desk-portal
status: approved
approved: 2026-12-23
---

# Plan: Service desk portal: a guest signs in, sees their desk and opens tickets

Spec: `specs/20261221-service-desk-portal/spec.md` (51 ACs since D50 and D51, 2026-12-23). Ledger: `../20261221-service-desk/ledger.md`.
Design: `design.md`.
Branch `feat/service-desk-portal`, on top of `feat/service-desk` (the base, built, pull request 15 open on 2026-12-23). The plan
was drafted before the base was built and was checked against the built code on 2026-12-23 (§ Changes since the draft).

**Amended 2026-12-23** with the corrections the user approved in `plan-review.md`. A change carries the id of its correction:
`R-B1` to `R-B7`, `R-N1` to `R-N10`, `R-G1` to `R-G14`, `R-A1`, `R-A2`.

**Amended again on 2026-12-23** with what the design and the first tasks established. These changes carry a task's id: `R-T7` is what
T7 established, and a point of the design carries the task that builds it. No acceptance criterion changes (§ Amendments after the
design and the first tasks).

**Amended a third time on 2026-12-23** for the title guests see (US-10, D50, D51; 40 to 51 criteria), after most of the feature was
built (T1 to T22, T26 and T27). The whole change is told in one place, **§ The title guests see (US-10)**, which can be read on its
own. The other sections were corrected to match it, and point to it with "US-10".

One of four plans split on 2026-12-21 from the single S1 plan reviewed at gate 2 (D31). The design is unchanged. The base plan
(`../20261221-service-desk/plan.md`) holds the desk, the list, the guest identity and wellD-side tickets. This plan holds the
guest's side and the **desk-ticket path**: how a ticket a guest or an application opens reaches activities-api. The webhook plan
uses that path as it is written here.

The words are the glossary's (`.claude/context/glossary.md` § Service desk): **desk**, **guest**, **ticket**, **internal task**,
**ticket owner**, **portal**, **default assignee**, **former guest**. No calling application is named. The plan says "an external
application".

---

## Depends on

- **Base plan** (`specs/20261221-service-desk/plan.md`), built first:
  - projects-api tables `service_desk`, `desk_guest` (with its erased shape) and `service_desk_entry`, and the desk management
    routes (this plan adds `accessEmail` to `POST …/guests`);
  - activities-api `ticketGuestId`, its CHECK, index and trigger, the view's `ticket` member and the host resolve's `guest`
    related type.
- **Not** on the webhook plan. The webhook plan depends on steps 1, 3 and 4a of this plan's delivery order (§ Delivery order).

---

## Architecture

### Shape in one paragraph

**projects-api**, which already holds the desk and the guest (base plan, P1), gains two things next to its user-JWT routes:

- the **portal API** (`/portal/v1/*`), behind a guest session cookie;
- the **desk-ticket path**: one function, `openDeskTicket`, that takes or picks the ticket id (R-N1), assigns the desk's default
  assignee and calls activities-api. The portal calls it, and so does the webhook (webhook plan).

**activities-api** gains a system route, `/system/v1/desk-tickets/*`, with scope `desk-tickets.write` and sub
`system:projects-api`. A guest or an external application never reaches activities-api. Their writes reach it through projects-api
on that route. A ticket a guest or an application opens has no author, and a file a guest uploads has a guest uploader.

**notify-api** sends the two guest emails, the access email and the sign-in code. Both are in English only (D53), use new templates bound to
`system:projects-api`, and keep **no address** in the delivery log. notify-api receives the address for one send and stores none
(R-A2).

The **portal** is a new standalone frontend, `desk-portal`. It is a Vite + React app on its own Vercel project and domain. It is
not a remote and not inside the shell (A4). It compiles `@operai/ui` itself and serves its own fonts (D44, R-G1). Every page
carries a title, the desk's own or the default one (US-10), and a link to wellD's privacy notice (AC-3.11, R-G10).

**operai-ui** gains a few optional members the portal and the ticket drawer need, and its font import is split from its rules
(R-G1, R-G3, R-G7, R-G8, R-G12). With none of them used, every screen looks and behaves as today.

**projects-ui** gains the access-email message on the Desk card, a note in the ticket drawer, and the types for a ticket without
an author.

**auth** gains one scope (`desk-tickets.write`) and two scopes on projects-api's client (`emails.send`, `desk-tickets.write`).
auth does **not** learn about guests.

### Components touched

| Component | Change | groma / owner id |
|---|---|---|
| `projects-api` | `src/desk/portal/*` (sign-in, codes, sessions, portal API), `src/desk/deskTickets.ts` (the desk-ticket path, activities-api client), access email on add, `src/desk/desk.contacts.ts` (the client's CRM contacts for the add form), `src/lib/sourceAddress.ts`, `src/lib/withoutGuestData.ts` (moved out of `desk.guests.ts`, R-N10), `src/lib/rateLimiter.ts` (a cost per attempt and the guest write limits, R-B6), `src/lib/{env,serviceToken}.ts`, `src/index.ts` (CORS, body size), a desk's title and the default one (`src/desk/deskTitle.ts`, US-10); 2 migrations | projects-api (`groma/` not present in the tree: no ids to cite) |
| `activities-api` | Nullable author for tickets, file uploader may be a guest, `ActivityView.author` and `FileView` for those, new `src/system/deskTickets.routes.ts`, the closed description schema `src/files/editorDoc.ts` (R-B5), `src/index.ts` (body size, R-B2), `src/lib/storage.ts` (a time limit on HEAD and DELETE, R-B3), the notification actor as a person's name or `{en, it}` (R-T3); 1 migration | activities-api |
| `notify-api` | Templates `desk_access` and `desk_sign_in_code`, an `EMAIL_TEMPLATE_POLICY` entry for each with `keepAddress: false` (no address and no provider text stored, R-N4), `email_delivery.to` nullable, `DESK_PORTAL_URL`; the title as sender name, header and footer of the two (`src/channels/senderName.ts`, US-10); 1 migration | notify-api |
| `auth` | `KNOWN_SERVICE_SCOPES += desk-tickets.write`; `DOCUMENTED_CLIENT_SCOPES["projects-api"] += emails.send desk-tickets.write` | auth |
| `projects-ui` | Desk card: access-email result, CRM contact field in the add dialog (R-G14), the Title section and its dialog (US-10); TaskDrawer: guest-visibility note, null author, and "From a guest" on an attachment a guest uploaded (R-G7, R-T16); `activitiesApi.ts` types; strings en/it | projects-ui |
| `desk-portal` (new) | Sign-in (email, code), desk switcher, a desk's tickets (open / done), one ticket, new ticket, edit own open ticket; own fonts and content policy (R-G1, R-G8); the title (US-10) and the privacy link on every page (R-G10); en/it | new app |
| `operai-ui` | `src/styles/tokens.css` split into the font import and `tokens.core.css` (R-G1), with the path two tests of inventory-ui and admin-ui read (R-T13); `AttachmentItem` gains optional `note` (R-G7) and `removable`, and `DeferredFile` optional `removable` (R-G3); `RichTextEditor` and `RichTextFilesField` gain optional `injectStyles` (R-G8); `Menu` scrolls when taller than the window (R-G12) | @operai/ui |
| `shell` | No source change. Rebuilt from the release commit: remotes take the library's components and the one stylesheet from it | — |
| infra | `lerna.json`, `mise.toml` dev tasks, `tools/env-doctor/manifest.ts` + production templates, `.github/workflows/changeset-check.yml` paths, `shell/playwright.config.ts` (portal preview `5190`), activities bucket CORS (`infra/README.md` § activities-api), Vercel project + DNS `desk.operai.welld.io`, `desk-portal/vercel.json` CSP, `scripts/check-single-replica.ts` (R-B6). **No new Railway service** (`.railway/railway.ts` unchanged) and **no new compose service** | — |

### Flows

**Guest sign-in (US-3)**

1. Portal `POST /portal/v1/sign-in/code {email}`.
2. projects-api always answers `202 {"sent":true}` after a fixed floor.
3. Only when the address is a guest with a current entry on at least one **active** desk, and inside the limits, a code row is
   written. notify-api then sends `desk_sign_in_code` in the background (AC-3.1, AC-3.2, A21).
4. Portal `POST /portal/v1/sign-in/verify {email, code}` → 200 and `Set-Cookie: __Host-desk_session=…`, or one identical 401.
5. From then on, every portal request re-reads the session, checks the guest is not erased and checks the guest's current entry
   on the desk named in the path, with the desk active (AC-1.7, AC-2.5, AC-3.9; the erasure plan's AC-9.3).

**Guest opens a ticket (US-5)**

1. Portal → projects-api `POST /portal/v1/desks/{deskId}/tickets`.
2. projects-api checks the session, the entry, that the desk is active and that the project is not closed or cancelled
   (AC-5.10), then the guest's write limits (R-B6). It then calls `openDeskTicket` with the ticket id the portal chose (UUID v4,
   ADR 20261110-caller-chosen-ids-…; R-G4), so a retry after a lost answer finds the same ticket.
3. projects-api calls activities-api `PUT /system/v1/desk-tickets/{ticketId}`. The call carries the project id and label, the
   title, the description, `ownerGuestId`, `assigneeUserId` = the desk's default assignee, and the declared files.
4. activities-api writes the task, marks each declared file on its row (R-B1), notifies the assignee (`task_assigned`, AC-5.4) and
   returns presigned POSTs for the declared files.
5. The portal uploads each file to the bucket and confirms it through projects-api. A link lasts 60 seconds. When it ran out
   before its turn, the portal asks for a new one for the same file (R-B4).

**An external application opens a ticket (US-7)** follows the same path from step 2 on, entering at the webhook (webhook plan).

**A manager adds a guest (AC-2.4)**: the base's `POST /projects/{id}/desk/guests`, then, after the commit, the access email
(§ API contracts).

### Decisions and the alternatives rejected

**P2. A guest signs in with an emailed code and holds an opaque session cookie, never a JWT.**

- The code has 8 digits from `crypto.getRandomValues`. It is stored as `HMAC-SHA256(DESK_CODE_PEPPER, guestId ‖ ":" ‖ code)`. It is
  valid for 10 minutes, works once, and stops after 5 wrong attempts. Asking for a new code ends the previous one (A22).
- The session token is 32 random bytes, base64url, and only its SHA-256 is stored. It lasts 24 h from sign-in and does not
  slide (D6, AC-3.6).
- The cookie is `__Host-desk_session` with `HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=86400`. It is host-only on
  projects-api's domain.
- The portal is on `desk.operai.welld.io` and projects-api on `projects-api.operai.welld.io`. The two are **same-site**, so a
  `SameSite=Strict` cookie travels with `fetch(…, {credentials:'include'})`.
- CORS for `/portal/v1/*` allows exactly `DESK_PORTAL_URL` with credentials. The global `ALLOWED_ORIGINS` CORS of
  `projects-api/src/index.ts` is not applied to that prefix.
- Every non-GET portal call must carry `Content-Type: application/json`, which forces a preflight. Together with `Strict`, that
  answers CSRF.

*Rejected:*
- **A JWT signed by projects-api.** A second token issuer in the suite. It could not be revoked at sign-out (AC-3.7) or erasure
  (the erasure plan's AC-9.3) without a session table anyway.
- **better-auth's email-OTP plugin in auth.** See the base plan's P1 (guests in auth rejected).
- **A magic link.** D6 chose a code. A link also lands in mail-scanner prefetches that consume single-use tokens.

ADR candidate C1 (with the base plan's P1).

**P4 (notify-api half). notify-api sends to the raw address and keeps none** (`email_delivery.to` NULL for a `keepAddress: false`
template). The rule is the base plan's P4 (ADR candidate C3, first landing there): only projects-api knows who a guest is.
notify-api **receives** the address for one send and keeps none of it: not in a row, a log, an error or a key (R-A2; the
amendment of 2026-12-23 to ADR 20261221-a-guests-identity-…). For these templates a failed send is stored, logged and answered as
one closed code, `send_failed`, because the provider's own text can quote the address (R-N4).
`uploadedByGuestId` on activities-api's files is an opaque id as well. Resend's own delivery log is a processor retention item
for the go-live sign-off, see Risks R6.

**P5. Guest and webhook writes reach activities-api as `system:projects-api`.** The new routes are in
`activities-api/src/system/deskTickets.routes.ts`, guarded by the shared `systemAuth.middleware.ts` with scope `desk-tickets.write`
and `allowedSubs: ["system:projects-api"]`. They follow the `taskMeetings.routes.ts` precedent of a second system caller.

projects-api decides **who** (session or key, entry, desk active, project state). activities-api enforces **what** on those routes:
- only tickets (`ticketGuestId IS NOT NULL`) of the named project, everything else 404;
- only the owner may change a ticket (403 `owner_only`);
- only while the ticket is open, else 409 `ticket_not_open`: one conditional update for the text, and a lock on the ticket's row
  for its files, because a condition on `activity` does not guard a write to `activity_file` (R-B3);
- which files were declared at creation, from the file's own row and never from the request (R-B1);
- the shape of a description, against a closed schema (R-B5);
- the guest read allowlist (AC-4.4).

This amends ADR 20261110-activities-service-access-delegated-to-host, whose "the host answers as the caller" rule assumes an
Operai caller. A guest has no Operai JWT, so the host (projects-api) authenticates the guest and acts as itself.
*Rejected:*
- **activities-api verifying guest sessions itself.** It would be a second verifier of a projects-api secret, or a shared session
  store.
- **projects-api minting a short guest JWT for activities-api.** A new issuer and a new audience for one hop.

ADR candidate C4.

**P7. The portal is a standalone app (A4).**
- `desk-portal/` is Vite 8 + React 19 + TanStack Router + Tailwind 4 + `@operai/ui`, on Vercel. It is not federated.
- It resolves `@operai/ui` through `link:../operai-ui` and **bundles** it (`resolve.dedupe`, tsconfig `paths`). The shell's
  singleton (ADR 20261114-operai-ui-shared-singleton-provided-by-the-shell) does not exist here, so the app compiles the library
  as every app did under ADR 20261031.
- It also compiles the `./rich-text` entry, for the description editor with images.
- It serves its own fonts and allows no other origin than projects-api and the bucket (R-G1, R-G8; § The portal's fonts, §
  The portal's content policy).
- It sets `<html lang>` once at startup from `resolveLocale` (browser languages) and offers an en/it switch kept in
  `localStorage`. The locale is not personal data and not a credential, so web storage is acceptable here.

*Rejected:*
- **A shell route or remote.** The shell's whole chrome is Operai's: the JWT session, the auth redirect and `TOOLS`. A4 and
  AC-3.10 forbid opening any Operai screen.
- **Pages rendered by projects-api in Hono JSX,** as auth's sign-in page is. The ticket form needs the React rich-text editor and
  the design system's components. Rendering them on the server would duplicate both.

ADR candidate C5.

**P8 (portal half). The access email.** An entry added to an active desk gets `desk_access` once, after the commit (AC-2.4). A
removed entry added back is re-opened in place (base plan) and gets the access email again. Reactivating a desk sends no email
(AC-1.9). The base already refuses adds to a deactivated desk (409 `desk_inactive`), so every entry added from this plan on got
its email when it was added. Entries added before this plan shipped did not: Risks R11. The email carries the desk's title (US-10).

**P15. A CRM contact fills the add form; the server never links the two (D41, D42).** Two reads on projects-api, through the
contact client that already serves a purchase order's referent (`src/lib/crm.ts`, scope `crm.contacts.read`). The add itself does
not change: it receives an address and a name and does not know where they came from, so AC-2.11, AC-2.12 and AC-2.14 hold by
construction. **crm-api is not changed.** Its list by company carries no address on purpose (ADR 20261105-handoff-take-…, point 7),
so the address is read for the one contact chosen.

*Rejected:*
- **The address in the list by company.** One call would then hand out a whole client's addresses, which that ADR rules out.
- **Sending the contact's id to `POST …/guests`.** The add would depend on the CRM, and the manager could not correct the address.

This adds a third contact route to the two that ADR lists and copies a contact's name and address into a desk entry when a person
chooses to. Both go into a dated amendment of that ADR (§ ADR candidates).

**P9 (portal half). The default assignee receives the desk's tickets.** `openDeskTicket` assigns a ticket a guest or an
application opens to the stored default assignee **even when they have left the project**. AC-1.6 keeps them, and wellD reassigns
from the board. A change of default assignee (the base's AC-1.5) applies to every ticket opened after it.

**P16. When two people edit one ticket, the last save wins (D47, R-G6).** No version is added to `PATCH`: it is what internal tasks
do today. The design narrows the window (the portal reads the ticket again before saving and sends only the fields the guest
changed). *Rejected:* an `If-Match` on tickets only. It would make a ticket behave unlike every other task, and the board would
need it too.

### The portal's fonts (D44, R-G1, R-N5)

Today `operai-ui/src/styles/tokens.css` starts with one `@import url(…)` of Google Fonts, followed by every rule of the library.
The portal needs the rules without the import. The split:

| File | Holds after the change |
|---|---|
| `operai-ui/src/styles/tokens.core.css` (new) | everything `tokens.css` holds today except the font import line, in the same order |
| `operai-ui/src/styles/tokens.css` (kept, same path) | exactly two statements: today's Google `@import url(…)` line, unchanged, then `@import './tokens.core.css';` |
| `operai-ui/package.json` | the export `./tokens.css` is unchanged; one is added, `./tokens.core.css` |

- **The shell and every remote load what they load today.** `shell/src/styles/tokens.css`, the remotes' `src/index.css`, the
  federated `shell/tokens.css` and Storybook keep importing `tokens.css`, and none of those files changes. Tried on 2026-12-23
  with the shell's own Vite 8 and Tailwind PostCSS on copies of the files: the two built sheets are byte-identical, with the
  Google import first in both. The implementer repeats it on the real shell build (§ Test strategy, further checks).
- Eight tests read `tokens.css` as text: six in the library (`Board`, `paperTokens`, `ConfirmDialog`, `Banner`, `components`,
  `DataTable`), `inventory-ui/src/a11y.test.tsx` and `admin-ui/src/pages/LegalEntitiesPage.a11y.test.tsx`. They read
  `tokens.core.css` instead, and in the last two only that path changes (R-T13). `mise run ui:check` runs neither inventory-ui nor
  admin-ui, so their two suites are run on their own. A new test holds `tokens.css` to its two statements.
- *Rejected:* taking the import out of `tokens.css` and adding it to the shell and to each remote. One forgotten file would lose
  its fonts without an error.

The portal imports `tokens.core.css` and its own `desk-portal/src/styles/fonts.css`: 14 `@font-face` rules with the family names
the tokens use (`DM Mono`, `DM Sans`, `Syne`), `font-display: swap`, and the `unicode-range` of each subset. It ships these
14 `woff2` files, about 150 KB in all, in `desk-portal/src/assets/fonts/`:

| Family | Weights (as the shell asks today) | Files |
|---|---|---|
| DM Mono | 400, 500 | `dm-mono-{latin,latin-ext}-{400,500}-normal.woff2` (4) |
| DM Sans | 300, 400, 500 | `dm-sans-{latin,latin-ext}-{300,400,500}-normal.woff2` (6) |
| Syne | 700, 800 | `syne-{latin,latin-ext}-{700,800}-normal.woff2` (4) |

- **Source:** the packages `@fontsource/dm-mono`, `@fontsource/dm-sans` and `@fontsource/syne`, version 5.3.1, copied into the
  repository once. `desk-portal/src/assets/fonts/README.md` records the package, the version and each file's SHA-256. They are not
  dependencies: a font that changes with an install is not wanted, and `letterhead-api/engine/fonts/` already commits its fonts.
- **Licence:** all three are under the SIL Open Font License 1.1, with no Reserved Font Name declared. It allows serving them and
  asks that the notice travels with the files. Each package's `LICENSE` is committed as `DMMono-OFL.txt`, `DMSans-OFL.txt` and
  `Syne-OFL.txt` in `desk-portal/public/fonts-licences/`, so the site serves them too.
- Only the weights and the subsets the shell loads for Italian and English text are taken. Another script falls back to the
  system font.

### The portal's content policy (R-G8, R-N5)

**The editor's style can be turned off.** TipTap 3.32.1, the version every app pins, adds a `<style data-tiptap-style>` element
only while the editor's option `injectCSS` is true, which is its default (`@tiptap/core`, `Editor`). `RichTextEditor` passes no
such option today. Decision:

- `RichTextEditor` and `RichTextFilesField` gain an optional `injectStyles`. Absent means today's behaviour, so no remote
  changes. The portal passes `false`.
- The portal ships the same rules in `desk-portal/src/styles/prosemirror.css`. A test compares them with
  `@tiptap/core/src/style.ts` as installed, so a TipTap bump that changes them fails there.
- Nothing else needs an inline style. ProseMirror, its drop cursor and React set styles through the DOM's style object, which
  `style-src` does not govern.

*Rejected:* allowing `'unsafe-inline'` styles, as the shell does. *Rejected:* a nonce (`injectNonce`): the portal is a static
site, so a nonce would be the same for everyone.

The policy in `desk-portal/vercel.json`, exact and in one line there, for every path:

```
default-src 'self';
script-src 'self';
style-src 'self';
font-src 'self';
img-src 'self' data: blob: https://t3.storageapi.dev;
connect-src 'self' https://projects-api.operai.welld.io https://t3.storageapi.dev;
object-src 'none';
base-uri 'self';
frame-ancestors 'none';
form-action 'self'
```

- `blob:` shows a picture the guest has just chosen. `data:` is for the SVG marks of the library's select, checkbox and radio in
  `tokens.core.css`. `https://t3.storageapi.dev` is the bucket's host, the one the shell's policy names.
- There is no `'unsafe-inline'`, no `'unsafe-eval'` and no Google host. `index.html` therefore has **no inline script**: the
  theme follows `prefers-color-scheme` in the stylesheet. The build sets `assetsInlineLimit: 0`, so no font becomes a `data:` URL.
- The other headers: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`.
- **Checked on a built preview.** `vite preview` sends the policy read from `vercel.json`, with only the two outside hosts replaced
  by the local ones. The e2e fails on any `securitypolicyviolation` event: sign-in, writing, pasting formatted text, a chosen
  picture, an upload, a download.

### ADRs cited

- 20261006-scoped-service-jwt-fourth-notify-caller and 20261013-all-notify-callers-scoped-credentials-shared-token-retired: projects-api's service credential.
- 20261110-activities-service-access-delegated-to-host, amended by C4, and 20261110-caller-chosen-ids-replace-cross-service-transactions: ticket ids.
- 20261112-system-endpoints-limited-per-verified-service: limits keyed on the verified principal, plus per-address counts.
- 20261113-task-description-files-in-activities-api-bucket: files, images by id, and delete before row.
- 20261117-notify-api-system-routes-protect-against-repeats-…: idempotency key and `EMAIL_TEMPLATE_POLICY` with closed `data`.
- 20261105-access-only-by-invitation-waiting-list: why a guest is never an auth user (C1).
- 20260709-suite-frontend-module-federation, 20261031-shared-ui-library-consumed-as-source and 20261114-operai-ui-shared-singleton-provided-by-the-shell: the portal (C5).

### Predicted ADR paths (see § ADR candidates)

`docs/adr/20261221-a-guest-is-a-principal-of-projects-api-signed-in-with-an-emailed-code-and-an-opaque-session-never-an-operai-account.md` (C1),
`docs/adr/20261221-guest-and-webhook-ticket-writes-reach-activities-api-through-projects-api-as-a-system-caller.md` (C4),
`docs/adr/20261221-the-desk-portal-is-a-standalone-app-outside-the-shell-that-compiles-operai-ui-itself.md` (C5).

---

## Data model

### projects-api: migration `<timestamp>_desk_guest_sign_in`

The timestamp is taken when the migration is written, after the base's `20261221120000_service_desk`. The webhook plan's
migration touches other tables, so the two apply in either order.

```prisma
model GuestSignInCode {
  id             String    @id @default(cuid())
  guestId        String
  codeHmac       String    // hex HMAC-SHA256(DESK_CODE_PEPPER, guestId ‖ ":" ‖ code)
  expiresAt      DateTime  // createdAt + 10 min
  usedAt         DateTime?
  failedAttempts Int       @default(0)  // CHECK 0..5
  createdAt      DateTime  @default(now())
  guest          DeskGuest @relation(fields: [guestId], references: [id], onDelete: Cascade)
  @@index([guestId, createdAt])
  @@map("guest_sign_in_code")
}

model GuestSession {
  tokenHash String    @id          // hex SHA-256 of the cookie value
  guestId   String
  createdAt DateTime  @default(now())
  expiresAt DateTime               // createdAt + 24 h, never extended
  guest     DeskGuest @relation(fields: [guestId], references: [id], onDelete: Cascade)
  @@index([guestId])
  @@map("guest_session")
}

// DeskGuest (base plan) gains the back-relations: codes GuestSignInCode[]; sessions GuestSession[]
```

Notes:
- Codes and sessions are `ON DELETE Cascade`, so the erasure (erasure plan) can also delete them explicitly.
- Expired codes and sessions are deleted for a guest when that guest signs in again. A row that remains is inert because every
  check compares `expiresAt`. There is no sweep (ADR 20260714-invitation-lifecycle-derived-expiry-state).

### projects-api: migration `20261223140000_service_desk_title` (US-10)

After the built `20261223130000_desk_guest_sign_in`. One nullable column on `service_desk`; its SQL is in § The title guests see.

### activities-api: migration `<timestamp>_desk_ticket_authors` (after the base's `20261221120000_desk_tickets`)

```sql
ALTER TABLE activity ALTER COLUMN "authorUserId" DROP NOT NULL;
ALTER TABLE activity ADD CONSTRAINT activity_author_or_ticket CHECK (
  "authorUserId" IS NOT NULL OR "ticketGuestId" IS NOT NULL) NOT VALID;
ALTER TABLE activity VALIDATE CONSTRAINT activity_author_or_ticket;

ALTER TABLE activity_file ALTER COLUMN "uploadedByUserId" DROP NOT NULL;
ALTER TABLE activity_file ADD COLUMN "uploadedByGuestId" TEXT;
ALTER TABLE activity_file ADD COLUMN "declaredAtCreate" BOOLEAN NOT NULL DEFAULT false;   -- R-B1
ALTER TABLE activity_file ADD CONSTRAINT activity_file_uploader CHECK (
  ("uploadedByUserId" IS NULL) <> ("uploadedByGuestId" IS NULL)) NOT VALID;
ALTER TABLE activity_file VALIDATE CONSTRAINT activity_file_uploader;
```

Notes:
- The author is null only on a ticket a guest or an application opened. A ticket a colleague opens keeps the colleague as
  author (base, AC-6.5).
- `rules.ts` `RuleRow.authorUserId` becomes `string | null`. `row.authorUserId === userId` never matches null, so every rule
  stays as it is (the base's AC-6.4; re-run here on a null author).
- `declaredAtCreate` is true only on a file the system `PUT` declared with the ticket (R-B1). No other route writes it and no
  request states it. Existing rows are false, which is right: none was declared that way.
- A webhook upload has `uploadedByGuestId` = the ticket owner. The ticket was opened on the guest's behalf (D21), and no
  application is recorded (D24).
- An existing migration is never edited. The CHECKs use `NOT VALID` then `VALIDATE` (ADR 20261119 data-move rule).

### notify-api: migration `20261221120000_email_delivery_to_nullable`

```sql
ALTER TABLE email_delivery ALTER COLUMN "to" DROP NOT NULL;
```

`to` is written NULL for every template whose policy says `keepAddress: false`. For those templates `error` holds only the closed
code `send_failed` (R-N4). Every other template keeps both as before.

### auth (no migration; scopes are code)

- `auth/src/system/serviceClients.ts`: `KNOWN_SERVICE_SCOPES` gains `desk-tickets.write`. `DOCUMENTED_CLIENT_SCOPES["projects-api"]`
  becomes `crm.companies.read crm.deals.read crm.contacts.read estimai.estimates.read notifications.push teams:read emails.send
  desk-tickets.write`.

---

## API contracts

All errors are RFC 7807 with `code`. Request bodies are strict, so an unknown member is a validation error. projects-api answers
validation errors with **400 `validation_failed`**, and activities-api with **422** (each service's `validationHook`, unchanged).
One exception: activities-api's `/system/v1/desk-tickets/*` routes answer **400 `validation_failed`** through a hook of their own
router, so projects-api passes the refusal on as it is (R-B5). Dates are ISO 8601.

### projects-api: `POST /projects/{id}/desk/guests` (base route) gains the access email

```
POST   /projects/{id}/desk/guests                {email, name?}                     → 201 {entry: GuestEntry, version, accessEmail: "sent"|"failed"|"skipped"} + ETag
```

`accessEmail`:
- After the commit, projects-api awaits notify-api `/system/emails` with a 5 s deadline. `sent` / `failed` / `skipped` is the
  `status` of notify's answer; no answer is `failed`.
- `skipped` when notify is not configured (`NOTIFY_INTERNAL_URL` absent), or when notify-api has no `DESK_PORTAL_URL` and answers
  `skipped` / `not_configured` (R-B7).
- A failed email never undoes the add. The UI says "the access email could not be sent; remove and add again to retry".
  There is no resend route.
- A removed entry re-opened in place gets the access email again. Every refusal of the base route is unchanged and sends nothing.
- `version` and the `ETag` are the base's (D33) and are unchanged: the email is sent after the commit and never touches the desk row.
- **Limit on adds.** From this plan on an add sends mail to an outside address, so adds are limited per person: 60 per 10 min,
  else 429 `too_many_requests` with `Retry-After`, nothing written and nothing sent (base security note A04). projects-api's
  suite-facing CORS exposes `Retry-After` beside `ETag`, or the dialog could not say how long to wait (R-G5).
- **Address shape.** The local part is restricted to unquoted atoms (`[a-z0-9.!#$%&'*+/=?^_{|}~-]`, no leading, trailing or double
  dot, 1 to 64 characters). Today `desk.guests.ts` accepts any printable ASCII there (base eval, security LOW). The sign-in route
  uses the same function, and notify-api accepts the same shape for these emails (R-T2, § notify-api). Entries already stored are
  not changed.

### projects-api: `GET`, `POST` and `PATCH /projects/{id}/desk` (base routes) gain the title (US-10)

`DeskView` gains `title: string | null` (the desk's own) and `defaultTitle: string`. `PATCH` takes `title?: string | null`. `POST`
does not take it (400, A29). The contract is in § The title guests see.

### projects-api: the client's CRM contacts for the add form (`src/desk/desk.contacts.ts`, user JWT)

```
GET /projects/{id}/desk/contacts                → 200 {items: [{id, name, jobTitle}], truncated}
GET /projects/{id}/desk/contacts/{contactId}    → 200 {name, email: string | null}
```

- **Who and when:** the gates of `POST …/guests`, in the same order: `project:manage` for the project's entity (403 `forbidden` /
  `out_of_scope`), 404 `desk_not_found`, 409 `project_not_open`, 409 `desk_inactive`. Contacts are readable only where a guest can
  be added.
- **Which:** the company is read from the project's row; no request names one. The second route accepts only a non-archived contact
  of that company; an unknown, archived or other company's contact gets one identical 404 `contact_not_found`.
- **Failure:** 503 `crm_unavailable`. `POST …/guests` makes no CRM call, so typing an address keeps working (AC-2.12).
- `Cache-Control: no-store`; nothing is cached or stored; no name, address or contact id in a log or an error body.
- `name` is first then last name, cut at the entry's 120 characters. `email` is the CRM's value as it is; the add validates it.

### projects-api: portal API (`/portal/v1/*`; guest session cookie; own CORS = `DESK_PORTAL_URL`, credentials, `Retry-After` exposed (R-G5), `no-store`)

```
POST /portal/v1/sign-in/code     {email}            → 202 {"sent": true}            (always; floor 400 ms)
POST /portal/v1/sign-in/verify   {email, code}      → 200 {desks: PortalDesk[]} + Set-Cookie | 401 sign_in_failed (one body)
POST /portal/v1/sign-out                            → 204 + expired cookie          (no session: still 204)
GET  /portal/v1/title                               → 200 {title: string}           (the default title; no session asked, US-10)
GET  /portal/v1/me                                  → 200 {email, desks: PortalDesk[]} | 401 sign_in_required | 403 no_desk (AC-3.9)
GET  /portal/v1/desks/{deskId}/tickets?state=open|done&cursor=&limit=≤50  → 200 {items: PortalTicketSummary[], nextCursor: string|null}
POST /portal/v1/desks/{deskId}/tickets              NewTicket → 201 {ticket: PortalTicket, uploads: Upload[]} | 200 the same shape (same ticketId again) | 409 id_taken   (R-G4)
GET  /portal/v1/desks/{deskId}/tickets/{ticketId}   → 200 PortalTicket
PATCH /portal/v1/desks/{deskId}/tickets/{ticketId}  {title?, description?}   → 200 PortalTicket
POST /portal/v1/desks/{deskId}/tickets/{ticketId}/files              FileDecl → 201 Upload
POST /portal/v1/desks/{deskId}/tickets/{ticketId}/files/{fileId}/confirm      → 200 PortalFile
POST /portal/v1/desks/{deskId}/tickets/{ticketId}/files/{fileId}/upload       → 200 Upload      (a new link, R-B4)
GET  /portal/v1/desks/{deskId}/tickets/{ticketId}/files/{fileId}/url          → 200 {url, expiresAt}
DELETE /portal/v1/desks/{deskId}/tickets/{ticketId}/files/{fileId}            → 204
```

```ts
type PortalDesk = { id: string; name: string /* the project's name */;
                    title: string /* what guests see: the desk's own title, else the default (US-10) */;
                    acceptsTickets: boolean /* the desk is active and the project is neither closed nor cancelled (R-G2) */ };
type Owner = { kind: "guest"; name: string | null; email: string }   // AC-4.3
           | { kind: "former" }                                      // the guest was erased: AC-9.2 (erasure plan)
           | { kind: "unknown" };                                    // no entry was found (R-A1)
type PortalTicketSummary = { id: string; title: string; state: "open" | "in_progress" | "done"; openedAt: string; owner: Owner };
type PortalTicket = PortalTicketSummary & {
  description: TipTapDoc | null;
  files: PortalFile[];             // stored files only
  mine: boolean;                   // the caller owns it
  editable: boolean;               // mine && state === "open" && desk active && project not closed/cancelled
};
type PortalFile = { id: string; kind: "image" | "attachment"; name: string; type: string; size: number; uploadedAt: string;
                    removable: boolean /* a guest uploaded it, and the ticket is `editable` (R-G3, R-N9) */ };
type NewTicket = { ticketId: string /* UUID v4, chosen by the portal (R-G4) */; title: string /* 1..200 after trim */;
                   description?: TipTapDoc; files?: FileDecl[] /* ≤ 10 */ };
type FileDecl = { fileId: string /* UUID v4, caller-chosen */; kind: "image" | "attachment"; name: string; type: string; size: number };
type Upload = { fileId: string; url: string; fields: Record<string, string>; expiresAt: string };
```

**Owner label.** Use the owner's entry on **this** desk: its `name`, else the guest's email (the base's `ownerLabel`). An erased
guest is `{kind:"former"}`, and only an erased guest is. An owner always has an entry on the ticket's desk, because one is required
to open a ticket and entries are never deleted. If the entry is missing anyway, the label is `{kind:"unknown"}`, never `former`
and never an address read elsewhere (R-A1): "Former guest" states that the guest was erased.

**What a desk says about new tickets (R-G2).** `acceptsTickets` is false on a closed or cancelled project. It does not say which.
`/me` and `verify` list only active desks, so today the project's state alone decides it.

**Gate on every route after sign-in, in this order.** The refusals are the same for every route.

1. The cookie is present and a session row has `expiresAt > now`, else 401 `sign_in_required` (AC-3.6, AC-3.7, AC-9.3).
2. The guest is not erased (`erasedAt IS NULL`, base column), else 401 `sign_in_required`.
3. `GET /me`: no current entry on an active desk → 403 `no_desk` (AC-3.9). The refusal carries no address (R-T18).
4. The `{deskId}` routes need a current entry on that desk with the desk active. Otherwise the answer is 404 `desk_not_found`,
   identical to an unknown desk (AC-1.7, AC-2.5).
5. `{ticketId}` not a ticket of this desk's project → 404 `ticket_not_found`, identical to nonexistent (AC-4.5). An internal
   task, a ticket of another project and a deleted ticket (AC-6.8) all get that same 404.
6. Writes (POST ticket, PATCH, files):
   - project closed or cancelled → 409 `project_not_open` (AC-5.10), the code projects-api already uses for this fact (base P10,
     R18), without the `state` member: a guest is not told whether the project was closed or cancelled;
   - not the owner → 403 `owner_only` (AC-5.7);
   - not open → 409 `ticket_not_open` (AC-5.6). Atomic in activities-api. The only exception is a file declared at creation,
     within its hour: `confirm` and the new link do not ask for the open state (R-B1, R-B4).
7. The guest's write limits, below (R-B6). A request refused by steps 1 to 6 for what projects-api knows by itself spends nothing.

Steps 3–4 re-read the database on every request, so removal, deactivation and erasure act on the next request. On a 404
`desk_not_found` the portal reads `/me` again: 403 `no_desk` shows the page of AC-3.9, and other desks left shows "This desk is not
available" (R-N8).

**What a signed-in guest may write (D46, R-B6).** Per guest id, over all their desks, in a sliding hour:

| Limit | Counts |
|---|---|
| 20 ticket creations | each `POST …/tickets` that reaches step 7, a guest's own retry included |
| 60 file declarations and renewed links, together | each file declared in a creation, each `POST …/files`, each `POST …/files/{fileId}/upload` |

- Over a limit: 429 `too_many_requests` with `Retry-After` in seconds; nothing is written and activities-api is not called.
- A creation that declares *n* files needs one place in the first window and *n* in the second. Both are looked at first and spent
  only when both have room, as `admitTeamRead` does. `RateLimiter.consume` and `peek` in `projects-api/src/lib/rateLimiter.ts` gain
  an optional cost, 1 when absent, so existing callers do not change.
- Windows live in the process. The projects-api entry of `scripts/check-single-replica.ts` names them.
- Tickets of an external application do not count here: the webhook has its own limits.
- **At most 3 writes of one guest at the same time (R-S1)**, over all their desks and every write route: a creation, an edit, a
  file declared, a link, a confirm, a removal. One more is 429 `too_many_requests` with `Retry-After: 1`; it spends no window and
  activities-api is not called. The place is taken after steps 1 to 4 and the closed-project check of step 6, before the body,
  the ids and the hourly windows, and given back when the request ends, however it ends. Why: a write holds one of
  activities-api's 10 database connections while it waits for the ticket's row or the bucket, so a guest who sent a hundred
  confirms at once would have held them all, and every colleague's task would have waited. Measured (T35): with 100 confirms
  kept under way a colleague's read went from 5 ms to about 6 s; with 3 it stayed under 31 ms. The portal sends the files of one
  ticket one after the other, so an ordinary guest does not meet it. An hourly window on confirm, edit and removal was not added: it would let the
  whole hour's allowance go in one burst, and would refuse a guest who does nothing wrong.

**Errors that come from activities-api.** projects-api passes on a 4xx whose code this plan names, with `field`, `allowed`, `max` or
`maxBytes` when present and nothing else. `storage_unconfigured` and `storage_unavailable` both reach the portal as 503
`storage_unavailable`: to a guest it is one fact, files cannot be saved now. The last two codes differ in what they promise (R-T7):

- 503 `desk_unconfigured`: nothing was written. A setting is missing, or activities-api refused the service token (401).
- 503 `tickets_unavailable`: the write may have happened. Anything else, and no answer after the retry of a creation (R-N2). Two cases
  of the service token belong here: one that cannot be minted, which is an outage of auth and not a missing setting, and one refused
  on the retry of a creation, because the first send, whose answer was lost, may have written.

**No guest data in an error log (R-N10).** `projects-api/src/index.ts` logs an uncaught error whole, and a database error can
quote the row it refused. Every database call of `src/desk/portal/*`, `desk.guests.ts` and `deskTickets.ts` goes through
`withoutGuestData`. It moves from `desk.guests.ts` to `src/lib/withoutGuestData.ts` and says "A guest read or write failed", with
the database's code when there is one.

**Body size (R-B2).** The two services must agree, because a description may be up to 128 KiB.

| Service | Global cap | 192 KiB |
|---|---|---|
| projects-api (`src/index.ts`) | 64 KiB, the webhook included | `POST /portal/v1/desks/{deskId}/tickets`, `PATCH …/tickets/{ticketId}` |
| activities-api (`src/index.ts`, `isActivityWrite`) | 64 KiB | today's `POST /activities` and `PATCH /activities/{id}`, and now `PUT` and `PATCH /system/v1/desk-tickets/{id}` |

**Field rules (AC-4.4, AC-5.3).** `NewTicket` and the PATCH body are strict. Any member other than those above (assignee, due,
participants, blockers, state) is 400 `validation_failed` and nothing is created. A guest has no state route (AC-5.8). The title
is required (AC-5.2), else 400 and nothing is created.

**Opening a ticket twice (R-G4).** The portal picks `ticketId` once per form and sends the same id on every try.
- The first request creates: 201.
- The same id with the same content answers **200** with the same body shape, and new links for the declared files that are still
  pending. No second ticket, no second notification.
- The same id with other content (the guest changed the form after a lost answer, or a colleague edited the ticket), and an id that
  belongs to anything else, both answer one identical 409 `id_taken`. The portal then reads that ticket on its desk:
  - found and `mine`, the form as first sent: it opens the ticket and says it had already been sent;
  - found and `mine`, the form changed since the first send: it stays on the form, says the ticket had already been sent without
    those changes, and offers to open it. Opening it at once would drop what the guest typed without a word (R-T20);
  - not found, or not `mine`: it picks a new id.

**Description images.** An image node's `fileId` must name one of this ticket's stored images, **or** an image declared in the
same create request. A declared image renders only once confirmed. After the create, the guest confirms each declared upload
through the `confirm` route. That route accepts a pending file declared at creation for 1 hour **whatever the ticket's state
now is**: it completes the creation and is not a change (the same rule the webhook spec states for a key, AC-7.5). activities-api
knows such a file from its row (`declaredAtCreate`, R-B1). Every other file route needs the open state, except the one below.

**A new upload link (R-B4).** Links last 60 seconds and all start at the creation, so on a slow connection the later ones run out.
`POST …/files/{fileId}/upload` answers a new link for the same file: same id, same type, same size limit.
- Only for a file that is still pending, was declared at creation, and whose ticket was opened less than 1 hour ago. It has the
  gates of `confirm`: the owner, the project open, whatever the ticket's own state.
- A stored file → 409 `already_stored`. After the hour → 409 `upload_expired`, which `confirm` also answers then. A file added
  later, or an unknown one → 404 `file_not_found`.
- The 60 seconds are **not** lengthened. A second upload to the same key replaces the stored object, so a live link must be short.
- An image that never arrived within the hour leaves its node in the text, and saving that text would be 422 `image_not_found`.
  The portal's Edit takes out of the text the images that are not among the ticket's files, and says so (what they leave empty goes
  too, § UI surface).

**Files (R-G9).** The limits are the task's, checked by activities-api and not only by the form:

| Kind | Types | Size | Refused with |
|---|---|---|---|
| image | PNG, JPEG, GIF, WebP | 10 MiB | 422 `file_type_not_allowed`, 422 `file_too_large` |
| attachment | PDF, DOCX, XLSX, PPTX, plain text, CSV and the image types | 20 MiB | the same |

At most 10 files in a creation (400 `validation_failed`) and 20 on a ticket (409 `too_many_files`). The bucket's own policy pins
the type and the kind's largest size, and `confirm` records the size that really arrived.

**Sign-in contracts (US-3).**

`code`:
1. Normalise the email (trim, lower-case).
2. Check the limit per source address, 20 / 10 min.
3. If the address is a guest with a current entry on an active desk, check the two limits on **codes sent**: per guest, 3 / 10 min,
   keyed by guest id so the limiter holds no address; in total, 600 / hour. Within them, delete the guest's unused codes (a new code
   ends the previous one, A22), insert the new one, and **in the background** call notify-api `desk_sign_in_code`.
4. Answer `202 {"sent":true}` at `max(400 ms, elapsed)`.

An exceeded limit gives the same 202 and sends nothing (A21). It is logged as `desk.sign_in_limited`, scope only.

Why the last two limits count codes sent and not requests: counted on requests, about 600 requests for made-up addresses would stop
sign-in for every guest for an hour. Why the per-guest window is 10 minutes, a code's lifetime: when the limit is reached the last
code sent is still valid in the guest's inbox, so someone who asks codes for another person's address cannot lock them out that way
(what remains is R15).

`verify`:
- Limits: 30 per source address per 10 min. Beyond that the answer is a 429 `too_many_requests` with `Retry-After`, which carries
  no information about the address.
- Take the guest's newest code with `usedAt IS NULL AND expiresAt > now AND failedAttempts < 5`.
- On mismatch: `UPDATE … SET "failedAttempts" = "failedAttempts" + 1 WHERE id = $1 AND "failedAttempts" < 5`.
- On match: `UPDATE … SET "usedAt" = now() WHERE id = $1 AND "usedAt" IS NULL AND "expiresAt" > now() AND "failedAttempts" < 5`.
  One row updated is required (CAS, AC-3.3). Then insert the session and set the cookie.
- Every failure gets one identical 401 `sign_in_failed`, floored at 400 ms: unknown email, no code, wrong, used (AC-3.3),
  expired (AC-3.4), attempts exhausted (AC-3.5).

**Source address.** Use meetings-api's `sourceKey` reading: `X-Real-IP` first, then the rightmost non-internal `X-Forwarded-For`
entry, then the peer (`meetings-api/src/calendar/routes/webhook.routes.ts`, found in production 2026-12-16). It is copied into
`projects-api/src/lib/sourceAddress.ts`. auth's `callerAddress` (last XFF entry) is **not** used. The webhook plan's per-address
count reads the same copy.
meetings-api is **not** edited (R-N6): its `sourceKey` is private to that file, and a registered shared copy would need markers in
both files. projects-api therefore holds the reading and the test vectors of its own.

### projects-api: the desk-ticket path (`src/desk/deskTickets.ts`; shared with the webhook plan)

- `openDeskTicket(desk, { ticketId?, ownerGuestId, title, description, files })`: takes `ticketId`, or picks a UUID v4 when it is
  absent (R-N1). The portal passes the guest's (R-G4), and the webhook the one its own row already holds. It reads
  `desk.defaultAssigneeId` and the project's label, calls `PUT /system/v1/desk-tickets/{id}` with a service token, and returns the
  ticket, the uploads and `created`. `created` is false when activities-api answered 200, also when it was this call's own second
  send that found the ticket. The portal answers 201 or 200 by it (R-T7).
- Every call of this path to activities-api has a 10 s deadline. After a timeout or a broken connection the `PUT` is sent **once**
  more with the same id and body, which creates or replays (R-N2). An answer, whatever its status, is not retried. No other call of
  this path is retried.
- The service token comes from `src/lib/serviceToken.ts` with scope `desk-tickets.write`, wired when `SERVICE_CLIENT_ID` /
  `SERVICE_CLIENT_SECRET` and `CRM_INTERNAL_URL` or `ACTIVITIES_INTERNAL_URL` are set (today only with `CRM_INTERNAL_URL`; R-N7).
- Not configured (no `ACTIVITIES_INTERNAL_URL`, no credential, or a token refused for scope) → every route that opens or changes a
  ticket answers 503 `desk_unconfigured` and writes nothing. A token that cannot be minted, or is refused after a lost send, is not
  this case (R-T7, "Errors that come from activities-api" above).

### activities-api: changes to user routes for tickets without an author

- `ActivityView`: `author: PersonRef | null`; `FileView.uploadedBy: PersonRef | null` and new `uploadedByGuest: boolean`.
- Consumers: `projects-ui/src/lib/activitiesApi.ts` types. crm-ui's `author` type is unchanged in practice, because a CRM activity
  always has an author (CHECK); crm-ui's types keep `PersonRef`.

### activities-api: `/system/v1/desk-tickets/*` (scope `desk-tickets.write`, sub `system:projects-api`, `aud=SERVICE_AUDIENCE`, one identical 401)

```
GET    /system/v1/desk-tickets?projectId=&state=open|done&cursor=&limit=≤50  → 200 { items: SysTicketSummary[], nextCursor }
GET    /system/v1/desk-tickets/{id}?projectId=                                → 200 SysTicket | 404 ticket_not_found
PUT    /system/v1/desk-tickets/{id}           SysCreate                       → 201 {ticket: SysTicket, uploads: Upload[]} | 200 the same shape (replay) | 409 id_taken
PATCH  /system/v1/desk-tickets/{id}           { projectId, actingGuestId, title?, description? } → 200 SysTicket
POST   /system/v1/desk-tickets/{id}/files     { projectId, actingGuestId, file: FileDecl }        → 201 Upload
POST   /system/v1/desk-tickets/{id}/files/{fileId}/confirm { projectId, actingGuestId }           → 200 SysFile
POST   /system/v1/desk-tickets/{id}/files/{fileId}/upload  { projectId, actingGuestId }           → 200 Upload   (R-B4)
GET    /system/v1/desk-tickets/{id}/files/{fileId}/url?projectId=            → 200 { url, expiresAt }
DELETE /system/v1/desk-tickets/{id}/files/{fileId}  { projectId, actingGuestId }                 → 204
```

```ts
type SysCreate = { projectId: string; projectLabel: string /* for the notification context */;
                   title: string; description?: TipTapDoc | { text: string };   // { text } is the webhook's plain text
                   ownerGuestId: string; assigneeUserId: string; files?: FileDecl[] /* ≤ 10 */ };
type SysTicketSummary = { id: string; title: string; state: "open"|"in_progress"|"done"; createdAt: string; ownerGuestId: string };
type SysFile = { id: string; kind: "image" | "attachment"; name: string; type: string; size: number; uploadedAt: string;
                 uploadedByGuest: boolean };   // R-N3: never FileView, whose uploadedBy names a colleague
type SysTicket = SysTicketSummary & { description: TipTapDoc | null; files: SysFile[] };   // nothing else (AC-4.4)
```

- Every route filters `ticketGuestId IS NOT NULL AND hostId = projectId`. Anything else is 404.
- `PATCH` and every file write require `actingGuestId = ticketGuestId` (403 `owner_only`).
- `PATCH` is one conditional update `WHERE "startedAt" IS NULL AND "completedAt" IS NULL` (409 `ticket_not_open`). Last save wins
  (D47, R-G6). The clean-up of images that left the text (`cleanUpAfterDescription`) then looks only at files a guest uploaded: a
  colleague's picture taken out of the text is not deleted by a guest's save (R-G3).
- **File create, file delete and `confirm` run in one transaction that first takes `SELECT … FOR UPDATE` on the `activity` row
  (R-B3).** Under that lock, in this order: ticket of the project (404), owner (403), open state (409 `ticket_not_open`; not for the `confirm`
  of a declared file, below), the route's own checks, then the bucket, then the row. A colleague's Start waits for the lock, so a refused delete has destroyed
  nothing.
  - create: counts the ticket's files (20) and inserts. The link is signed locally, without a call to the bucket.
  - delete: only files with `uploadedByGuestId IS NOT NULL` (403 `not_uploader`), and 409 `image_in_use` while the description
    shows the image, as today. Then the object, then the row (ADR 20261113). A failed object delete is 503 `storage_unavailable`
    and the row stays.
  - confirm: a pending file is looked up in the bucket (409 `upload_missing`) and marked stored; a stored one answers 200 again.
  - The bucket call has a 4 s limit and the transaction 8 s, both inside projects-api's 10 s, so a slow bucket cannot hold a
    ticket's row.
- **`declaredAtCreate` on the file's row decides, never the request (R-B1).** A pending file whose row says true, on a ticket opened
  less than 1 hour ago, skips the open check in `confirm` and may have a new link from `upload` (R-B4). A file added later needs the
  open state to be confirmed and has no new link. After the hour: 409 `upload_expired`.
- **The description is checked against a closed schema** in `PUT` and `PATCH` (R-B5), § below. The user routes stay as they are.
- `PUT` with an id that exists: a **replay** when that row is a ticket of the same project, with the same owner, no author, the same
  title and description, and every declared file among its own. It answers 200 with new links for the declared files still pending
  inside the hour, writes nothing and notifies nobody (R-N2, R-G4). The assignee and the project's label are not compared. Any
  other existing id, a file id already in use included, is one identical 409 `id_taken`. Two `PUT`s at once: the primary key lets one
  insert, and the other reads the row again and takes this same path.
- `PUT` writes `authorUserId = NULL`, `ticketGuestId = ownerGuestId` and `assigneeUserId`, and `declaredAtCreate = true` on each
  file it declares (R-B1). After commit it announces `task_assigned` with `announceFrom` (`notify.ts`) and the label `{en: "The
  service desk", it: "Il service desk"}`. The actor of a notification is either a person's name, one string used in both bodies as
  before, or such a label in each language (`notificationCopy.ts`, R-T3). `announceTask` is not used: it needs a person's JWT. The
  context is `Project: <projectLabel>` (AC-5.4).
- Storage unconfigured with files declared → 503 `storage_unconfigured`, activities-api's existing code, before any write.
- The webhook plan uses `PUT` (with `{ text }` descriptions and attachments) and `confirm` only.

**The closed description schema (R-B5, `activities-api/src/files/editorDoc.ts`).** Today's `DescriptionSchema` checks the size, NUL
characters, the depth and that the root is a `doc`. It does not check the nodes, and `RichTextView` trusts their shape: a text that is
an object, or a `content` that is not a list, throws while the ticket drawer draws, for every colleague who opens it. On top of
those checks, the system routes accept only what the library's editor produces (TipTap 3.32.1, `RichTextEditor`'s extensions):

| Node | Attributes | Content |
|---|---|---|
| `doc` | none | one or more blocks |
| `paragraph` | none | `text`, `hardBreak` |
| `heading` | `level`: 3 | `text`, `hardBreak` |
| `bulletList` | none | one or more `listItem` |
| `orderedList` | `start`: integer or null; `type`: string or null | one or more `listItem` |
| `taskList` | none | one or more `taskItem` |
| `listItem` | none | a `paragraph`, then blocks |
| `taskItem` | `checked`: boolean | a `paragraph`, then blocks |
| `blockquote` | none | one or more blocks |
| `codeBlock` | `language`: string or null | `text` without marks |
| `horizontalRule` | none | none |
| `image` | `fileId`: UUID; `alt`: string or null | none |
| `hardBreak` | none | none; may carry marks |
| `text` | none; member `text`: string, not empty | none; may carry marks |

The marks are `bold`, `italic`, `strike` and `code`, each `{type}` and nothing else.

A block is any of `paragraph`, `heading`, the three lists, `blockquote`, `codeBlock`, `horizontalRule` and `image`. An unknown node,
mark, attribute or member is 400 `validation_failed` with `field: "description"`, and nothing is written. The same refusal meets
(R-T4):
- an attribute of the table left out: every one is required, and `null` is a value only where the table says so;
- the same mark twice on one node;
- half a surrogate pair in any string, which Postgres cannot store. In a title it is a 400 too;
- a `doc`, `blockquote`, list or item with nothing in it. The portal never sends one (§ UI surface).

A `{ text }` description becomes a document through `textToDoc` first and meets the same checks. A fixture made by the real
editor with every node and mark must pass, so an editor that gains a node fails a test here before it fails a guest.

### notify-api: templates and policy

```ts
// emails.routes.ts: EmailTemplatePolicy gains `keepAddress?: boolean` (absent = kept, as today)
desk_access:       { callers: ["system:projects-api"], keepAddress: false },
desk_sign_in_code: { callers: ["system:projects-api"], keepAddress: false },
// emails.schemas.ts: two members of SendEmailRequestSchema's union, each with its closed `data`
desk_access       data: z.strictObject({ deskName: z.string().min(1).max(200), title: DeskTitle.optional() })
desk_sign_in_code data: z.strictObject({ code: z.string().regex(/^\d{8}$/), validMinutes: z.literal(10), title: DeskTitle.optional() })
// DeskTitle = z.string().min(1).max(120): wide enough for every title projects-api accepts (US-10)
```

- Both are addressed by `to`: neither sets `allowRecipientId`, so a `recipientId` is a 400, as for every other template.
- **Their `to` follows the address shape a desk's list accepts, not zod's email rule (R-T2):** the local part of "Address shape"
  above, the list's domain rule and at most 254 characters, so always exactly one address. zod refuses addresses the list accepts,
  such as `r&d@…` or a domain ending in `.xn--p1ai`, and such a guest would get neither the access email nor a code. Every other
  template keeps zod's rule. The shape is written in both services, so a change to one is a change to both.

- Both templates are in English only (D53, 2026-12-29; they were Italian first, then English): the subjects are "Access to the
  service desk" and "Your sign-in code" (AC-2.4, AC-8.2).
- The link is built by notify-api from its own `DESK_PORTAL_URL`. The caller never sends a URL (ADR 20261117 notify policy).
- `deskName` is escaped and clipped. `title` is escaped and never clipped. It is also the sender name (US-10).
- Idempotency keys: `desk-access:<deskId>:<guestId>:<addedAt epoch ms>` and `desk-code:<codeId>`. No address appears in either.
- notify-api logs only template, caller and status.
- **No `DESK_PORTAL_URL` (R-B7):** a `desk_*` template answers 200 `{status: "skipped", reason: "not_configured"}`, as
  `legal_entity_change` does without its own base URL. No row is written and nothing is sent. notify-api still starts.
- **A failed send (R-N4)** stores and answers `error: "send_failed"` for a `keepAddress: false` template. The provider's text can
  quote the address, so it goes neither to `email_delivery.error`, nor to the log, nor to the caller.
- For the sign-in code, `skipped` and `failed` change nothing in the guest's 202. projects-api logs `desk.sign_in_not_sent` with
  that status only.

### Environment (secrets only in each service's uncommitted dotenv file; `.envrc` holds `op read` references only)

| Service | Variable | Rule |
|---|---|---|
| projects-api | `ACTIVITIES_INTERNAL_URL` | URL of activities-api. **Required at start in production** (R-B7). Elsewhere the desk ticket routes answer 503 `desk_unconfigured` without it. It needs the existing `SERVICE_CLIENT_ID`/`SERVICE_CLIENT_SECRET` pair (R-N7, below) |
| projects-api | `DESK_PORTAL_URL` | Exact origin of the portal, with no path and no final slash. `https`, or `http` only on a loopback host (`localhost`, `127.0.0.1`): `http://localhost:5190` locally. The rule is the same in production, because the compose service runs as production (R-T7). The portal CORS origin. **Required at start in production** |
| projects-api | `DESK_CODE_PEPPER` | **Secret**, ≥ 32 bytes in standard base64 (`openssl rand -base64 32`); the URL-safe alphabet is refused (R-T7). Only in the uncommitted `projects-api/.env` locally. **Required at start in production**. Elsewhere, absence makes sign-in answer 503 `desk_unconfigured` |
| projects-api | `ENABLE_TEST_AUTH` | auth's pattern, new on this service. When `true` and not production, `POST /test/desk-session {email}` mints a guest session for the e2e. Refused at startup in production |
| projects-api | `DESK_DEFAULT_TITLE` | **Optional** (US-10). The default title. Absent, empty or only spaces: "Service desk WellD". A value that breaks the title rule stops the start, naming the variable and the rule, never the value. No other service or app holds it, so there is nothing for env-doctor to compare |
| notify-api | `DESK_PORTAL_URL` | Same value as projects-api's (`SHARED_VARS`). Optional at start: without it a `desk_*` template is `skipped` / `not_configured` (R-B7) |
| desk-portal | `VITE_PROJECTS_API_URL` | Build-time, public. The build fails without it |
| desk-portal | `VITE_PRIVACY_NOTICE_URL` | Build-time, public. The https address of wellD's privacy notice, linked on every page (AC-3.11, R-G10). **Every build fails without a valid https URL**, so no page can go out without the link. `ui:check`, the `dev` tasks and the e2e pass `https://example.invalid/privacy`, and a production build refuses that host. The real address and text come from management (§ Go-live items) |
| auth | `SERVICE_CLIENTS` (edited by a person) | `projects-api` entry gains `emails.send desk-tickets.write`, **after** the auth that knows `desk-tickets.write` is live |

**The credential check in projects-api's `env.ts` (R-N7).** Today `CRM_KEYS` ties the pair to `CRM_INTERNAL_URL`: all three or none.
It becomes:
- `CRM_INTERNAL_URL` or `ACTIVITIES_INTERNAL_URL` set → both `SERVICE_CLIENT_ID` and `SERVICE_CLIENT_SECRET` are required;
- one half of the pair without the other → refused, as today;
- the pair without either of those two URLs → refused, as today.

`NOTIFY_INTERNAL_URL` and `ESTIMAI_INTERNAL_URL` ask for nothing, so a setup that has only one of them still starts, as today.

env-doctor (`tools/env-doctor/manifest.ts` and `templates/production/*.env`):
- `ServiceName` and `ORIGINS` gain `desk-portal` (`https://desk.operai.welld.io`, local `http://localhost:5190`), with its own
  production template. `CORS_REQUIREMENTS` does **not**: the portal's origin never enters projects-api's `ALLOWED_ORIGINS`.
- `SHARED_VARS` gains `DESK_PORTAL_URL` (projects-api, notify-api, equal to the `desk-portal` origin). (`ALLOWED_SIGNUP_DOMAINS` came
  with the base.)
- `SERVICE_CLIENT_LINKS` projects-api `requiredScopes` gains the two scopes.
- `INTERNAL_URL_VARS` gains `ACTIVITIES_INTERNAL_URL` (projects-api → activities-api).
- `PUBLIC_URL_VARS` gains `DESK_PORTAL_URL` (projects-api, notify-api), `VITE_PROJECTS_API_URL` and `VITE_PRIVACY_NOTICE_URL`
  (desk-portal). The last one stays out of the production template until management gives the address: the portal's build is its
  guard.
- `PRODUCTION_REQUIRED_KEYS` projects-api gains `ACTIVITIES_INTERNAL_URL`, `DESK_PORTAL_URL` and `DESK_CODE_PEPPER`, and notify-api
  gains `DESK_PORTAL_URL` (R-B7). Presence only, never a value. They are not in `REQUIRED_KEYS`, because a local setup may leave
  them out.

---

## UI surface

**projects-ui** (loads `operai-ui/docs/building-pages.md` and `design-system.md` first; strings en + `it: typeof en`):
- **Add-guest dialog** (base): an optional **CRM contact** field above the address, a combobox over the contacts read when the
  dialog opens. Choosing one reads it and fills name and address, both still editable; without an address, the name is filled and
  the address field says the CRM holds none. No contacts, or contacts that could not be read: a line says so and the two typed
  fields work as today. Contacts are kept in memory only.
  - **Enter and Escape in that field (R-G14).** The library's `Combobox` keeps Enter to itself only when an option is highlighted.
    With text typed and nothing highlighted, Enter would submit the dialog. `GuestContactField` therefore always stops Enter's
    default action in its field. Escape with the list open closes the list and not the dialog, which the library already does;
    with the list closed it closes the dialog, as in every dialog.
- **Desk card** (base): after Add, the `accessEmail` result; on `failed`, "the access email could not be sent; remove and add
  again to retry".
- **Desk card, Title section** (US-10, design W5): the title guests see, with **Change** for a manager.
- **TaskDrawer** on a ticket:
  - a note: "The desk's guests see this ticket's title, description and files";
  - a ticket without an author shows its owner and no author; an attachment a guest uploaded shows "From a guest" after its size,
    through `AttachmentItem.note` (R-G7), not a colleague. A picture inside the text carries no such mark: only a row of the
    attachment list has a note (R-T16).

**desk-portal** (`desk-portal/`, port 5190):
- `/sign-in` (email → code, same message whatever the address, A21).
- `/` redirect to the first desk, or a "No access to any desk" page on 403 `no_desk` (AC-3.9). That page shows no address: the
  refusal carries none, so the header has one only if the portal already held it, never after a reload (R-T18).
- `/d/$deskId?state=open|done` (desk switcher in the header, AC-3.8, AC-4.2).
- `/d/$deskId/new` (title, rich-text description with images, attachments).
- `/d/$deskId/t/$ticketId` (read; Edit when `editable`); an owner `{kind:"former"}` reads "Former guest", and `{kind:"unknown"}`
  reads "Owner could not be read" / "Impossibile leggere il titolare", projects-ui's words (R-A1).
- Sign out.
- Every string is en/it.
- No Operai chrome and no link into Operai (AC-3.10).
- **The frame of every page (AC-3.11, R-G10).** The header shows the title, not translated: the desk's on a desk's pages, else the
  default (US-10, § The title guests see). The footer links
  "Privacy notice" / "Informativa sulla privacy" to `VITE_PRIVACY_NOTICE_URL`, in a new tab, `rel="noreferrer"`. `PortalFrame` is the
  root route's component, so the sign-in, no-access, not-found and error pages have it too.
- **New ticket is offered only when the desk's `acceptsTickets` is true (R-G2).** The server still refuses by itself.
- **Edit offers Remove only on a file whose `removable` is true (R-G3).** On the others it is absent, not disabled.
- **Uploads** go one at a time. A link that is about to run out, or that the bucket refused, is renewed (R-B4). A file added in Edit
  has no renewal: the portal declares it again under a new id.
- **404 `desk_not_found`** on any request: `/me` is read again before a page is chosen (R-N8). The page chosen replaces an open form
  too: when a desk closes to the guest, what they typed for it is lost (R-T20). A session that ended (401) and a project that closed
  (`project_not_open`) keep the form and its text.
- **A picture taken out of the text (R-T4).** The library (`mapImageFileIds`, `withoutLocalImages`, `commitDeferredFiles`) leaves an
  empty container where the picture was the only thing in a quote or in the whole document, and activities-api refuses it. The portal
  drops such containers before it sends. When no block is left, a creation leaves `description` out, and an edit that changed the
  description sends one empty paragraph, since leaving the member out would keep the old text.
- **Inputs are 16 px on touch screens (R-G11):** one rule in the portal's sheet, `@media (pointer: coarse)`, over inputs, selects,
  text areas and the editor, so iOS does not zoom. The library's sizes do not change.
- **No placeholder in the editor (R-G13):** it would keep the old language after a switch.

**operai-ui** (each member is optional; without it, today's look):

```ts
type AttachmentItem = { /* as today */ note?: string /* after the size, e.g. "From a guest" (R-G7) */;
                        removable?: boolean /* false: no remove button on this item; absent = true (R-G3) */ };
type DeferredFile   = { /* as today */ removable?: boolean /* RichTextFilesField passes it to its list (R-G3) */ };
type RichTextEditorProps     = { /* as today */ injectStyles?: boolean /* absent = true (R-G8) */ };
type RichTextFilesFieldProps = { /* as today */ injectStyles?: boolean };
```

- `Menu` (R-G12): a list taller than the room on both sides opens on the side with more room, is limited to that room and scrolls
  inside. `placeMenu` returns that height. A list that fits is placed exactly as today, so the shell's menus do not change. The
  arrow keys reach the last desk, because focus scrolls it into view.
- An older live shell ignores `note` and `removable`: the ticket drawer works, without the words "From a guest", until the shell is
  rebuilt.

---

## The title guests see (US-10)

Added on 2026-12-23 (D50, D51, A28 to A32; AC-10.1 to AC-10.11, and AC-2.4, AC-3.11, AC-8.2 as changed). It changes code that is
built: the fixed name "Service desk by wellD" (T17, T27) becomes a title. This section is complete in itself. Looks, words and
states are `design.md` (W5 and § Which title, when).

### In short

- A desk may have a title of its own, in one new nullable column of projects-api. A project manager sets it in the Desk card.
- The **default title** is known to projects-api only. The portal asks projects-api for it. notify-api is given the title with each
  email.
- A desk's own title leaves projects-api by three ways only: the desk's routes for colleagues, `/me` and `verify` for a guest
  listed on that active desk, and the access email.
- No new service, no new push, no variable that must be set.

### Where the default title lives

**In projects-api, in the optional variable `DESK_DEFAULT_TITLE`, and nowhere else.** `src/lib/env.ts` passes it through the title rule
below. Absent, empty or only spaces gives "Service desk WellD"; a value the rule refuses stops the start (A28). It is not one of the
`PRODUCTION_DESK_KEYS`, so what is deployed today keeps starting without it.

- **The portal asks for it:** `GET /portal/v1/title`, the only new route. It needs no session, reads no database, and answers the
  same constant to everyone. The portal asks at start, at the same time as `/me`. The sign-in page can only appear after `/me` has
  answered, so the title is normally there by then and the question adds no wait of its own.
- **notify-api is told it** in the `data` of the code email, and in that of the access email when the desk has no title of its own.
- **"Service desk WellD" is also written, as a last resort, in the portal** (`desk-portal/src/lib/title.ts`, and `<title>` of `index.html`)
  **and in notify-api** (for a caller that sends no title). These are constants of the spec, not settings. On a deployment that sets
  no default, every place shows the same words in every case.
- **What remains (R28).** On a deployment that does set another default, the portal shows "Service desk WellD" while projects-api
  cannot be reached, and in the browser tab until the first answer. Nobody sets one today.

*Rejected:*
- **A build variable of the portal, held equal to the server's by env-doctor** (what the design assumed). Two settings, in Vercel and
  in Railway, changed at different moments: until both are changed and the portal rebuilt, the sign-in page and the email it sends
  show different names, and nothing fails. env-doctor sees it only when a person runs it on real values; CI reads only templates. It
  would close R28, and it can be added later without changing anything here.
- **The default title inside the refusals of `/me`.** It would need no route, but it puts a changing member in answers that are
  compared byte for byte, and a `/me` that fails would leave the portal without it.
- **A column with the default written on each desk.** A changed setting would not reach the desks that have no title of their own.

### The title rule (`projects-api/src/desk/deskTitle.ts`)

```ts
export const BUILT_IN_TITLE = "Service desk WellD";
export const TITLE_MAX = 60;                                   // Unicode code points: [...text].length
const REFUSED = /[\p{Cc}\p{Cs}\u2028\u2029]/u;                 // tested on the raw value, before trimming
const SEEN = /[^\p{Default_Ignorable_Code_Point}\p{Cf}\p{White_Space}\u2800]/u;   // at least one character that can be seen (D52)
/** `title: null` = none (empty, or nothing in it can be seen). */
export function parseDeskTitle(raw: string):
  | { ok: true; title: string | null }
  | { ok: false; reason: "character" | "too_long" };
```

In this order: a refused character anywhere, then `trim()`, then a title in which nothing can be seen is "none", the empty one included, then the count. One function serves the setting and
`PATCH`. Nothing is cut, replaced or normalised.

- **Which control characters.** All of Unicode's (`Cc`): `\x00` to `\x1f`, `\x7f`, **and `\x80` to `\x9f`**, with U+2028 and U+2029.
  AC-10.4 says "a line break or another control character", and three of these are line breaks (U+0085, U+2028, U+2029). A guest's
  name lets them through today; that is not changed here. Half a surrogate pair (`Cs`) is no character and cannot be stored.
- **What counts as 60.** Code points, not `.length`. `.length` counts an emoji twice, so a title of 60 emoji would be refused against
  AC-10.4. Postgres's `char_length` counts the same way. A30 takes from a guest's name the trimming and the control characters; its
  120 is counted by `.length`, and stays so.
- **Characters that reverse the reading direction** (U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069) are accepted and
  stored, since AC-10.4 accepts "any other characters". The portal and the Desk card isolate the title with `<bdi>`. **The two emails
  leave them out**, in all three places: a mail program shows the address right after the sender's name, and an unclosed override
  would show it reversed. They have no shape of their own, so no visible character is lost. Only these are left out:
  `stripControlsAndBidi`, used for the desk's name, removes every format character and would split joined emoji.
- **A title in which nothing can be seen** (a zero-width space, a soft hyphen, direction marks, a Hangul filler, a blank Braille
  cell, spaces, alone or together) is "none", as the empty one is (D52, AC-10.3): it would leave the header blank. One visible
  character is enough to keep the title exactly as typed, its invisible ones included, so a joined emoji stays whole. The rule comes
  before the count, so sixty-one invisible characters are "none" and not "too long". The Desk card holds the same rule
  (`projects-ui/src/lib/desk.ts`), and the two are tested on the same cases.

### Data (`projects-api`, migration `20261223140000_service_desk_title`)

```sql
ALTER TABLE "service_desk" ADD COLUMN "title" TEXT;                          -- NULL: no title of its own
ALTER TABLE "service_desk" ADD CONSTRAINT "service_desk_title_length"
  CHECK ("title" IS NULL OR char_length("title") BETWEEN 1 AND 60);
```

`ServiceDesk` in `schema.prisma` gains `title String?`. No row is rewritten and no title is made up for an existing desk. The code
before it does not notice the column, so a rollback of projects-api needs nothing and loses no title. `migration.purchaseOrder.test.ts`
lists the migrations and changes with it. *Rejected:* the empty string for "none", which would be a second way to say it.

### Contracts

**Colleagues (projects-api, user JWT):**

```
GET   /projects/{id}/desk      → DeskView
POST  /projects/{id}/desk      unchanged; a `title` member is 400 validation_failed (A29)
PATCH /projects/{id}/desk      {active?, defaultAssigneeId?, title?: string | null}  + If-Match → 200 DeskView + ETag

DeskView gains:  title: string | null     // the desk's own; null = none
                 defaultTitle: string     // the deployment's; what guests see while `title` is null
```

- `title` as `null`, `""` or only spaces removes the desk's title. At least one member must be present, as today.
- Refused title: 400 `validation_failed` with `field: "title"`, the title not repeated in the answer. Nothing is written.
- Everything else is the desk's `PATCH` as it is: 403 `forbidden` / `out_of_scope`, 404, 428 without `If-Match`, 409
  `project_not_open` before 409 `version_conflict`, the state checked again under `lockProjectOpen`, `version` one higher.
- **`deactivationOnly` in `desk.routes.ts` must also ask that `title` is absent.** Today it reads `active === false` and no
  `defaultAssigneeId`; left so, `{active: false, title: "x"}` would change the title on a closed project, against AC-10.6.
- A deactivated desk of an open project takes a title. Activation, deactivation and reactivation do not touch it.

**Guests (projects-api, `/portal/v1/*`):**

```
GET /portal/v1/title  → 200 {title: string}          no session; the default title, always; no-store, the portal's CORS
PortalDesk gains        title: string                 in GET /me and POST /sign-in/verify: the desk's own, else the default
```

`guestDeskRows` (`src/desk/portal/desks.ts`) is the one place that reads a desk for a guest. It already reads only current entries on
active desks, so AC-10.11's last sentence holds by its query. The project's name stays in `name`. No other portal route answers a title.

**notify-api, `POST /system/emails`:** `data` of `desk_access` is `{deskName, title?}` and of `desk_sign_in_code` `{code, validMinutes, title?}`.
`title` is a string of 1 to 120 UTF-16 units: enough for every title projects-api accepts, so notify-api never refuses one, and still
bounded. projects-api always sends it. Absent: "Service desk WellD".

- **Access email:** the title comes from the `UPDATE … RETURNING` that ends the add's transaction (`desk.guests.ts` selects `version`
  there today, and now `title` too). The desk's row is locked at that moment, so the email carries the title the desk has when it is
  sent (AC-10.8), not the one read before the lock. A later change sends nothing.
- **Code email:** `requestCode` sends the default. It knows the guest and no desk, and stays so (AC-10.9).
- Both emails: header, footer and sender name show the title once each, whole, escaped, not translated. `EmailFrame.brand` carries it.
  With a `brand`, the header cell and the brand line let a long word break. `DESK_BRAND` becomes the last-resort constant.
- The title is written in no log line and no key of notify-api.

### The sender name (`notify-api/src/channels/senderName.ts`, D50)

Today `sendEmail` posts `from: env.RESEND_FROM`, which may be `address` or `Name <address>`. `EmailSendInput` and `SendEmailInput` gain an
optional `senderName`, set by the route for the two `desk_*` templates only. Absent: `from` is `RESEND_FROM`, byte for byte, as for every
other email. Present:

1. **The address** is what stands between the last `<` and a final `>` of `RESEND_FROM`, else the whole value, trimmed. A name already in
   the setting is dropped. If that is not exactly one address, `RESEND_FROM` is used unchanged, with one log line that does not hold it:
   a setting that works today must not stop working.
2. **The name** loses every control character and line separator (the receiver does not rely on the sender's rule) and the direction
   characters above. Then five characters are replaced by their full-width twins: `"` ＂, `\` ＼, `<` ＜, `>` ＞, `@` ＠, and
   an `=` that stands before a `?` becomes `＝`: `=?utf-8?q?…?=` is mail's own way of writing hidden text, and a mail program that decodes
   it could show a false address or a reversed name (found while building T28, 2026-12-23). An empty name
   gives the address alone.
3. **The result** is `Name <address>` when the name is only letters, digits and spaces (the form Resend documents; the default title is
   one), else `"Name" <address>`.

**Why no title can change the address or add a recipient or a header.** After step 2 the name holds no line break, no quote, no
backslash, no angle bracket and no at sign. So the whole string has exactly one `@`, one `<` and one
`>`, all from notify-api's own setting, and quotes only at its two ends. Whatever way a reader splits it, also at a comma inside the
quotes, there is no second address to find. The recipient is another member of the JSON body and is not built from the title. Tried on
300 000 random hostile titles on 2026-12-23: none broke it; the same property is a test.

*Rejected:*
- **Escaping with backslashes, as the mail standard has it.** The safety would rest on how Resend reads them, which it does not
  document, and a `from` it refuses would silently stop every access email of that desk.
- **Encoding the name ourselves (`=?UTF-8?…?=`).** If Resend encodes too, guests read the code instead of the name.
- **Refusing these characters when the title is saved.** AC-10.4 accepts them.
- **A sender name any caller may send.** Then every service with `emails.send` could mail under any name.

The replacements are seen only in the sender name; pages, header and footer show the title as written. AC-10.3 says "shown as
written" without an exception for a sender name, so this is a reading of it, reported as such.

### The portal

- `SessionProvider` asks `/title` with the first `/me`, and again with each later `/me` until it has been answered once. A failure, a 404
  (an older projects-api) or 5 s without an answer gives the last-resort constant. While it is not yet known, the header is empty (design)
  and the tab keeps what `index.html` has. Nothing is stored in the browser.
- `DeskShell`, once it has found the desk in `/me`, tells the frame that desk's title, and takes it back when it leaves the page (in a layout
  effect, so no page is painted with the wrong one). `PortalFrame` and `useTabTitle` read it from there. So only a desk page that is
  really shown can show a desk's title: not an address, not a "not found" under `/d/{id}/…`, not "desk not available".
- While a page restored by Back or Forward asks `/me` again (`checking`), the header is empty and the tab has the default.
- Signing in again over a form (S8) leaves the page mounted, so its title stays.
- `/me` is read on entering each desk page, as built (`DeskShell`). Two more reads are needed for AC-10.10: on the change between **Not
  done** and **Done** (`DeskPage`) and on **Edit** (`TicketPage`), which stay on the same page. A read never unmounts a form.
- A desk without `title` in the answer (an older projects-api) shows the default.
- `frame.product` leaves both string catalogs. The title is text: `<bdi>`, never HTML, never a link.

### When the two sides are not the same version

One push deploys the services in no fixed order. No guest exists before the whole service desk is out (D40), so each row is a matter of
minutes, seen by nobody outside.

| New | Still old | What happens |
|---|---|---|
| notify-api | projects-api | no `title` in `data`: both emails say "Service desk WellD" |
| projects-api | notify-api | `title` is an unknown member: 400. The access email is `failed` and the card says so; a code is not sent (`desk.sign_in_not_sent`). See R27 for a later rollback of notify-api alone |
| projects-api | projects-ui, portal | they ignore the new members; the portal shows the old fixed name |
| projects-ui | projects-api | no `defaultTitle`: no Title section, the rest of the card as today |
| portal | projects-api | `/title` is 404 and desks have no `title`: "Service desk WellD" everywhere |

`title` is optional in notify-api for the first row and for a rollback of projects-api. *Rejected:* requiring it, which would turn that
rollback into "nobody can sign in".

### What proves AC-10.11

- **`projects-api/src/desk/portal/portal.title.test.ts`.** Desks are given a title found nowhere else. The test takes every
  `/portal/v1/*` route from the assembled app, not from a list, and fails if one has no case, so a later route cannot be forgotten. Each
  is called with no cookie, a made-up one, an expired session, a signed-out session, the session of an erased guest and that of a guest
  removed from the only desk. No status, body or header holds the title. `sign-in/code` for a listed, an unlisted and an over-limit
  address, and `verify` with a wrong code, answer the same bytes as before the desk had a title.
- **Same file, signed in.** A guest of desk A meets desk B's title in no answer, on any route, with B's id in the path; nor that of a
  deactivated desk, nor of a desk they were removed from.
- **Same file, the emails.** The `data` the fake notify-api receives for a code never holds a desk's title, also when the guest's only
  desk has one; that for desk A's access email holds A's only.
- **`desk-portal/src/router.test.tsx`.** Signed out, at the address of every desk page, the header and `document.title` hold the default.
  After a sign-out and on a restored page, the title of the desk just left is in neither. `boundaries.test.ts` already holds that only
  the language is stored.

### How the design fits

The plan meets what `design.md` asks of it (its § Gaps), with these differences, for the designer to take over. Neither the copy nor a
screen changes:

1. The default title is not a build setting: the portal asks `/portal/v1/title`. So "default, at once" on the sign-in page means "as soon
   as `/title` has answered, and the built-in title if it does not", and `index.html` has the built-in title.
2. The dialog counts characters, not `.length`: 60 emoji fit, and `{n}` is that count. "As for a guest's name today" is true of the
   control characters and the trimming only, and the dialog refuses `\x80` to `\x9f`, U+2028 and U+2029 as well.
3. A page that breaks while drawing shows the default title, since the desk page is gone (AC-10.9), not what the header had.
4. The emails leave out the direction characters.

### Built on, and what changes in it

T17 (frame, tab), T18 (`/me`, desks), T21 (Edit), T27 (`brand`), T8 and T9 (`PortalDesk`, code and access emails), T15 (Desk card). T12's
routes answer no title and do not change; the AC-10.11 test calls them.

---

## Test strategy

**Scratch databases, never the dev ones.**
- projects-api forces `projects_test` (`src/test-support/env.ts`).
- activities-api forces `activities_test`.
- notify-api has **no** guard. Its tests run only with `DATABASE_URL` pointed at a scratch database named `notify_test` on the local
  compose Postgres (port 5435, the compose file's own local user), migrated first. Pointing it is not enough: 14 of its test files
  load the service's dotenv file with `override: true`, so a value there wins. The suite runs with `bun --no-env-file` and a preload
  that turns `dotenv` off and refuses any other database (R-T2).
- auth runs the same way against a scratch database named `auth_test`.
- A root `bun test <filter>` is never used.
- Every DB-backed test file in the four services that this plan adds asserts at load that the database name ends in `_test` (a
  small guard added where missing).
- The e2e runs against the dev stack, as every journey in `shell/e2e` does, and creates its own projects, desks and guests with
  `E2E …` names.

**Levels:**
- **unit:** pure functions (code/HMAC, limiter keys).
- **integration:** Hono app + real Postgres `_test` + stubbed peers.
  - projects-api stubs activities-api, notify-api and auth with in-process fakes that record calls.
  - activities-api uses the existing host stub with a projects host answering `related` guest.
- **contract:** the existing shared copies stay green in `scripts/check-shared-copies.ts`. This plan registers none (R-N6).
- **component:** vitest + Testing Library in projects-ui and desk-portal.
- **e2e:** `shell/e2e/desk-portal.spec.ts` covers the portal, served by `build && preview` on 5190 and signed in through
  `POST /test/desk-session`.
- **Not in the e2e:** the code email itself. It is proven at integration level, where the fake notify captures the code.
- **Fixtures for later plans' states.** An erased guest is a fixture row with `email = NULL, erasedAt = now()` (base columns).
  A ticket an external application opened is one opened through `openDeskTicket` with no session: D24 records no application, so
  it is indistinguishable from a webhook ticket.

| AC | Level | Test file : what proves it |
|---|---|---|
| AC-1.7 | integration | `portal.gate.test.ts`: deactivate → next desk request 404 `desk_not_found`, `/me` 403 `no_desk` when last |
| AC-2.4 | integration | `desk.guests.test.ts`: fake notify receives `desk_access` with `deskName`, `to`, no URL in data; answer `accessEmail` `sent` / `failed` / `skipped`, `skipped` also when notify answers `not_configured` (R-B7); `data.title` is the desk's title or the default (AC-10.8); a re-opened entry gets it again; inactive desk (409) and reactivation send nothing; `notify-api/src/system/emails.desk.test.ts`: body holds the desk's name, the title, IT and EN, link from `DESK_PORTAL_URL` |
| AC-2.5 | integration | `portal.gate.test.ts`: remove entry → next desk request 404 |
| base AC-1.10 (D39) | integration + component | `desk.guests.test.ts`, `it.each` over `closed` and `cancelled`: remove → 200, `removedAt` set, version bumped; add still 409 `project_not_open`; `DeskGuests.test.tsx`: Remove offered on a closed project, Add not |
| AC-2.6 | integration | `portal.gate.test.ts`: guest on desks A and B, removed from A → B still 200 |
| AC-2.8 | integration | `portal.gate.test.ts`: remove then add back → same guest id, own tickets `mine: true` again |
| AC-2.10 | integration + component + e2e | `desk.contacts.test.ts`: list has the company's non-archived contacts with id, name, job title only (key-set); one contact answers name and address, `null` without one; `DeskGuests.test.tsx`: choosing fills both fields, no address → name and message; `service-desk.spec.ts`: a guest added from a contact |
| AC-2.11 | component + integration | `DeskGuests.test.tsx`: fields edited after a choice, the request carries the edited values and no contact id; `desk.guests.test.ts`: the body stays strict, a `contactId` member → 400 (AC-2.2, AC-2.3 and AC-2.4 rows unchanged) |
| AC-2.12 | integration + component | `desk.contacts.test.ts`: CRM down → 503 `crm_unavailable` while the add answers 201 with no CRM call; `DeskGuests.test.tsx`: empty and failed reads leave the typed form working |
| AC-2.13 | integration | `desk.contacts.test.ts`: other company's, companyless, archived and unknown contact → byte-identical 404, no company in any request; a reader and another entity's manager → 403 with no CRM call; closed project and inactive desk → 409; `src/matrix.test.ts` gains both routes |
| AC-2.14 | integration | `desk.contacts.test.ts`: contact changed, then gone, in the fake CRM → `GET desk` unchanged, no CRM call |
| AC-6.7 | e2e + integration | `desk-portal.spec.ts`: colleague starts the ticket, guest reload shows "In progress"; `deskTickets.routes.test.ts`: state derived |
| AC-6.8 | integration | `portal.tickets.test.ts`: deleted ticket → 404 identical to nonexistent, absent from list |
| AC-3.1 | integration | `portal.signIn.test.ts`: listed on active desk → fake notify gets `desk_sign_in_code` with 8 digits; the same on a desk deactivated then reactivated (the base's AC-1.9, guest side) |
| AC-3.2 | integration | `portal.signIn.test.ts`: unlisted, only-inactive, erased (fixture) and over-limit addresses → identical status, headers (minus Date) and body, no send, elapsed ≥ floor; 700 requests for unlisted addresses from many sources, then a listed one → its code is sent; a guest over 3 / 10 min → no new send and the last code still signs in |
| AC-3.3 | integration | `portal.signIn.test.ts`: verify twice with the same code → second 401 identical body; concurrent double verify → one session |
| AC-3.4 | integration | `portal.signIn.test.ts`: clock + 10 min 1 s → 401 |
| AC-3.5 | integration | `portal.signIn.test.ts`: 5 wrong then the right code → 401; new code works |
| AC-3.6 | integration | `portal.session.test.ts`: clock + 24 h → 401 `sign_in_required`; activity does not extend |
| AC-3.7 | integration + e2e | `portal.session.test.ts`: sign-out → row gone, same cookie 401; `desk-portal.spec.ts`: sign out |
| AC-3.8 | integration + e2e | `portal.session.test.ts`: `/me` lists both desks, a reactivated one included (the base's AC-1.9, guest side); `desk-portal.spec.ts`: switch desk without signing in |
| AC-3.9 | integration + component | `portal.gate.test.ts`: last desk removed → `/me` 403 `no_desk`; `desk-portal/src/pages/NoAccessPage.test.tsx` |
| AC-3.10 | integration + e2e | `portal.signIn.test.ts`: auth fake receives no call during sign-in; `desk-portal.spec.ts`: guest session cookie gives 401 on shell routes and an Operai API (`/projects`), and no shell URL is reached |
| AC-3.11 | component + e2e | `desk-portal/src/router.test.tsx`, `it.each` over every route of the route tree, signed in and signed out, plus the no-access, not-found, loading and failed states: the title that AC-10.7 or AC-10.9 asks for (the header holds none only while it is not yet known, design § Which title, when) and one link whose address is `VITE_PRIVACY_NOTICE_URL`, in en and it (a route added without a case fails the test); `desk-portal/src/buildConfig.test.ts`: a build without the variable, with a non-https one, or a production build with the placeholder host fails; `desk-portal.spec.ts`: the title and the link on the sign-in page and on a ticket |
| AC-4.1 | integration + e2e | `portal.tickets.test.ts`: tickets of the guest, another guest, a colleague (base AC-6.5) and one opened through `openDeskTicket` without a session (as the webhook does) all listed with title, state, openedAt; `desk-portal.spec.ts` |
| AC-4.2 | integration | `portal.tickets.test.ts` + `deskTickets.routes.test.ts`: `state=open` returns open + in_progress, `state=done` done only |
| AC-4.3 | integration | `portal.tickets.test.ts`: GET one has title, description, files, state, owner, openedAt; owner is `former` only for an erased guest (fixture) and `unknown` when no entry is found (R-A1) |
| AC-4.4 | integration | `deskTickets.routes.test.ts`: key-set test of `SysTicket` and `SysFile` (no assignee, participants, due, blockers, startedBy, and no uploader but `uploadedByGuest`, R-N3); internal task id → 404; `portal.tickets.test.ts`: key-set of `PortalTicket` |
| AC-4.5 | integration | `portal.tickets.test.ts`: ticket of a desk not mine vs nonexistent id → byte-identical 404 |
| AC-5.1 | integration + e2e | `portal.tickets.test.ts`: create with description image and attachment → activities PUT with owner; `deskTickets.routes.test.ts`: row has `ticketGuestId`, null author, open; a ticket started by a colleague before its declared file is confirmed: that confirm is still 200 (R-B1); `desk-portal.spec.ts`: new ticket with a picture in the text and an attachment |
| AC-5.2 | integration | `portal.tickets.test.ts`: missing or blank title → 400, no activities call |
| AC-5.3 | integration | `portal.tickets.test.ts`: `assigneeUserId`/`dueDate`/`participants`/`blockers` members → 400, no call |
| AC-5.4 | integration | `deskTickets.routes.test.ts`: PUT → `task_assigned` to the assignee, actor "The service desk"/"Il service desk", no guest data in the payload; `projects-api/src/desk/desk.tickets.test.ts`: PATCH the default assignee, then a portal create → the new assignee in the activities PUT, an earlier ticket untouched (the base's AC-1.5, "opened afterwards" half); a stored assignee who left the project still receives it (P9) |
| AC-5.5 | integration | `deskTickets.routes.test.ts` + `portal.tickets.test.ts`: owner PATCH title/description, add/remove file while open → saved; two saves of one ticket → the second stands (D47) |
| AC-5.6 | integration | `deskTickets.routes.test.ts`: started or done → 409 `ticket_not_open`, row unchanged; race: start committed between read and update → 409. **Files (R-B3):** a Start committed while the delete waits for the row → 409, and the fake bucket got **no** delete; the same for add, 409 and no row; confirm of a file **added later** after the start → 409, whatever the body says (R-B1) |
| AC-5.7 | integration | `deskTickets.routes.test.ts`: other guest → 403 `owner_only`, unchanged, on `PATCH` and on each file route, the new link included |
| AC-5.8 | integration | `portal.routes.test.ts`: route table has no state route; PATCH with `state`/`completed` → 400 |
| AC-5.9 | integration | `portal.tickets.test.ts`: project closed → list and get 200 |
| AC-5.10 | integration | `portal.tickets.test.ts`: project closed/cancelled → create, PATCH, each file route 409 `project_not_open` with no `state` member, no activities call |
| AC-8.1 | component | `desk-portal/src/strings/strings.test.ts` and `projects-ui/src/strings/*.test.ts`: `catalogGaps` empty, no hardcoded copy in `.tsx`. The webhook and erasure plans keep the same projects-ui test green for their screens |
| AC-8.2 | integration | `notify-api/src/system/emails.desk.test.ts`: both templates are in English only in subject, preview line, body and footer, with `<html lang="en">` and no Italian word, and one title (once in the header, once in the footer) |
| AC-10.1 | unit + integration + component | `projects-api/src/lib/env.test.ts`: `DESK_DEFAULT_TITLE` absent, empty and only spaces → exactly "Service desk WellD", and the service starts in production without it; 61 characters, a tab, a line break → refused naming the variable, the value not echoed; `portal.title.test.ts` with another default set: it is what `/portal/v1/title`, `/me`, `DeskView.defaultTitle` and both emails' `data.title` carry; `desk-portal/src/router.test.tsx`: `/title` answers another default → the sign-in page and its tab show it |
| AC-10.2 | integration + component | `projects-api/src/desk/desk.title.test.ts`: a new desk answers `title: null` and `defaultTitle`; `title` in the activation body → 400; `PATCH` sets, changes, empties; `projects-ui/src/components/DeskCard.title.test.tsx`: "Title" / "Titolo", the default and its line while the desk has none, own title without it, `null` sent for an emptied field |
| AC-10.3 | unit + integration + component + e2e | `projects-api/src/desk/deskTitle.test.ts`: outer spaces go before the count (60 characters between spaces accepted), empty and only spaces → none; `desk.title.test.ts`: `"  "` and `null` both read back as `null`, inner spaces, case and accents kept; `router.test.tsx`: the same title in en and it, whole in the page's text; `desk-portal.spec.ts`: a 60-character unbroken title at 320 px is whole and the page has no sideways scroll |
| AC-10.4 | unit + integration + component | `deskTitle.test.ts`: 60 and 61 characters, 60 emoji accepted, each of `\n`, `\r`, `\t`, NUL, DEL, U+0085, U+2028 refused at the start, middle and end; `desk.title.test.ts`: each refusal is 400 `validation_failed` with `field: "title"`, and title and version are unchanged; `DeskCard.title.test.tsx`: 61 characters pasted stay whole in the field, the reason is shown, nothing is sent; markup: `emails.desk.test.ts` and `router.test.tsx` with `<b>x</b> https://x.test` → text, no element and no link; sender: `notify-api/src/channels/senderName.test.ts` (below) |
| AC-10.5 | integration + component | `desk.title.test.ts`: a reader reads the title; their `PATCH` and that of another entity's manager → 403, nothing changed; a stale `If-Match` → 409 `version_conflict`, none → 428, nothing changed; `DeskCard.title.test.tsx`: a reader sees the title and no **Change**; a stale card closes the dialog and says so |
| AC-10.6 | integration + component | `desk.title.test.ts`, `it.each` over `closed` and `cancelled`: set, change, empty, and `{active: false, title}` together → 409 `project_not_open`, nothing changed; a project closed between read and write → the same; deactivated desk of an open project → 200; deactivate and reactivate keep the title; `DeskCard.title.test.tsx`: **Change** unavailable on a closed project, available on a deactivated desk |
| AC-10.7 | integration + component | `portal.title.test.ts`: `/me` and `verify` answer each desk's `title` and `name`; `router.test.tsx`: on every desk route the header and `document.title` hold the desk's title, the h1 and the desk menu the project's name; moving to the other desk changes both |
| AC-10.8 | integration + unit | `desk.guests.test.ts`: `data.title` is the title at the time of the add: changed just before → the new one; none → the default; a `PATCH` of the title calls notify-api zero times; `emails.desk.test.ts`: header, footer and sender name; `email.channel.resend.test.ts`: the real client posts the title as the name in `from`, the address of `RESEND_FROM` byte for byte, `to` unchanged; without a sender name `from` is `RESEND_FROM` unchanged |
| AC-10.9 | integration + component | `portal.signIn.test.ts`: a guest whose only desk has a title gets a code email with the default as `data.title`; `emails.desk.test.ts`: the code email's sender name, header and footer; `router.test.tsx`: sign-in (email and code step), no access, desk not available, not found (also under a desk's address), `/me` failed → the default, with a titled desk in `/me` where there is one |
| AC-10.10 | component + e2e | `DeskPage.test.tsx`, `TicketPage.test.tsx`: `/me` is read again on entering each page of a desk, on **Not done** / **Done** and on **Edit**, and the header follows; `editTicket.test.tsx`: a new title arriving over an open form keeps the text and the chosen files; `desk-portal.spec.ts`: title changed in the Desk card → the guest reloads, sees it and is still signed in |
| AC-10.11 | integration + component | `portal.title.test.ts` and `router.test.tsx`, § What proves AC-10.11 |

**Mapped: 51 / 51** (plus the base's amended AC-1.10). Every AC has at least one test that can fail.

Further checks:
- The base's AC-6.4 matrix (`activities-api/src/activities/rules.ticket.test.ts`) gains a ticket with a **null author**, opened
  through the system PUT: the same answers as on a task.
- **Description size (R-B2):** a description of just under 128 KiB is saved by create and by `PATCH`, in `portal.tickets.test.ts`
  through the real `src/index.ts` cap and in `deskTickets.routes.test.ts` through activities-api's. A body over 192 KiB is 413 in
  both.
- **Upload links (R-B4)**, `deskTickets.routes.test.ts`: a pending declared file gets a link with the same key, type and size limit;
  a stored one 409 `already_stored`; at 1 h 1 s 409 `upload_expired`; a file added later 404; `desk-portal` component test: a link
  the bucket refused is renewed once and the upload completes.
- **Closed description (R-B5)**, `editorDoc.test.ts`: a `text` that is an object, a `content` that is not a list, an unknown node,
  mark, attribute and member, an attribute left out, a mark twice, half a surrogate pair and an empty container (R-T4) → 400 and
  nothing written; a document the real editor made with every node and mark → accepted. The
  fixture is produced by `operai-ui`'s editor in its own test, and committed.
- **Write limits (R-B6)**, `portal.limits.test.ts`: the 21st creation in an hour → 429 with `Retry-After` and no activities call; 6
  creations of 10 files, then one file more → 429; a refused creation spends neither window; another guest is not affected; the
  limits hold across two desks of one guest.
- **Writes at the same time (R-S1)**, `portal.limits.test.ts`: with three writes of a guest waiting on activities-api, the fourth, on
  any write route and any desk, is 429 with `Retry-After: 1` and no activities call; another guest is not affected; each place comes
  back after an answer, a refusal, an error and a deadline.
- **Same ticket id (R-N1, R-N2, R-G4)**, `portal.tickets.test.ts` and `deskTickets.routes.test.ts`: the fake activities-api stores the
  ticket and drops the answer → one ticket, one `task_assigned`, 200; the same id with another title → 409 `id_taken`; an id of an
  internal task or of another guest's ticket → the same 409, byte for byte; two timeouts → 503 `tickets_unavailable`.
  `desk-portal`, component: on `id_taken` an unchanged form opens the ticket; a changed one stays, says so and offers to open it
  (R-T20).
- **What a refusal promises (R-T7)**, `desk.tickets.test.ts`: a token refused on the first send → `desk_unconfigured`; a token that
  cannot be minted, and one refused after a lost send → `tickets_unavailable`; `created` false on a replay, its own second send
  included.
- **Guest addresses (R-T2)**, `emails.desk.test.ts`: every address a list accepts, `r&d@…` included, is a valid `to` of both templates;
  anything that is not one address → 400, not repeated in the answer; another template still refuses `r&d@…`.
- **Ticket drawer (R-T16)**, `TaskDrawer.ticket.test.tsx`: "From a guest" on a guest's attachment, not on a colleague's.
- **What a desk offers (R-G2, R-G3)**, `portal.tickets.test.ts`: `acceptsTickets` false on a closed and on a cancelled project, the
  answers identical; `removable` true only for a guest's file on the guest's own open ticket. A guest's save that drops a
  colleague's picture from the text leaves the file stored.
- **File rules (R-G9)**, `deskTickets.routes.test.ts`: each refused type and size, the 21st file; an 11th file in a creation → 400.
- **`Retry-After` (R-G5):** a cross-origin answer lists it in `Access-Control-Expose-Headers`, from the portal origin and from the
  shell's. The portal's origin gets no CORS header on `/projects`, and the shell's gets none on `/portal/v1/me`.
- **No guest data in logs (R-N4, R-N10):** a provider error that quotes a sentinel address leaves it in no row, answer or log line of
  notify-api; a failed database call on each portal route leaves it in no log line of projects-api.
- **No `DESK_PORTAL_URL` in notify-api (R-B7):** both templates `skipped` / `not_configured`, nothing sent, the process starts.
  projects-api in production without each of the three variables → exits naming it (`env.test.ts`). **R-N7**, same file: only
  `NOTIFY_INTERNAL_URL` → starts; `ACTIVITIES_INTERNAL_URL` without the pair → refused. **R-T7**, same file: `DESK_PORTAL_URL` with a
  path, a final slash or `http` on another host → refused, `http` on a loopback host → accepted; a pepper that is short or not
  standard base64 → refused, never echoed.
- **Contact field (R-G14)**, `GuestContactField.test.tsx`: Enter with an option highlighted chooses it; Enter with none highlighted
  does nothing; neither submits; Escape on the open list leaves the dialog open. The e2e repeats it in a real browser, because
  jsdom does not submit a form on Enter as a browser does.
- **Fonts (R-G1):** the shell's built sheet and one remote's, before and after the split, are byte-identical (once, recorded in the
  task); a test holds `tokens.css` to its two statements; the portal's test checks each font file's SHA-256 against its README. In
  the e2e the three families load from the portal's own origin and no request leaves for a Google host.
- **Content policy (R-G8):** the check on a built preview (§ The portal's content policy); `prosemirror.css` equals TipTap's own rules.
- **operai-ui:** unit tests with a story each: `note` shown and absent; `removable: false` has no button; `injectStyles={false}` adds no
  `<style>`; a menu taller than the window scrolls and its last item takes focus, and one that fits is placed as before (R-G12).
- **Portal page behaviour**, component: `desk_not_found` reads `/me` again (R-N8), over an open form too (R-T20); the no-access page
  stands without an address (R-T18); a picture that was alone in a quote, or in the whole text, leaves no empty container in what is
  sent (R-T4); no **New ticket** when `acceptsTickets` is false;
  the 16 px rule in the built sheet (R-G11); the editor has no placeholder in either language (R-G13).
- **Sender name (US-10)**, `senderName.test.ts`: `RESEND_FROM` as a bare address, `Name <address>` and `"Name" <address>` give the same
  address; titles `a" <x@evil.test>, "b`, `<x@evil.test>`, `x\`, `a,b;c:d`, one with every character of U+0020 to U+007E, and one
  with a right-to-left override each give a string with exactly one `@`, one `<`, one `>` and the address last; a `RESEND_FROM`
  that is not one address → used unchanged, one log line without its value.
- **Older peers (US-10):** notify-api without `title` in `data` → both emails say "Service desk WellD"; the portal with `/title` 404 and
  desks without `title` → "Service desk WellD"; projects-ui with a `DeskView` without `defaultTitle` → no Title section, the rest as today.
- **Other emails (US-10):** `emailBrand.test.ts` stays green: every other template and its `from` are byte for byte as before.
- `mise run env:doctor` stays green on the production templates.
- `mise run replicas:check` holds projects-api at 1, with the code, verify, add-guest and guest-write limiters named in its `why` (R-B6).
- `mise run ui:check` builds and tests desk-portal, with the six consumers it has today. inventory-ui and admin-ui are not among them:
  their full suites run on their own for step 5a (R-T13).
- The owasp-reviewer pass covers the surfaces under Security.

---

## Risks

| # | Risk | Mitigation / early check |
|---|---|---|
| R1 | Same-site cookie assumption: the portal and projects-api must share a registrable domain for `SameSite=Strict` with credentials | T-early: deploy a stub portal page on `desk.operai.welld.io` calling `/portal/v1/me` before the UI work. Fallback is `SameSite=Lax`, a material security change, so ask |
| R2 | `__Host-` + `Secure` cookies over `http://localhost`: Chromium and Firefox accept them, Safari does not | Local dev and the e2e run Chromium; documented in `desk-portal/README.md` |
| R4 | The default assignee left the project and receives tickets they cannot open | The base's AC-1.6 banner; the notification still names the project; risk accepted by A16 |
| R5 | In-memory limiters (code requests, verify, adding guests, guest writes) assume one replica, and a restart empties them | `check-single-replica.ts` entry for projects-api extended with these limiters (the webhook plan adds its own) |
| R6 | Resend keeps delivered email metadata (the address) in its own logs, beyond Operai's erasure | Go-live sign-off item (processor retention), the same owner as the meetings and hours sign-offs; notify-api keeps nothing |
| R7 | The portal bundles `@operai/ui` and TipTap: a library change is not seen by the portal until it is rebuilt | `mise run ui:check` builds and tests desk-portal; changeset on the portal when the library changes its API |
| R8 | A deploy order mistake: projects-api live before auth knows `desk-tickets.write` or before `SERVICE_CLIENTS` carries it, or deployed without its three variables (R-B7) | Desk ticket routes answer 503 and write nothing: `desk_unconfigured` while the token lacks the scope, `tickets_unavailable` while no token can be minted (R-T7). Without a variable the new projects-api does not start and Railway keeps the old one serving. § What a person sets in production gives the order and each consequence |
| R9 | Email enumeration through timing or limiter behaviour | Fixed floors, background send, identical bodies, over-limit = same 202; test of AC-3.2 compares bodies and elapsed time |
| R10 | Activities bucket CORS lacks the portal origin, so uploads fail in production only | Infra task updates `infra/README.md` § activities-api CORS and applies it; e2e covers uploads on MinIO |
| R11 | *(split; closed at gate 2, 2026-12-23)* Entries added while only the base was live never got the access email | Nothing to do (D40): guests are added to the lists only once the service desk specs are all built |
| R15 | Someone who knows a guest's address can keep that guest from signing in, by asking codes for it and spending each code's 5 attempts (A22). No access is gained, and the guest gets up to 18 unasked emails an hour | Accepted for now: it needs a known, listed address, and both routes are limited per source address. If it happens, bind the attempts to the browser that asked (a random request id in the 202, sent back on verify), which changes no spec criterion |
| R20 | *(from the base's R20; decided at gate 2, 2026-12-23)* A guest who left the client could not be removed on a closed or cancelled project but kept reading the desk (AC-5.9) | Removal is allowed there (D39, base AC-1.10 amended): `DELETE …/guests/{guestId}` drops its `project_not_open` check, before and under the lock; the add keeps it; the Desk card keeps **Remove** on a closed project |
| R14 | *(split)* The webhook plan runs on this plan's desk-ticket path (auth scope, system `PUT`/`confirm`, `openDeskTicket`), and R-B1, R-B4 and R-N1 changed that path after the webhook plan was written | § What the webhook plan must change. Those parts are steps 1, 3 and 4a of the delivery order and are green on their own; a change to them is made once, here, and the webhook's tests run against it |
| R21 | A guest's upload link can be used again within its 60 seconds, just after `confirm`, and replaces the stored object with another of the same type and size limit (R-B4) | As for every task file today, and only by the guest who holds the link, on their own ticket. It is why the 60 seconds are not lengthened. A checksum in the presigned policy would close it, for the whole suite, not only here |
| R22 | A lock on the ticket's row while the bucket is called (R-B3) makes a colleague's Start or Complete wait | 4 s on the bucket call, 8 s on the transaction. Past them the guest gets a 503 and the colleague's write goes on |
| R23 | The object is deleted and then the commit fails: the row still names a file that is gone (R-B3) | Deleting again succeeds, since deleting a missing object is not an error. A download in between answers as for any missing file. The other order would leave bytes that nobody can reach (ADR 20261113) |
| R24 | The library's font split or its new optional members change a screen of another tool (R-G1, R-G3, R-G7, R-G8, R-G12) | Built sheets compared before and after; each member absent = today; `mise run ui:check` over every consumer it lists, and the suites of inventory-ui and admin-ui, which it does not (R-T13) |
| R25 | The address or text of wellD's privacy notice is not there at release (AC-3.11) | The portal's production build fails without the address, so the portal cannot go out first. § Go-live items |
| R26 | Resend's documentation gives only the form `Name <address>` for `from`. How it reads quotes or characters outside ASCII is not written (US-10) | The name never holds a character that could end it (§ The sender name), so a wrong reading can only spoil how the name looks. Two real sends before the first guest (§ Go-live items) |
| R27 | notify-api older than US-10 refuses `title` (400), so no code leaves and nobody signs in (US-10) | Only while the two deploy, before the first guest (D40), or if notify-api alone is rolled back later: roll projects-api back first. `infra/README.md` § Rollback says so |
| R28 | On a deployment that sets another default title, the portal shows "Service desk WellD" in two cases: projects-api cannot be reached, and the browser tab before the first answer (US-10) | No deployment sets one today. § Where the default title lives says what would close it |

---

## Security

**Security-sensitive: YES.** The plan adds an external principal (an unauthenticated guest who signs in by emailed code), a cookie
session on projects-api, personal data of non-employees in emails, file upload by external parties, a new service scope and a new
system route into activities-api.

**Risk level: critical.** The feature adds a way in for people outside wellD. A change to any of these paths is reviewed as
critical, whatever its size:

| Path | Why |
|---|---|
| `projects-api/src/desk/portal/*`, the migration of `desk_guest_sign_in` | who a guest is, their session, and every check between a guest and a ticket |
| `projects-api/src/index.ts` | mounts the portal beside the suite's routes, two CORS policies, body sizes, what an uncaught error logs |
| `projects-api/src/lib/{env,serviceToken,rateLimiter,sourceAddress,withoutGuestData}.ts` | the pepper, the service credential, every limit, the address the limits trust, guest data kept out of logs |
| `projects-api/src/desk/{desk.guests,desk.contacts,deskTickets}.ts` | who is let in, the client's contacts, the only path from a guest to activities-api |
| the `POST /test/desk-session` route and its `ENABLE_TEST_AUTH` check | mints a session without a code. A mistake here opens production |
| `activities-api/src/system/deskTickets.routes.ts`, `src/index.ts`, `src/files/*` with their migration | writes without an Operai person, the open and owner checks, the closed description schema, files from outside |
| `auth/src/system/serviceClients.ts` | which service may write tickets |
| `notify-api/src/system/emails.*` and the email channel | sends the code; must keep no address |
| `notify-api/src/channels/*`, `src/lib/resend.ts` (US-10) | text a colleague writes becomes part of every guest email's sender |
| `desk-portal/vercel.json`, `desk-portal/src/lib/api.ts` | the content policy, and requests that carry the cookie |

Recommend `owasp-reviewer` at the **frontier** tier, in parallel with QE. Surfaces:

1. `projects-api/src/desk/portal/*`: sign-in (code, verify), session cookie, CORS and CSRF on `/portal/v1/*`, the gate order, IDOR
   on `deskId`/`ticketId`/`fileId`, enumeration (A21) and timing floors, limiter keys (the guest id, the source address reading) and
   what each limit counts, the guest's write limits included (R-B6). A `ticketId` the portal chooses must not reveal that a ticket
   exists elsewhere (R-G4: one identical 409).
2. `projects-api/src/desk/deskTickets.ts` and the access email: service token scope, `desk_unconfigured` fail-closed, no address in
   logs or idempotency keys, one retry of the `PUT` only (R-N2), `withoutGuestData` on every database call (R-N10).
3. `activities-api/src/system/deskTickets.routes.ts`: sub allowlist, project filter, owner and open checks under the
   row lock (R-B3), response allowlist (AC-4.4, `SysFile`), the 1-hour window read from the row (R-B1), the new-link route (R-B4).
4. `activities-api` closed description schema (R-B5) with declared images; presigned POST pinning type and size for guest uploads.
5. `notify-api` `desk_*` templates: closed data, escaping, no stored address, no provider text (R-N4), link from env only.
6. `desk-portal`: the content policy of § The portal's content policy (no inline style or script, no third-party host), fonts from
   its own origin (R-G1), no web storage of anything but the locale, text-only rendering of the description through the TipTap
   read-only renderer.
7. auth: the new scope.
8. `projects-api/src/desk/desk.contacts.ts`: a client's contacts shown to people who may have no CRM access (company from the row,
   identical 404, no address in the list, nothing logged).
9. US-10: the sender name built from a manager's text (`notify-api/src/channels/senderName.ts`): no title may change the address or add
   one; the title escaped in both emails; `GET /portal/v1/title`, the one new route without a session, answers a constant; no
   answer without a session, and none to a guest of another desk, holds a desk's own title (AC-10.11).

---

## Delivery order

Each step is green on its own. Steps marked **[shared]** are what the webhook plan needs; they can land before the rest of this
plan.

1. **auth [shared]:** scope `desk-tickets.write` known; `DOCUMENTED_CLIENT_SCOPES["projects-api"]` += `emails.send
   desk-tickets.write`, and its comment, which says projects-api sends no email. Then a **person** updates production
   `SERVICE_CLIENTS` (projects-api += `emails.send desk-tickets.write`).
2. **notify-api:** nullable `to`, templates, policy, closed error code (R-N4), `DESK_PORTAL_URL` and `not_configured` without it (R-B7).
3. **activities-api [shared]:** migration (`declaredAtCreate` included, R-B1), view (nullable author, `FileView`), actor
   as a name or `{en, it}` (R-T3),
   system routes with the row lock (R-B3), the new link (R-B4), the closed schema (R-B5) and the body size (R-B2).
4. **projects-api:**
   - **Before 4a, a person sets the variables (R-B7):** `ACTIVITIES_INTERNAL_URL`, `DESK_PORTAL_URL` and `DESK_CODE_PEPPER` on
     projects-api, and `DESK_PORTAL_URL` on notify-api. The three checks at startup land in 4a, even when it goes out alone for the
     webhook, so 4b needs nothing more.
   - 4a **[shared]** the desk-ticket path: the three variables and the credential check (R-B7, R-N7), service-token wiring,
     `openDeskTicket` with the optional `ticketId` and the one retry (R-N1, R-N2), the `sourceAddress` copy (R-N6),
     `withoutGuestData` in its own file (R-N10). Desk ticket routes are 503 until configured.
   - 4b migration, portal API, sign-in, access email on add, the CRM contact reads, removal on a closed project (D39), the guest
     write limits (R-B6), `Retry-After` exposed (R-G5), `POST /test/desk-session` with
     `ENABLE_TEST_AUTH`.
5. **The library, then Projects:**
   - 5a **operai-ui:** the `tokens.css` split (R-G1), `note` (R-G7), `removable` (R-G3), `injectStyles` (R-G8), the scrolling `Menu`
     (R-G12), and the eight tests that read the sheet, two of them in inventory-ui and admin-ui (R-T13). The shell is
     rebuilt from it with no change of its own.
   - 5b **projects-ui:** access-email result, CRM contact field (R-G14), Remove on a closed project, drawer note, null author and
     "From a guest" on attachments.
6. **desk-portal** (after 4b and 5a): new app, fonts, Vercel project with its two build variables, DNS, CSP, bucket CORS.
7. env-doctor, `lerna.json`, `mise.toml`, `changeset-check.yml`, `shell/playwright.config.ts` changes go with the step that
   needs them. `desk-portal` joins `lerna.json`, both `paths` lists of `changeset-check.yml` and `ui:check` by name.

**US-10 adds no step and no push.** Its parts ship with the step of their service: notify-api in 2, projects-api in 4b, projects-ui in
5b, the portal in 6. No variable has to be set.

**Changesets:** one file for the feature, as the base did. It selects `@operai/auth`, `@operai/notify-api`, `@operai/activities-api`,
`@operai/projects-api`, `@operai/projects-ui`, `@operai/ui`, `@operai/shell` (rebuilt with the library: patch) and the new
`@operai/desk-portal`; minor for the others. An app that lands in an earlier PR takes its line with it.

**The webhook plan** can start once 1, 3 and 4a are in. The variables between 3 and 4a are part of what it waits for.

### What a person sets in production, in order (R-B7)

One push redeploys every connected Railway service in no fixed order. So auth's scope needs an earlier push of its own, and every
variable is set before the push that reads it. Values are never written in the repository.

| # | When | Where | What | If it is missed |
|---|---|---|---|---|
| 1 | Push 1: step 1 only | auth | Nothing to set. Wait until the auth deployment with the new scope is live | — |
| 2 | After 1, before the first use | auth, `SERVICE_CLIENTS` | Add `emails.send desk-tickets.write` to the scopes of `projects-api`; change nothing else in the entry | Too early (before 1): **auth does not start** with a scope it does not know, and Railway keeps the old deployment. Not done: portal and webhook ticket routes answer 503 `desk_unconfigured`, access emails are `failed`, no sign-in code leaves |
| 3 | Before push 2 (steps 2 to 5) | notify-api | `DESK_PORTAL_URL` = the portal's https origin | notify-api starts; every `desk_*` email is `skipped` / `not_configured`: no access email, no code, so nobody can sign in. Set it, then remove and add the guests who missed the email |
| 4 | Before push 2 | projects-api | `ACTIVITIES_INTERNAL_URL` = activities-api's private address, as a Railway reference | **The new projects-api does not start** and names the variable. Railway keeps the old one, so Projects works without the new routes. The migration has already run; it only adds, so the old code does not notice |
| 5 | Before push 2 | projects-api | `DESK_PORTAL_URL`, the same value as in 3 | As 4. A different value from 3: env-doctor reports it. A value with a path, a final slash or plain `http`: as 4 (R-T7). An origin that is not the portal's: the browser refuses every portal request |
| 6 | Before push 2 | projects-api | `DESK_CODE_PEPPER`: a new random value of at least 32 bytes in standard base64 (`openssl rand -base64 32`, R-T7), made by the person and typed only into Railway | As 4. Lost or replaced later: codes of the last 10 minutes stop working, sessions do not |
| 7 | Before push 3 (step 6) | Vercel, new project `desk-portal` | `VITE_PROJECTS_API_URL` and `VITE_PRIVACY_NOTICE_URL`, for production; root directory; the domain `desk.operai.welld.io` with its DNS record | A variable missing: the build fails and nothing is published. The domain missing: the cookie of R1 cannot work on another domain, so nobody can sign in |
| 8 | Before the first guest | activities bucket | Its CORS rule gains `https://desk.operai.welld.io` with the methods and headers it has for the shell (`infra/README.md`) | Tickets are created and **their files never arrive**, in production only (R10) |
| 9 | Before the first guest | — | The go-live items below are closed | The portal is not opened: no guest is added (D40) |

Variables 3 to 6 are harmless to the code that runs before push 2, which does not read them. `mise run env:doctor` checks 2 to 6 on a
resolved copy of the environment. `SERVICE_CLIENT_ID`, `SERVICE_CLIENT_SECRET` and `NOTIFY_INTERNAL_URL` on projects-api are not new:
env-doctor already asks for them in production.

**Optional, at any time:** `DESK_DEFAULT_TITLE` on projects-api, only if wellD wants a default title other than "Service desk WellD"
(US-10). A wrong value: the new deployment does not start, names the variable, and Railway keeps the old one serving.

To undo: a rollback of projects-api or of the portal needs no variable removed. **auth is different:** before it goes back past push 1,
a person takes `desk-tickets.write` out of `SERVICE_CLIENTS`, or the old auth does not start. activities-api does not go back once a
guest has opened a ticket: the old code expects every task to have an author. notify-api does not go back past US-10 while projects-api
stays: it would refuse the title and no code would leave (R27).

### Go-live items

| Item | Owner |
|---|---|
| The address and the text of wellD's privacy notice (AC-3.11, D45). Without the address the production build fails | management |
| Resend's retention of delivered email metadata (R6) | the owner of the meetings and hours sign-offs |
| Two real emails to a mailbox wellD controls outside its own domains, with a desk titled `Città, "S&A" <Test> 🙂 =?utf-8?q?x=40y?=`: the access email and a code. The sender's address is the one of `RESEND_FROM` and each name reads as § The sender name says (R26) | whoever does the release, with the first sign-in check of `infra/README.md` |

### What the webhook plan must change at its own gate

`specs/20261221-service-desk-webhook/plan.md` is not edited here. It still says:

- `project_closed`; the code is `project_not_open`, without `state`, as on the portal.
- `confirm` sends `declaredAtCreate: true` (its flow and its contract); the member is gone and a request that carries it is refused
  (R-B1).
- It writes its row with an id and calls `openDeskTicket`: it must pass that id as `ticketId` (R-N1).
- It deletes the row whenever the `PUT` fails; it may do so only after an answer that refuses. After a timeout and the retry (R-N2)
  the ticket may exist, so the row stays. The code says which (R-T7): `tickets_unavailable` keeps the row, also when it only meant
  that no token could be minted; `desk_unconfigured` promises that nothing was written.
- Its refusals "write nothing" and name only `desk_unconfigured` for this path, "until the token mints" (its R8). `tickets_unavailable`
  joins them and makes no such promise (R-T7).
- An `id_taken` after a lost first send does not prove that nothing was written: a colleague may have changed the ticket in between, so
  the replay no longer matches. The row stays then too, or the application's ticket loses its key.
- `openDeskTicket` returns `created` (R-T7). False from its own second send is still the first creation for the application: a 201,
  not `replayed`.
- An upload link lasts 60 seconds, and a replay answers `uploads: []`: an application with several files needs a way to a new link.
  It decides whether to offer the route of R-B4 or to answer new links on a replay.
- Past the hour the system `confirm` answers 409 `upload_expired`; it maps that to its own 404 `ticket_not_found`.
- `confirm` answers a `SysFile`, not a `FileView` (R-N3).
- "No new variable": true for the webhook, but it waits for the variables before 4a (R-B7) and for step 2 of the table above.
- Its database calls that can quote a guest's address go through `withoutGuestData` (R-N10), and its limiters join projects-api's
  entry in `scripts/check-single-replica.ts` (R-B6). `sourceAddress.ts` is a plain module of projects-api (R-N6).

---

## Changes since the draft (2026-12-23, checked against the built base)

- `POST …/guests` answers `version` and an `ETag` beside `entry` (D33); the draft had dropped them.
- A closed or cancelled project is `project_not_open`, not `project_closed` (the base's R18). The webhook plan still says
  `project_closed`; it changes at its own gate.
- notify-api: `EmailTemplatePolicy` has no `address` or `data` member; closed data lives in the request schema.
- projects-api: `env.ts` ties the service credential to `CRM_INTERNAL_URL`, which the wiring of `ACTIVITIES_INTERNAL_URL` must undo.
- Sign-in limits count codes sent, not requests; the per-guest window is a code's lifetime. R15 records what remains.
- Taken over from the base's security notes: a stricter local part and a limit on adds, both before the first email leaves.
- Choosing a guest from the CRM's contacts is added (D41 to D43, P15, AC-2.10 to AC-2.14).
- R20 is brought here from the base plan and decided (D39): removal of a guest is allowed on a closed or cancelled project. Step 4b
  and step 5 carry it. `design.md` followed on the same day, and its gaps are corrections G1 to G14.

### Corrections of 2026-12-23 (`plan-review.md`, approved by the user)

- **Changed contracts:** `PortalDesk.acceptsTickets`, `PortalFile.removable`, `NewTicket.ticketId`, `Owner` `unknown`, the new-link
  route, `SysFile`, `confirm` without `declaredAtCreate`, the replay of a creation, 429 on guest writes.
- **Changed data:** `activity_file."declaredAtCreate"`.
- **Changed controls:** a row lock on file writes, a closed description schema, write limits per guest, no provider text kept, no
  third-party font host and no inline style.
- **Added by checking the corrections against the code:**
  - a guest's save no longer deletes a colleague's picture that left the text, which activities-api's clean-up would have done (R-G3);
  - `removable` is needed per file in the library too, not only on the wire (R-G3);
  - Enter in the contact field with nothing highlighted submits the dialog today, so R-G14 is a fix with a test;
  - `sourceAddress` leaves `check-shared-copies.ts`, which would need an edit of meetings-api (R-N6);
  - the desk-ticket routes need their own validation hook, because activities-api answers 422 without a code (R-B5);
  - the storage refusal is `storage_unconfigured` in activities-api, as today, and one `storage_unavailable` on the portal.

### Amendments after the design and the first tasks (2026-12-23)

Where each rule is written; the reasons are there, and in `decisions.md`.

| Id | Subject | Where |
|---|---|---|
| R-T2 | the shape of `to`; how notify-api's tests are run | § notify-api, § Test strategy |
| R-T3 | the actor of a notification | § `/system/v1/desk-tickets/*` |
| R-T4 | what else the closed schema refuses; empty containers | § The closed description schema, § UI surface |
| R-T6 | C4 as the ADR now has it | § ADR candidates |
| R-T7 | the two variables' form; what each 503 promises; `created` | § Environment, § Errors that come from activities-api, § the desk-ticket path |
| R-T13 | eight tests read the sheet | § The portal's fonts |
| R-T16 | "From a guest" on attachments only | § UI surface |
| R-T18 | no address on the no-access page | § UI surface |
| R-T20 | `id_taken` on a changed form; a form lost with its desk | § Opening a ticket twice, § UI surface |

### Amendment for US-10 (2026-12-23)

§ The title guests see (US-10) is the whole of it. Corrected to match: the count of criteria, § Architecture, § Data model, § API
contracts, § Environment, § UI surface, § Test strategy, § Risks (R26 to R28), § Security, § Delivery order, § ADR candidates and §
Glossary candidates. D49's fixed name (T27) and D45's (T17) are replaced; the code they added is what is changed.


### Amendment after the security review (2026-12-23, revision `a9d645ef`)

R-S1 (finding F1, medium): at most 3 writes of one guest at the same time, § What a signed-in guest may write.

---

## Decisions (delegated, recorded)

- **default:** sign-in code is 8 digits; session cookie `__Host-desk_session`; portal port 5190; domain `desk.operai.welld.io`.
- **default:** limits:
  - code requests: 20 per source address per 10 min; codes sent: 3 per guest per 10 min, 600 per hour in total;
  - adding guests: 60 per person per 10 min;
  - verify: 30 per address per 10 min;
  - guest writes: 20 ticket creations per hour, and 60 file declarations and renewed links per hour, per guest (D46).
- **default:** the title is 1..200 characters. A ticket declares at most 10 files and holds at most 20.
- **scope:** no resend route for the access email. Remove and add again resends it.
- **default:** the fonts are 14 `woff2` files from `@fontsource` 5.3.1, latin and latin-ext only (R-G1).
- **default:** the bucket call of a file write has 4 s and its transaction 8 s, inside projects-api's 10 s (R-B3).
- **default:** guests may remove files uploaded by a guest or the webhook on their own open ticket, never a colleague's file.

---

## Proposed envelope

No envelope is accepted for this spec yet; the user decides at this plan's gate.

```yaml
envelope:
  preauthorized:
    - create and migrate local scratch databases projects_test, activities_test, notify_test, auth_test on the compose Postgres (:5435)
    - docker compose up -d postgres minio minio-createbucket (never down -v)
    - pnpm install in desk-portal/, projects-ui/ and shell/; bun install in auth, notify-api, activities-api and projects-api
  budgets: { fix_rounds: 2, review_rounds: 1, usd: 40 }
```

Not preauthorized, each one asked:
- any push (branch or PR);
- creating the Vercel project and DNS record;
- editing production `SERVICE_CLIENTS` or any Railway variable;
- applying bucket CORS;
- any deploy;
- any force push.

---

## ADR candidates

- **C1:** A guest is a principal of projects-api, signed in with an emailed code and an opaque 24 h session cookie, never an Operai
  account and never a JWT. *Rejected:*
  - guests as auth users or with better-auth's email-OTP plugin (external principals in the identity service, against ADR
    20261105-access-only-by-invitation-waiting-list);
  - a projects-api-signed JWT (cannot be revoked at sign-out or erasure);
  - a new `desk-api` service.

  Path `docs/adr/20261221-a-guest-is-a-principal-of-projects-api-signed-in-with-an-emailed-code-and-an-opaque-session-never-an-operai-account.md`.
  Plan § P2, and the base plan's P1.
- **C4:** Guest and webhook ticket writes reach activities-api through projects-api as `system:projects-api` (scope
  `desk-tickets.write`). activities-api enforces ticket-only, owner-only, open-only and the read allowlist: the text by one
  conditional update, a file write under a lock on the ticket's row (R-B3, R-T6). This **amends ADR
  20261110-activities-service-access-delegated-to-host** for principals that have no Operai JWT. *Rejected:*
  - activities-api verifying guest sessions;
  - a guest JWT for activities-api.

  Path `docs/adr/20261221-guest-and-webhook-ticket-writes-reach-activities-api-through-projects-api-as-a-system-caller.md`.
  Plan § P5.
- **C5:** The portal is a standalone app outside the shell that compiles `@operai/ui` itself. This is the first app outside the
  shell's Module Federation singleton (relation to ADR 20261114). *Rejected:*
  - a shell route or remote (A4, AC-3.10);
  - server-rendered pages in projects-api (would duplicate the React design system and editor).

  Path `docs/adr/20261221-the-desk-portal-is-a-standalone-app-outside-the-shell-that-compiles-operai-ui-itself.md`. Plan § P7.

- **Amendment, not a new ADR:** 20261105-handoff-take-and-purchase-order-receive-…, point 7: a third contact route
  (`GET /projects/{id}/desk/contacts`, and one contact by id) under the same rules, and one allowed copy, a contact's name and
  address into a desk entry when a manager chooses it (D41). Plan § P15.
- **Amendment, not a new ADR (US-10):** 20261117-notify-api-system-routes-protect-against-repeats-…, points 5 and 7: a template bound to
  one caller may set the sender's **name** from a bounded member of its closed `data`; the address is always notify-api's own.
  *Rejected:* a `fromName` any `emails.send` caller may send, which would let every service mail under any name. It is one
  sentence for whoever writes the next template; nothing else in US-10 binds another feature. Plan § The sender name.
- **C1, C4 and C5 are written** (2026-12-23), at the paths above. Two of them already carry the corrections, with no new ADR (R-T6):
  - C4, decision 3: every file write takes a lock on the ticket's row before the bucket is touched (R-B3). *Rejected:*
    a condition on `activity_file`, which cannot see the ticket's state; the object deleted after the commit, which leaves bytes
    nobody can reach when it fails.
  - C5 has the portal's own fonts and its closed content policy (R-G1, R-G8). *Rejected:* Google's hosts (D44); `'unsafe-inline'`
    styles.

## Glossary candidates

- **sign-in code**: the 8-digit code emailed to a guest; valid 10 minutes, once, 5 wrong attempts (A22).
- **guest session**: what a sign-in code opens: 24 hours from sign-in, ended by sign-out or erasure (D6).
- **desk name**: the project's name, as the portal and the emails show it.
- **declared file**: a file named in the request that opens a ticket; it may be confirmed, or get a new upload link, for 1 hour,
  whatever the ticket's state (R-B1, R-B4).
- **title** (of a desk): the name guests see at the top of the portal and on their emails, as written, never translated: the desk's
  **own title** when it has one, else the **default title**. Not a ticket's title, and not the **desk name** above. It replaces the
  entry **Service desk by wellD**, which the glossary has since D45.
- **default title**: "Service desk WellD", or what the deployment sets; always the one on the sign-in page and the code's email (D51).

## Self-critique

One pass with the plan.md checklist. Fixed:
- The base's AC-1.5 "opened afterwards" half and AC-1.9 guest side now have named tests here (AC-5.4, AC-3.1, AC-3.8 rows) instead
  of being lost between plans.
- AC-4.1 needed a webhook ticket the portal cannot open yet; it now uses a ticket opened through `openDeskTicket` without a session,
  which D24 makes identical.
- The base's AC-6.4 matrix ran on a colleague-authored ticket only; the null-author case it no longer covers is a named check here.
- The confirm-window rule cited the resolved DRIFT-2; it now cites the amended AC-7.5.
- Entries added before this plan ships (R11) were an unstated gap of the split; now a risk with a decision for the gate.

Second pass, on the corrections of 2026-12-23. Fixed:
- A retry of a creation could have answered `id_taken` to a guest whose ticket did exist: the portal now reads it, says so, and
  opens it or offers to (R-T20).
- The privacy link could have been forgotten without an error: the build now fails, and the test runs over the route tree.
- The byte-identical sheet was first assumed; it was then tried on copies, and is a check in step 5a.
- Three refusals (storage, the expired window, a dropped activities-api) had a code on one side only; both sides now name one.

Third pass, on the amendments that carry a task's id. Fixed:
- R8 and the webhook list still said that every token failure is `desk_unconfigured` and writes nothing.
- Dropping an empty container could have left an edit with no way to send an emptied description: it sends one empty paragraph.

Fourth pass, on US-10. Fixed:
- `{active: false, title}` would have changed the title of a closed project: `deactivationOnly` is named, with a test.
- The title of the access email was first the one read before the lock; it is the one the add's own update returns.
- A rollback of notify-api alone would have stopped every sign-in without a word in the plan: R27 and the rollback notes.

Kept deliberately: security flag YES with frontier review; the shared desk-ticket path written once here rather than in the base,
so the base stays shippable with no dead code.
