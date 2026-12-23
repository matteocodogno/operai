---
spec: 20261221
feature: 20261221-service-desk-portal
status: draft
---

# Plan: Service desk portal: a guest signs in, sees their desk and opens tickets

Spec: `specs/20261221-service-desk-portal/spec.md` (approved 2026-12-21, 34 ACs). Ledger: `../20261221-service-desk/ledger.md`.
Branch `feat/service-desk`, based on `feat/project-hours`. The plan follows the working tree as it is on that branch.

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
- the **desk-ticket path**: one function, `openDeskTicket`, that picks a caller-chosen ticket id, assigns the desk's default
  assignee and calls activities-api. The portal calls it, and so does the webhook (webhook plan).

**activities-api** gains a system route, `/system/v1/desk-tickets/*`, with scope `desk-tickets.write` and sub
`system:projects-api`. A guest or an external application never reaches activities-api. Their writes reach it through projects-api
on that route. A ticket a guest or an application opens has no author, and a file a guest uploads has a guest uploader.

**notify-api** sends the two guest emails, the access email and the sign-in code. Both are bilingual, use new templates bound to
`system:projects-api`, and keep **no address** in the delivery log.

The **portal** is a new standalone frontend, `desk-portal`. It is a Vite + React app on its own Vercel project and domain. It is
not a remote and not inside the shell (A4). It compiles `@operai/ui` itself.

**projects-ui** gains the access-email message on the Desk card, a note in the ticket drawer, and the types for a ticket without
an author.

**auth** gains one scope (`desk-tickets.write`) and two scopes on projects-api's client (`emails.send`, `desk-tickets.write`).
auth does **not** learn about guests.

### Components touched

| Component | Change | groma / owner id |
|---|---|---|
| `projects-api` | `src/desk/portal/*` (sign-in, codes, sessions, portal API), `src/desk/deskTickets.ts` (the desk-ticket path, activities-api client), access email on add, `src/lib/sourceAddress.ts`; 1 migration | projects-api (`groma/` not present in the tree: no ids to cite) |
| `activities-api` | Nullable author for tickets, file uploader may be a guest, `ActivityView.author` and `FileView` for those, new `src/system/deskTickets.routes.ts`, the notification actor as `{en, it}`; 1 migration | activities-api |
| `notify-api` | Templates `desk_access` and `desk_sign_in_code`, an `EMAIL_TEMPLATE_POLICY` entry for each with `keepAddress: false`, `email_delivery.to` nullable, `DESK_PORTAL_URL`; 1 migration | notify-api |
| `auth` | `KNOWN_SERVICE_SCOPES += desk-tickets.write`; `DOCUMENTED_CLIENT_SCOPES["projects-api"] += emails.send desk-tickets.write` | auth |
| `projects-ui` | Desk card: access-email result; TaskDrawer: guest-visibility note, null author and guest uploader; `activitiesApi.ts` types; strings en/it | projects-ui |
| `desk-portal` (new) | Sign-in (email, code), desk switcher, a desk's tickets (open / done), one ticket, new ticket, edit own open ticket; en/it | new app |
| `operai-ui` | Nothing new is planned. The portal uses existing components and the `./rich-text` entry | — |
| infra | `lerna.json`, `mise.toml` dev tasks, `tools/env-doctor/manifest.ts` + production templates, `.github/workflows/changeset-check.yml` paths, `shell/playwright.config.ts` (portal preview `5188`), activities bucket CORS (`infra/README.md` § activities-api), Vercel project + DNS `desk.operai.welld.io`, `desk-portal/vercel.json` CSP. **No new Railway service** (`.railway/railway.ts` unchanged) and **no new compose service** | — |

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
   (AC-5.10). It then calls `openDeskTicket`, which picks a caller-chosen ticket id (UUID v4, ADR 20261110-caller-chosen-ids-…).
3. projects-api calls activities-api `PUT /system/v1/desk-tickets/{ticketId}`. The call carries the project id and label, the
   title, the description, `ownerGuestId`, `assigneeUserId` = the desk's default assignee, and the declared files.
4. activities-api writes the task, notifies the assignee (`task_assigned`, AC-5.4) and returns presigned POSTs for the declared
   files.
5. The portal uploads each file to the bucket and confirms it through projects-api.

**An external application opens a ticket (US-7)** follows the same path from step 2 on, entering at the webhook (webhook plan).

**A manager adds a guest (AC-2.4)**: the base's `POST /projects/{id}/desk/guests`, then, after the commit, the access email
(§ API contracts).

### Decisions and the alternatives rejected

**P2. A guest signs in with an emailed code and holds an opaque session cookie, never a JWT.**

- The code has 8 digits from `crypto.getRandomValues`. It is stored as `HMAC-SHA256(DESK_CODE_PEPPER, guestId ‖ code)`. It is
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
`uploadedByGuestId` on activities-api's files is an opaque id as well. Resend's own delivery log is a processor retention item
for the go-live sign-off, see Risks R6.

