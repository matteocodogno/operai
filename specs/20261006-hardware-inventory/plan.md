---
spec: 20261006
status: approved
approved: 2026-10-06
amended: 2026-12-23
---

# Plan: Hardware inventory and depreciation register

## Architecture

Two new deployables and changes to four existing ones. Names used throughout: app id
`inventory`, tool route `/inventory`, devices view `/devices`, backend `inventory-api`
(port 8083), remote `inventory-ui` (port 5178).

### New: `inventory-api` (Bun + Hono + Prisma, own logical DB `inventory`)

A JWKS resource server (ADR 20260703-jwt-resource-server-remote-jwks/0010) that is also authorization-enforcing, built as a
sibling of `refund-api` and copying its seams rather than sharing code (the repo has no
workspace, ADR 20260703-estimai-api-bun-hono-typescript):

- `src/auth/jwt.middleware.ts`, `src/auth/authz.middleware.ts`, `src/authz/resolveClient.ts`,
  `src/authz/conditions.ts` — copied from `refund-api/src/auth/*` and `refund-api/src/authz/*`.
  Permissions are resolved live from `auth GET /authz/resolve`, cached by `(sub, perm_epoch)`
  for 30 s, and an `auth` outage fails closed with 503 (ADR 20260716-refund-api-authorization-enforcing-resource-server).
- Feature directories: `assets/`, `assignments/`, `me/`, `depreciation/` (pure schedule
  maths + rules), `fiscal-years/`, `invoices/`, `history/`, `health/`, `openapi/`, `lib/`.
- `src/lib/storage.ts` + `src/lib/s3Residency.ts` — copied from `refund-api/src/lib/`;
  invoice files use the two-phase presigned upload and the EU allowlist check (ADR 20260716-eu-object-storage-refund-attachments).
  Own bucket configuration (`INVENTORY_S3_*`), never refund's credentials.
- `src/lib/identities.ts` — holder and actor display names resolved live from
  `auth POST /authz/users/identities`, failing soft to `status:"unknown"` (ADR 20260807-live-identity-resolution-by-id-fail-soft).
- `src/lib/notify.ts` — best-effort, after-commit, never-throws push to
  `notify-api POST /system/notifications`, authenticated with a **scoped service JWT**
  (see "Service authentication" below), not `NOTIFY_INTERNAL_TOKEN`.
- `scripts/import-legacy.ts` — the one-off loader for US-12 (not a route).

**Denial taxonomy** (ADR 20260716-refund-api-authorization-enforcing-resource-server): capability absent → 403; record outside the caller's
entity scope, or not the caller's own on `/me/*` → 404.

### New: `inventory-ui` (Vite + React federated remote)

Same stack and layout as `refund-ui` (`src/pages`, `src/components`, `src/lib/*Api.ts`,
`src/strings.ts` with a `noHardcodedStrings` test, `src/version.ts`). It exposes three
modules: `./App` (the gated tool), `./MyDevices` (the ungated devices view) and
`./version` (ADR 20260803-suite-version-generated-file-federated-export). The XLSX export of AC-8.8/8.9 is built in the browser with
`exceljs` from the fiscal-year JSON (the pattern `estimai-ui` already uses); the server
returns data, never a file. Copy is English only at launch, all of it through
`src/strings.ts`; server-composed notification text is English too (as `refund-api`'s is).

### The devices view is a second, ungated entry of the same remote — ADR candidate R2

US-4 must be reachable by users with no `inventory:access` grant, and
`createToolAccessBeforeLoad('inventory')` on `/inventory/$` would redirect them to
`/no-access`. The shell therefore gains a second route, `/devices`, child of `shellRoute`
with **no** `beforeLoad` guard and absent from `TOOLS`, which mounts `inventory/MyDevices`
through `RemoteMount` — the `/notify` shape (ADR 20260713-notification-center-standalone-service-shell-seam) applied to a remote that also has
a gated entry. `UserMenu` gets a "My devices" link next to "My profile". Server-side the
view is backed by `/me/*` routes that require only a valid JWT, skip `authzMiddleware`
entirely, and scope every query to the verified `sub` (the ADR 20260811-derived-projection-reuses-existing-gate-reconstructibility-test posture).

Rejected: a shell-native screen like `AccountScreen` (puts confirm/decline business logic
in the shell, against ADR 20260713-notification-center-standalone-service-shell-seam's rule); granting every user `inventory:access` (breaks
AC-9.6 — the tool would appear in everyone's sidebar).

### Authorization model (`auth`)

New catalog `auth/src/authz/catalogs/inventory.ts`, registered by `seed.ts` like
`REFUND_CATALOG`:

| Resource | Action | supportedConditions | Meaning |
|---|---|---|---|
| `inventory` | `access` | `[]` | tool appears in the sidebar |
| `asset` | `manage` | `["entity"]` | **inventory manager** (US-1/2/3, invoice fields) |
| `ledger` | `manage` | `["entity"]` | **hardware accountant** (US-5/6/7/8) |

Entity scope reuses ADR 20260716-entity-scoped-abac-refund-api's condition `{key:"entity", match:"user"}` and
`entityScopeForPermission`: a conditioned grant scopes the holder to their own
`user.entity`, an unconditioned grant covers both entities, and the resolver's
widest-wins union applies (ADR 20260713-authz-hand-rolled-rbac-abac-epoch-claims). Unlike refund, scope is evaluated per **asset**
(`asset.entity`), which is exact — an asset has one entity for life (AC-1.9).

Seeded grants: `admin` → all three, unconditioned; `accounting` → `inventory:access` +
`ledger:manage` entity-conditioned; a new system role `inventory-manager` →
`inventory:access` + `asset:manage` entity-conditioned.

Read access to an asset is granted by holding **either** `asset:manage` or
`ledger:manage` with scope over its entity. Which fields come back depends on which
(see API contracts).

### User directory for the assign picker — ADR candidate R4

An inventory manager must choose a holder among Operai users, and `auth` has no such read
outside `requireAdmin` (`/admin/users`); `POST /authz/users/identities` is id-keyed by
design (ADR 20260807-live-identity-resolution-by-id-fail-soft). `auth` gains `GET /authz/users/directory`, on the forwarded-caller-JWT
model, returning active users `{id, name, email, entity}` and gated on the caller holding
`asset:manage` (any scope). Rate-limited with the existing `lib/rateLimiter.ts`.
`inventory-ui` calls it directly through `shell/session`'s `apiFetch`.

Rejected: an exact-email decision endpoint in ADR 20260807-third-party-app-access-decision-endpoint-forwarded-jwt's style (a manager assigning a
laptop knows a colleague's name, not necessarily their address, and the holder filter of
AC-3.7 needs a list); reusing `/admin/users` (would require making inventory managers
suite admins).

### Service authentication for the notification push — ADR candidate R1

`inventory-api` would be the fourth holder of `NOTIFY_INTERNAL_TOKEN`; ADR 20260807-estimai-api-third-notify-internal-token-holder's hard
stop requires scoped service JWTs instead. Decision taken at the plan interview: build it
here for the new caller only.

- `auth` gains `POST /system/service-token` (client-credentials): the caller presents
  `clientId` + `clientSecret`; `auth` verifies the secret against a per-client entry in a
  new `SERVICE_CLIENTS` env map and returns a 5-minute RS256 JWT signed with the existing
  keypair: `sub="system:inventory-api"`, `aud=SERVICE_AUDIENCE` (a new value, distinct
  from `AUTH_AUDIENCE`, so a service token is never accepted on a user route and vice
  versa), `scope="notifications.push"`.
- `notify-api`'s `/system/notifications` accepts **either** the legacy `X-Internal-Token`
  **or** `Authorization: Bearer <service JWT>` verified through the existing JWKS with
  `audience: SERVICE_AUDIENCE` and a `scope` check. `/system/emails` is unchanged (the
  new scope does not grant it). `ORIGIN_APPS` gains `"inventory"`.
- `inventory-api` caches the token in memory until 60 s before expiry.
- `auth`, `refund-api` and `estimai-api` keep the shared token; migrating them is a
  named follow-up, not part of this feature.

Rejected: becoming the fourth shared-token holder (forbidden by ADR 20260807-estimai-api-third-notify-internal-token-holder); forwarding the
acting user's JWT to `notify-api` (the confirm/decline push is triggered by an employee
with no capability, so there is nothing to authorize it against); a keypair per service
with `notify-api` trusting several JWKS (ADR 20260807-estimai-api-third-notify-internal-token-holder names the existing JWKS).

### Schedules are derived on read; only closed years are stored — ADR candidate R3

