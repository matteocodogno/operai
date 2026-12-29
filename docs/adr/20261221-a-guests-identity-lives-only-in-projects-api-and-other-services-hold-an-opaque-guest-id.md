# 20261221 — A guest's identity lives only in projects-api, and other services hold an opaque guest id and ask for its label live

**Date:** 2026-12-21  
**Status:** Accepted — approved plan of specs/20261221-service-desk (approved 2026-12-21 at gate 2, base plan); decision P4 of that plan and its ADR candidate C3. The portal plan (specs/20261221-service-desk-portal) applies the notify-api half of this decision; the erasure plan (specs/20261221-service-desk-guest-erasure) proves the erased state.  
**Deciders:** Product owner (wellD), at the plan gate; the architect proposed it in the plan  
**Project:** operai  
**Relates to:** ADR 20261110-activities-service-access-delegated-to-host (the host's resolve answers the label; a `guest` is one more `related` type, additive, no amendment), ADR 20261126-a-host-says-unknown-for-the-one-field-a-decision-needs-instead-of-failing-the-reads-that-do-not-need-it (a label or state that cannot be read is `unknown` for that item, never "nobody"), ADR 20261126-teams-live-in-auth-grant-nothing-and-their-members-and-app-access-are-read-from-auth-by-the-consumer-as-itself (the same "read the owner live, copy nothing" rule for people), ADR 20261105-access-only-by-invitation-waiting-list (why a guest cannot be an auth user, so there is no identity record in auth to reuse), ADR 20261101-notify-api-resolves-email-notice-address-from-auth (email by user id; a guest is not in auth), ADR 20261117-notify-api-system-routes-protect-against-repeats-by-a-caller-scoped-idempotency-key-and-bind-a-template-to-its-caller-with-closed-typed-data (the notify-api surface a guest's address must not reach), ADR 20261110-caller-chosen-ids-replace-cross-service-transactions (the cross-service erasure this decision avoids needing), ADR 20261103-projects-tool-shape-and-authorization (the `project:manage` and `If-Match` rules of the desk writes), ADR 20261119-data-that-moves-from-one-service-to-another-before-the-release-moves-by-an-additive-migration-that-carries-what-the-source-keeps-and-drops-what-moved-and-an-applied-migration-is-never-edited (the `ticketGuestId` migration shape).

---

## Context

A service desk lets a project's people open tickets for people outside wellD. Those people, the guests, are known only by an email address on a desk's list, with an optional name the desk's owner typed (specs/20261221-service-desk A8). A guest is never an Operai account (F4: auth creates users only for an allowed-domain address with an invitation), so there is no identity record in auth to point at. An administrator can erase a guest: their address and name disappear everywhere and the tickets they opened stay, marked "Former guest" (D30, A25). The erasure must be one transaction and must reach every place the identity could sit (AC-9.7).

Tickets are tasks in activities-api, which is where every project task already lives. The ticket list and the task view must show who opened a ticket, so the owner's label is needed in a second service. Without a decision, the easy path is to copy the address or name onto the task, or to let notify-api keep the address it already stores for every email it sends (`email_delivery.to`). Either makes erasure a change across two or three stores with no shared transaction.

## Decision

We will keep a guest's identity, the email address and the name, **only in projects-api**, and every other service will hold at most an **opaque guest id** and learn the owner's label from projects-api live:

1. **projects-api is the only store of a guest's address and name** (`desk_guest.email`, `service_desk_entry.name`). Erasure (the erasure plan) nulls them in one projects-api transaction.
2. **activities-api stores on a ticket only `ticketGuestId`**: an opaque text id (1–64 characters) with no address and no name. A trigger freezes it after creation. Each read of a ticket's owner asks projects-api through the existing host resolve, with a `guest` related item whose parent is the project. The answer gives the state (`listed`, `removed`, `erased`) and the label (the entry's name, else the email). activities-api renders that answer for the request and **never writes the label or the address into a row, a log line, an idempotency key, a notification text or a cache**.
3. **No other service receives a guest's address or name.** notify-api's delivery log for guest mail carries no address (applied by the portal plan). No log line, error body, OpenAPI example or key names a guest.
4. **The erased state is the owner's answer, not a copy.** The guest's row and the opaque id survive the erasure, so every ticket keeps its mark and its owner shows as "Former guest". The same address added back later is a new guest with a new id.

Where a service needs a guest's label and projects-api cannot answer, the service shows `unknown` for that item. It never shows an empty label, "Former guest" or the id as if it were the name.

## Failure shape

**A person's identity, held by one party, is copied into a second store that was not built to erase it, so the party asked to remove it cannot reach the copy and nothing records that the copy exists.** The copy is usually made for convenience (a label to render, a sender to log, a delivery to audit) and it outlives the source's own deletion, because the removal path only touches the rows of the source. The harm is that a later erasure looks complete from the source and is not.

