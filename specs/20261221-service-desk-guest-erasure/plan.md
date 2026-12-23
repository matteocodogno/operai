---
spec: 20261221
feature: 20261221-service-desk-guest-erasure
status: draft
---

# Plan: Service desk guest erasure: an administrator erases a guest

Spec: `specs/20261221-service-desk-guest-erasure/spec.md` (approved 2026-12-21, 8 ACs). Ledger: `../20261221-service-desk/ledger.md`.
Branch `feat/service-desk`, based on `feat/project-hours`. The plan follows the working tree as it is on that branch.

One of four plans split on 2026-12-21 from the single S1 plan reviewed at gate 2 (D31). The design is unchanged. This plan holds
the `guest:erase` capability, the erase transaction and the admin page. It adds no table and no migration: the erased shape of a
guest is part of the base plan's `desk_guest`.

The words are the glossary's (`.claude/context/glossary.md` § Service desk): **desk**, **guest**, **ticket**, **ticket owner**,
**former guest**. No calling application is named.

---

## Depends on

- **Base plan** (`specs/20261221-service-desk/plan.md`):
  - `desk_guest` with `email` nullable, `erasedAt`, the `desk_guest_erased_shape` CHECK and the partial unique index on `email`
    (so the address added back is a new guest, AC-9.4);
  - `service_desk_entry` (`name`, `removedAt`);
  - the resolve's `erased` state and its empty label, activities-api's view state `erased`, and projects-ui's "Former guest" label.
- **Portal plan** (`specs/20261221-service-desk-portal/plan.md`):
  - `guest_sign_in_code` and `guest_session`, which the erasure deletes;
  - the portal gate's "guest not erased" step and the `{kind:"former"}` owner (AC-9.2, AC-9.3);
  - the sign-in `code` route, whose answer for an address on no list is AC-3.2's (AC-9.3).
- **Not** on the webhook plan. Once it ships, its AC-7.3 refuses an erased address like any unlisted one, from the base columns.

---

## Architecture

### Shape

projects-api gains two routes behind a new capability of the `projects` catalog, `guest:erase`, seeded to `admin` only. The
erasure is **one projects-api transaction**: because a guest's identity lives only there (base plan P4, ADR candidate C3),
nothing outside projects-api needs to change, and a failure leaves the guest as it was (AC-9.7, A25). Tickets are untouched: their
`ticketGuestId` stays and now resolves to "Former guest" (AC-9.2, AC-9.8).

projects-ui gains the `/projects/guests` page.

### Components touched

| Component | Change | groma / owner id |
|---|---|---|
| `auth` | projects catalog `guest:erase`; seed: `admin` holds it unconditioned | auth (`groma/` not present in the tree: no ids to cite) |
| `projects-api` | `src/desk/erase.*` (lookup, erase), `GET /scope` gains `eraseGuests`. No migration | projects-api |
| `projects-ui` | `/projects/guests` route, link in the projects list header for `eraseGuests` holders; strings en/it | projects-ui |

activities-api, notify-api and desk-portal do not change.

### Decisions and the alternatives rejected

**P10. Erasure is a projects-api capability, `guest:erase`.** It is in the `projects` catalog, unconditioned, and seeded to
`admin` only, as `contact:erase` and `meeting:erase` are (`auth/src/authz/seed.ts`).
*Rejected:* **`requireAdmin`-style role checks.** Every other erasure in the suite is a named capability.

**The erase transaction (AC-9.1, AC-9.3, AC-9.5, AC-9.7):**

1. `SELECT … FOR UPDATE` on the guest.
2. `email = NULL`, `erasedAt = now()`.
3. Every entry gets `name = NULL` and `removedAt = coalesce(removedAt, now())`.
4. Delete every code and every session.

Any failure rolls back and answers 500, and the guest is unchanged. The log line `desk.guest_erased` carries the guest id only.
Tickets are untouched, title, text and files included (AC-9.8). Re-adding the address afterwards goes through the base's
`INSERT … ON CONFLICT (email) WHERE email IS NOT NULL DO NOTHING RETURNING` and so creates a **new** guest (AC-9.4).

### ADRs cited