An asset stores its price, purchase date and entity. Its depreciation rule is the latest
rule for its entity with `effectiveFrom <= purchaseDate` (ties broken by `createdAt`),
resolved on read like `resolveEffectiveRate` (ADR 20260714-invitation-lifecycle-derived-expiry-state/0023), and its schedule is a pure
function of those inputs. Nothing about an open year is persisted, so AC-5.9 and AC-6.2
need no recomputation job. Closing a fiscal year writes one immutable
`asset_year_figure` row per asset plus one `fiscal_year` row; closed-year reads come
only from those rows (AC-8.6). Imported assets carry their sheet figures as the same
rows with `source='imported'`, and the latest one is the anchor their remaining schedule
is spread from (AC-12.5).

Rejected: persisting each asset's whole schedule at registration (every rule or price
change becomes a rewrite, and AC-6.2 a migration); computing everything live with no
snapshot (a later bug fix or rule would silently change reported years).

### Other decisions (notes, not ADRs)

- **Closed-year guard.** `isClosed(entity, year) = year <= max(fiscal_year.year)` for the
  entity. Every dated write (register, edit price/date, dispose, create rule) and the
  close itself take `pg_advisory_xact_lock` on the entity in the same transaction, so a
  backdated write cannot race a close.
- **State transitions are compare-and-set** on `asset.status` / `assignment.status`
  (ADR 20260719-refund-batch-paid-lifecycle-extension's CAS idiom); a lost race is 409. Plain field edits are last-write-wins.
- **History is Tier 1** (ADR 20260804-two-tier-audit-assurance-auth-audit-log-application-level): `asset_event`, `depreciation_rule`, `fiscal_year` and
  `asset_year_figure` each get the raising `BEFORE UPDATE/DELETE` trigger of ADR 20260716-immutable-financial-audit-trail-refund/0024.
- **One rounding function**, `roundHalfUp`, with a shared `schedule-vectors.json` consumed
  by `inventory-api` tests and by `inventory-ui` (which only displays) — ADR 20260720-mileage-rate-money-precision-integer-micros's rule.

### Changes to existing apps

| App | Change |
|---|---|
| `auth` | `catalogs/inventory.ts` + seed; `GET /authz/users/directory`; `POST /system/service-token`; env `SERVICE_CLIENTS`, `SERVICE_AUDIENCE` |
| `notify-api` | `/system/notifications` accepts a scoped service JWT; `ORIGIN_APPS += "inventory"`; env `SERVICE_AUDIENCE` |
| `notify-ui`, `shell` | the `NotificationOriginApp` mirrors (`notify-ui/src/lib/severity.ts`, `shell/src/lib/notifications.ts`) gain `"inventory"` (found at task derivation) |
| `shell` | `TOOLS`/`ToolId` += `inventory`; routes `/inventory/$` (guarded) and `/devices` (unguarded); `runtimeRemotes.ts` + `vite.config.ts` remote; `session.ts` `getInventoryApiBaseUrl()`; `UserMenu` link; CSP `connect-src`/`script-src` in `vercel.json`; e2e helper `inventoryFixtures.ts` |
| repo | `compose.yaml` (DB `inventory`), `mise.toml` (dev/db tasks), `lerna.json` (+2 packages), `tools/env-doctor/manifest.ts`, `CLAUDE.md` tables, one changeset selecting `auth`, `notify-api`, `notify-ui`, `shell`, `inventory-api`, `inventory-ui` |

## Data model

New Prisma schema `inventory-api/prisma/schema.prisma`, one initial migration. Money is
`Int` cents throughout; dates are `@db.Date`.

```prisma
enum Entity          { welld_it welld_ch }
enum Currency        { EUR CHF }
enum AssetCategory   { laptop desktop phone tablet monitor peripheral other }   // spec O6
enum AssetStatus     { ordered in_stock assigned in_repair lost disposed }
enum AssignmentStatus{ pending confirmed declined cancelled }
enum DisposalReason  { ceded_to_employee sold scrapped returned_to_vendor lost }
enum FirstYearShare  { full half }
enum FigureSource    { closed imported }
enum UploadStatus    { pending stored }
enum AssetEventAction{ registered received edited assignment_created assignment_confirmed
                       assignment_declined assignment_cancelled returned repair_started
                       repair_finished marked_lost marked_found disposed
                       invoice_file_linked verified fiscal_year_closed imported }

model Asset {
  id                 String   @id @default(cuid())
  entity             Entity
  currency           Currency          // CHECK: welld_ch→CHF, welld_it→EUR (AC-1.2)
  category           AssetCategory
  description        String
  serialNumber       String?
  purchaseDate       DateTime @db.Date
  purchasePriceCents Int               // CHECK > 0
  status             AssetStatus
  holderUserId       String?           // auth user id, not a FK
  locationNote       String?
  supplier           String?
  invoiceRef         String?
  invoiceFileId      String?
  invoiceFile        InvoiceFile? @relation(fields: [invoiceFileId], references: [id])
  toVerify           Boolean  @default(false)
  legacyImported     Boolean  @default(false)   // schedule anchors on latest imported figure
  disposedOn         DateTime? @db.Date
  disposalReason     DisposalReason?
  salePriceCents     Int?
  createdByUserId    String
  createdAt          DateTime @default(now())
  updatedAt          DateTime @updatedAt
  @@index([entity, status])
  @@index([holderUserId])
  @@index([entity, invoiceRef])
  @@index([entity, purchaseDate])
  @@map("asset")
}

model Assignment {
  id               String   @id @default(cuid())
  assetId          String
  assigneeUserId   String
  status           AssignmentStatus @default(pending)
  createdByUserId  String
  createdAt        DateTime @default(now())
  resolvedAt       DateTime?
  resolvedByUserId String?
  @@index([assigneeUserId, status])
  @@index([assetId, createdAt])
  @@map("assignment")
}

model DepreciationRule {                 // append-only (trigger)
  id                     String   @id @default(cuid())
  entity                 Entity
  effectiveFrom          DateTime @db.Date
  usefulLifeYears        Int               // CHECK >= 1
  firstYearShare         FirstYearShare
  lowValueThresholdCents Int?              // CHECK >= 0
  residualCents          Int               // CHECK >= 0
  createdByUserId        String
  createdByEmail         String
  createdAt              DateTime @default(now())
  @@index([entity, effectiveFrom, createdAt])
  @@map("depreciation_rule")
}

model FiscalYear {                       // row exists ⇔ closed; append-only (trigger)
  id                String   @id @default(cuid())
  entity            Entity
  year              Int
  openingCents      Int
  disposalsCents    Int
  purchasesCents    Int
  depreciationCents Int
  closingCents      Int
  source            FigureSource
  closedByUserId    String
  closedAt          DateTime @default(now())
  @@unique([entity, year])
  @@map("fiscal_year")
}

model AssetYearFigure {                  // append-only (trigger)
  id                String   @id @default(cuid())
  assetId           String
  entity            Entity
  year              Int
  openingCents      Int
  purchaseCents     Int
  depreciationCents Int
  disposalCents     Int
  closingCents      Int
  source            FigureSource
  @@unique([assetId, year])
  @@index([entity, year])
  @@map("asset_year_figure")
}

model InvoiceFile {
  id              String   @id @default(cuid())
  entity          Entity
  invoiceRef      String
  objectKey       String   @unique       // inventory/{entity}/{id}/{safeName}
  fileName        String
  contentType     String
  sizeBytes       Int
  uploadStatus    UploadStatus @default(pending)
  createdByUserId String
  createdAt       DateTime @default(now())
  assets          Asset[]
  @@index([entity, invoiceRef])
  @@map("invoice_file")
}

model AssetEvent {                       // append-only (trigger); AC-11.1/11.2
  id          String   @id @default(cuid())
  assetId     String?                    // null only for fiscal_year_closed
  entity      Entity
  action      AssetEventAction
  actorUserId String                     // "system:legacy-import" for the import
  actorEmail  String
  oldValue    Json?
  newValue    Json?
  createdAt   DateTime @default(now())
  @@index([assetId, createdAt])
  @@index([entity, createdAt])
  @@map("asset_event")
}
```

Raw SQL in the same migration (Prisma cannot express these):

- `CREATE UNIQUE INDEX asset_serial_live ON asset (entity, "serialNumber") WHERE "serialNumber" IS NOT NULL AND status <> 'disposed'` (AC-1.5).
- `CREATE UNIQUE INDEX assignment_one_pending ON assignment ("assetId") WHERE status = 'pending'` (AC-2.2).
- The four `CHECK` constraints noted above.
- `*_immutable()` function + `BEFORE UPDATE` / `BEFORE DELETE` triggers on
  `depreciation_rule`, `fiscal_year`, `asset_year_figure`, `asset_event`, copied from
  `refund-api/prisma/migrations/20260720170000_mileage_rate/migration.sql`.
- Seed rows for AC-6.6: `welld_ch` (life 3, `full`, threshold null, residual 100) and
  `welld_it` (life 5, `half`, threshold 51646, residual 0), both `effectiveFrom
  2000-01-01`, actor `system:launch-seed`.

No migration touches `auth` or `notify-api` schemas; `auth`'s changes are catalog seed
data and two routes.

### Schedule function (the contract for `depreciation/schedule.ts`)

```
schedule(priceCents, purchaseYear, rule, anchor?) → [{year, depreciationCents, closingCents}]

D = priceCents − rule.residualCents            (D ≤ 0 → empty schedule)
no anchor:
  threshold set and priceCents ≤ threshold → single entry {purchaseYear, D, residual}
  n    = usefulLifeYears + (firstYearShare = half ? 1 : 0)
  full = roundHalfUp(D / usefulLifeYears)
  y1   = firstYearShare = half ? roundHalfUp(D / (2 × usefulLifeYears)) : full
  years 2..n−1 = full, each capped at what remains; year n = D − Σ(previous)
anchor {year A, bookValueCents V}  (legacyImported assets only):
  k = n − (A − purchaseYear + 1); k ≤ 0 or V ≤ residual → empty
  each of the k years = roundHalfUp((V − residual) / k); the last = remainder
disposal in year Y: entries from Y on are dropped; Y's figure is
  {depreciation 0, disposal = opening(Y) or priceCents if purchased in Y, closing 0}
```

Vectors that must pass (from the spec): 99815 / CH → 33238, 33238, 33239; 100000 / IT →
10000, 20000 ×4, 10000; 51646 / IT → 51646 in year 1; 51647 / IT → multi-year; anchor
V=53255, k=2 → 26578, 26577.

## API contracts

> Amended 2026-10-06 after the design stage (design.md gaps G1–G7, G9, G10), with the
> user's agreement: `GET /scope`, typed history changes, per-asset opening/purchase
> figures, `rule.effectiveFrom`, list order and search, invoice-file link rules,
> `serial_conflict` detail, the `system` identity status, and a lighter list payload.

`inventory-api`, base `http://localhost:8083`. Every route requires `Authorization:
Bearer <JWT>`. Errors are RFC 7807 Problem JSON with a `code` where listed. Money is
integer cents; dates are ISO 8601 (`YYYY-MM-DD` for calendar dates).

### Shared shapes

```ts
type Entity = "welld_ch" | "welld_it"
type Identity = { id: string; name: string | null
                  status: "active" | "deleted" | "unknown" | "system" }
// "system": actor ids starting with "system:" (launch seed, legacy import); never sent to auth

type AssetView = {                       // returned to asset:manage OR ledger:manage
  id: string; entity: Entity; currency: "CHF" | "EUR"
  category: AssetCategory; description: string; serialNumber: string | null
  purchaseDate: string; purchasePriceCents: number
  status: AssetStatus; holder: Identity | null
  pendingAssignment: { id: string; assignee: Identity; createdAt: string } | null
  locationNote: string | null; supplier: string | null; invoiceRef: string | null
  invoiceFile: { id: string; fileName: string } | null
  toVerify: boolean
  disposal: { disposedOn: string; reason: DisposalReason; salePriceCents: number | null } | null
  ledger?: Ledger                        // present ONLY when caller holds ledger:manage;
                                         // on GET /assets list items it is { bookValueCents } only
}
type Ledger = {
  bookValueCents: number                 // as of today
  rule: { id: string; effectiveFrom: string; usefulLifeYears: number
          firstYearShare: "full" | "half"
          lowValueThresholdCents: number | null; residualCents: number }
  schedule: { year: number; depreciationCents: number; closingCents: number
              closed: boolean }[]
}
type MyDevice = { assetId: string; description: string; category: AssetCategory
                  serialNumber: string | null; assignedAt: string }
type MyPending = MyDevice & { assignmentId: string }
```

`MyDevice` has no price or ledger key at all (AC-4.2).

### `/me/*` — JWT only, no catalog permission, always scoped to `sub`

| Route | Success | Errors |
|---|---|---|
| `GET /me/devices` | 200 `{ devices: MyDevice[], pending: MyPending[] }` | — |
| `POST /me/assignments/{id}/confirm` | 200 `{ device: MyDevice }` | 404 not addressed to caller or unknown; 409 `assignment_not_pending` |
| `POST /me/assignments/{id}/decline` | 204 | same as confirm |

### Scope — through `authzMiddleware`, no capability required

| Route | Success | Errors |
|---|---|---|
| `GET /scope` | 200 `{ asset: Entity[], ledger: Entity[] }` — the entities each capability covers for the caller; both empty when the caller holds neither, or holds an entity-conditioned grant with no `user.entity` | 503 `auth` unavailable |

Not under `/me/*`: it needs the resolved permissions, and `/me/*` deliberately skips
that (ADR 20261006-ungated-second-federated-entry-of-a-gated-remote).

### Assets — `asset:manage` unless stated

| Route | Body | Success | Errors |
|---|---|---|---|
| `GET /assets?entity&status&category&holderUserId&toVerify&invoiceRef&q&cursor&limit` | — | 200 `{ items: AssetView[], nextCursor: string \| null }` (either capability), ordered by `purchaseDate` descending then `id`; `q` is a case-insensitive substring match on `description` or `serialNumber` (AC-3.8) | 403 neither capability |
| `GET /assets/{id}` | — | 200 `AssetView` (either capability) | 404 unknown or out of scope |
| `GET /suppliers` | — | 200 `{ suppliers: string[] }` (either capability) — the distinct supplier names on assets in the caller's entity scope, alphabetical, case and spacing variants folded into the most used spelling; no parameter, the client filters (AC-10.8, ADR 20260811-client-side-autocomplete-server-projected-corpus-app-code-folding posture) | 403 neither capability |
| `POST /assets` | `{ entity, category, description, purchaseDate, totalPriceCents, quantity?: number (1–200, default 1), serialNumbers?: string[], received?: boolean (default true), supplier?, invoiceRef?, locationNote? }` | 201 `{ assets: AssetView[] }` | 422 validation; 403 entity out of scope; 422 `serial_count_mismatch` (`serialNumbers` must be omitted/empty or exactly `quantity` long, applied in order); 409 `serial_conflict` `{serialNumber, assetId}`; 409 `fiscal_year_closed` `{year}` |
| `PATCH /assets/{id}` | any of `{ category, description, serialNumber, locationNote, supplier, invoiceRef, toVerify, purchaseDate, purchasePriceCents }` | 200 `AssetView` | 409 `asset_disposed`; 409 `fiscal_year_closed` (price/date when any year ≥ purchase year is closed, old or new date); 409 `serial_conflict`; 422 unknown or immutable field (`entity`, `currency`) |
| `POST /assets/{id}/receive` | — | 200 `AssetView` | 409 `invalid_transition` `{from}` |
| `POST /assets/{id}/return` | — | 200 | 409 `invalid_transition` |
| `POST /assets/{id}/repair` · `/repair-done` · `/lost` · `/found` | — | 200 | 409 `invalid_transition`; 409 `assignment_pending` (`/lost`, `/repair`) |
| `POST /assets/{id}/assignments` | `{ assigneeUserId }` | 201 `AssetView` | 409 `invalid_transition` (not `in_stock`); 409 `assignment_pending`; 422 `unknown_user` (identity not `active`) |
| `POST /assignments/{id}/cancel` | — | 200 `AssetView` | 404; 409 `assignment_not_pending` |
| `GET /assets/{id}/history` | — | 200 `{ events: { id, action, actor: Identity, at, changes: { field: string, from: string \| number \| boolean \| null, to: string \| number \| boolean \| null }[] }[] }` (either capability; user ids in `from`/`to` of the `holder` field are returned as `Identity`) | 404 |

`PATCH` of `purchaseDate` / `purchasePriceCents` is allowed to `asset:manage`. An
accountant-only caller gets 403 on every route in this table except the three reads and
a `PATCH` whose body contains only `supplier` and/or `invoiceRef` (AC-10.1); any other
field in that body → 403.
Allowed transitions: `ordered→in_stock` (receive); `assigned→in_stock` (return);
`in_stock|assigned→in_repair`; `in_repair→assigned|in_stock` by holder presence;
`in_stock|assigned|in_repair→lost` (clears holder); `lost→in_stock`.

### Ledger — `ledger:manage`

| Route | Body | Success | Errors |
|---|---|---|---|
| `POST /assets/{id}/dispose` | `{ disposedOn, reason, salePriceCents?: number }` | 200 `AssetView` | 409 `asset_disposed`; 409 `assignment_pending` `{assignmentId}`; 409 `fiscal_year_closed`; 422 `disposed_before_purchase`; 422 `sale_price_not_allowed` (reason not `sold`/`ceded_to_employee`) |
| `GET /rules?entity` | — | 200 `{ rules: Rule[], inForceId: string }` | 403; 404 entity out of scope |
| `POST /rules` | `{ entity, effectiveFrom, usefulLifeYears, firstYearShare, lowValueThresholdCents: number \| null, residualCents }` | 201 `Rule` | 422 with `field`; 409 `fiscal_year_closed` |
| `GET /fiscal-years?entity` | — | 200 `{ years: { year, status: "open" \| "closed", closedAt: string \| null, closable: boolean }[] }` | 403 |
| `GET /fiscal-years/{entity}/{year}` | — | 200 `FiscalYearView` | 404 out of scope or before the entity's first year |
| `POST /fiscal-years/{entity}/{year}/close` | — | 201 `FiscalYearView` | 409 `previous_year_open`; 409 `already_closed`; 409 `nothing_to_close`; 409 `year_in_future` `{year}` (a year after the current UTC year; security review M1) |

```ts
type Rule = { id: string; entity: Entity; effectiveFrom: string; usefulLifeYears: number
              firstYearShare: "full" | "half"; lowValueThresholdCents: number | null
              residualCents: number; createdBy: Identity; createdAt: string }
type FiscalYearView = {
  entity: Entity; year: number; currency: "CHF" | "EUR"
  status: "open" | "closed"; closedAt: string | null
  rollForward: { openingCents: number; disposalsCents: number; purchasesCents: number
                 depreciationCents: number; closingCents: number }
  assets: { assetId: string; purchaseDate: string; description: string
            serialNumber: string | null; holder: Identity | null
            purchasePriceCents: number; openingCents: number; purchaseCents: number
            depreciationCents: number; disposalCents: number; closingCents: number }[]
}
```

There is no reopen route and no update/delete route for rules (AC-6.5, AC-8.7).

### Invoice files — either capability, scoped to `entity`

| Route | Body | Success | Errors |
|---|---|---|---|
| `POST /invoice-files` | `{ entity, invoiceRef, fileName, contentType, sizeBytes }` | 201 `{ id, upload: { url, fields } }` | 413 over 10 MiB; 415 not pdf/jpeg/png |
| `POST /invoice-files/{id}/confirm` | — | 200 `{ id, fileName }` | 409 `upload_not_found` (HEAD miss or size mismatch); 404 for anyone but the uploader (security review L2) |
| `PUT /invoice-files/{id}/assets` | `{ assetIds: string[] }` | 200 `{ linked: string[] }` | 409 `invoice_ref_mismatch` `{assetId}`; 409 `asset_disposed` `{assetId}`; 404 any asset out of scope |
| `GET /invoice-files/{id}/url` | — | 200 `{ url, expiresInSeconds: 60 }` | 404 out of scope, not `stored`, or caller has no capability |

Link rules: linking a file to an asset that already has one replaces that asset's link
(the old `invoice_file` row and object are kept); there is no unlink route. A `PATCH`
that changes an asset's `invoiceRef` clears its `invoiceFileId` in the same transaction.
Both write an `invoice_file_linked` history event.

### `auth`

| Route | Auth | Success | Errors |
|---|---|---|---|
| `GET /authz/users/directory` | user JWT; caller must hold `asset:manage` | 200 `{ users: { id, name: string \| null, email, entity: string \| null }[] }` (active only, name-sorted) | 403; 429 with `Retry-After` |
| `POST /system/service-token` | body `{ clientId, clientSecret }` | 200 `{ token, expiresInSeconds: 300 }` | 401 (identical body for unknown client and wrong secret); 429 |

### `notify-api`

`POST /system/notifications` — body unchanged. Auth is now `X-Internal-Token` **or**
`Authorization: Bearer` with `aud = SERVICE_AUDIENCE` and `scope` containing
`notifications.push`; 401 otherwise; a user JWT (`aud = AUTH_AUDIENCE`) is still 401.
`inventory-api` sends `originApp: "inventory"`, `link.href: "/devices"` to an assignee and
`"/inventory/assets/{id}"` to a manager.

### Environment

`inventory-api`: `DATABASE_URL`, `ALLOWED_ORIGINS`, `AUTH_JWKS_URL`, `AUTH_ISSUER`,
`AUTH_AUDIENCE`, `AUTH_BASE_URL`, `PORT` (8083), `NODE_ENV`, `INVENTORY_S3_ENDPOINT` /
`_REGION` / `_BUCKET` / `_ACCESS_KEY_ID` / `_SECRET_ACCESS_KEY` /
`_EU_ENDPOINT_HOSTS`, `NOTIFY_INTERNAL_URL`, `SERVICE_CLIENT_ID`,
`SERVICE_CLIENT_SECRET`. `auth`: `SERVICE_CLIENTS`, `SERVICE_AUDIENCE`, plus a
`*_RATE_LIMIT` / `*_RATE_LIMIT_WINDOW_MS` pair with defaults for each of the two new
routes (the `APP_ACCESS_CHECK_RATE_LIMIT` pattern). `notify-api`:
`SERVICE_AUDIENCE`. All added to `tools/env-doctor/manifest.ts` (`SERVICE_AUDIENCE`
under `SHARED_VARS` for `auth` + `notify-api`).

## Test strategy

Levels: **unit** = pure functions (bun test / vitest); **integration** = `inventory-api`
route tests against Postgres with the `test-support/testAuth.ts` pattern; **e2e** =
Playwright in `shell/e2e/inventory-*.spec.ts`; **script** = the import run against a
fixture sheet in an integration test.

| AC | Level | Test |
|---|---|---|
| AC-1.1, 1.6, 1.8 | integration | `POST /assets` creates `in_stock` / `ordered`; missing or non-positive fields → 422, no row; `/receive` |
| AC-1.2, 1.9 | integration | currency follows entity; DB `CHECK` rejects a mismatch; `PATCH entity` → 422 |
| AC-1.3 | unit + integration | `splitPrice(total, n)` sums exactly, remainder on last; N rows created |
| AC-1.4, 1.5 | integration | no serial accepted; duplicate live serial → 409; same serial after disposal accepted |
| AC-1.7 | integration | purchase date in a closed year → 409 `fiscal_year_closed` |
| AC-2.1–2.5, 2.10 | integration | assignment state machine incl. partial-unique-index race (two concurrent assigns → one 409) |
| AC-2.6 | integration | pending row unchanged with clock advanced 30 days; no code path reads `createdAt` to transition |
| AC-2.7 | integration | confirm/decline by a different `sub` → 404 |
| AC-2.8, 2.9 | integration + e2e | notify client called after commit with recipient and link (stubbed `notify-api`); e2e: bell shows the notification and its link opens `/devices` |
| AC-3.1–3.5 | integration | every allowed transition and one disallowed per status → 409 |
| AC-3.6 | integration | `PATCH locationNote` leaves status and holder untouched |
| AC-3.7 | integration | each filter alone and combined returns exactly the matching set |
| AC-3.8 | integration | `q` matches description and serial case-insensitively, combines with filters, and respects entity scope |
| AC-4.1, 4.4 | integration + e2e | `/me/devices` for holder, pending addressee, and empty; e2e as a user with zero grants reaching `/devices` |
| AC-4.2 | integration | response JSON of `/me/devices` contains no key matching `/price|cents|ledger|schedule/i` |
| AC-4.3 | integration | grant-less user on `GET /assets/{id}` of someone else's asset → 404; on `GET /assets` → 403 |
| AC-5.1, 5.4, 5.5, 5.6 | unit | `schedule-vectors.json` |
| AC-5.2 | unit | 1 Jan and 31 Dec purchases give identical year-1 amounts |
| AC-5.3 | unit + integration | book value is `residual` for years after the schedule; unchanged until dispose |
| AC-5.7 | integration | `ordered` asset has a schedule starting in its purchase year |
| AC-5.8 | integration | accountant `GET /assets/{id}` returns `ledger` with every year |
| AC-5.9 | integration | price edit with all years open changes the schedule; with a closed year → 409 |
| AC-6.1 | integration | `GET /rules` lists past, current, future and marks `inForceId` |
| AC-6.2 | integration | new rule at D changes schedules only for assets purchased ≥ D |
| AC-6.3, 6.4 | integration | closed-year effective date → 409; invalid fields → 422 naming the field |
| AC-6.5 | integration | actor and time recorded; raw `UPDATE`/`DELETE` on the table raises |
| AC-6.6 | integration | fresh migration has the two launch rules |
| AC-7.1, 7.5, 7.6 | integration | dispose from each status; pending → 409; every later action → 409 `asset_disposed` |
| AC-7.2, 7.7, 7.8 | unit + integration | disposal-year figure: start-of-year value, and price when bought the same year; zero depreciation after; book value 0 |
| AC-7.3 | integration | sale price stored and returned; roll-forward identical with and without it |
| AC-7.4 | integration | closed-year date → 409; before purchase → 422 |
| AC-8.1, 8.2, 8.3 | unit + integration | property test over generated asset sets: equation holds, lines equal per-asset sums, opening(Y+1) = closing(Y) |
| AC-8.4, 8.5 | integration | close writes `fiscal_year` + figures; closing out of order → 409 |
| AC-8.6 | integration | close, then add a rule / edit an open-year asset; closed-year response byte-identical |
| AC-8.7 | integration | no reopen route (404/405); raw `DELETE` on `fiscal_year` raises |
| AC-8.8, 8.9 | unit (inventory-ui) + e2e | workbook builder: columns, one row per asset, five lines, "provisional" mark for an open year; e2e download has a non-zero `.xlsx` |
| AC-9.1, 9.2, 9.3 | integration | route × capability matrix test generated from the route table; inventory-only response has `purchasePriceCents` and no `ledger` |
| AC-9.4, 9.5 | integration | entity-conditioned vs unconditioned grant on list, detail, rules, fiscal years |
| AC-9.6 | e2e | grant-less user: no Inventory sidebar entry, `/inventory` → `/no-access`, `/devices` works |
| AC-9.7 | integration | covered by the matrix test hitting routes directly; plus `auth` outage → 503 |
| AC-10.1, 10.2, 10.3 | integration | fields stored; multi-unit shares them; `invoiceRef` filter within scope |
| AC-10.4, 10.6 | integration (MinIO) | mint → upload → confirm → url; wrong type 415, oversize 413, nothing stored |
| AC-10.5 | integration | one `invoice_file` row linked to N assets; mismatching ref → 409 |
| AC-10.7 | integration | holder with no capability → 404 on `/invoice-files/{id}/url`; other-entity accountant → 404 |
| AC-11.1 | integration | one event per mutating route, asserted in the matrix test |
| AC-11.2 | integration | raw `UPDATE`/`DELETE` on `asset_event` raises |
| AC-11.3, 11.4 | integration | history order; holder timeline reconstructed from events for an assign → return → assign sequence |
| AC-12.1, 12.6, 12.7, 12.8, 12.9 | script | fixture sheet with a multi-unit row, an unassigned row, a matched and an unmatched assignee, a cession row, an "Ordinato" row |
| AC-12.2, 12.3 | script | imported figures equal the fixture's cents; years ≤ 2025 report closed |
| AC-12.4 | script | import exits non-zero unless Σ closing(2025) equals the `--expected-opening-cents` argument |
| AC-12.5 | unit | anchor vector in `schedule-vectors.json` |
| AC-12.10 | integration | `toVerify=true` filter |

Service-token work has its own tests outside the AC table: `auth` (token claims, wrong
secret, rate limit), `notify-api` (service JWT accepted; user JWT, wrong `aud`, missing
scope and expired all 401; `/system/emails` rejects the service JWT; legacy token still
accepted).

## Risks

- **R-1 The sheet does not reconcile (spec O3/O4/O5).** The import cannot be accepted
  until accounting names the opening balance. Mitigation: AC-12.4 is a hard assertion in
  the script with the figure as an argument, so everything else can be built and tested
  against a fixture now. Early check: send O3–O5 to accounting before task derivation.
- **R-2 The sheet has no per-year depreciation before 2024**, only a value at
  31.12.2023. AC-12.2 is implemented as "every amount the sheet contains"; years before
  2024 are closed with only that closing value. If accounting needs earlier yearly
  figures in the tool, that is a spec amendment.
- **R-3 The wellD IT rule is unconfirmed (O1)** and no IT data exists (O2). Mitigation:
  the rule is a seeded row, not code; a correction before any IT year is closed is a new
  rule row. Early check: O1 answered before the first `welld_it` asset is registered in
  production.
- **R-4 Signing a non-user JWT with auth's keypair.** `auth` issues JWTs through
  better-auth's jwt plugin; minting a token with a system `sub` and a different `aud`
  with the same `kid` is unproven here. Early check: the first `auth` task is a contract
  test that a minted service token verifies through `createRemoteJWKSet` in `notify-api`.
  Fallback: sign directly with `jose` using `JWT_PRIVATE_KEY`.
- **R-5 Two federated entries from one remote** (`./App` and `./MyDevices`) mounted on
  different shell routes have no precedent. Early check: a shell router test plus
  `mf-singleton.spec.ts` extended to `/devices` before any screen is built.
- **R-6 Entity restriction means "own entity".** A conditioned grant scopes a user to
  their `user.entity`; a CH employee cannot be restricted to IT only. This matches
  refund (ADR 20260716-entity-scoped-abac-refund-api) and AC-9.4 as written, but is narrower than free choice of entity.
- **R-7 A user with no `entity` and a conditioned grant** resolves to a null scope and
  sees nothing. Mitigation: explicit test; surfaced in the admin role composer as today.
- **R-8 Live roll-forward cost.** Open-year figures are computed per request over all
  assets of an entity (hundreds, not millions). Early signal: integration test with
  2,000 assets must answer `GET /fiscal-years/{e}/{y}` under 500 ms.
- **R-9 Soft-deleted holders.** A deleted user remains `holderUserId`; identity resolves
  to `deleted` and the manager must take the device back by hand. No automatic return.

## Security

**YES.** New authorization-enforcing resource server with two capabilities and entity
scoping; a new ungated route that must never leak price or other users' assets; a new
user-directory endpoint exposing names and emails; file upload to object storage;
personal data (who holds which device, full history); a new service-to-service
credential and token endpoint on the identity service; financial records with
immutability guarantees. Schedules an owasp-reviewer pass in parallel with QE.

## ADR candidates

Recorded as ADR 20261006-scoped-service-jwt-fourth-notify-caller to ADR 20261006-user-directory-endpoint-capability-gated on 2026-10-06.

- **R1** → `docs/adr/20261006-scoped-service-jwt-fourth-notify-caller.md` — scoped,
  auth-minted service JWT for `inventory-api`, coexisting with the legacy token; realises
  ADR 20260807-estimai-api-third-notify-internal-token-holder's hard stop. Rejected: fourth shared-token holder; forwarded user JWT;
  per-service keypairs.
- **R2** → `docs/adr/20261006-ungated-second-federated-entry-of-a-gated-remote.md` — a gated
  tool remote may expose a second entry mounted at an unguarded shell route, backed by
  `/me/*` routes scoped to `sub`. Rejected: shell-native screen; universal access grant.
- **R3** → `docs/adr/20261006-depreciation-derived-on-read-closed-years-snapshotted.md` —
  schedules derived on read, closed years stored immutably. Rejected: persisted
  schedules; fully live with no snapshot.
- **R4** → `docs/adr/20261006-user-directory-endpoint-capability-gated.md` — `auth GET
  /authz/users/directory` gated on a catalog permission; narrows ADR 20260807-live-identity-resolution-by-id-fail-soft's "no search"
  for capability holders. Rejected: exact-email decision endpoint; reuse of
  `/admin/users`.

## Amendments after the security review (2026-10-08)

Applied in code by commits `da898e8`, `e422feb`, `0c8156c`, `a5f68af`, `eb0f9a2`; where this
section disagrees with earlier text, this section wins.

- **Close (M1):** a year after the current UTC calendar year is refused with 409
  `year_in_future` `{year}`; the list route's `closable` uses the same function. The current
  year itself stays closable (a stricter "year has ended" rule is an open spec decision).
- **Invoice files (L1, L2):** the presigned POST lives 60 s; `invoice_file` gains a nullable
  `etag` recorded at confirm, and the download-URL route re-checks size and ETag (404 on
  mismatch). Only the uploader may confirm. `POST /invoice-files` answers 429
  `too_many_pending_uploads` beyond 20 pending files minted by one user in the last hour.
- **Entity scope (L3):** a grant carrying a condition `inventory-api` does not recognise
  contributes nothing. This is deliberately stricter than refund-api's ADR 20260716-entity-scoped-abac-refund-api helper, which
  treats such a grant as unscoped.
- **Body size (L7):** every request body is capped at 64 KiB (413 Problem); `POST
  /invoice-files` keeps its 8 KiB cap.

## Amendment 2026-12-23 — offices (US-14) and reminders (US-15)

> **Owner-requested fix round 2026-12-23**, after the official eval (`eval-report.md`, FAIL 62.4), which marked spec
> fidelity down because this plan had no contract or data model for the two stories added to the spec on 2026-11-18
> (spec § Amendments A2, A3) and built in T49–T52 (`e64a7744`, `58c62d30`). Everything below except § A6 is taken
> from the code at `053e2eca`. § A6 is the fix round now being built, written as the decided contract. Its column
> names follow the migrations `20261223100000_reminder_lease_and_backoff` and
> `20261223100100_truncate_guards_and_office_change`. Where the code and this section disagree on a name, the
> migration is right. The sections above stay as approved. Where this section disagrees with them, this section wins.

### A1. Architecture (additions)

- **New feature directory `src/offices/`** (`offices.routes.ts`) holds the office list and writes, and
  `POST /assets/{id}/office-assignment`. An office is reference data that **both entities share**. Its `entity` is
  information only (owner, 2026-11-18): an asset of either entity may be held by any office. Scope is still
  checked on the office's entity for the office's own writes, and on the **asset's** entity for an assignment.
- **The holder is a person or an office.** `asset.holderOfficeId` sits beside `holderUserId`, and the database
  refuses both at once. Assigning to an office is **immediate**: the asset becomes `assigned`, held by the office,
  and no confirmation is asked (the office is not a person). The transitions already in place treat an office as a
  holder. Return and lost clear it (`transitions.repo.ts`). Dispose clears it (`ledger/dispose.repo.ts`). Repair keeps
  it, and repair-done goes back to `assigned` because a holder is present. History records the office's name **as it
  was then** (`officeName`). The fiscal-year table names it as it is now.
- **Reminders** (ADR 20261118-assignment-reminders-in-process-scheduler-claimed-by-cas, amended 2026-12-23):
  - `src/assignments/reminderClock.ts` is the pure due rule, shared by the scheduler and the asset view.
  - `src/assignments/reminders.ts` holds the claim/send/record logic, the tick (`runDueReminders`) and the
    forced reminder (`remindNow`).
  - `startReminderScheduler()` is called from `src/index.ts` at boot. It ticks every 15 minutes, `unref`'d, with
    one tick at a time per process.
  - A reminder is a notify-api **email notice** (`email: true`), so it is in-app plus email. notify-api resolves the
    address from `auth`, and inventory-api never learns it (ADR 20261101-notify-api-resolves-email-notice-address-from-auth).
  - Repeat safety rests on notify-api's caller-scoped `idempotencyKey`
    (ADR 20261117-notify-api-system-routes-protect-against-repeats-by-a-caller-scoped-idempotency-key-…). See § A6.
- **Reminders are an action, not derived state.** ADR 20260714-invitation-lifecycle-derived-expiry-state still holds:
  being *due* is derived on every tick and every read, and only the last sending is stored. The tick exists because
  a reminder must go out even when nobody reads anything.
- **Changes to existing apps:**
  - `auth`'s `SERVICE_CLIENTS` entry for `inventory-api` gains `emails.send` (scope `notifications.push emails.send`).
  - `tools/env-doctor/manifest.ts` gains `requiredScopes: ["notifications.push", "emails.send"]` for `inventory-api`.
  - `auth/.env.example` shows the same (security I3).
  - No schema change in `auth` or `notify-api`.

### A2. Data model (additions)

Four migrations follow the init:

- `20261118100000_offices` (T49).
- `20261118160000_assignment_reminders` (T51).
- The two 2026-12-23 migrations of § A6.

```prisma
enum AssetEventAction { … assigned_to_office assignment_reminded }   // appended (ALTER TYPE … ADD VALUE)

model Office {                           // never deleted: archived (archivedAt) and restored
  id         String    @id @default(cuid())   // seeded ids: office_ch_agno, office_ch_lugano, office_yoroom_milano
  name       String                           // trimmed, 1–80 chars; unique ignoring case (raw SQL below)
  entity     Entity                           // information only
  archivedAt DateTime?
  createdAt  DateTime  @default(now())
  updatedAt  DateTime  @updatedAt
  assets     Asset[]
  changes    OfficeChange[]                   // § A6 (c)
  @@map("office")
}

model Asset {                            // additions
  holderOfficeId String?
  holderOffice   Office?  @relation(fields: [holderOfficeId], references: [id], onDelete: Restrict)
  @@index([holderOfficeId])
}

model Assignment {                       // additions
  lastReminderAt    DateTime?            // the clock: the last reminder sent (automatic or forced)
  reminderCount     Int @default(0)      // reminders sent; CHECK >= 0
  reminderClaimedAt DateTime?            // § A6 (a): the lease of an attempt in flight
  reminderFailures  Int @default(0)      // § A6 (a): consecutive failed attempts; CHECK >= 0
  reminderRetryAt   DateTime?            // § A6 (a): no automatic attempt before this
  @@index([status, createdAt])
}

model OfficeChange {                     // § A6 (c); append-only, Tier 1
  id          String             @id @default(cuid())
  officeId    String             // FK office, ON DELETE RESTRICT
  actorUserId String             // auth user id, NO FK; no email, no name stored
  action      OfficeChangeAction // created | renamed | entity_changed | archived | restored
  changes     Json
  at          DateTime @default(now())
  @@index([officeId, at])
  @@map("office_change")
}
```

Raw SQL that Prisma cannot express:

- `CREATE UNIQUE INDEX office_name_ci_key ON office (lower(name))`. A name is unique ignoring case, and the index decides a race.
- `CHECK office_name_length (char_length(btrim(name)) BETWEEN 1 AND 80)`. This is the length the API validates.
- `CHECK asset_one_holder ("holderUserId" IS NULL OR "holderOfficeId" IS NULL)` (AC-14.5).
- FK `asset.holderOfficeId → office.id ON DELETE RESTRICT`. An office that holds assets cannot be deleted even by hand.
- Seed rows (AC-14.1, owner 2026-11-18): `CH - Agno` (`welld_ch`), `CH - Lugano` (`welld_ch`), `YoRoom - Milano` (`welld_it`).
- `CHECK assignment_reminder_count_nonnegative`, plus the § A6 checks and triggers.

### A3. API contracts (additions)

**Shared shapes.** These members are added to the shapes above:

```ts
type OfficeRef  = { id: string; name: string }          // an asset never shows the office's entity (AC-14.6)
type OfficeView = { id: string; name: string; entity: Entity; archived: boolean
                    assetCount: number }                  // assets it holds now

type AssetView = { …
  office: OfficeRef | null                                // never together with holder
  pendingAssignment: { id; assignee: Identity; createdAt: string
                       reminderCount: number              // AC-15.3
                       lastReminderAt: string | null
                       nextReminderAt: string | null      // when the next AUTOMATIC one is due; see § A6 (a)
                     } | null
}
type FiscalYearView = { … assets: { …; holder: Identity | null; office: OfficeRef | null }[] }
```

History events use the existing `changes` shape.

| Event | `changes` |
|---|---|
| `assigned_to_office` | `{status: in_stock→assigned}` and `{field: "office", from: null, to: <name>}` |
| Return, lost or dispose of an office-held asset | adds `{field: "office", from: <name then>, to: null}` |
| `assignment_reminded` | `{field: "reminder", from: n, to: n+1}`. The actor is the manager, or `system:reminders` (identity status `system`) for an automatic reminder. |

**Offices.** Validation failures are 422 with `field` (`validationHook`). Bodies are strict, so an unknown member is 422.

| Route | Capability | Body | Success | Errors |
|---|---|---|---|---|
| `GET /offices` | `asset:manage` or `ledger:manage`, any entity | — | 200 `{ items: OfficeView[] }`: **every** office of both entities, archived included, ordered by name then id (AC-14.6) | 403 neither capability |
| `POST /offices` | `asset:manage` over `entity` | `{ name: string (trimmed, 1–80), entity }` | 201 `OfficeView` | 403 entity out of scope; 409 `office_name_taken`; 422 |
| `PATCH /offices/{id}` | `asset:manage` over the office's entity, **and** over the new `entity` when it changes | any of `{ name, entity, archived: boolean }`. `archived: true` archives (an already archived office keeps its `archivedAt`), `false` restores | 200 `OfficeView` | 404 unknown or the office out of scope; 403 new entity out of scope; 409 `office_name_taken`; 409 `office_in_use` `{ assetCount }` (archiving an office that holds assets); 422 |
| `POST /assets/{id}/office-assignment` | `asset:manage` over the **asset's** entity, any office | `{ officeId }` | 200 `AssetView`, `status: "assigned"`, `office` set, `holder: null` | 404 asset unknown or out of scope; 409 `asset_disposed`; 409 `invalid_transition` `{from}` (not `in_stock`, or lost the CAS); 409 `assignment_pending` `{assignmentId}`; 422 `office_not_found` `{field: "officeId"}` (unknown or archived) |

How offices are written:

- **Archive against assign.** Both `PATCH /offices/{id}` and the office assignment take `SELECT … FOR UPDATE` on the
  office row inside their transaction. The assignment also takes `lockAsset`. So an archive and an assignment to the
  same office are serialised. The archive counts the assets held under the lock, and the assignment re-reads
  `archivedAt` under the lock, so an archived office never gains an asset.
- **The assignment's state change** is a CAS: `updateMany WHERE status='in_stock' AND holderUserId IS NULL AND holderOfficeId IS NULL`.
- **No `If-Match`.** Office field edits are last-write-wins, like the other plain field edits (§ Other decisions).
- **An empty `PATCH` body** answers 200 and changes nothing.

**Assets and assignments (additions):**

| Route | Capability | Success | Errors |
|---|---|---|---|
| `GET /assets?…&officeId` | either | the list filtered to assets held by that office (AC-14.4) | as before |
| `POST /assignments/{id}/remind` | `asset:manage` over the asset's entity | 200 `AssetView`; `pendingAssignment` carries the new `reminderCount`, `lastReminderAt` and `nextReminderAt` (now + 7 days) | 404 unknown or out of scope; 409 `assignment_not_pending`; 409 `reminder_too_soon` `{ retryAfterSeconds }` within 1 h of `lastReminderAt`, or when another attempt holds the claim; 502 `reminder_not_sent` when notify-api did not take it (nothing changed, back-off included) |

Interactions with the existing routes:

- `POST /assets/{id}/assignments` (to a person) needs `in_stock`. An asset held by an office is therefore
  `409 invalid_transition` until it is returned.
- Return, lost and dispose clear `holderOfficeId` together with `holderUserId`.

**Capability × route rows** for `src/test-support/routeMatrix.ts`. These rows exist. `GET /offices` is marked
`crossEntityReference`, so the matrix does not apply its out-of-entity body rule there.

| Route | `asset:manage` (own entity) | `ledger:manage` only | neither | out of entity scope |
|---|---|---|---|---|
| `GET /offices` | 200 | 200 | 403 | 200 (reference data) |
| `POST /offices` | 201 | 403 | 403 | 403 |
| `PATCH /offices/{id}` | 200 | 403 | 403 | 404 |
| `POST /assets/{id}/office-assignment` | 200 + `assigned_to_office` | 403 | 403 | 404 |
| `POST /assignments/{id}/remind` | 200 + `assignment_reminded` | 403 | 403 | 404 |

**notify-api (reminder push).** `POST /system/notifications` takes this body:

```
{ recipientId: <assignee>, originApp: "inventory", severity: "warning",
  title: "Reminder: confirm the device assigned to you",
  body: "<description, clipped to 200 chars> was assigned to you on <dd.mm.yyyy> and is still waiting for your answer. …",
  link: { href: "/devices" }, email: true,
  idempotencyKey: "reminder:<assignmentId>:<turn>" }
```

- The service JWT carries scope `notifications.push emails.send`.
- `idempotencyKey` is new in § A6. `<turn>` is `reminderCount + 1` at claim time.
- No amount or entity is sent.
- 2xx means notify-api took it. That includes a replay answered `200`.

**Environment:**

- `ASSIGNMENT_REMINDERS=off` turns the tick off. The tick is also off under `NODE_ENV=test`.
- In the built code this variable is read from `process.env` in `reminders.ts`. It is not in `src/lib/env.ts`, the
  env-doctor manifest or `.env.example`. That is a convention gap, recorded here and not part of this round.

### A4. Office audit (§ A6 (c) in brief)

Every office write records who changed what, in the write's own transaction. `GET` reads are not recorded. There is
no read route in this round: the rows are for an operator, like `auth`'s Tier 2 audit but held to Tier 1.

### A5. What US-14 and US-15 do not change

- No new catalog permission.
- No change to `/me/*`: an office is never a `/me` holder.
- No change to the schedule maths: an office holds an asset, and depreciation does not care who holds it.

### A6. The fix round (2026-12-23): decided contract, being built concurrently

**(a) AC-15.4: a reminder is recorded only after it was delivered, and never sent twice for one turn.** This replaces
the claim-on-the-clock of T51, whose crash and history-failure paths broke AC-15.4 (eval: `reminders.ts:88-93`; security L5).

1. **Turn.** The turn of the reminder being attempted is `reminderCount + 1`. The count moves only on success, so
   every retry of a turn has the same number.
2. **Claim, which is a lease and does not move the clock.**
   - A CAS sets `reminderClaimedAt = now`. Its conditions: the row is `pending`, `lastReminderAt` is still the value
     it was read with, and `reminderClaimedAt` is null or older than the lease.
   - The lease is a few minutes, a constant in `reminders.ts`. It must exceed the token fetch plus the 5 s push deadline.
   - Losing the CAS means another tick, replica or forced send holds the turn.
3. **Push** with `idempotencyKey: "reminder:<assignmentId>:<turn>"`. notify-api scopes the key to
   `system:inventory-api`. A repeat of the key answers 200 with the stored notification and sends nothing: no SSE,
   no push, no email.
4. **Record**, in **one** transaction, only after a 2xx:
   - set `lastReminderAt = now` and `reminderCount = turn`;
   - clear `reminderClaimedAt`;
   - reset `reminderFailures = 0` and `reminderRetryAt = null`;
   - insert `assignment_reminded`.

   The transaction is guarded by `reminderClaimedAt` still being ours, so a lease taken over after expiry is
   recorded by its new holder, once. The clock, the count and the history therefore always move together.
5. **What each failure leads to:**

   | Failure | Result |
   |---|---|
   | notify-api refused, timed out or could not be reached | Release the lease, set `reminderFailures += 1` and `reminderRetryAt = now + back-off`. Nothing is recorded as sent. |
   | notify-api stored the notification but answered after the deadline | The retry reuses the key. notify-api replays 200. The turn is recorded, and nothing goes out twice. |
   | The record transaction failed after a 2xx | The lease is released, or it expires. The retry reuses the key, gets the replay, and records. |
   | The process died between claim and push, or between push and record | The lease expires and the turn is tried again with the same key. Nothing was recorded as sent. |

6. **Back-off for an assignment that keeps failing.** After failure 1 the next automatic attempt waits ≈ 15 min (the
   next tick), after failure 2 it waits 1 h, after 3 it waits 4 h, and then every 4 h. A success resets it. The tick
   selects only rows with `reminderRetryAt IS NULL OR <= now` and no live lease. Being *due* (24 h, then 7 days after
   `lastReminderAt`) is unchanged: the back-off only spaces the retries of a turn that is due.
7. **Forced reminders** (`POST /assignments/{id}/remind`):
   - They are **not blocked by the back-off**, but they still respect the 1 h cooldown on `lastReminderAt` and a live lease.
   - They use the same turn key, so forcing a turn that notify-api already holds records it without a second send.
   - A forced failure answers 502 `reminder_not_sent` and leaves the failure count and the back-off as they were.
   - A success resets them.
8. **What the view shows** (AC-15.3). `nextReminderAt` is the due time, or `reminderRetryAt` when that is later, so
   the asset shows when the next automatic reminder will really be attempted. `reminderClock.ts` stays pure and takes
   the retry time as input.

**(b) Tier 1 against TRUNCATE (security L6, QE F4).**

- A function `inventory_no_truncate()` raises.
- It runs from a statement-level `BEFORE TRUNCATE … FOR EACH STATEMENT` trigger on `depreciation_rule`,
  `fiscal_year`, `asset_year_figure` and `asset_event`, and on the new `office_change`.
- Row triggers do not fire on TRUNCATE. This guards against an operator slip, not a privilege boundary. auth's
  legal-entity registry has the same guard.
- Test teardown (`src/test-support/dbCleanup.ts`) still truncates. It disables exactly the `<table>_no_truncate`
  triggers inside its own transaction and enables them again there. Production code never disables a trigger.

**(c) Office audit (security L4).** The `office_change` table (§ A2) is append-only:

- Each of `UPDATE`, `DELETE` and `TRUNCATE` raises, through `inventory_append_only()` and `inventory_no_truncate()`.
- `actorUserId` has **no FK** (ADR 20260804-two-tier-audit-assurance-…: an FK `SET NULL` is an UPDATE). It stores no
  email and no name.
- Rows are written **in the same transaction** as the office write:
  - `POST /offices` writes `created`, with name and entity.
  - `PATCH` writes one row per action it performs: `renamed`, `entity_changed`, `archived` or `restored`.
- `changes` is `{ field, from, to }[]`, the shape `asset_event` uses. The exact grain follows the code.
- A refused write (403, 404, 409, 422) writes no row. A field sent with its current value writes none.
- `assigned_to_office` stays an `asset_event`, because it is a change to the asset.

**(d) `exceljs` moves to `devDependencies`** (security L7, QE F2):

- Only the operator script `scripts/legacy/sheet.ts` imports it, and the image ships `src` and `prisma` only.
- The import script still runs from a checkout with dev dependencies installed.
- The `cross-spawn` advisory under `prisma` (L7) stays a CLI-only, Windows-only item for the next Prisma tooling bump.

### A7. Test strategy (additions)

Levels as above. "built" = the test exists at `053e2eca`. "round" = the fix round adds it.

| AC / item | Level | Test |
|---|---|---|
| AC-14.1 | integration | built (`offices.test.ts`): three seeded offices; add, rename and archive in the manager's entity; a name unique ignoring case (409 `office_name_taken`); another entity's office is 403 to create and 404 to change. **round:** the entity-move happy path (eval gap) and restore of an archived office |
| AC-14.1 (archive) | integration | built: an office holding assets is 409 `office_in_use` with `assetCount` |
| AC-14.2 | integration | built: assignment is immediate (`assigned`, office set, holder null, `assigned_to_office` with the office's name); works with the other entity's office; refuses not in stock, a pending offer, and an unknown or archived office (422 `office_not_found`); an out-of-scope asset is the 404 of a missing one |
| AC-14.3 | integration | built: return and lost clear the office and record its name; repair keeps it and repair-done is `assigned` (`offices.test.ts`); dispose clears it (`offices.qe.test.ts`) |
| AC-14.4 | integration + unit (ui) | built: `officeId` filter; the fiscal-year row carries `office {id, name}` and no person (`offices.qe.test.ts`); history names the office as it was; inventory-ui `AssetsPage`, `AssetDetailPage`, `AssetFilterBar`, `HistoryTimeline` and `AssignDialog` tests |
| AC-14.5 | integration (real Postgres) | built: a raw write of both holders is refused by `asset_one_holder` |
| AC-14.6 | integration | built: an accountant reads the list; the matrix row `GET /offices` (`crossEntityReference`); the matrix body scan on every asset route rejects any body that names an entity outside scope, so an asset's `office` cannot carry the other entity |
| AC-15.1 | unit + integration | built: the clock (24 h, then 7 days after the last, none once answered); a tick reminds what is due once and records it; the push is in-app **and** `email: true` to the assignee, linking to `/devices` |
| AC-15.2 | integration | built: a forced reminder sends now, restarts the week and returns the asset; a second within the hour is 409 `reminder_too_soon` with `retryAfterSeconds`; an answered assignment is 409 `assignment_not_pending`; a refused push is 502 `reminder_not_sent` with nothing changed |
| AC-15.3 | integration + unit (ui) | built: `pendingAssignment.reminderCount`, `lastReminderAt` and `nextReminderAt`; an `assignment_reminded` event; inventory-ui `AssetDetailPage` callout. **round:** `nextReminderAt` follows `reminderRetryAt` when that is later |
| AC-15.4 (concurrency) | integration | built: two ticks at once send each reminder once |
| AC-15.4 (delivery) | integration | **round**, with a notify-api stub that stores keyed rows like notify-api does: (1) the stub stores the push and answers after the deadline, then the next tick reuses the key, the stub holds **one** notification and history holds one event; (2) the record transaction fails once, then the retry sends the same key, giving one notification and one event; (3) a claim whose lease is left to expire (simulated crash) leaves `reminderCount` and `lastReminderAt` unchanged and is retried with the same key; (4) the key is `reminder:<id>:<turn>` and differs between turns |
| AC-15.4 (back-off) | unit + integration | **round:** successive failures set `reminderRetryAt` to ≈ 15 min, 1 h, 4 h, 4 h; a success resets them; the tick skips a row before `reminderRetryAt`; the forced route sends regardless and its 502 leaves the back-off untouched |
| Office audit (L4) | integration (real Postgres) | **round:** create, rename, entity move, archive and restore each write their `office_change` row in the write's transaction (a forced failure after the office update leaves neither); a refused write leaves none; raw `UPDATE` and `DELETE` raise; `actorUserId` is the caller's `sub` and no email is stored |
| TRUNCATE (L6) | integration (real Postgres) | **round:** `TRUNCATE` on each of the five Tier 1 tables raises and leaves the rows |
| `exceljs` (L7) | build | **round:** `package.json` lists it under `devDependencies` only; no `src/` import (grep in the test or a lint rule); the legacy-import script tests still pass |
| Matrix | integration | built: the five route rows of § A3 (status, Problem body, no DB change on refusal, the recorded event); the snapshot includes `office` |

### A8. Risks (additions)

- **R-10 A duplicate reminder (eval AC-15.4, security L5). Closed by § A6 (a).**
  - What remains depends on notify-api keeping the idempotency row. It keeps it with the notification, and the
    partial unique index decides a race.
  - Early check: test (1) of AC-15.4 (delivery) runs against a stub that copies notify-api's repeat rule. The
    contract itself is notify-api's own tested behaviour (specs/20261117-legal-entities T56).
- **R-11 A replay does not re-send a failed email.**
  - notify-api answers 201 with `emailStatus: "failed"` when the in-app row was stored but the email was not.
    inventory-api counts that as taken, and the replay of the same key never mails.
  - The employee then has that turn in Operai only, and the next turn emails again a week later.
  - This is within AC-15.4, whose boundary is delivery to the notification service. Accepted. Revisit if accounting
    wants an email per turn guaranteed.
- **R-12 A permanent refusal** (for example `emails.send` missing in production, security I3).
  - Before the fix it was retried every 15 minutes for up to 200 assignments. Now it is spaced to every 4 h per
    assignment by the back-off.
  - Mitigation: the env-doctor `requiredScopes` and the corrected `auth/.env.example`.
  - Early check: `mise run env:doctor -- --env production` before the deploy.
- **R-13 A reminder sent as the employee answers.**
  - A push may go out while the employee confirms.
  - Early check: the record step is guarded by the lease, not by `status = 'pending'`, so a reminder that went out is
    never missing from the history.
- **R-14 Office audit gap (security L4). Closed by § A6 (c).** Before 2026-12-23 office writes have no record, and
  there is no backfill. History before that date is what `asset_event` shows.
- **R-15 TRUNCATE (security L6). Closed by § A6 (b).** The table owner can still drop a trigger. A non-owner runtime
  role is the stronger, separate step, not taken here.
- **R-16 Archive and assignment race.** It is closed by the office row lock (§ A3). The tests cover it sequentially,
  and a concurrent test is a recommended addition outside this round.
- **R-17 Dependencies (security L7).** `exceljs` is closed by § A6 (d). `cross-spawn` waits on the Prisma bump.

### A9. Security (addition)

Still **YES**. The new surfaces for the owasp pass:

- the five routes of § A3;
- the reminder push (an idempotency key, the `email: true` scope, no amount or entity in the copy, description clipped);
- the `office_change` and TRUNCATE triggers;
- the `ASSIGNMENT_REMINDERS` switch.

### A10. ADR candidates

None new.

- ADR 20261118-assignment-reminders-in-process-scheduler-claimed-by-cas already records the reminder design. It is
  amended 2026-12-23: the accepted duplicate is withdrawn, replaced by the turn key, the lease and the back-off.
- The idempotency key applies ADR 20261117-notify-api-system-routes-protect-against-repeats-…
- The TRUNCATE guard extends this plan's Tier 1 decision.
