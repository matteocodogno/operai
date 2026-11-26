# 20261126 — auth's `POST /system/users/status` is a status-only service read with its own scope and `sub` allowlist, so a resource server can act on a deactivation it is not told about

**Date:** 2026-11-26  
**Status:** Proposed — specs/20261126-meeting-scheduling plan.md § Reminders, deactivation, quotas and § API contracts → auth, ADR candidate C5; the owner accepts it.  
**Deciders:** The architect proposed it in the plan; the owner decides.  
**Project:** Operai  
**Relates to:** [ADR 20260714-invitation-activation-hooks-soft-delete-lifecycle](20260714-invitation-activation-hooks-soft-delete-lifecycle.md) (point 3: resource servers do nothing at delete time), [ADR 20260807-live-identity-resolution-by-id-fail-soft](20260807-live-identity-resolution-by-id-fail-soft.md), [ADR 20261006-scoped-service-jwt-fourth-notify-caller](20261006-scoped-service-jwt-fourth-notify-caller.md), [ADR 20261013-all-notify-callers-scoped-credentials-shared-token-retired](20261013-all-notify-callers-scoped-credentials-shared-token-retired.md), [ADR 20261126-periodic-duties-of-meetings-api-are-self-rescheduling-singleton-jobs-of-the-durable-runner-and-reminders-are-one-shot-jobs-re-derived-when-they-run](20261126-periodic-duties-of-meetings-api-are-self-rescheduling-singleton-jobs-of-the-durable-runner-and-reminders-are-one-shot-jobs-re-derived-when-they-run.md)

---

## Context

When a person is deactivated (soft-deleted in `auth`), the upcoming meetings they scheduled must be cancelled in Google and in Operai within an
hour (spec AC-10.1), with no one logged in as them. `auth` pushes nothing to resource servers on a soft delete, by design (the ADR of the
deactivation lifecycle, point 3), so meetings-api would learn it only when that person makes a request, which a departed person never does.
The existing routes do not fit: `/system/users/contact` returns the same 404 for a soft-deleted user as for an unknown one, deliberately,
so that a contact lookup can never reveal a deactivation; `/authz/users/identities` is a display read that fails soft.

## Decision

We decided to add **`POST /system/users/status`** to `auth`: given ids, it answers only `active`, `deleted` or `unknown` per id, under its own
service scope and a `sub` allowlist, and **to leave the contact route's identical 404 unchanged**.

1. **Contract.** Body `{ ids: string[] }` (1..100, each 1..200 chars, no other key); answer `{ items: [{ id, status }] }`, one item per
   distinct requested id in request order. `active` is a user row with no `deletedAt`; `deleted` is a soft-deleted row (the row is retained
   by design); `unknown` is no row (never existed, or purged). **No name, email, timestamp or any other field**, whatever the row holds.
   Reactivation needs no handling: a cleared `deletedAt` reads `active` again.
2. **Credential: scope and `sub` both.** A scoped service JWT (RS256 pinned, issuer, `aud=SERVICE_AUDIENCE` so a user JWT fails), scope
   **`users.status.read`**, **and** `sub` on the allowlist `{system:meetings-api}`. Holding the scope in a token is not enough, so a
   misconfigured `SERVICE_CLIENTS` entry for another client cannot read the roster's status. Every credential failure answers the same
   frozen 401, byte for byte, and counts against the source address.
3. **Order.** Verify the credential (no I/O, no count); only then the caller's own allowance (`USERS_STATUS_SERVICE_LIMIT = 60` per
   window); only then read the body (validation 422; over-4 KiB or malformed JSON 400); only then the database. A refused request reads
   no row. Nothing in an error repeats a submitted value. Logs carry counts only (`ids=<n> deleted=<n>`), never an id. Every answer is
   `Cache-Control: no-store`.
4. **Use.** meetings-api's `calendar_deactivation` singleton asks every 20 minutes, in batches of 100, about the distinct creators of
   scheduled draft meetings with a future planned start; for each `deleted` creator it cancels those meetings as the stored organiser
   address and stops their channel (`cancelledVia=deactivation`). Detection plus run stays inside AC-10.1's hour.
5. **The contact route is untouched.** A deactivated user still reads as the identical 404 there. Status is a different question with a
   different, narrower audience, and gets its own route, scope and allowlist rather than an option on the contact route.

## Failure shape

**A system acting on someone who is gone because nobody told it, or a disclosure channel that tells too much.** A resource server that holds
rows about a person and is never informed of the person's deactivation keeps acting for them: calendar invitations stay live, jobs keep
impersonating an account that should be dead. The fix invites the opposite mistake: widening a lookup that was deliberately blind to
deactivation (so that a caller cannot learn who left) until every caller can learn it, or until it also returns name and email.

Mirror positions. **Push vs pull:** when the owner of a fact will not push it, the consumer pulls it, but through a route whose answer is the
single fact needed, not a profile. **Reveal vs conceal:** one route conceals deactivation on purpose, the other reveals it on purpose; they
must not be merged, because they have different audiences. **Caller identity vs capability:** a scope alone proves what a client is allowed
to hold; the `sub` allowlist proves which client it is. **Present vs reactivated:** a status is read live every time, never kept as a
"deactivated" flag that could outlive a reactivation. Recognise the shape in any future "tell me whether X still exists or is allowed" seam
between services.

## Rejected

- **`auth` pushes a deactivation event to resource servers.** It reverses the lifecycle ADR's point 3 for every consumer, needs delivery
  guarantees `auth` does not have, and a missed push would never be repaired. A pull every 20 minutes is self-healing.
- **An option on `/system/users/contact` to return a deactivated user.** It would turn the route that is blind on purpose into one that
  reveals, and its scope would then cover both the address and the status.
- **`/authz/users/identities` (the display read).** It fails soft to `unknown` on any error, which for this purpose would read "we could not
  ask" as "no one is gone"; and it is shaped for display, not for acting.
- **meetings-api reading `auth`'s database, or learning it on the next request of the person.** A departed person never makes one.
- **A scope without a `sub` allowlist.** One mis-granted client could then read the whole roster's status.

## Consequences

**Positive:**
- Deactivation reaches meetings-api within about 20 minutes plus a run, with nothing pushed and nothing lost on a missed message.
- The disclosure is one enum per id the caller already holds; the contact route's property (a lookup cannot reveal a deactivation) is kept.

**Negative / trade-offs:**
- A new scope in `auth`'s known service scopes, a `SERVICE_CLIENTS` entry for `meetings-api` and env-doctor's manifest gain `users.status.read`
  (T58; owner step on Railway).
- Another system route whose rate limit and 401 uniformity must be maintained with the others.

**Risks:**
- A future second consumer needs its `sub` added to the allowlist by a code change, deliberately.
- If the creator's Workspace account is suspended before Operai deactivates them, the cancellation cannot be made as them (plan R5):
  deactivate in Operai first.

---

*Specs: specs/20261126-meeting-scheduling (plan § Reminders, deactivation, quotas; § API contracts → auth; AC-10.1, AC-10.3, AC-6.6). Proposed; review and amend before accepting.*
