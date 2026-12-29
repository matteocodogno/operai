---
spec: 20261221
feature: 20261221-service-desk-webhook
status: draft
---

# Plan: Service desk webhook: an application opens tickets on a desk

Spec: `specs/20261221-service-desk-webhook/spec.md` (approved 2026-12-21, 13 ACs). Ledger: `../20261221-service-desk/ledger.md`.
Branch `feat/service-desk`, based on `feat/project-hours`. The plan follows the working tree as it is on that branch.

One of four plans split on 2026-12-21 from the single S1 plan reviewed at gate 2 (D31). The design is unchanged. This plan holds
the desk's webhook key, its management routes and the webhook itself. A ticket the webhook opens reaches activities-api through the
**desk-ticket path** of the portal plan, unchanged.

The words are the glossary's (`.claude/context/glossary.md` § Service desk): **desk**, **guest**, **ticket**, **ticket owner**,
**default assignee**, **webhook key**. No calling application is named. The plan says "an external application".

---

## Depends on

- **Base plan** (`specs/20261221-service-desk/plan.md`): the desk, its list, `desk_guest` (with its erased shape), the desk
  management routes and their `project:manage` / `If-Match` rules, `DeskView`, the Desk card.
- **Portal plan** (`specs/20261221-service-desk-portal/plan.md`), steps 1, 3 and 4a only (its **[shared]** steps):
  - auth's `desk-tickets.write` scope and projects-api's client scopes;
  - activities-api's migration `…_desk_ticket_authors` (null author, guest uploader) and the system routes `PUT` and `confirm`
    of `/system/v1/desk-tickets/*`;
  - projects-api's `openDeskTicket`, `ACTIVITIES_INTERNAL_URL`, the service-token wiring and `src/lib/sourceAddress.ts`.

  The rest of the portal (sign-in, portal API, emails, desk-portal) is not needed. Built alongside the portal (D3, D22, D31): this
  plan can start as soon as those three steps are in.

---

## Architecture

### Shape

projects-api serves a third surface, next to the user-JWT routes and the portal:

- the **webhook** (`/webhook/v1/*`), behind a desk's webhook key, with no cookie and no CORS.

The desk gains a webhook key (one current key, D24), generated, rotated and revoked from the Desk card by a holder of
`project:manage` for the project's entity (D8, AC-7.13). A valid request names a listed guest; projects-api checks the key, the
limits, the desk and the project, then calls `openDeskTicket` (portal plan), which assigns the desk's default assignee (AC-7.2,
as AC-5.4). The key has no other route (AC-7.5).

### Components touched

| Component | Change | groma / owner id |
|---|---|---|
| `projects-api` | `src/desk/keys.*` (generate, rotate, revoke), `src/desk/webhook/*` (key verification, limits, create, confirm), `DeskView.key`; 1 migration | projects-api (`groma/` not present in the tree: no ids to cite) |
| `projects-ui` | Key panel on the Desk card; strings en/it | projects-ui |
| infra | `scripts/check-single-replica.ts` `why` for projects-api names the webhook limiters. No new variable, app or service | — |

activities-api, notify-api and auth do not change in this plan.

### Flow

**An external application opens a ticket (US-7)**

1. The application calls `POST /webhook/v1/tickets` with `Authorization: Bearer odk_<keyId>.<secret>`.
2. projects-api verifies the key, then the per-desk limit, the desk's state, the project's state, the body and the guest's entry
   on this desk (§ API contracts, refusals in order).
3. It writes the `desk_webhook_ticket` row with the caller-chosen ticket id, then calls `openDeskTicket` (portal plan): activities-api
   `PUT /system/v1/desk-tickets/{ticketId}`, owner = the named guest, assignee = the desk's default assignee, files declared as
   attachments. When the PUT fails, the row is deleted.
4. The application uploads each attachment to the bucket by presigned POST and confirms it through
   `POST /webhook/v1/tickets/{ticketId}/attachments/{fileId}/confirm`, which calls the system `confirm` with
   `declaredAtCreate: true`.

### Decisions and the alternatives rejected

