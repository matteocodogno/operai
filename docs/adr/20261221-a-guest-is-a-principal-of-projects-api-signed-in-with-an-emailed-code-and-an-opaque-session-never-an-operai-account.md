# 20261221 — A guest is a principal of projects-api, signed in with an emailed code and an opaque 24-hour session, never an Operai account and never a JWT

**Date:** 2026-12-23  
**Status:** Accepted — decided at the gate of specs/20261221-service-desk-portal (plan § Architecture, decision P2; ADR candidate C1). One listed exception to ADR 20261105-access-only-by-invitation-waiting-list (the test session route) needs the owner's confirmation; see Risks.  
**Deciders:** wellD product owner, at the plan gate; the architect proposed it in the plan  
**Project:** operai  
**Relates to:** ADR 20261221-a-guests-identity-lives-only-in-projects-api-and-other-services-hold-an-opaque-guest-id (where a guest's identity is kept, and the base plan's Option D, a separate `desk-api`, which this decision does not revisit); ADR 20261105-access-only-by-invitation-waiting-list (why a guest is never an auth user, and the rule on test paths that create principals); ADR 20260607-jwt-in-memory-never-web-storage (no web storage for credentials); ADR 20260607-sign-in-page-hosted-by-auth-service (the central Operai sign-in page, which this does not replace); ADR 20261112-system-endpoints-limited-per-verified-service (limits keyed by verified identity); ADR 20261221-guest-and-webhook-ticket-writes-reach-activities-api-through-projects-api-as-a-system-caller (the path that acts on a guest's authority); ADR 20261221-the-desk-portal-is-a-standalone-app-outside-the-shell-that-compiles-operai-ui-itself (the app that holds the cookie).

---

## Context

A service desk's list names people outside wellD (guests). The portal lets a guest see the desks they are listed on, read their tickets, and open or edit the tickets they opened. Each of those reads and writes needs proof that the person is the one on the list and that the list still names them. A guest cannot be an auth user: auth creates a user only for an allowed-domain address that holds a live invitation (ADR 20261105), so the principal has to be one projects-api holds itself. The guest's authority must end when they sign out, when their entry is removed, when the desk is deactivated, and when they are erased (spec AC-3.7 and the erasure plan's AC-9.3). A credential that outlives any of these is a defect.

## Decision

We will sign a guest in with a one-time code sent to the address, and hold the result as an opaque session that only projects-api can read:

1. **The code.** An 8-digit code from a cryptographic random source, stored only as an HMAC-SHA256 under a server-side pepper. It is valid for 10 minutes, usable once, and fails after 5 wrong attempts. Asking for a new code ends the previous one. Only an address that is a guest with a current entry on an active desk receives a code. Every other address gets the same answer and no mail.
2. **The session.** A matching verify sets the cookie `__Host-desk_session` (HttpOnly, Secure, SameSite=Strict, path `/`). Its value is 32 random bytes, and projects-api stores only their SHA-256. The session lasts 24 hours from sign-in and never extends.
3. **Re-check on every request.** Each portal request reads the session row, then the guest's erasure state, then the guest's current entry on the desk named in the path, and whether that desk is active. Nothing about the guest's standing is kept in the cookie or in the client. Sign-out deletes the row. Removal, deactivation and erasure take effect on the next request.
4. **No token outside projects-api.** No JWT for this principal exists in any service. Sign-in does not call auth.

The details (the limits, the gate order, the sign-in contracts and the tables) are in the plan: § Architecture (P2), § API contracts (portal API, sign-in contracts and the gate on every route), § Data model (`GuestSignInCode`, `GuestSession`) and § Decisions (delegated) for the limits.

The plan also adds a test-only route, `POST /test/desk-session`, which mints a session without a code. It is enabled only by `ENABLE_TEST_AUTH` and refused at startup in production. It is recorded here so that it is not forgotten; see Risks.

## Failure shape

**An outsider's proof of identity is issued once, after a check, and keeps working after the reason for issuing it has ended**: the list entry was removed, the desk was switched off, the person was erased, or they signed out. The check happened at issue time and nothing repeats it. The same shape appears in two neighbouring forms: a single-use proof that another party consumes before its owner does (a mail scanner fetching a link, or a prefetch of a sign-in page), and an answer to sign-in that differs between a listed address and an unlisted one, which lets anyone map the list.

Where else the shape appears (the symmetric cases):

- **Sign-in and sign-out, creation and erasure.** Every path that ends a person's authority must reach the session row, not only the browser's cookie. A delete that clears the cookie and leaves the row has the same defect.
- **Read and write.** One ordered gate covers every route. A write route that skips the entry check, or a read route that trusts a session the write routes would refuse, has the shape. Hold each new route against the plan's route table.
- **Outbound.** When a trusted caller acts for the guest on another service, the receiving service gets the caller's assertion of the guest's id, never the guest's proof. The receiver then trusts that assertion by scope. The consequence is recorded in ADR 20261221-guest-and-webhook-ticket-writes-reach-activities-api-through-projects-api-as-a-system-caller.
- **The proof channel.** The mailbox is the only evidence of identity. Anyone who can read that mail can sign in as the guest. The same holds for any new link, QR code or key sent to an outsider.
- **Enumeration.** The body, the headers, the timing and whether a mail is sent are each a channel that reveals the list. Recognise the shape in any new answer that depends on whether an address is known.

Recognise the shape in any new credential, link, key or code issued to a person outside the organisation. Ask what ends it, whether each request re-reads that, and what else can consume it first.

## Options considered

### Option A — Emailed code, opaque session held by projects-api, re-read on every request (chosen)

As described above.

**Pros:**
- Revocation is a row delete, so sign-out, removal, deactivation and erasure end access on the next request, with no revocation list.
- No second token issuer. auth and its user model are untouched.
- The guest's identity stays in the store ADR 20261221-a-guests-identity-… names.

**Cons:**
- Every portal request reads the database (session, entry, desk). There is no offline verification.
- The cookie works only when the portal and projects-api share a site (plan R1).

### Option B — better-auth's email-OTP plugin in auth (rejected)

**Pros:** an existing plugin and an existing mail path.

**Cons:** it puts external principals in the identity service, which ADR 20261105 keeps to invited, allowed-domain users. A guest token would need its own audience so that it never reaches an Operai resource server. auth would also hold outsiders' addresses, which ADR 20261221-a-guests-identity-… rules out.

### Option C — A JWT signed by projects-api (rejected)

**Pros:** verifiable without a database read.

**Cons:** a second issuer in the suite. It cannot be revoked at sign-out or erasure without a session table anyway, so the stateless benefit is lost (plan § Architecture P2).

### Option D — A magic link (rejected)

**Pros:** one click for the person.

**Cons:** D6 of the ledger chose a code. Mail scanners fetch links and consume single-use tokens before the person opens them (plan § Architecture P2).

### Option E — The session in web storage (rejected by ADR 20260607; not recorded as considered in the plan)

**Cons:** any script on the portal's origin could read it. ADR 20260607-jwt-in-memory-never-web-storage forbids web storage for credentials. The plan keeps only the locale in `localStorage`. The cookie is HttpOnly and host-only.

## Consequences

**Positive:**
- Erasure, removal, deactivation and sign-out end access at the next request.
- A guest reaches nothing in Operai. The session is not an Operai credential, and no Operai route accepts it (AC-3.10).
- Limits are keyed by what the server can see: the source address for code requests and verifies, the guest for codes sent.

**Negative / trade-offs:**
- Every portal request reads the database.
- There is a second sign-in page beside the central one of ADR 20260607-sign-in-page-hosted-by-auth-service. It serves guests, not Operai tools, and this is a deliberate choice.
- A guest sees the owner label of other guests on the same desk: that guest's name, otherwise that guest's email (plan § API contracts, owner label). The plan records no rejected alternative for showing a co-guest's address. If the owner wants it changed, this ADR and the plan change together.

**Risks:**
- **The test route sits inside the gate.** `POST /test/desk-session` creates a session with no code. ADR 20261105 says no test exemption goes inside the gate, and that a test path which creates a principal must be deliberate and listed. This ADR lists it as a deliberate exception. It creates a guest session, not a user, and it is refused when production is configured. The owner confirms it at acceptance. If the owner refuses it, the end-to-end test must sign in through a fake notifier that captures the code.
- **The total of codes sent is shared by every guest.** The plan's total limit of codes sent per hour is one counter for all guests. ADR 20261112-system-endpoints-limited-per-verified-service rejects a global constant that charges one caller's traffic to every other caller. The per-guest limit is keyed by a guest id that is found from the address before any proof. The plan accepts the residual (R15) for now. Revisit it if one guest's sign-in is refused because of another guest's traffic.
- **Source address.** Limits by address are only as honest as the proxy that sets the header. The reading is copied from meetings-api (plan § API contracts, source address).
- **Safari** does not accept `__Host-` cookies over plain http (plan R2). Local runs and the end-to-end test use Chromium.

## Compliance notes

- GDPR / data-protection impact: **medium**. projects-api holds a guest's address for sign-in. Codes are stored only as an HMAC and sessions only as a SHA-256. notify-api keeps no address for the sign-in mail (plan P4). The processor's own delivery log is an open go-live item (plan R6).
- Data residency: compliant. projects-api runs in the Railway EU region.
- Audit trail: not required by this ADR. Limit events are logged with their scope only (plan § Architecture).

---

*This ADR was generated during a WellForge spec-driven session. Review and amend before committing.*