Where else this shape appears, including the mirror positions:

- **Copy on write, and copy on read.** A value the first service writes into its own row (a task, a delivery, a cache) is a copy. So is a value a service writes into its log or an error body when it resolves an id. Recognise it when a service stores or prints a field that a person typed (an address, a name) or that the owner has since rewritten.
- **Inbound and outbound.** A caller that sends the address or name in another service's request body is creating the same copy on the receiving side, and a service that echoes one back in a response is a second place it lives. Recognise it on any request or response field that names an outsider.
- **Create and delete.** The removal of an entry, of a desk or of a whole record must reach each copy, not only the row it was made on. A deletion path that touches one table has the shape whenever another table, service or log can still answer with the identity.
- **Id versus identity.** An opaque id is not personal data by itself, but it becomes one once another service can turn it into a name or an address. A service may hold the id only if the owner's answer about it is the one place its meaning can be read.
- **A label that cannot be read.** When the owner does not answer, the reader must say "unknown". Rendering the missing label as "nobody", "former guest" or the bare id is the same defect, because it presents the absence of an answer as a fact about the person.

Recognise the shape in any new field, file, event, notification, export or log line that carries a value identifying someone outside the organisation, or in any new cache of such a value.

## Options considered

### Option A — Identity only in projects-api, an opaque guest id elsewhere, the label read live (chosen)

Described above.

**Pros:**
- Erasure is one projects-api transaction, so AC-9.7 holds without a second writer.
- A name rewritten by the desk's owner appears everywhere at the next read, with no sync.
- activities-api, notify-api and the logs stay free of outsiders' identities, so their own retention is unaffected.
- The guest's state (`listed`, `removed`, `erased`) is decided once, by the owner.

**Cons:**
- A ticket's owner label needs projects-api to answer on every read. An outage shows `unknown` for those labels; a read of the ticket still works.
- The resolve request carries a `guest` related type and its parent project, and each consumer must parse the new state (strict schemas).
- The same guest id under two projects can carry two names (the name is per desk), so the answer is keyed by project as well as by id.

### Option B — Copy the owner's address and name onto the task in activities-api (rejected)

**Pros:**
- The task view needs no call to projects-api; a list renders without a second service.

**Cons:**
- Erasure would have to change projects-api and activities-api, which share no transaction. AC-9.7 could not be met, and a failure in the second write would leave an address in a task after the guest was erased.
- A name changed on the desk would not reach the copies already made, so two tickets of one guest could show two names.
- It is the copy this decision exists to prevent: the identity sits in a store whose own erasure, backup and export rules do not know about guests.

### Option C — notify-api keeps the guest's address in its delivery log, as it does for every other email (rejected)

**Pros:**
- Guest emails go through the same path as every other email, with the same templates and the same retry and idempotency rules.

**Cons:**
- `email_delivery.to` holds the raw address of every email sent. An erasure in projects-api would then need a second call to notify-api, and a failure of that call would have to be an erasure failure or be left as a copy. Both break the one-transaction erasure.
- The delivery row is a record of what was sent and is kept as such; a guest's address there would outlive the guest.
- Solving it by a notify-api call per erasure adds a second owner of the erasure, which is the shape Option B has.

### Option D — A new `desk-api` service holding the desks and the guests (rejected)

**Pros:**
- Guest data in one service of its own, with its own retention and access rules.