**P6. The webhook key is a bearer secret (D23 decided the storage, the plan decides the wire).**
- Format: `odk_<keyId>.<secret>`. `keyId` is 16 random bytes and `secret` is 32 random bytes, both base64url.
- Stored: `keyId` and `SHA-256(secret)`. Verification is `timingSafeEqual`. An unknown `keyId` still runs one compare against a
  fixed dummy hash.
- Every failure gets one identical 401 (AC-7.4).
- TLS is required (Railway edge). A replayed request is harmless because of the optional `Idempotency-Key`.

*Rejected:*
- **An HMAC-signed request with a timestamp.** The verifier must hold the secret in a form it can sign with. D23 allows only a
  hash, and HMAC cannot be verified against a hash.
- **A per-desk OAuth client in auth's `SERVICE_CLIENTS`.** That makes auth host external clients, and every rotation is an env
  change made by a person.
- **mTLS.** Railway's edge terminates TLS.

ADR candidate C2.

**Key writes are desk writes.** Generating, rotating and revoking go through the same "any write" gate as the base's desk routes:
403 `forbidden` without `project:manage`, 403 `out_of_scope` for another entity, nothing changed (AC-7.13, D8). Each bumps the desk's
`version`.

### ADRs cited

- 20261112-system-endpoints-limited-per-verified-service: limits keyed on the verified principal (here the desk), plus one
  per-address count of invalid credentials.
- 20260714-invitation-lifecycle-derived-expiry-state: a key's validity is computed on read, never swept.
- 20261110-caller-chosen-ids-replace-cross-service-transactions: the ticket id written before the PUT.
- 20261113-task-description-files-in-activities-api-bucket: attachments by presigned POST.
- C4 of the portal plan (guest and webhook writes reach activities-api as `system:projects-api`).
- 20260807-optimistic-concurrency-version-if-match-cas-amends-0004 and 20261103-projects-tool-shape-and-authorization: `If-Match` on rotate, 403 `out_of_scope`.

### Predicted ADR paths (see § ADR candidates)

`docs/adr/20261221-a-desk-webhook-key-is-a-hashed-bearer-secret-per-desk-rotated-with-a-24-hour-overlap.md` (C2).

---

## Data model

### projects-api: migration `<timestamp>_desk_webhook`

The timestamp is taken when the migration is written, after the base's `20261221120000_service_desk`. The portal plan's migration
touches other tables, so the two apply in either order.

```prisma
model DeskWebhookKey {
  keyId        String    @id       // base64url, 22 chars
  deskId       String
  secretHash   String              // hex SHA-256(secret)
  createdAt    DateTime  @default(now())
  createdById  String
  validUntil   DateTime?           // NULL = current; set to supersede (now + 24 h) or end
  revokedAt    DateTime?
  desk         ServiceDesk @relation(fields: [deskId], references: [id], onDelete: Restrict)
  @@index([deskId])
  @@map("desk_webhook_key")
}
// SQL: CREATE UNIQUE INDEX desk_webhook_key_current ON desk_webhook_key ("deskId") WHERE "validUntil" IS NULL AND "revokedAt" IS NULL;

model DeskWebhookTicket {
  ticketId       String   @id      // the activities-api id projects-api chose
  deskId         String
  idempotencyKey String?           // ≤ 128 printable ASCII
  createdAt      DateTime @default(now())
  @@unique([deskId, idempotencyKey])
  @@map("desk_webhook_ticket")
}

// ServiceDesk (base plan) gains the back-relation: keys DeskWebhookKey[]
```

Notes:
- `ON DELETE Restrict`: a project is never deleted, so a desk is never deleted.
- **A key is valid** when `revokedAt IS NULL AND (validUntil IS NULL OR validUntil > now())`. "Current" means
  `validUntil IS NULL`. This rule is computed on read and never swept (ADR 20260714-invitation-lifecycle-derived-expiry-state).
- `DeskWebhookTicket` is how the confirm route knows a ticket was opened by **this** desk's webhook (AC-7.5). The row is
  written before the activities-api PUT (caller-chosen id). When the PUT fails, it is deleted. When the deletion fails too, the
  row stays inert: it points at no task, and a later confirm gets 404.

---

## API contracts

All errors are RFC 7807 with `code`. Request bodies are strict, so an unknown member is a validation error. projects-api answers
validation errors with **400 `validation_failed`**. Dates are ISO 8601.

