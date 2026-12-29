# 20261221 — Guest and webhook ticket writes reach activities-api through projects-api as a system caller that decides who, while activities-api enforces what; amends ADR 20261110-activities-service-access-delegated-to-host for principals without an Operai JWT

**Date:** 2026-12-23  
**Status:** Accepted — decided at the gate of specs/20261221-service-desk-portal (plan § Architecture, decision P5; ADR candidate C4). Amends ADR 20261110-activities-service-access-delegated-to-host in three places, listed under Decision; the amendment marks are added to that file.  
**Deciders:** wellD product owner, at the plan gate; the architect proposed it in the plan  
**Project:** operai  
**Relates to:** ADR 20261110-activities-service-access-delegated-to-host (amended here); ADR 20261110-caller-chosen-ids-replace-cross-service-transactions (the ticket ids are caller-chosen and a replay is idempotent); ADR 20261113-task-description-files-in-activities-api-bucket (files, and deleting an object before its row); ADR 20261112-system-endpoints-limited-per-verified-service (limits keyed by the verified caller); ADR 20261013-all-notify-callers-scoped-credentials-shared-token-retired (a scope per capability and a `sub` per caller); ADR 20261221-a-guest-is-a-principal-of-projects-api-signed-in-with-an-emailed-code-and-an-opaque-session-never-an-operai-account (who the guest is, and why projects-api decides); ADR 20261221-a-guests-identity-lives-only-in-projects-api-and-other-services-hold-an-opaque-guest-id (the opaque id on the ticket).

---

## Context

A guest and an external application both open tickets, and neither holds an Operai token. A ticket is a task of its project in activities-api, carrying an external mark (`ticketGuestId`). Only its owner may change it, and only while it is open. ADR 20261110 has every access decision asked of the host as the caller, forwarding the caller's own JWT. A guest has no such JWT, so that rule cannot reach these writes. The desk and the guest live in projects-api, so that is where the decision can be made.

## Decision

We will let projects-api decide who may write a ticket and then call a system route on activities-api that enforces what may be written:

1. **A system route on activities-api.** `/system/v1/desk-tickets/*` takes only a service JWT with scope `desk-tickets.write` and `sub` `system:projects-api`, verified against `SERVICE_AUDIENCE`, with one identical 401 for every failure. It is guarded by the shared system auth middleware and follows the second-system-caller precedent of `taskMeetings.routes.ts`. The routes are listed in the plan (§ API contracts, activities-api: `/system/v1/desk-tickets/*`).
2. **projects-api decides who.** The guest's session (ADR 20261221-a-guest-is-a-principal-…) or the webhook's key, the guest's current entry, whether the desk is active, and whether the project is open. The route receives the project id and, for changes, the acting guest's id. For a create it receives the owner's id.
3. **activities-api enforces what.** Only tickets (`ticketGuestId` set) of the named project are visible or changeable; anything else is 404. Only the ticket's owner may change it (403 `owner_only`). A change to the ticket's text happens in one conditional update that holds only while the ticket is open (409 `ticket_not_open`). Every file write (create, delete, and a late confirm) takes a lock on the ticket's row in one transaction before the bucket is touched: the project, owner and open checks run under that lock, then the object is written or deleted, then the row. A refused request therefore leaves the object in place, and a failed object delete leaves the row (503 `storage_unavailable`). A guest may delete only a file a guest uploaded (403 `not_uploader`). Reads return only the fields on the route's allowlist. The rejected alternative is a condition on the file row: it cannot see the ticket's state, and on a delete it would refuse after the object is already gone. The routes, the lock's order and the one exception for a file declared at creation are in the plan (§ API contracts, activities-api, `/system/v1/desk-tickets/*`).
4. **Authorship.** A ticket a guest or an application opens has no author. An activity keeps an author or a ticket mark, never neither (a CHECK, plan § Data model). A ticket a colleague opens for a guest keeps the colleague as author.
5. **The amendment of ADR 20261110-activities-service-access-delegated-to-host.** Three points change, for these routes only:
   - **(a)** Its rule that the host answers as the caller does not apply to a principal without an Operai JWT. The host (projects-api) authenticates that principal itself and acts as itself. The scope and `sub` on activities-api authorise the write.
   - **(b)** Its Context says an activity is recorded by an Operai user. A ticket opened by a guest or an application has no author, and the store allows that only with a ticket mark.
   - **(c)** Its Failure shape says a route that writes on the user's behalf must decide with the user's credential first. For these routes the decision is taken by the host under its own session checks, and activities-api trusts the host's claim only through the scope and `sub`.

