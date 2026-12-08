# 20261126 — Calendar events are made as the caller through domain-wide delegation, confined to their own calendar and the availability of the people they invite

**Date:** 2026-11-26  
**Status:** Proposed — specs/20261126-meeting-scheduling plan.md (draft), ADR candidate C1. The owner made the delegation itself a decision of the spec (Constraints, 2026-11-25) and required this ADR and an OWASP review (O3); what is open for review is the confinement and custody described below.  
**Deciders:** Matteo Codogno (owner): "Identità: service account con domain-wide delegation che impersona il chiamante (organizzatore = chiamante). ADR + OWASP obbligatori; step console Workspace admin + chiave SA su Railway sono step dell'owner." The architect proposed the confinement rules in the plan.  
**Project:** Operai  
**Relates to:** ADR 20261105-meetings-ai-providers-google-cloud-eu (the existing Google service account for Speech/Vertex, kept separate), ADR 20261104-meeting-host-contract-resolve-and-notices (questions asked as the caller), ADR 20261104-durable-job-runner-work-queued-state-derived (sync, renewal and reconciliation run as jobs), ADR 20261110-caller-chosen-ids-replace-cross-service-transactions (the event id is chosen by Operai), ADR 20260807-live-identity-resolution-by-id-fail-soft (a stored address is an exception, see Consequences), ADR 20261113-railway-infrastructure-as-code (secrets on Railway).

---

## Context

Meeting scheduling (specs/20261126-meeting-scheduling) makes a real Google Calendar event, with invitations sent by Google, whenever a
meeting is scheduled in Operai, and follows the changes made to it in Google. The organiser must be the person who scheduled it. Operai
holds no Google user tokens: sign-in uses Google, but the suite never asked for calendar consent, keeps JWTs in memory only (ADR
20260607-jwt-in-memory-never-web-storage) and has no store for refresh tokens. Background work (the sync after a push, channel renewal,
reconciliation, cancelling a departed person's meetings) must act on the organiser's calendar when that person is not online.

A service account with domain-wide delegation can act as any user of the Workspace for the scopes an administrator granted. That reach is
the risk: the same key could read or change every calendar of `welld.ch` and `welld.it` (spec O2, O3). The spec's Constraints allow its
use "only for the caller's own calendar (create, change, cancel, read) and for the availability of the people the caller is scheduling
with. Nothing else, ever."

Google tells Operai about changes through push notifications to a public HTTPS address. The notification carries no content and no
Operai credential; it must be told apart from a forgery.

## Decision

1. **A dedicated service account, a dedicated secret.** The delegation is granted to a new service account, never to the one used for
   Speech and Vertex (ADR 20261105-meetings-ai-providers-google-cloud-eu). Its JSON key lives only in the Railway variable
   `MEETINGS_CALENDAR_SA_KEY` of meetings-api, is parsed at startup naming the variable and never the value, is never logged or written
   to disk, and is rotated every 90 days by the owner. The Admin console grant lists exactly two scopes (below) for both domains.
2. **Whom Operai acts as is decided in one place, from two sources only.** `meetings-api/src/calendar/access.ts` is the only module that
   builds a delegated credential. The subject is either the verified `email` claim of the current request's JWT, or the organiser email
   stored on a `calendar_event` or `calendar_channel` row when that person scheduled. No route accepts an address to act as. The email's
   domain must be in `MEETINGS_CALENDAR_DOMAINS`. A static test fails if another module imports the signer.
3. **Only the subject's primary calendar.** Every events call targets `calendars/primary`; no other calendar id is ever built (static
   test). The Calendar page reads the caller's primary calendar only, and an event is joined to an Operai meeting only if the caller can
   open that meeting.
4. **Availability is asked as the caller, not as the colleague.** `freebusy.query` runs with the caller as subject and the colleagues'
   addresses as items, so Workspace's own sharing decides what comes back; only start and end of busy intervals leave meetings-api. No
   colleague is ever impersonated.
5. **Minimal scopes, per call.** Preferred: `calendar.events.owned` for events and channels, `calendar.events.freebusy` for availability;
   pre-decided fallback, if a method is not covered under delegation: `calendar.events` and `calendar.freebusy`. Each call asks only its
   own scope set, so a token minted for availability cannot write. The configured set is checked against this table at startup.
6. **Errors carry no Google text.** Token and API failures map to `not_available` (the account or the grant), `refused`, `changed` (412)
   or `unavailable` (transient). Logs carry the closed code; never an address, a title, a token or a header value.
7. **Push notifications are verified by a per-channel secret.** One watch channel per organiser calendar. Each channel has a random id
   and a random 32-byte token sent to Google once and stored only as its SHA-256. A notification is acted on only if the channel id names
   a live channel, the token's hash matches (constant-time) and the resource id matches. Acting means only enqueuing a sync of that
   channel, which reads Google itself; nothing in the notification reaches the database. The answer is 204 whether or not it verified,
   so a prober learns nothing. The route is rate limited and its body ignored.