### projects-api: key management (user JWT; `project:manage` for the entity)

```
POST   /projects/{id}/desk/key                                                      → 201 KeyIssued
POST   /projects/{id}/desk/key/rotate  If-Match                                     → 201 KeyIssued
DELETE /projects/{id}/desk/key                                                      → 204
```

```ts
// DeskView (base plan) gains:
type DeskViewKey = {
  key: { current: { createdAt: string } | null;
         previousValidUntil: string | null };  // AC-7.10, set while a superseded key is still valid
};
type KeyIssued = { key: string /* odk_<keyId>.<secret>, shown once (AC-7.1, AC-7.9) */; createdAt: string;
                   previousValidUntil: string | null };
```

`GET /projects/{id}/desk` never carries a key or a hash (AC-7.1). `KeyIssued` is sent with `Cache-Control: no-store`.

| Route | Refusals, in order |
|---|---|
| any key write | 403 `forbidden` (no `project:manage`) / 403 `out_of_scope` (another entity), nothing changed (AC-7.13); 404 `desk_not_found` |
| `POST key` | 409 `desk_inactive`; 409 `key_exists` (a current key exists: rotate instead, AC-7.8) |
| `POST key/rotate` | 428 / 409 `version_conflict`; 409 `no_key`; 409 `desk_inactive`. Effect: every still-valid superseded key ends now, the current key gets `validUntil = now + 24 h`, and a new current key is inserted. At most two keys are ever valid (AC-7.8, AC-7.9) |
| `DELETE key` | 404 `no_key` (nothing valid). Effect: `revokedAt = now` on every valid key (AC-7.12). **No `If-Match`**: a stale page must never stop a revoke. The version is still bumped |

Each key write bumps the desk's `version`.

### projects-api: webhook (`/webhook/v1/*`; `Authorization: Bearer odk_<keyId>.<secret>`; no cookies; no CORS)

```
POST /webhook/v1/tickets
  headers: Authorization, Content-Type: application/json, Idempotency-Key? (1..128 printable ASCII)
  body: { email: string, title: string /*1..200*/, description?: string /* plain text ≤ 10 000 */,
          attachments?: [{ fileId: UUIDv4, name, type, size }] /* ≤ 5, attachment kinds and limits of activities-api */ }
  → 201 { ticketId, uploads: Upload[] }
  → 200 { ticketId, replayed: true, uploads: [] }            same Idempotency-Key on the same desk
POST /webhook/v1/tickets/{ticketId}/attachments/{fileId}/confirm → 200 { fileId, stored: true }
```

`Upload` is the portal plan's type. The description reaches activities-api as `SysCreate.description = { text }` and the attachments
as `FileDecl` with `kind: "attachment"` (portal plan, system routes). The body cap is projects-api's global 64 KiB.

Refusals, in order. Every one writes nothing.

1. Credential missing, malformed, unknown, wrong, revoked or past `validUntil` → **401 `invalid_credentials`**, one
   byte-identical body (AC-7.4, AC-7.11, AC-7.12). Before that, an invalid-credential counter per source address applies:
   20 / 10 min → 429 `too_many_requests` (ADR 20261112 per-address count; the address read by the portal plan's
   `sourceAddress.ts`). The counter is consulted only after a failure.
2. Per-desk limit on valid requests (AC-7.7): 30 per 10 min and 500 per 24 h, counting creates and confirms → 429
   `too_many_requests` with `Retry-After`.
3. Desk deactivated → 409 `desk_inactive`. Project closed or cancelled → 409 `project_closed` (AC-7.6).
4. Body invalid → 400 `validation_failed`.
5. `email` without a current entry on **this** desk → 422 `guest_not_listed` (AC-7.3). The body is the same whether the address
   is unknown, erased or listed elsewhere.
6. Desk-ticket path not configured → 503 `desk_unconfigured` (portal plan).

Confirm is allowed only for a `ticketId` in `desk_webhook_ticket` for this key's desk, within 1 hour of creation. Otherwise it is
404 `ticket_not_found`. The key has **no** read, list, update or delete route (AC-7.5).

### Environment