**P5. Guest and webhook writes reach activities-api as `system:projects-api`.** The new routes are in
`activities-api/src/system/deskTickets.routes.ts`, guarded by the shared `systemAuth.middleware.ts` with scope `desk-tickets.write`
and `allowedSubs: ["system:projects-api"]`. They follow the `taskMeetings.routes.ts` precedent of a second system caller.

projects-api decides **who** (session or key, entry, desk active, project state). activities-api enforces **what** on those routes:
- only tickets (`ticketGuestId IS NOT NULL`) of the named project, everything else 404;
- only the owner may change a ticket (403 `owner_only`);
- only while the ticket is open (atomic `WHERE "startedAt" IS NULL AND "completedAt" IS NULL`, else 409 `ticket_not_open`);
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
its email when it was added. Entries added before this plan shipped did not: Risks R11.

**P9 (portal half). The default assignee receives the desk's tickets.** `openDeskTicket` assigns a ticket a guest or an
application opens to the stored default assignee **even when they have left the project**. AC-1.6 keeps them, and wellD reassigns
from the board. A change of default assignee (the base's AC-1.5) applies to every ticket opened after it.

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

### activities-api: migration `<timestamp>_desk_ticket_authors` (after the base's `20261221120000_desk_tickets`)

```sql
ALTER TABLE activity ALTER COLUMN "authorUserId" DROP NOT NULL;
ALTER TABLE activity ADD CONSTRAINT activity_author_or_ticket CHECK (
  "authorUserId" IS NOT NULL OR "ticketGuestId" IS NOT NULL) NOT VALID;
ALTER TABLE activity VALIDATE CONSTRAINT activity_author_or_ticket;

ALTER TABLE activity_file ALTER COLUMN "uploadedByUserId" DROP NOT NULL;
ALTER TABLE activity_file ADD COLUMN "uploadedByGuestId" TEXT;
ALTER TABLE activity_file ADD CONSTRAINT activity_file_uploader CHECK (
  ("uploadedByUserId" IS NULL) <> ("uploadedByGuestId" IS NULL)) NOT VALID;
ALTER TABLE activity_file VALIDATE CONSTRAINT activity_file_uploader;
```

Notes:
- The author is null only on a ticket a guest or an application opened. A ticket a colleague opens keeps the colleague as
  author (base, AC-6.5).
- `rules.ts` `RuleRow.authorUserId` becomes `string | null`. `row.authorUserId === userId` never matches null, so every rule
  stays as it is (the base's AC-6.4; re-run here on a null author).
- A webhook upload has `uploadedByGuestId` = the ticket owner. The ticket was opened on the guest's behalf (D21), and no
  application is recorded (D24).
- An existing migration is never edited. The CHECKs use `NOT VALID` then `VALIDATE` (ADR 20261119 data-move rule).

### notify-api: migration `20261221120000_email_delivery_to_nullable`

```sql
ALTER TABLE email_delivery ALTER COLUMN "to" DROP NOT NULL;
```

`to` is written NULL for every template whose policy says `keepAddress: false`. Every other template keeps it as before.

### auth (no migration; scopes are code)

- `auth/src/system/serviceClients.ts`: `KNOWN_SERVICE_SCOPES` gains `desk-tickets.write`. `DOCUMENTED_CLIENT_SCOPES["projects-api"]`
  becomes `crm.companies.read crm.deals.read crm.contacts.read estimai.estimates.read notifications.push teams:read emails.send
  desk-tickets.write`.

---

## API contracts

All errors are RFC 7807 with `code`. Request bodies are strict, so an unknown member is a validation error. projects-api answers
validation errors with **400 `validation_failed`**, and activities-api with **422** (each service's `validationHook`, unchanged).
Dates are ISO 8601.

### projects-api: `POST /projects/{id}/desk/guests` (base route) gains the access email

```
POST   /projects/{id}/desk/guests                {email, name?}                     → 201 {entry: DeskEntry, accessEmail: "sent"|"failed"|"skipped"}
```

`accessEmail`:
- After the commit, projects-api awaits notify-api `/system/emails` with a 5 s deadline. `sent` / `failed` comes from notify's
  `emailStatus`.
- `skipped` when notify is not configured (`NOTIFY_INTERNAL_URL` absent).
- A failed email never undoes the add. The UI says "the access email could not be sent; remove and add again to retry".
  There is no resend route.
- A removed entry re-opened in place gets the access email again. Every refusal of the base route is unchanged and sends nothing.

### projects-api: portal API (`/portal/v1/*`; guest session cookie; own CORS = `DESK_PORTAL_URL`, credentials, `no-store`)

```
POST /portal/v1/sign-in/code     {email}            → 202 {"sent": true}            (always; floor 400 ms)
POST /portal/v1/sign-in/verify   {email, code}      → 200 {desks: PortalDesk[]} + Set-Cookie | 401 sign_in_failed (one body)
POST /portal/v1/sign-out                            → 204 + expired cookie          (no session: still 204)
GET  /portal/v1/me                                  → 200 {email, desks: PortalDesk[]} | 401 sign_in_required | 403 no_desk (AC-3.9)
GET  /portal/v1/desks/{deskId}/tickets?state=open|done&cursor=&limit=≤50  → 200 {items: PortalTicketSummary[], nextCursor: string|null}
POST /portal/v1/desks/{deskId}/tickets              NewTicket → 201 {ticket: PortalTicket, uploads: Upload[]}
GET  /portal/v1/desks/{deskId}/tickets/{ticketId}   → 200 PortalTicket
PATCH /portal/v1/desks/{deskId}/tickets/{ticketId}  {title?, description?}   → 200 PortalTicket
POST /portal/v1/desks/{deskId}/tickets/{ticketId}/files              FileDecl → 201 Upload
POST /portal/v1/desks/{deskId}/tickets/{ticketId}/files/{fileId}/confirm      → 200 PortalFile
GET  /portal/v1/desks/{deskId}/tickets/{ticketId}/files/{fileId}/url          → 200 {url, expiresAt}
DELETE /portal/v1/desks/{deskId}/tickets/{ticketId}/files/{fileId}            → 204
```

```ts
type PortalDesk = { id: string; name: string /* the project's name */ };
type Owner = { kind: "guest"; name: string | null; email: string } | { kind: "former" };   // AC-4.3; AC-9.2 (erasure plan)
type PortalTicketSummary = { id: string; title: string; state: "open" | "in_progress" | "done"; openedAt: string; owner: Owner };
type PortalTicket = PortalTicketSummary & {
  description: TipTapDoc | null;
  files: PortalFile[];             // stored files only
  mine: boolean;                   // the caller owns it
  editable: boolean;               // mine && state === "open" && desk active && project not closed/cancelled
};
type PortalFile = { id: string; kind: "image" | "attachment"; name: string; type: string; size: number; uploadedAt: string };
type NewTicket = { title: string /* 1..200 after trim */; description?: TipTapDoc; files?: FileDecl[] /* ≤ 10 */ };
type FileDecl = { fileId: string /* UUID v4, caller-chosen */; kind: "image" | "attachment"; name: string; type: string; size: number };
type Upload = { fileId: string; url: string; fields: Record<string, string>; expiresAt: string };
```

**Owner label.** Use the owner's entry on **this** desk: its `name`, else the guest's email (the base's `ownerLabel`). An erased
guest is `{kind:"former"}`. An owner always has an entry on the ticket's desk, because one is required to open a ticket and entries
are never deleted. If the entry is missing anyway, the label falls back to `{kind:"former"}`, never to an address read elsewhere.

**Gate on every route after sign-in, in this order.** The refusals are the same for every route.

1. The cookie is present and a session row has `expiresAt > now`, else 401 `sign_in_required` (AC-3.6, AC-3.7, AC-9.3).
2. The guest is not erased (`erasedAt IS NULL`, base column), else 401 `sign_in_required`.
3. `GET /me`: no current entry on an active desk → 403 `no_desk` (AC-3.9).
4. The `{deskId}` routes need a current entry on that desk with the desk active. Otherwise the answer is 404 `desk_not_found`,
   identical to an unknown desk (AC-1.7, AC-2.5).
5. `{ticketId}` not a ticket of this desk's project → 404 `ticket_not_found`, identical to nonexistent (AC-4.5). An internal
   task, a ticket of another project and a deleted ticket (AC-6.8) all get that same 404.
6. Writes (POST ticket, PATCH, files):
   - project closed or cancelled → 409 `project_closed` (AC-5.10);
   - not the owner → 403 `owner_only` (AC-5.7);
   - not open → 409 `ticket_not_open` (AC-5.6). Atomic in activities-api.

Steps 3–4 re-read the database on every request, so removal, deactivation and erasure act on the next request.

**Body size.** projects-api's global cap is 64 KiB (`src/index.ts`). `POST` and `PATCH` of portal tickets get 192 KiB, the same
as activities-api's activity writes, because a description may be up to 128 KiB. The webhook keeps 64 KiB.

**Field rules (AC-4.4, AC-5.3).** `NewTicket` and the PATCH body are strict. Any member other than those above (assignee, due,
participants, blockers, state) is 400 `validation_failed` and nothing is created. A guest has no state route (AC-5.8). The title
is required (AC-5.2), else 400 and nothing is created.

**Description images.** An image node's `fileId` must name one of this ticket's stored images, **or** an image declared in the
same create request. A declared image renders only once confirmed. After the create, the guest confirms each declared upload
through the `confirm` route. That route accepts a pending file declared at creation for 1 hour **whatever the ticket's state
now is**: it completes the creation and is not a change (the same rule the webhook spec states for a key, AC-7.5). Every other
file route needs the open state.

**Sign-in contracts (US-3).**

`code`:
1. Normalise the email (trim, lower-case).
2. Check the limits:
   - per source address, 20 / 10 min;
   - per email, 5 / hour, keyed by HMAC(pepper, email) so the limiter holds no address;
   - in total, 600 / hour.
3. If the address is a guest with a current entry on an active desk, delete the guest's unused codes (a new code ends the
   previous one, A22), insert the new one, and **in the background** call notify-api `desk_sign_in_code`.
4. Answer `202 {"sent":true}` at `max(400 ms, elapsed)`.

An exceeded limit gives the same 202 and sends nothing (A21). It is logged as `desk.sign_in_limited`, scope only.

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
`projects-api/src/lib/sourceAddress.ts` and registered in `scripts/check-shared-copies.ts`. auth's `callerAddress`
(last XFF entry) is **not** used. The webhook plan's per-address count reads the same copy.

### projects-api: the desk-ticket path (`src/desk/deskTickets.ts`; shared with the webhook plan)

- `openDeskTicket(desk, { ownerGuestId, title, description, files })`: picks the ticket id (UUID v4), reads `desk.defaultAssigneeId`
  and the project's label, calls `PUT /system/v1/desk-tickets/{id}` with a service token, and returns the ticket and the uploads.
- The service token comes from `src/lib/serviceToken.ts` with scope `desk-tickets.write`, wired when `SERVICE_CLIENT_ID` /
  `SERVICE_CLIENT_SECRET` and `ACTIVITIES_INTERNAL_URL` are set (today it is wired only with `CRM_INTERNAL_URL`).
- Not configured (no `ACTIVITIES_INTERNAL_URL`, no credential, or a token refused for scope) → every route that opens or changes a
  ticket answers 503 `desk_unconfigured` and writes nothing.

### activities-api: changes to user routes for tickets without an author

- `ActivityView`: `author: PersonRef | null`; `FileView.uploadedBy: PersonRef | null` and new `uploadedByGuest: boolean`.
- Consumers: `projects-ui/src/lib/activitiesApi.ts` types. crm-ui's `author` type is unchanged in practice, because a CRM activity
  always has an author (CHECK); crm-ui's types keep `PersonRef`.

### activities-api: `/system/v1/desk-tickets/*` (scope `desk-tickets.write`, sub `system:projects-api`, `aud=SERVICE_AUDIENCE`, one identical 401)

```
GET    /system/v1/desk-tickets?projectId=&state=open|done&cursor=&limit=≤50  → 200 { items: SysTicketSummary[], nextCursor }
GET    /system/v1/desk-tickets/{id}?projectId=                                → 200 SysTicket | 404 ticket_not_found
PUT    /system/v1/desk-tickets/{id}           SysCreate                       → 201 SysTicket + uploads | 200 (same id, same body: replay) | 409 id_taken
PATCH  /system/v1/desk-tickets/{id}           { projectId, actingGuestId, title?, description? } → 200 SysTicket
POST   /system/v1/desk-tickets/{id}/files     { projectId, actingGuestId, file: FileDecl }        → 201 Upload
POST   /system/v1/desk-tickets/{id}/files/{fileId}/confirm { projectId, actingGuestId, declaredAtCreate: boolean } → 200 FileView
GET    /system/v1/desk-tickets/{id}/files/{fileId}/url?projectId=            → 200 { url, expiresAt }
DELETE /system/v1/desk-tickets/{id}/files/{fileId}  { projectId, actingGuestId }                 → 204
```

```ts
type SysCreate = { projectId: string; projectLabel: string /* for the notification context */;
                   title: string; description?: TipTapDoc | { text: string };   // { text } is the webhook's plain text
                   ownerGuestId: string; assigneeUserId: string; files?: FileDecl[] /* ≤ 10 */ };
type SysTicketSummary = { id: string; title: string; state: "open"|"in_progress"|"done"; createdAt: string; ownerGuestId: string };
type SysTicket = SysTicketSummary & { description: TipTapDoc | null; files: FileView[] };   // nothing else (AC-4.4)
```

- Every route filters `ticketGuestId IS NOT NULL AND hostId = projectId`. Anything else is 404.
- `PATCH`, file create and file delete require `actingGuestId = ticketGuestId` (403 `owner_only`). They run one conditional
  update or delete `WHERE "startedAt" IS NULL AND "completedAt" IS NULL` (409 `ticket_not_open`).
- File delete applies only to files with `uploadedByGuestId IS NOT NULL` (403 `not_uploader`). The object is deleted before the
  row (ADR 20261113).
- `confirm` with `declaredAtCreate: true` skips the open check for a pending file declared in the PUT.
- `PUT` writes `authorUserId = NULL`, `ticketGuestId = ownerGuestId` and `assigneeUserId`. After commit it calls
  `announceTask("task_assigned")` with the actor label `{en: "The service desk", it: "Il service desk"}`. Today's `actor` is one
  string used in both bodies (`notificationCopy.ts`), so it becomes `{en, it}`. The context is `Project: <projectLabel>` (AC-5.4).
- Storage unconfigured with files declared → 503 `storage_unavailable` before any write.
- The webhook plan uses `PUT` (with `{ text }` descriptions and attachments) and `confirm` (with `declaredAtCreate: true`) only.

### notify-api: templates and policy

```ts
EMAIL_TEMPLATE_POLICY.desk_access       = { callers: ["system:projects-api"], address: "to", keepAddress: false,
                                            data: z.strictObject({ deskName: z.string().min(1).max(200) }) };
EMAIL_TEMPLATE_POLICY.desk_sign_in_code = { callers: ["system:projects-api"], address: "to", keepAddress: false,
                                            data: z.strictObject({ code: z.string().regex(/^\d{8}$/), validMinutes: z.literal(10) }) };
```

- Both templates are Italian first, then English, in one body and one subject: "Accesso al service desk / Access to the service
  desk" and "Il tuo codice / Your sign-in code" (AC-2.4, AC-8.2).
- The link is built by notify-api from its own `DESK_PORTAL_URL`. The caller never sends a URL (ADR 20261117 notify policy).
- `deskName` is escaped and clipped.
- Idempotency keys: `desk-access:<deskId>:<guestId>:<addedAt epoch ms>` and `desk-code:<codeId>`. No address appears in either.
- notify-api logs only template, caller and status.

### Environment (secrets only in each service's uncommitted dotenv file; `.envrc` holds `op read` references only)

| Service | Variable | Rule |
|---|---|---|
| projects-api | `ACTIVITIES_INTERNAL_URL` | URL of activities-api. Desk ticket routes answer 503 `desk_unconfigured` without it. Required in production. Needs the existing `SERVICE_CLIENT_ID`/`SERVICE_CLIENT_SECRET` pair; `serviceToken.ts` is wired when the pair and **any** internal URL are set (today: only with `CRM_INTERNAL_URL`) |
| projects-api | `DESK_PORTAL_URL` | Exact https origin of the portal (`http://localhost:5188` locally). The portal CORS origin. Required in production |
| projects-api | `DESK_CODE_PEPPER` | **Secret**, ≥ 32 bytes base64, only in the uncommitted `projects-api/.env` locally. Required in production. Elsewhere, absence makes sign-in answer 503 `desk_unconfigured` |
| projects-api | `ENABLE_TEST_AUTH` | Existing pattern. When `true` and not production, `POST /test/desk-session {email}` mints a guest session for the e2e. Refused at startup in production |
| notify-api | `DESK_PORTAL_URL` | Same value as projects-api's (`SHARED_VARS`) |
| desk-portal | `VITE_PROJECTS_API_URL` | Build-time, public |
| auth | `SERVICE_CLIENTS` (edited by a person) | `projects-api` entry gains `emails.send desk-tickets.write`, **after** the auth that knows `desk-tickets.write` is live |

env-doctor (`tools/env-doctor/manifest.ts` and `templates/production/*.env`):
- `ORIGINS` gains `desk-portal` (`https://desk.operai.welld.io`, local `http://localhost:5188`).
- `SHARED_VARS` gains `DESK_PORTAL_URL` (projects-api, notify-api, equal to the `desk-portal` origin). (`ALLOWED_SIGNUP_DOMAINS` came
  with the base.)
- `SERVICE_CLIENT_LINKS` projects-api `requiredScopes` gains the two scopes.
- The internal link `ACTIVITIES_INTERNAL_URL` → activities-api.
- `REQUIRED_KEYS` projects-api gains `DESK_CODE_PEPPER`, presence only, never a value.

---

## UI surface

**projects-ui** (loads `operai-ui/docs/building-pages.md` and `design-system.md` first; strings en + `it: typeof en`):
- **Desk card** (base): after Add, the `accessEmail` result; on `failed`, "the access email could not be sent; remove and add
  again to retry".
- **TaskDrawer** on a ticket:
  - a note: "The desk's guests see this ticket's title, description and files";
  - a ticket without an author shows its owner and no author; a file a guest uploaded shows the guest side, not a colleague.

**desk-portal** (`desk-portal/`, port 5188):
- `/sign-in` (email → code, same message whatever the address, A21).
- `/` redirect to the first desk, or a "No access to any desk" page on 403 `no_desk` (AC-3.9).
- `/d/$deskId?state=open|done` (desk switcher in the header, AC-3.8, AC-4.2).
- `/d/$deskId/new` (title, rich-text description with images, attachments).
- `/d/$deskId/t/$ticketId` (read; Edit when `editable`); an owner `{kind:"former"}` reads "Former guest".
- Sign out.
- Every string is en/it.
- No Operai chrome and no link into Operai (AC-3.10).

---

## Test strategy

**Scratch databases, never the dev ones.**
- projects-api forces `projects_test` (`src/test-support/env.ts`).
- activities-api forces `activities_test`.
- notify-api has **no** guard. Its tests run only with
  `DATABASE_URL=postgresql://postgres:postgres@localhost:5435/notify_test`, migrated first.
- auth runs with `DATABASE_URL=postgresql://postgres:postgres@localhost:5435/auth_test`.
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
- **contract:** byte-identical shared copies through `scripts/check-shared-copies.ts`.
- **component:** vitest + Testing Library in projects-ui and desk-portal.
- **e2e:** `shell/e2e/desk-portal.spec.ts` covers the portal, served by `build && preview` on 5188 and signed in through
  `POST /test/desk-session`.
- **Not in the e2e:** the code email itself. It is proven at integration level, where the fake notify captures the code.
- **Fixtures for later plans' states.** An erased guest is a fixture row with `email = NULL, erasedAt = now()` (base columns).
  A ticket an external application opened is one opened through `openDeskTicket` with no session: D24 records no application, so
  it is indistinguishable from a webhook ticket.

| AC | Level | Test file : what proves it |
|---|---|---|
| AC-1.7 | integration | `portal.gate.test.ts`: deactivate → next desk request 404 `desk_not_found`, `/me` 403 `no_desk` when last |
| AC-2.4 | integration | `desk.guests.test.ts`: fake notify receives `desk_access` with `deskName`, `to`, no URL in data; answer `accessEmail` `sent` / `failed` / `skipped`; a re-opened entry gets it again; inactive desk (409) and reactivation send nothing; `notify-api/src/system/emails.desk.test.ts`: body holds IT and EN, link from `DESK_PORTAL_URL` |
| AC-2.5 | integration | `portal.gate.test.ts`: remove entry → next desk request 404 |
| AC-2.6 | integration | `portal.gate.test.ts`: guest on desks A and B, removed from A → B still 200 |
| AC-2.8 | integration | `portal.gate.test.ts`: remove then add back → same guest id, own tickets `mine: true` again |
| AC-6.7 | e2e + integration | `desk-portal.spec.ts`: colleague starts the ticket, guest reload shows "In progress"; `deskTickets.routes.test.ts`: state derived |
| AC-6.8 | integration | `portal.tickets.test.ts`: deleted ticket → 404 identical to nonexistent, absent from list |
| AC-3.1 | integration | `portal.signIn.test.ts`: listed on active desk → fake notify gets `desk_sign_in_code` with 8 digits; the same on a desk deactivated then reactivated (the base's AC-1.9, guest side) |
| AC-3.2 | integration | `portal.signIn.test.ts`: unlisted, only-inactive, erased (fixture) and over-limit addresses → identical status, headers (minus Date) and body, no send, elapsed ≥ floor |
| AC-3.3 | integration | `portal.signIn.test.ts`: verify twice with the same code → second 401 identical body; concurrent double verify → one session |
| AC-3.4 | integration | `portal.signIn.test.ts`: clock + 10 min 1 s → 401 |
| AC-3.5 | integration | `portal.signIn.test.ts`: 5 wrong then the right code → 401; new code works |
| AC-3.6 | integration | `portal.session.test.ts`: clock + 24 h → 401 `sign_in_required`; activity does not extend |
| AC-3.7 | integration + e2e | `portal.session.test.ts`: sign-out → row gone, same cookie 401; `desk-portal.spec.ts`: sign out |
| AC-3.8 | integration + e2e | `portal.session.test.ts`: `/me` lists both desks, a reactivated one included (the base's AC-1.9, guest side); `desk-portal.spec.ts`: switch desk without signing in |
| AC-3.9 | integration + component | `portal.gate.test.ts`: last desk removed → `/me` 403 `no_desk`; `desk-portal/src/pages/NoAccessPage.test.tsx` |
| AC-3.10 | integration + e2e | `portal.signIn.test.ts`: auth fake receives no call during sign-in; `desk-portal.spec.ts`: guest session cookie gives 401 on shell routes and an Operai API (`/projects`), and no shell URL is reached |
| AC-4.1 | integration + e2e | `portal.tickets.test.ts`: tickets of the guest, another guest, a colleague (base AC-6.5) and one opened through `openDeskTicket` without a session (as the webhook does) all listed with title, state, openedAt; `desk-portal.spec.ts` |
| AC-4.2 | integration | `portal.tickets.test.ts` + `deskTickets.routes.test.ts`: `state=open` returns open + in_progress, `state=done` done only |
| AC-4.3 | integration | `portal.tickets.test.ts`: GET one has title, description, files, state, owner, openedAt |
| AC-4.4 | integration | `deskTickets.routes.test.ts`: key-set test of `SysTicket` (no assignee, participants, due, blockers, startedBy); internal task id → 404; `portal.tickets.test.ts`: key-set of `PortalTicket` |
| AC-4.5 | integration | `portal.tickets.test.ts`: ticket of a desk not mine vs nonexistent id → byte-identical 404 |
| AC-5.1 | integration + e2e | `portal.tickets.test.ts`: create with description image and attachment → activities PUT with owner; `deskTickets.routes.test.ts`: row has `ticketGuestId`, null author, open; `desk-portal.spec.ts`: new ticket with an attachment |
| AC-5.2 | integration | `portal.tickets.test.ts`: missing or blank title → 400, no activities call |
| AC-5.3 | integration | `portal.tickets.test.ts`: `assigneeUserId`/`dueDate`/`participants`/`blockers` members → 400, no call |
| AC-5.4 | integration | `deskTickets.routes.test.ts`: PUT → `task_assigned` to the assignee, actor "The service desk"/"Il service desk", no guest data in the payload; `projects-api/src/desk/desk.tickets.test.ts`: PATCH the default assignee, then a portal create → the new assignee in the activities PUT, an earlier ticket untouched (the base's AC-1.5, "opened afterwards" half); a stored assignee who left the project still receives it (P9) |
| AC-5.5 | integration | `deskTickets.routes.test.ts` + `portal.tickets.test.ts`: owner PATCH title/description, add/remove file while open → saved |
| AC-5.6 | integration | `deskTickets.routes.test.ts`: started or done → 409 `ticket_not_open`, row unchanged; race: start committed between read and update → 409 |
| AC-5.7 | integration | `deskTickets.routes.test.ts`: other guest → 403 `owner_only`, unchanged |
| AC-5.8 | integration | `portal.routes.test.ts`: route table has no state route; PATCH with `state`/`completed` → 400 |
| AC-5.9 | integration | `portal.tickets.test.ts`: project closed → list and get 200 |
| AC-5.10 | integration | `portal.tickets.test.ts`: project closed/cancelled → create, PATCH, file routes 409 `project_closed`, no activities call |
| AC-8.1 | component | `desk-portal/src/strings/strings.test.ts` and `projects-ui/src/strings/*.test.ts`: `catalogGaps` empty, no hardcoded copy in `.tsx`. The webhook and erasure plans keep the same projects-ui test green for their screens |
| AC-8.2 | integration | `notify-api/src/system/emails.desk.test.ts`: both templates contain IT and EN text in subject and body |

**Mapped: 34 / 34.** Every AC has at least one test that can fail.

Further checks:
- The base's AC-6.4 matrix (`activities-api/src/activities/rules.ticket.test.ts`) gains a ticket with a **null author**, opened
  through the system PUT: the same answers as on a task.
- `scripts/check-shared-copies.ts` adds the group `sourceAddress` (meetings-api ↔ projects-api).
- `mise run env:doctor` stays green on the production templates.
- `mise run replicas:check` holds projects-api at 1, with the code and verify limiters named in its `why`.
- `mise run ui:check` builds and tests desk-portal.
- The owasp-reviewer pass covers the surfaces under Security.

---

## Risks

| # | Risk | Mitigation / early check |
|---|---|---|
| R1 | Same-site cookie assumption: the portal and projects-api must share a registrable domain for `SameSite=Strict` with credentials | T-early: deploy a stub portal page on `desk.operai.welld.io` calling `/portal/v1/me` before the UI work. Fallback is `SameSite=Lax`, a material security change, so ask |
| R2 | `__Host-` + `Secure` cookies over `http://localhost`: Chromium and Firefox accept them, Safari does not | Local dev and the e2e run Chromium; documented in `desk-portal/README.md` |
| R4 | The default assignee left the project and receives tickets they cannot open | The base's AC-1.6 banner; the notification still names the project; risk accepted by A16 |
| R5 | In-memory limiters (code requests, verify) assume one replica | `check-single-replica.ts` entry for projects-api extended with these limiters (the webhook plan adds its own) |
| R6 | Resend keeps delivered email metadata (the address) in its own logs, beyond Operai's erasure | Go-live sign-off item (processor retention), the same owner as the meetings and hours sign-offs; notify-api keeps nothing |
| R7 | The portal bundles `@operai/ui` and TipTap: a library change is not seen by the portal until it is rebuilt | `mise run ui:check` builds and tests desk-portal; changeset on the portal when the library changes its API |
| R8 | A deploy order mistake: projects-api live before auth knows `desk-tickets.write`, or before `SERVICE_CLIENTS` carries it | Desk ticket routes answer 503 `desk_unconfigured` until the token mints; Delivery order below |
| R9 | Email enumeration through timing or limiter behaviour | Fixed floors, background send, identical bodies, over-limit = same 202; test of AC-3.2 compares bodies and elapsed time |
| R10 | Activities bucket CORS lacks the portal origin, so uploads fail in production only | Infra task updates `infra/README.md` § activities-api CORS and applies it; e2e covers uploads on MinIO |
| R11 | *(split)* Entries added while only the base was live never got the access email (AC-2.4 applies from this plan on, at add time) | **Decision for the user at this plan's gate.** (a) Least invasive, no new code: the release note tells managers to remove and add again each entry added before the release (AC-2.8 keeps the guest's tickets). (b) A one-off at release that sends `desk_access` to every current entry of an active desk: new code, not in the gate-2 design. Recommended: (a). If the base and the portal reach production together, nothing is needed |
| R14 | *(split)* The webhook plan runs on this plan's desk-ticket path (auth scope, system `PUT`/`confirm`, `openDeskTicket`) | Those parts are steps 1, 3 and 4a of the delivery order and are green on their own; a change to them is made once, here, and the webhook's tests run against it |

---

## Security

**Security-sensitive: YES.** The plan adds an external principal (an unauthenticated guest who signs in by emailed code), a cookie
session on projects-api, personal data of non-employees in emails, file upload by external parties, a new service scope and a new
system route into activities-api.

Recommend `owasp-reviewer` at the **frontier** tier, in parallel with QE. Surfaces:

1. `projects-api/src/desk/portal/*`: sign-in (code, verify), session cookie, CORS and CSRF on `/portal/v1/*`, the gate order, IDOR
   on `deskId`/`ticketId`/`fileId`, enumeration (A21) and timing floors, limiter keys (the HMAC of the email, the source address
   reading).
2. `projects-api/src/desk/deskTickets.ts` and the access email: service token scope, `desk_unconfigured` fail-closed, no address in
   logs or idempotency keys.
3. `activities-api/src/system/deskTickets.routes.ts`: sub allowlist, project filter, owner and open checks (atomic), response
   allowlist (AC-4.4), declared-file confirm window.
4. `activities-api` description validator with declared images; presigned POST pinning type and size for guest uploads.
5. `notify-api` `desk_*` templates: closed data, escaping, no stored address, link from env only.
6. `desk-portal`: CSP (`vercel.json`: `default-src 'self'`; `connect-src` projects-api and the bucket host; `img-src` the
   bucket host), no web storage of anything but the locale, text-only rendering of the description through the TipTap
   read-only renderer.
7. auth: the new scope.

---

## Delivery order

Each step is green on its own. Steps marked **[shared]** are what the webhook plan needs; they can land before the rest of this
plan.

1. **auth [shared]:** scope `desk-tickets.write` known; `DOCUMENTED_CLIENT_SCOPES["projects-api"]` += `emails.send
   desk-tickets.write`. Then a **person** updates production `SERVICE_CLIENTS` (projects-api += `emails.send desk-tickets.write`).
2. **notify-api:** nullable `to`, templates, policy, `DESK_PORTAL_URL`.
3. **activities-api [shared]:** migration, view (nullable author, `FileView`), actor `{en, it}`, system routes.
4. **projects-api:**
   - 4a **[shared]** the desk-ticket path: `ACTIVITIES_INTERNAL_URL`, service-token wiring, `openDeskTicket`, `sourceAddress`
     copy. Desk ticket routes are 503 until configured.
   - 4b migration, portal API, sign-in, access email on add, `POST /test/desk-session`, env.
5. **projects-ui:** access-email result, drawer note, null author and guest uploader.
6. **desk-portal:** new app, Vercel project, DNS, CSP, bucket CORS. Then a person sets `DESK_PORTAL_URL` on projects-api and
   notify-api.
7. env-doctor, `lerna.json`, `mise.toml`, `changeset-check.yml`, `shell/playwright.config.ts` changes go with the step that
   needs them. Each app's changeset goes with its step.

---

## Decisions (delegated, recorded)

- **default:** sign-in code is 8 digits; session cookie `__Host-desk_session`; portal port 5188; domain `desk.operai.welld.io`.
- **default:** limits:
  - code requests: 5 per email per hour, 20 per address per 10 min, 600 per hour in total;
  - verify: 30 per address per 10 min.
- **default:** the title is 1..200 characters. A ticket declares at most 10 files and holds at most 20.
- **scope:** no resend route for the access email. Remove and add again resends it.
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
  `desk-tickets.write`). activities-api enforces ticket-only, owner-only, open-only and the read allowlist. This **amends ADR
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

## Glossary candidates

- **sign-in code**: the 8-digit code emailed to a guest; valid 10 minutes, once, 5 wrong attempts (A22).
- **guest session**: what a sign-in code opens: 24 hours from sign-in, ended by sign-out or erasure (D6).
- **desk name**: the project's name, as the portal and the emails show it.

## Self-critique

One pass with the plan.md checklist. Fixed:
- The base's AC-1.5 "opened afterwards" half and AC-1.9 guest side now have named tests here (AC-5.4, AC-3.1, AC-3.8 rows) instead
  of being lost between plans.
- AC-4.1 needed a webhook ticket the portal cannot open yet; it now uses a ticket opened through `openDeskTicket` without a session,
  which D24 makes identical.
- The base's AC-6.4 matrix ran on a colleague-authored ticket only; the null-author case it no longer covers is a named check here.
- The confirm-window rule cited the resolved DRIFT-2; it now cites the amended AC-7.5.
- Entries added before this plan ships (R11) were an unstated gap of the split; now a risk with a decision for the gate.

Kept deliberately: security flag YES with frontier review; the shared desk-ticket path written once here rather than in the base,
so the base stays shippable with no dead code.