- 20261104-meetings-tool-shape-visibility-by-participation (`meeting:erase`) and 20261101-crm-tool-shape-and-authorization (`contact:erase`): the named, admin-only erase capability.
- 20260713-authz-hand-rolled-rbac-abac-epoch-claims and 20260716-refund-api-authorization-enforcing-resource-server: `guest:erase` resolved live, failing closed.
- Base plan's C3 (identity in projects-api only), which makes this one transaction.

---

## Data model

No migration. The columns this plan writes (`desk_guest.email`, `desk_guest.erasedAt`, `service_desk_entry.name`,
`service_desk_entry.removedAt`) are the base's; the rows it deletes (`guest_sign_in_code`, `guest_session`) are the portal's.

### auth (no migration; catalog and seed are code)

- `auth/src/authz/catalogs/projects.ts`: a new resource `guest` with action `erase` (`supportedConditions: []`, label "Erase a
  service-desk guest").
- `auth/src/authz/seed.ts` `seedProjectsGrants`: `ensureGrant(adminRole.id, "guest", "erase")`.

---

## API contracts

All errors are RFC 7807 with `code`. Dates are ISO 8601.

### projects-api: `GET /scope` (existing)

Gains `eraseGuests: boolean`, which is `guest:erase` held.

### projects-api: guest erasure (`guest:erase`)

```
GET  /desk-guests?email=<address>        → 200 { guest: { id, email, desks: [{ projectId, projectName, name: string|null, listed: boolean }] } | null }
POST /desk-guests/{guestId}/erase        → 204 | 404 guest_not_found (unknown or already erased) | 403 forbidden (AC-9.6)
```

- Both routes need `guest:erase`, resolved live; without it 403 `forbidden` and nothing changes. An `auth` outage is 503, never
  open (the suite's fail-closed rule).
- `email` is normalised (trim, lower-case) before the lookup; an erased guest is not found by any address.
- Both routes send `Cache-Control: no-store`.
- `erase` runs the transaction above.

---

## UI surface

**projects-ui** (loads `operai-ui/docs/building-pages.md` and `design-system.md` first; strings en + `it: typeof en`):
- **`/projects/guests`** (route; link in the projects list header for `eraseGuests` holders): search by email, see the desks,
  Erase (ConfirmDialog, irreversible copy) (US-9).
- The "Former guest" owner label of the ticket drawer and of the portal exist already (base and portal plans); this plan proves
  them (AC-9.2).

---

## Test strategy

**Scratch databases, never the dev ones.**
- projects-api forces `projects_test` (`src/test-support/env.ts`).
- activities-api forces `activities_test` (AC-9.8's activities-side check).
- auth runs with `DATABASE_URL=postgresql://postgres:postgres@localhost:5435/auth_test`.
- A root `bun test <filter>` is never used.
- Every DB-backed test file this plan adds asserts at load that the database name ends in `_test`.

**Levels:**
- **integration:** Hono app + real Postgres `_test`; projects-api stubs activities-api, notify-api and auth with in-process fakes
  that record calls; the portal's sign-in and gate run in process.
- **component:** vitest + Testing Library in projects-ui.

| AC | Level | Test file : what proves it |
|---|---|---|
| AC-9.1 | integration | `projects-api/src/desk/desk.erase.test.ts`: after erase, no desk list shows email or name; `SELECT` over every projects-api table finds neither value |
| AC-9.2 | integration + component | `desk.erase.test.ts`: portal owner `{kind:"former"}`; resolve `related` `state: erased`; `projects-ui/src/components/TaskDrawer.ticket.test.tsx` "Former guest" |
| AC-9.3 | integration | `desk.erase.test.ts`: open session → next request 401; code for the address → AC-3.2 identical answer, no send |
| AC-9.4 | integration | `desk.erase.test.ts`: add the address back → new guest id; old tickets not `mine`, owner former; the new guest's PATCH of an old ticket → 403 `owner_only`, unchanged |
| AC-9.5 | integration | `desk.erase.test.ts`: no route restores; erase again → 404; columns null |
| AC-9.6 | integration | `desk.erase.test.ts`: without `guest:erase` → 403 `forbidden`, guest unchanged; `auth/src/authz/seed.test.ts`: only `admin` holds it |
| AC-9.7 | integration | `desk.erase.test.ts`: injected failure on the session delete → 500, guest, entries and sessions unchanged |
| AC-9.8 | integration | `desk.erase.test.ts`: activities fake receives no call; `activities-api/src/system/deskTickets.routes.test.ts`: ticket fields unchanged |

**Mapped: 8 / 8.** Every AC has at least one test that can fail.

Further checks:
- projects-ui `catalogGaps` and the hardcoded-copy scan cover the guests page (the portal plan's AC-8.1 test, kept green).
- The owasp-reviewer pass covers the surfaces under Security.

---

## Risks

| # | Risk | Mitigation / early check |
|---|---|---|
| R6 | Resend keeps delivered email metadata (the address) in its own logs, beyond Operai's erasure | Go-live sign-off item (processor retention), the same owner as the meetings and hours sign-offs (portal plan R6); notify-api keeps nothing |
| R16 | *(split)* An application's `Idempotency-Key` (webhook plan, `desk_webhook_ticket.idempotencyKey`) is free text the application chooses and could carry an address; the erasure does not touch it | Raise at this plan's gate. AC-9.1's table scan runs on the test database only. Options: the webhook contract says the key must carry no personal data (documentation), or the erasure clears the key of the erased guest's webhook tickets (a new step; needs the ticket's owner, which projects-api does not hold for those rows) |
| R17 | A ticket's title or text may contain the guest's name | Accepted by A25 and AC-9.8: an erasure removes the identity, not what was written |

---

## Security

**Security-sensitive: YES.** The plan erases personal data of non-employees on request (a data-protection right), adds a
destructive capability, and offers an admin lookup of guests by email.

Recommend an `owasp-reviewer` pass at the **standard** tier, in parallel with QE (no external principal is added here; the frontier
review is on the portal and webhook plans). Surfaces:

1. `projects-api/src/desk/erase.*`: transaction completeness (AC-9.7), lock order against a concurrent sign-in or add, no address
   in logs, `no-store`, the live `guest:erase` check failing closed.
2. auth: the `guest:erase` catalog entry and seed (admin only).
3. `projects-ui` `/projects/guests`: the page is reachable only with `eraseGuests`, and the API refuses without it whatever the UI
   shows.

---

## Delivery order

Each step is green on its own. Before step 2: the base and the portal plans are in (§ Depends on).

1. **auth:** catalog `guest:erase` and the admin seed.
2. **projects-api:** `GET /scope` `eraseGuests`, the two erasure routes.
3. **projects-ui:** the guests page.

Each app's changeset goes with its step.

---

## Proposed envelope

No envelope is accepted for this spec yet; the user decides at this plan's gate.

```yaml
envelope:
  preauthorized:
    - create and migrate local scratch databases projects_test, activities_test, auth_test on the compose Postgres (:5435)
    - docker compose up -d postgres minio minio-createbucket (never down -v)
    - pnpm install in projects-ui/; bun install in auth, projects-api and activities-api
  budgets: { fix_rounds: 2, review_rounds: 1, usd: 10 }
```

Not preauthorized, each one asked: any push (branch or PR); any Railway variable; any deploy; any force push.

---

## ADR candidates

- None. `guest:erase` follows the `contact:erase`/`meeting:erase` precedent (named capability, admin only); the rejected
  `requireAdmin` alternative is recorded in P10. The decision that makes the erasure one transaction is the base plan's C3.

## Glossary candidates

- None. "Former guest" is already in `.claude/context/glossary.md` § Service desk.

## Self-critique

One pass with the plan.md checklist. Fixed:
- AC-9.4's test now checks the amended reading (DRIFT-1 applied to the spec): the new guest cannot change the erased guest's
  tickets, not only that they are not `mine`.
- The erasure routes' behaviour on an `auth` outage was unstated; it is the suite's fail-closed 503.
- The split showed one place the erasure cannot reach, the webhook's application-chosen idempotency key (R16), now a risk for the
  gate instead of a silent gap.

Kept deliberately: security flag YES at standard tier; no migration (the erased shape lives in the base); no ADR candidate.