The plan's notes on the desk-ticket path (§ Architecture, the desk-ticket path) and its file routes (§ API contracts) hold the rest. The file and upload routes are in flux; this ADR does not fix their contract, and a reader must take it from the plan.

## Failure shape

**A service that authorises a caller by who the caller is, and then acts on the person the caller names in the request, without checking that the caller may name that person.** Once the caller is trusted for the decision, every field that names an actor (an owner id, an acting id, an uploader id) is an assertion nothing downstream checks. The first path that lets such a field come from anywhere except the trusted decision is an impersonation.

Where else the shape appears, in the mirror positions:

- **Read and write.** A read route that takes a person's id from the request (a list filtered by owner, a single ticket by acting guest) is the same defect as a write. The read allowlist is the guest's read authority, so it has to be held against each new read.
- **Inbound and outbound.** When a host forwards a claim it made to a third service (a service token plus an acting id), it hands over authority. The receiver must bound that by what it can check itself (the ticket's mark, the project, the open state), not by the claim.
- **Create, change and delete.** The owner check on change, the uploader check on file delete and the owner field on create are three places one claim is used. A new route that uses the claim in one of them and not the others has the shape.
- **Principals of different kinds.** A system route that accepts a user's token, or a user route that accepts the system token, lets one kind of principal act as the other.
- **Effect before check.** A file's bytes live in a bucket that the database transaction cannot roll back. Any path that writes or deletes the bytes before the check that permits the write (owner, open state, uploader) has the shape: the refusal arrives after the effect, and the effect cannot be undone. The check has to run under a lock on the record that owns the state, before the external call; the external call comes before the row write. This holds for create, delete and confirm alike, and for any new file route.

Recognise the shape in any new system route whose body names the person it acts for, in any path where a person's id reaches a store from a body the person did not authenticate, and in any path that calls an external store before a check that decides whether the call may happen.

## Options considered

### Option A — projects-api decides who; activities-api enforces what, on a system route with scope and `sub` (chosen)

As described above.

**Pros:**
- No guest credential exists outside projects-api. activities-api remains a verifier of Operai principals only.
- Guest and webhook writes share one path, `openDeskTicket`, and the ticket rules are written once, with the base's matrix test covering a ticket with no author.
- The decision sits where the desk, the entry and the project state already are.

**Cons:**
- activities-api trusts projects-api's claim about which guest acts. A compromised projects-api service credential could change any ticket of any desk while it is open. The limits are the scope, the `sub`, the ticket mark and the open state, not the guest's identity.
- Readers of activities-api's views must handle a missing author (`author: null`, `uploadedBy: null`, plan § API contracts).

### Option B — activities-api verifies guest sessions itself (rejected)

**Cons:** a second verifier of a projects-api secret, or a session store shared between two services (plan § Architecture P5).

### Option C — projects-api mints a short guest JWT for activities-api (rejected)

**Cons:** a new issuer and a new audience for one hop (plan § Architecture P5).

### Option D — Resolve as the caller, as ADR 20261110 does (not available; not recorded as considered in the plan)

The resolve call forwards the caller's JWT to the host. A guest has no JWT to forward, so the resolve cannot be asked as the caller. The plan does not record this as an option it weighed.

## Consequences

**Positive:**
- One place decides who may write a guest's ticket: projects-api, with the session and entry checks the portal already needs.
- activities-api stores only the opaque guest id and an uploader's opaque id. No address or name reaches it (ADR 20261221-a-guests-identity-…).
- The ticket rules (ticket only, owner only, open only) are enforced where the ticket is stored, so a bug in projects-api cannot make a colleague's task look like a ticket.

**Negative / trade-offs:**
- Three of ADR 20261110's statements are amended (Decision 5), and every future reader of its Failure shape needs this ADR beside it.
- Views on activities-api now have a null author for some tickets.

**Risks:**
- **A later route accepts an acting or owner id from a user request.** Mitigation: only projects-api's `sub` may call these routes, the matrix test rejects user tokens on them and rejects their actor fields on user routes, and reviewers check any new route against the Failure shape above.
- **The scope is granted before the auth that knows it is live.** Mitigation: the deploy order in the plan (§ Delivery order, step 1) puts the auth change first. Until then the desk-ticket routes answer 503 `desk_unconfigured` and write nothing.

## Compliance notes

- GDPR / data-protection impact: **low**. activities-api holds opaque guest ids only. A notification for a new ticket names the project and the assignee, not the guest (plan § Architecture, the desk-ticket path). The owner's name and address stay in projects-api.
- Data residency: compliant. Both services run in the Railway EU region, and the path adds no new hop outside the suite.
- Audit trail: not required by this ADR.

---

*This ADR was generated during a WellForge spec-driven session. Review and amend before committing.*