**Cons:**
- A new service, database, env-doctor entries and Railway block for one feature, which is a larger decision than the feature needs (plan P1).
- It would read every project fact (`project:manage`, the project's state, its team) over the network, and its erasure would still span two stores, one of them the ticket side in activities-api. Option A keeps the erasure in one store, with the project facts already in process.

### Option E — Guests as identities in auth (rejected)

**Pros:**
- One place for every person the suite knows, with an existing erasure path for users (soft delete).

**Cons:**
- Auth creates users only for allowed-domain addresses with an invitation (ADR 20261105-access-only-by-invitation-waiting-list). A guest would need a second login method and a separate audience so that a guest token never reaches an Operai resource server. That is a new principal kind (ADR candidate C1, which the portal plan records), not a place to put a name.
- An auth record would make every guest an Operai account in everything but name, which the invitation rule forbids.

## Consequences

**Positive:**
- Erasure of a guest is one projects-api transaction (the erasure plan's AC-9.7), and no other service needs to be told.
- No log, idempotency key, notification text or delivery row of activities-api or notify-api names a guest.
- A rename or an erasure on the desk shows at the next read everywhere, with no stale copy.
- The ticket keeps its mark and owner state through an erasure, because the opaque id and the guest row survive it.

**Negative / trade-offs:**
- Every render of a ticket owner depends on projects-api answering the host resolve. Without the answer the label is `unknown`, and a decision that needs it (opening a ticket for a guest) is refused with 503 `host_unavailable`.
- Each consumer of the resolve must handle the `guest` related type and its three states, and a reader must know that a label is never stored.
- Tests must check the absence of an address or name in the non-owner stores (activities-api rows, logs, notify-api rows), not only the presence of the label.

**Risks:**
- **A later feature copies the label or the address into a row, a log or a notification "for convenience".** Mitigation: the Failure shape above names the copy, and the boundary tests of each plan assert the absence of the address and name in activities-api and notify-api (a sentinel address asserted in neither store after a create, a read and an erasure). A reviewer checks any new field that names an outsider against this ADR.
- **A consumer treats `unknown` as the empty label.** Mitigation: the view's `state` is part of the contract, and the tests assert `unknown` renders as unknown, not as "Former guest" or the bare id.
- **Text a guest or a colleague wrote contains the guest's name.** This decision does not remove it: a ticket's title, description and attachments stay as written (A25 of the ledger). The erasure plan records this as accepted risk R17 and refuses an erasure that cannot remove every reference to the address and name (AC-9.7). This is an accepted limit, not a gap in this decision.

## Compliance notes

- GDPR / data-protection impact: **medium** — a guest's email address and name are personal data of people outside wellD. This decision confines them to one store and one service, so erasure (D30) can be complete and provable. Residual: free text written by a person may name a guest; the erasure plan accepts it as risk R17 and AC-9.8 (A25). Backup retention of erased rows is not covered by this decision and is for the erasure plan and the operator to confirm.
- Data residency: compliant with the required jurisdiction. projects-api and activities-api run in the Railway EU region; this decision adds no hop outside the suite.
- Audit trail: not required by this decision. Any audit entry an erasure writes must carry no address or name; the erasure plan owns that rule.

---

## Amendment 2026-12-23 — what another service may receive of a guest

**Date:** 2026-12-23  
**Amends:** § Decision, point 3 ("No other service receives a guest's address or name"). The original text above is unchanged. Point 3 is narrowed to the three cases below; nothing else in Decisions 1, 2 or 4 changes.  
**Source:** specs/20261221-service-desk-portal, plan P4 and P5 and review item A2 (approved by the user on 2026-12-23); the base code in `activities-api/src/hosts/client.ts` and `activities-api/src/activities/view.ts`.

Point 3 reads, from 2026-12-23: **a guest's address or name may pass through another service for one request, to be sent or shown, and never be written into that service's store, log, idempotency key, error body or cache.** Three cases are the complete list.

1. **notify-api receives a guest's address for one send and keeps none of it.** Only projects-api calls it, and only for the two templates of the guest portal, `desk_access` (the access email when a guest is added) and `desk_sign_in_code` (the sign-in code), through `POST /system/emails`. Both are policy-marked `keepAddress: false`: `email_delivery.to` is NULL for them, and the idempotency keys hold a desk id, a guest id, a time or a code id, never an address. The log holds the template, the caller and the status. notify-api never receives a guest's name, because neither template carries one. Until the portal plan's migration (`email_delivery.to` made nullable) lands, `email_delivery.to` keeps the address for every template, so this exception is not yet in force. The provider (Resend) keeps its own delivery record of the address; that is a processor retention item for the go-live sign-off (portal plan R6), not a copy this ADR can remove.
2. **activities-api shows a ticket owner's name and address from projects-api's live answer, and stores neither.** The host resolve returns a `guest` related item (state, name, email) and activities-api copies it into the response to a reader who may see the task: the board, the drawer and a write's answer (`full` mode). In `GET /activities?ids=`, which hours-api and meetings-api call as the person, the answer carries the guest id and the state only, with `name` and `email` set to `null` (`id_and_state` mode). A ticket row keeps `ticketGuestId` and nothing else; host answers are never cached; the one log line on a host failure names the host and a reason code. When projects-api cannot answer, the state is `unknown` and the name and address are `null`, never a guessed label.
3. **Any other service receives neither.** A service that needs a guest's label reads it from projects-api live, as in case 2, renders `unknown` when it cannot answer, and stores nothing of it.

**The rule applied to a new case.** A place that receives a guest's address or name is allowed only when it is one of the three cases above, or when a later decision names it. Each of the following is a copy this ADR forbids, whatever service holds it: a row, a log line, an error body, an idempotency key, a notification text, an export, or a cache that outlives the request that read it. Erasure reaches a guest's name and address only in projects-api. The copies in cases 1 and 2 are not retained by their receivers, so erasure needs no call to them.

*This amendment is a reading of Decision 3 for the notify-api and activities-api paths that the approved portal plan and the base code take. It creates no new mechanism.*

---

*This ADR was generated during a WellForge spec-driven session. Review and amend before committing.*
