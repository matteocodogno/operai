---
spec: 20261221
normative: false
reviewed: 2026-12-23
revision: 679d0adf
approved: 2026-12-23
---

# Corrections to the portal plan, approved by the user on 2026-12-23

Sources: one independent design review (B1 to B7 and notes N1 to N10), the gaps of `design.md` (G1 to G14) and the
contradictions found while writing the ADRs (A1, A2). Every one is accepted. This file is history: the plan, the spec and the
design carry the result, each change marked with its id (`R-B1`, `R-G2`, ...). None of B1 to B7 changes an acceptance criterion.

## Blocking findings

- **B1 Files declared at creation are not recorded** (plan § Description images, § activities-api system routes, migration).
  `confirm` skips the open check on the caller's `declaredAtCreate: true`, but no column says which files the PUT declared, and
  projects-api cannot know what to send. Always true breaks AC-5.6, always false breaks AC-5.1.
  Fix: `activity_file."declaredAtCreate" BOOLEAN NOT NULL DEFAULT false`, set only by the PUT; activities-api decides from the
  row; the member leaves the confirm request. Same change noted for the webhook plan.
- **B2 activities-api refuses descriptions the portal accepts** (plan § Body size). The 192 KiB cap covers only
  `POST /activities` and `PATCH /activities/{id}` (`activities-api/src/index.ts`, `isActivityWrite`); `/system/v1/*` gets 64 KiB.
  Fix: `PUT` and `PATCH /system/v1/desk-tickets/{id}` join the 192 KiB rule, with a test of a description near 128 KiB through
  both services.
- **B3 A refused file delete has already destroyed the object** (plan § activities-api system routes). The object is deleted
  before the conditional row delete, so a Start in between gives 409 with the file gone (AC-5.6). File create is an INSERT into
  `activity_file`, which a condition on `activity` does not guard.
  Fix: file create, file delete and a late file's confirm run in one transaction holding `SELECT ... FOR UPDATE` on the
  `activity` row; owner and open state are checked under it, then the object delete and the row write. Keep today's 409
  `image_in_use` (`activities-api/src/files/files.routes.ts`).
- **B4 Upload links last 60 seconds, are all issued at creation and cannot be renewed** (`POST_EXPIRES_SECONDS = 60`,
  `activities-api/src/lib/storage.ts`). On a normal uplink later files are refused by the bucket, and a lost description image
  makes every later save 422 `image_not_found`.
  Fix: one route that issues a new link for a file still `pending` and `declaredAtCreate`, inside the 1-hour window, same id,
  type and size, exposed on the portal API. Do NOT lengthen the 60 seconds: a second POST to the same key overwrites a
  confirmed object.
- **B5 A guest can store a description that crashes the ticket screen for everyone.** `DescriptionSchema` checks size, NUL,
  depth and image ids, not node shape (`activities-api/src/files/description.ts`); `RichTextView` trusts the shape
  (`operai-ui/src/rich-text/RichTextView.tsx`), and `TaskDrawer` has no error boundary near it.
  Fix: the system `PUT` and `PATCH` validate against a closed schema of the nodes, marks and attributes the library's editor
  produces, else 400 `validation_failed`. The user routes stay as they are.
- **B6 No limit on what a signed-in guest can write.** Each ticket emails the default assignee and can reserve 10 uploads.
  Fix: in projects-api, per guest id: 20 ticket creations per hour, 60 file declarations plus renewed links per hour; 429
  `too_many_requests` with `Retry-After`; `projects-api/src/lib/rateLimiter.ts`, named in the `check-single-replica` entry (D46).
- **B7 The delivery order stops projects-api in production.** `ACTIVITIES_INTERNAL_URL`, `DESK_PORTAL_URL` and
  `DESK_CODE_PEPPER` are required at startup, but the order sets one only in step 6 and never sets the others.
  Fix: a step before 4a where a person sets the three on projects-api and `DESK_PORTAL_URL` on notify-api. Startup stays strict.
  notify-api answers `skipped` / `not_configured` for a `desk_*` template without `DESK_PORTAL_URL`.

## Notes accepted

- **N1** `openDeskTicket` accepts an optional `ticketId` (the webhook writes its row with that id first).
- **N2** The system `PUT` is retried once with the same id after a timeout: it replays.
- **N3** `SysTicket.files` is a `SysFile` with only `uploadedByGuest`, never `FileView` (`uploadedBy` would name a colleague).
- **N4** For `keepAddress: false` templates notify-api stores a closed error code, never the provider's raw text.
- **N5** see G1 and G8.
- **N6** `sourceKey` is private in `meetings-api/src/calendar/routes/webhook.routes.ts`: copy it into projects-api without
  editing meetings-api.
- **N7** "An internal URL needs the pair" applies to the CRM and activities URLs only, so setups with only
  `NOTIFY_INTERNAL_URL` or `ESTIMAI_INTERNAL_URL` still start.
- **N8** On 404 `desk_not_found` the portal re-reads `/me`, to show the AC-3.9 page.
- **N9** see G3.
- **N10** Every portal database call goes through `withoutGuestData`, since `projects-api/src/index.ts` logs uncaught errors.

## Design gaps

- **G1** Fonts are self-hosted by the portal (D44): the font `@import` is split from `operai-ui/src/styles/tokens.css` so that
  the shell and the remotes keep loading exactly what they load today.
- **G2** `PortalDesk` gains `acceptsTickets: boolean` (it does not say closed or cancelled).
- **G3** `PortalFile` gains `removable: boolean`.
- **G4** `NewTicket` carries a caller-chosen `ticketId`, so a retry does not open a second ticket.
- **G5** CORS exposes `Retry-After` (portal routes and the Projects add-guest limit).
- **G6** Last save wins (D47); no version is added. The design's narrowing stays.
- **G7** `AttachmentItem` in `operai-ui` gains an optional `note`; add `operai-ui` to the components table and its order.
- **G8** The portal's content policy: `img-src` gains `blob:`; the editor's injected `<style>` is either allowed explicitly or
  not injected (its rules shipped in the portal's sheet). Prefer not injected. Checked on a built preview.
- **G9** The portal's file types and sizes are the task's (images 10 MiB, others 20 MiB, 10 at creation, 20 per ticket),
  enforced by the server.
- **G10** New criterion **AC-3.11** (D45): every page of the portal, signed in or not, shows the name "Service desk by wellD"
  and a link to wellD's privacy notice. The address is configuration; it is a go-live item owned by management.
- **G11** 16 px inputs for coarse pointers, as a rule in the portal, so that iOS does not zoom.
- **G12** The desk menu scrolls when it is taller than the screen.
- **G13** No placeholder in the editor.
- **G14** A test proves that Enter and Escape inside the contact combobox do not submit or close the add dialog.

## Contradictions with accepted ADRs

- **A1** A ticket whose owner entry cannot be found shows `unknown`, never `former`: "Former guest" means only that the owner
  said the guest was erased (ADR 20261221-a-guests-identity-..., plan § owner label).
- **A2** The same ADR's decision 3 says no other service receives a guest's address. notify-api receives it for one send and
  stores none: the wording is narrowed.