No new variable. The webhook runs on the portal plan's `ACTIVITIES_INTERNAL_URL` and service credential.

---

## UI surface

**projects-ui** (loads `operai-ui/docs/building-pages.md` and `design-system.md` first; strings en + `it: typeof en`):
- **Key panel** on the Desk card (base): Generate / Rotate / Revoke.
  - The key is shown once in a dialog with copy (AC-7.1, AC-7.9), and "Previous key works until <formatDate time>" (AC-7.10).
  - Revoke is a ConfirmDialog; it is offered while any key is valid (AC-7.12).
  - The controls follow `/scope` `manage` (`may.manage`), like every other desk write (AC-7.13).

---

## Test strategy

**Scratch databases, never the dev ones.**
- projects-api forces `projects_test` (`src/test-support/env.ts`).
- A root `bun test <filter>` is never used.
- Every DB-backed test file this plan adds asserts at load that the database name ends in `_test`.
- The webhook has no e2e journey (as in S1): its behaviour is proven at integration level against fakes of activities-api.

**Levels:**
- **unit:** key format and parsing, constant-time verification with the dummy hash.
- **integration:** Hono app + real Postgres `projects_test`; activities-api and auth stubbed with in-process fakes that record calls.
  An erased guest is a fixture row (`email = NULL, erasedAt = now()`, base columns).
- **component:** vitest + Testing Library in projects-ui.

| AC | Level | Test file : what proves it |
|---|---|---|
| AC-7.1 | integration + component | `projects-api/src/desk/desk.keys.test.ts`: generate returns key once, DB holds hash only, GET desk has no key; `projects-ui/src/components/DeskCard.keys.test.tsx` |
| AC-7.2 | integration | `projects-api/src/desk/webhook.test.ts`: valid key + listed email → 201, activities PUT with owner and default assignee (as AC-5.4); after a change of default assignee, the new one |
| AC-7.3 | integration | `webhook.test.ts`: unlisted, erased, listed-elsewhere → identical 422 `guest_not_listed`, no PUT |
| AC-7.4 | integration | `webhook.test.ts`: missing, malformed, unknown id, wrong secret, revoked, expired → byte-identical 401, no PUT |
| AC-7.5 | integration | `webhook.test.ts`: GET/PATCH/DELETE on webhook paths → 404/405; confirm on a ticket not opened by this desk's webhook → 404; key on another desk's ticket → 404; confirm after 1 hour → 404 |
| AC-7.6 | integration | `webhook.test.ts`: inactive desk → 409 `desk_inactive`; closed/cancelled → 409 `project_closed`; no PUT |
| AC-7.7 | integration | `webhook.test.ts`: 31st request in 10 min → 429 + `Retry-After`, no PUT; other desk unaffected |
| AC-7.8 | integration | `desk.keys.test.ts`: second generate → 409 `key_exists`; partial unique index rejects a second current row |
| AC-7.9 | integration | `desk.keys.test.ts`: rotate → new key works, old works at +23 h 59 m |
| AC-7.10 | integration + component | `desk.keys.test.ts`: `previousValidUntil` = rotation + 24 h; `DeskCard.keys.test.tsx` shows it |
| AC-7.11 | integration | `desk.keys.test.ts`: old key at +24 h → 401 |
| AC-7.12 | integration | `desk.keys.test.ts`: revoke within overlap → both keys 401 at once |
| AC-7.13 | integration + component | `desk.keys.test.ts`: generate, rotate and revoke without `project:manage` → 403 `forbidden`, other entity → 403 `out_of_scope`; `desk_webhook_key` rows and the desk's `version` unchanged, and a still-valid key keeps working; `DeskCard.keys.test.tsx`: no key controls without `may.manage` |

**Mapped: 13 / 13.** Every AC has at least one test that can fail.