8. **Non-Operai events are not kept.** The incremental sync of an organiser's calendar returns all their changed events. Items that are
   not Operai events are dropped on the id check, never stored and never logged; the request's `fields` mask asks only what the merge
   needs.
9. **Tests never call Google.** A fake client implements the same interface; the real adapter is tested against recorded HTTP fixtures;
   `MEETINGS_CALENDAR_PROVIDER=fake` is refused in production.

## Consequences

- People schedule from Operai with no Google consent screen, and Operai can follow and clean up their events while they are away.
- A leak of the key is a domain-wide calendar incident, bounded by the two granted scopes. The custody rules (one secret, one service,
  rotation, no logging) and the subject rule are what an OWASP review must verify; the review is at the frontier tier.
- Workspace administration becomes part of the deployment: the service account, the delegation grant and the scopes are owner steps,
  and a change of scopes is an Admin console change, not only a deploy.
- A person whose Google account is suspended or deleted cannot be acted as: their events can no longer be changed or cancelled from
  Operai (spec amendment PA-2 handles departures).
- meetings-api stores organiser and invitee addresses (the invitation's addresses, needed to impersonate the organiser in background
  jobs and to map invitation answers). This is a stated exception to resolving people live by id (ADR candidate C6).
- The webhook is a public route on the existing meetings-api domain; no new service and no new domain.

## Rejected

- **Per-user OAuth consent with stored refresh tokens.** A new consent flow in `auth`, encrypted token storage, revocation handling, and
  a token store that is as sensitive per user as the key is overall; and it would still need the background path. The owner chose
  delegation.
- **Reusing the Speech/Vertex service account.** One leaked key would then grant both the AI providers and every calendar.
- **Impersonating each invited colleague to read their availability.** It acts as people who did not ask and can read more than
  free/busy.
- **A single shared webhook secret** (one token for every channel). A leak would let a prober trigger syncs for every organiser; a
  per-channel token limits it to one channel until renewal.
- **Answering an unverified notification with an error.** Google would retry it, and the status would tell a prober which check failed.

## Revisit when

- Google offers a narrower delegated scope (for example events created by the app only) that covers create, change, watch and
  free/busy.
- Another feature asks for calendar access beyond the caller's own primary calendar.
- The key can be replaced by keyless federation from the hosting platform.

## Amendment 2026-12-08 — the spike chose `calendar.events` for the events scope (T1, T60)

Decision 5 named `calendar.events.owned` as the preferred events scope and `calendar.events` as the pre-decided fallback. The owner's
spike (T1, run 2026-12-08 as a test user of the Workspace; plan § Risks, "Spike outcome, 2026-12-08"; recordings in
`meetings-api/test-fixtures/google-calendar/recorded/`) showed that under `calendar.events.owned` every method passes **except
`events.patch` with `If-Match`**, which answers `412 failedPrecondition` in both runs although the etag had just been read. The change
path (the move and edit of a meeting) needs that conditional patch, so the preferred scope is out. Under `calendar.events` every method
passes; `freebusy.query` on a colleague passes under `calendar.events.freebusy` (kept, preferred).

The scope paragraph of decision 5 therefore reads, from this date: **`calendar.events` for events and channels, `calendar.events.freebusy`
for availability**; the other two scopes of the table stay accepted by the code but are not granted. The Admin console grant is reduced
to exactly this pair, and it is the default of `MEETINGS_CALENDAR_SCOPES` (`meetings-api/src/lib/env.ts`), so production sets nothing.

What this costs, and what keeps the rest of the decision whole: `calendar.events` also reaches calendars the impersonated person may
write but does not own (a shared team calendar, for example), which `.owned` would have refused. The confinement of decision 3 is
therefore enforced **in code, not by the scope**: `meetings-api/src/calendar/googleCalendar.ts` builds only `calendars/primary/…` and
`/channels/stop` paths, never another calendar id (a static test pins every path, and the event id is percent-encoded so it cannot add a
segment). A leak of the key stays bounded to the two granted scopes, but that bound is now wider for events (every calendar the
subject can write, not only their own); the OWASP review (T62, surface 1) covers it. The "Revisit when" entry on a narrower scope
stands, with this refusal as the reason to look again: if Google lets `.owned` accept a conditional patch, the narrower scope returns
without a code change (set `MEETINGS_CALENDAR_SCOPES`, and change the grant).

Also from the spike: Google registered the watch channel on `meetings-api.operai.welld.io` with no domain verification error, so
the domain verification step is not needed (runbook step 4 stays as a fallback only); and the Meet `createRequest` answered `success`
on the insert itself.