Further checks:
- projects-ui `catalogGaps` and the hardcoded-copy scan cover the key panel (the portal plan's AC-8.1 test, kept green).
- `mise run replicas:check` holds projects-api at 1, with the webhook and invalid-credential limiters named in its `why`.
- The owasp-reviewer pass covers the surfaces under Security.

---

## Risks

| # | Risk | Mitigation / early check |
|---|---|---|
| R5 | In-memory limiters (webhook per desk, invalid credentials per address) assume one replica | `check-single-replica.ts` entry for projects-api extended with these limiters |
| R8 | A deploy order mistake: the webhook live before the desk-ticket path is configured | Every create answers 503 `desk_unconfigured` and writes nothing until the token mints (portal plan R8) |
| R14 | *(split)* This plan runs on the portal plan's desk-ticket path, built in parallel | § Depends on names the three steps; the webhook starts once they are in. A change to `openDeskTicket` or the system `PUT`/`confirm` is made in the portal plan, and this plan's tests run against it |
| R15 | An application that uploads from a browser needs its origin in the activities bucket's CORS | Not planned: the key is a secret, so an application calls from its server (A19: the calling side is its own backlog). A browser caller is a new decision, not a configuration change |

---

## Security

**Security-sensitive: YES.** The plan adds an external application principal holding a bearer key, an inbound webhook that
creates records and file uploads in a person's name (any listed guest of the desk, D23 known trust), and secret material shown
once to a manager.

Recommend `owasp-reviewer` at the **frontier** tier, in parallel with QE. Surfaces:

1. `projects-api/src/desk/webhook/*`: key parsing, constant-time verification, identical 401, per-desk and per-address limits,
   idempotency, confirm scope (AC-7.5).
2. `projects-api/src/desk/keys.*`: random generation, hash-only storage, `no-store`, the partial unique index, rotation and revoke
   races, the `project:manage` gate (AC-7.13).
3. `projects-ui` key panel: the key shown once, never kept in state after the dialog closes, never logged.

---

## Delivery order

Each step is green on its own. Before step 1: the portal plan's steps 1, 3 and 4a are in (§ Depends on).

1. **projects-api:** migration, key routes, `DeskView.key`, webhook routes, limiters, `check-single-replica.ts` `why`.
2. **projects-ui:** key panel.

Each app's changeset goes with its step.

---

## Decisions (delegated, recorded)

- **default:** webhook limits: 30 per desk per 10 min and 500 per desk per 24 h, plus 20 invalid credentials per address per
  10 min.
- **default:** a webhook description is plain text up to 10 000 characters. A webhook ticket declares at most 5 files.

---

## Proposed envelope

No envelope is accepted for this spec yet; the user decides at this plan's gate.

```yaml
envelope:
  preauthorized:
    - create and migrate the local scratch database projects_test on the compose Postgres (:5435)
    - docker compose up -d postgres (never down -v)
    - pnpm install in projects-ui/; bun install in projects-api
  budgets: { fix_rounds: 2, review_rounds: 1, usd: 15 }
```

Not preauthorized, each one asked: any push (branch or PR); any Railway variable; any deploy; any force push.

---

## ADR candidates

- **C2:** A desk's webhook key is an application principal: a per-desk bearer secret `odk_<keyId>.<secret>`, stored as SHA-256,
  one identical 401, per-desk and per-address limits, rotation with a 24 h overlap of at most two valid keys, and revoke ends all
  at once. *Rejected:*
  - an HMAC-signed request with a timestamp (needs the secret retrievable, contradicts D23's hash-only storage);
  - per-desk OAuth clients in auth `SERVICE_CLIENTS`;
  - keys per application (D24).

  Path `docs/adr/20261221-a-desk-webhook-key-is-a-hashed-bearer-secret-per-desk-rotated-with-a-24-hour-overlap.md`. Plan § P6.

## Glossary candidates

- None. "Webhook key" is already in `.claude/context/glossary.md` § Service desk.

## Self-critique

One pass with the plan.md checklist. Fixed:
- AC-7.13 is new in the spec (split out of AC-1.3): mapped to the key routes' "any key write" gate, with a test that a refused
  rotate or revoke leaves a valid key working.
- The refusal list now names 503 `desk_unconfigured`, which the webhook inherits from the desk-ticket path and S1 stated only on
  the portal side.
- The confirm-after-1-hour case was in the contract but not in a test; added to AC-7.5's row.
- The plan's dependency on the portal is explicit (three steps), not implied by "alongside".

Kept deliberately: security flag YES with frontier review; no e2e journey for the webhook, as in S1; R15 recorded, not designed.
