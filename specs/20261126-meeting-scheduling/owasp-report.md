# OWASP Top 10 review: meeting scheduling (T62)

Spec: `specs/20261126-meeting-scheduling`. Reviewer tier: frontier (owner O3: domain-wide delegation).
Reviewed: `git diff 225f0275..cefe11aa` on branch `wt/sched-owasp`, plan.md § Security surfaces 1 to 8, plus the UI side.
Method: read-only static review of the sources named in the task. The test suite was NOT run (the worktree has no installed
dependencies and no `bun`); no claim below rests on a test result, only on the code read.

## Verdict: PASS-WITH-FINDINGS

0 critical, 0 high, 0 medium, 7 low, 9 info. No finding is at or above medium, so the orchestrator rule (>= medium unresolved = FAIL)
is not triggered. Every low finding has a concrete fix; none blocks turning the switch on, but F1 and F2 are worth doing before the
owner's go because both degrade operations of a feature that talks to real invitees.

Not reviewed (see I1): the two committed production environment template files under `tools/env-doctor/templates/production/`
(meetings-api and auth). A repository hook blocks any shell command that names an environment-file path, so those two diffs were
not read and the block was not worked around. The manifest side (`tools/env-doctor/manifest.ts`) and the README were read and are clean.

## Severity table

| id | sev | surface | title |
|----|-----|---------|-------|
| F1 | low | 2 | Webhook rate budget is spent by unauthenticated traffic before verification |
| F2 | low | 3, 8 | 24 h pruning of `schedule_request` can erase the only trace of an orphan invitation |
| F3 | low | 8 | D1: Prisma `log: ["error"]` prints failed-call arguments (titles, external names and addresses) |
| F4 | low | 8 | `app.onError` echoes `err.message` into the response `title` for non-500 statuses |
| F5 | low | 6, 8 | External participant emails are visible to every meeting reader, host readers included |
| F6 | low | 4 | Availability can be harvested for any colleague over any date range, with no audit |
| F7 | low | 3 | No per-user budget on schedule / change / cancel, each of which makes Google mail up to 30 people as the user |

## Surface 1: delegated identity (A01, A02, A05)

Checked and sound:
- Subject comes from two sources only. `access.ts:251-258`: `forRequest(c)` reads the `email` the JWT middleware set; `forOrganiser`
  takes a stored row value. Production call sites of `forOrganiser(` were enumerated by grep: channels.ts, sync.ts,
  deactivation.ts, scheduleRecovery.ts, delete.routes.ts:106 (erase path), all with `<row>.organiserEmail`. `forCaller` has no
  production caller. `access.static.test.ts` encodes the same rules.
- The JWT `email` is a signed claim from auth, and auth has `changeEmail` disabled (`auth.mount.test.ts:210` pins it), so a user cannot
  rename themselves into a colleague's mailbox. Deactivated users are stopped by the live `authzMiddleware` in `calendarUser`.
- Domain rule is exact-host (`access.ts:71-81`), applied in `run()` before any Google call; freeBusy asks only in-domain addresses
  (`access.ts:214-233`).
- Only `calendars/primary` is ever built (`googleCalendar.ts` `eventPath`, `/calendars/primary/events*`); the only other paths are
  `/freeBusy` and `/channels/stop`. The event id is `encodeURIComponent`-ed and insert ids are matched against `[a-v0-9]{5,1024}`.
- Scopes are picked per call from the table (`googleCalendar.ts:136-144`, `call()`); the fallback scopes are wider but the code
  never addresses another calendar. Token clients are cached per (subject, scope) in a 500-entry LRU; a 401 evicts.
- Every outbound fetch uses `redirect: "error"` and a timeout. Google errors are mapped to a closed set; no body text, no
  `cause`. A non-closed client error becomes `unavailable` with only the class name logged (`access.ts:197`).
- SA key: base64 JSON parsed at env validation and again in `buildCalendarClient`; error messages name the variable, never a value;
  `MEETINGS_CALENDAR_SA_KEY` is in `SECRET_VARS` (env-doctor manifest) and is deliberately not in the committed template
  (README: "set on Railway only"). The `fake` provider is refused in production in two places (`lib/env.ts`, `access.ts:293`).
  The key is read in `lib/env.ts` and `access.ts` only (grep). No finding.
- Webhook URL, domains, scopes and `SUITE_PUBLIC_URL` are validated at startup (https only, no credentials or port, host allowlist).

Info items:
- I2. Nothing in code enforces that the calendar service account differs from the AI one (`MEETINGS_GCP_SERVICE_ACCOUNT_KEY`).
  The README and ADR say so; a copy-paste of the AI key into `MEETINGS_CALENDAR_SA_KEY` would pass validation. Cheap guard:
  refuse an equal `client_email` in `lib/env.ts`.
- I3. The ADR is still `Status: Proposed` (docs/adr/20261126-calendar-events-...md:4). Move to Accepted when the owner signs off.
- I4. The erase-holder delete path acts as the stored organiser (`delete.routes.ts:106`; `cancel.ts` `deleteEvent` refuses a session
  whose email is not the organiser's). That is the documented design (A8, PA-3); it is the one place a person other than the subject
  triggers an impersonated write, so keep the audit row `meetingDeletion.via = erase` (it exists).

## Surface 2: public webhook (A04, A05, A09)

Sound:
- Gate (404 when off) then a 1 KiB body limit that counts bytes on a clone, so chunked or lying `Content-Length` is caught
  (`featureSwitch.ts:124-148`). The body is never read by the handler.
- Verification needs a lower-case UUID channel id naming an `active`/`stopping` row, the SHA-256 of the token equal to the stored
  hash, and the resource id; all via `timingSafeEqual` on equal-length digests, with the same work done for an unknown channel
  (`webhook.routes.ts:108-133`). The token is stored only as a hash (`channels.ts:60, 197`, 32 random bytes).
- Uniform 204 for every non-rate-limited outcome; one log line with a closed reason, no header value. Enqueue is idempotent through
  the partial unique index (`meeting_job_sync_queued_key`). A replay is harmless.
- `sourceKey` takes the LAST X-Forwarded-For entry and accepts only an IP-shaped value, so a prober cannot choose its bucket by
  stuffing the header, and the key space is bounded by the 5000-key sweep in `rateLimit.ts`.

F1 (low): `webhook.routes.ts:171-173`. The per-source (120/min) and global (600/min) windows are consumed BEFORE verification, by
any caller. Exploit: three to five hosts (or one, if the proxy does not append XFF, see I5) send 600 junk POSTs a minute; the
global window is then full and Google's real pushes get 429. Google treats 429 as a failed delivery. Effect: push latency degrades
to the 20 minute reconcile job (AC-5.7), no confidentiality or integrity impact. The same cap also bites in reverse: Google pushes
come from a few egress addresses, so a large burst of legitimate pushes from one Google address is capped at 120/min; with the
3 s coalescing and the reconcile job a loss there is covered too.
Fix: keep the cap but protect the legitimate path. Cheapest: check the cheap shape rules first (all three headers present, UUID
shape) and give the global window only to requests that pass them, with a separate smaller bucket for malformed ones; or bypass the
global cap for a request whose channel id is in a small in-memory set of active channel ids refreshed every minute. The windows are
also per process: with N replicas the real cap is N times larger (acceptable; say so in the plan).
Escalation note: if the owner wants push latency to be a guarantee rather than best effort, this becomes medium.

Info:
- I5. The rate key rests on the platform appending the client address as the last XFF element. Verify once on Railway (send
  `X-Forwarded-For: 1.2.3.4` and check what the app sees last). If the edge only forwards the client's header, the per-source key is
  attacker-chosen; the global cap still holds.
- I6. Each unverified push writes one log line (`ignored`); only the 429 line is throttled (`webhook.routes.ts:73, 174-177`):
  up to 600 lines a minute under attack. Closed text, so no data issue; consider throttling like the 429 line.

## Surface 3: scheduling routes (A01, A04, A08)

Sound:
- Order on every creator-control route is `openMeeting` (identical 404) then `assertCreatorControl` (`schedule.routes.ts:114-119`,
  `scheduleChange.routes.ts:62-67`, `cancel.routes.ts:48-53`); `POST /meetings/schedule` is `calendarUser`. Delete keeps the
  creator / erase split with the identical 404 for strangers (`delete.routes.ts:73-100`).
- Host and origin task are verified AS THE CALLER and fail closed (`scheduleService.ts:762-766`, `originTask.ts`: 404/403 collapse
  to one 422, 401/5xx to 503, the answer id must equal the asked id, the host derived from the task must equal the requested one,
  the task id is `encodeURIComponent`-ed).
- The idempotency key must be a UUID and is scoped by `(creatorUserId, key)`; the event id is a hash of both
  (`scheduleRequests.ts:70-74`), so one user cannot collide with or replay another's. A key reused with a different body is 422;
  a burnt id never adopts an event whose `operaiRequestId` is not this request's (`scheduleService.ts:310-320`), and recovery refuses
  to delete a foreign event (`scheduleRecovery.ts:139-145`).
- The validator bounds every field, refuses control characters in title / name / organisation, requires offsets on instants, caps
  participants at 30 and duration at 3 h (`validate.ts`). The event description is a constant notice plus a link built from a
  validated origin and `encodeURIComponent(meetingId)` (`recordingNotice.ts`), so no user text reaches the description.
- The write lease is a single SQL compare-and-set with bound parameters (`writeLease.ts:45-51`); every `$queryRaw` / `$executeRaw` in
  meetings-api is a tagged template, and there is no `*Unsafe` call or `Prisma.raw` anywhere.
- Sync trust boundary: the id check restricts items to `organiserUserId = channel.organiserUserId` (`sync.ts` `applyPage`, around
  line 280), so an invitee's copy of someone else's event, which carries the same Google id, cannot cancel or rewrite another
  organiser's meeting. Titles taken from Google are clipped to 200 and NUL-stripped (`merge.ts`).
- Deactivation acts only on an auth answer of exactly `deleted`; a malformed or partial answer is never used (`userStatus.ts:107-117`).

F2 (low): `scheduleRequests.ts:178` deletes EVERY `schedule_request` older than 24 h on insert, `pending` included. A request whose
recovery failed permanently stays `pending` after `scheduleRecovery.ts:96-104` logs the id-free line `ORPHAN_NOT_REMOVED`; the next
create anywhere removes its row. The event, with its invitees, then sits in Google with no Operai record, and an operator has
neither the row nor an id to find it. Scenario: a Google outage during a create, the insert landed late, the three recovery
attempts fail, the invitees keep an invitation to a meeting Operai has no row for and whose link 404s. Not attacker-driven; an
integrity and trust issue towards external parties.
Fix: prune only `state = done` (or `pending` rows older than, say, 30 days AFTER a recovery run marked them abandoned); on the last
failed attempt add a state or a flag (`abandoned`) and keep `googleEventId` plus `organiserEmail` for the operator; put the
request id (an internal UUID, not personal data) in the ORPHAN line. The plan's "payload at most a day" can still hold by nulling
`payload` on abandon.

F7 (low): No per-user limit on create, change, cancel. Each call makes Google mail up to 30 invitees from the caller's own
mailbox with a caller-chosen title and external display names (`scheduleService.ts` `attendeesOf`, `sendUpdates: "all"`). Exploit: a
malicious or compromised employee account scripts invitations to arbitrary external addresses carrying a phishing-style title,
sent from the company's Workspace domain. Bounded by Google's own per-user quota and by needing a valid `meetings:access` account,
so low, but this is the only Operai route that makes the company mail third parties.
Fix: reuse `createRateWindow` (`rateLimit.ts`) in `CalendarAccess` for a `write` kind keyed by user id (for example 30 writes per
hour and 200 distinct external addresses per day), returning the same 429 + Retry-After; log nothing personal.

Info:
- I7. External addresses are accepted as typed (no verification, no allowlist), by design (AC-2.4). The `OFFERABLE_EMAIL` and
  validator regexes are linear; no ReDoS found.

## Surface 4: availability (A01, A04)

F6 (low): `availability.routes.ts:25-29, 56-91` with `availability.ts:67-75`. Any `meetings:access` holder can read busy
intervals of up to 31 active colleagues for any 50 h window anywhere in time, 20 calls a minute. Exploit: a script walks a
year of busy/free for everyone in a few minutes, which maps who is out of office, when, and with what rhythm. The plan accepts it
(D3: busy only, runs as the caller so Workspace sharing still applies) and Google already shows the same data in Calendar for
domains that share free/busy by default, so low.
Fix: bound `from` to a sane horizon (for example yesterday to 12 months ahead), and add a daily per-caller cap on distinct
users x windows asked, with a counter line (user id, count, no names) so abuse is visible. Everything else is sound: the rows are
built field by field, only `start|end` leave, unknown is never rendered as free, an unaskable address is answered locally.

## Surface 5: Calendar page (A01, A02)

Sound. `events.ts` reads the caller's own `primary` (subject from the JWT, no id parameter), masks Google fields to
`id,status,summary,start,end,eventType,attendees(self,responseStatus)` with `maxAttendees=1`, drops working-location entries, caps pages
and items, window <= 8 days, 30/min per caller, stores nothing. The Operai join goes through `resolveAccess`, so a meeting the
caller cannot open is an ordinary event with no hint (AC-8.3). A Google event the caller owns that reuses an Operai id cannot widen
access: the join still has to pass `resolveAccess`. Titles of the caller's own Google events are returned to the caller only.
No finding.

## Surface 6: disclosure routes (A01, A02)

Sound:
- `POST /meetings/lookup`: ids only, 1..50, strict body, returns `{id,title}` only for what `resolveAccess` opens, with the same 200
  shape for absent, foreign and missing ids (`lookup.routes.ts:68-131`). No logging.
- `invitee-candidates`: `calendarUser`, host asked as the caller, `closed` and `missing` collapse to one 422, an outage is 503 not
  `none`, contacts clipped and shape-checked (`inviteeCandidates.routes.ts:73-101`).
- Host `via` hop (`hosts/client.ts`, `invitees`): exactly one hop, only to a host in the REGISTRY with `invitees: true` (the target
  comes from the registry, never from a URL in the answer, so no SSRF), a second `via` is ignored, as the caller,
  `redirect: "error"`, responses parsed with bounded zod schemas. The caller's JWT only goes to registered hosts, as for `resolve`.
- crm-api `invitees`: JWT + live authz, existence first, `closed` without `crm:access`, strict body, <= 200 contacts with an email,
  no archived ones (`invitees.routes.ts`). projects-api answers `via` and never an address.
- activities-api: `scheduledMeetings` carries `{meetingId, plannedStart, cancelled}` only, no title and no link (A1 holds:
  `view.ts` schema and mapping; `taskMeetings.routes.ts` accepts no title field, body is `.strict()`).
- Host hrefs are accepted only if they are a suite path (`hosts/client.ts:73` `isSuitePath`), which also closes `javascript:` and
  open-redirect values coming through a host answer.

F5 (low): `meetings/view.ts:322` returns `email: p.email` for every external participant to whoever can read the meeting, host
readers included (a `deal:financials` reader sees all host-visible meetings of a deal they can open). The address is a new personal
datum for externals who are not CRM contacts (the form accepts any typed address), and the host reader is not a party to the
invitation. Exploit: a CRM user with financials access harvests the private addresses of every external guest in host-visible meetings.
Fix: keep the email for the `creator` and Operai `participant` roles only; for a host reader return `email: null` (the UI already
reads it as optional). `view.ts` already knows the role when it builds the view.

## Surface 7: service credentials (A01, A07)

Sound:
- auth `POST /system/users/status`: RS256 pinned, issuer, `aud = SERVICE_AUDIENCE`, required claims, scope AND `sub` allowlist
  (`system:meetings-api`), one frozen 401 body for every credential failure, invalid credentials counted per source address,
  valid ones per service (60/window), the body read only after the credential and the allowance, strict body (<= 100 ids of
  1..200), status only (no name, email or timestamp), `no-store`, counts-only log (`usersStatus.routes.ts`).
- activities-api `task-meetings` routes: scope + sub allowlist through the shared `createSystemAuthMiddleware`, strict bodies,
  ordering by `seq` under an advisory lock, a tombstone so a late PUT cannot resurrect a deleted line, the task fixed by the first
  PUT, the task must exist and be a task. No SQL built from input (the `FOR KEY SHARE` query is a tagged template).
- Scopes are added to `KNOWN_SERVICE_SCOPES`, documented, mirrored in the env-doctor link table, and the README says to edit auth
  before the production `SERVICE_CLIENTS` entry.
- `taskNotices.ts` and `userStatus.ts`: `encodeURIComponent` on path ids, `redirect: "error"`, 401 retried once with a fresh token,
  closed failure codes, no ids or tokens in logs.

Info:
- I8. `lib/serviceToken.ts` mints one token that carries every scope of the `meetings-api` client entry
  (`notifications.push host-notices.send users.status.read task-meetings.write`) and the same token goes to notify-api, crm-api and
  projects-api. A compromise of any receiver within the 5 minute token life could replay `users.status.read` (a status read) and
  `task-meetings.write` (write a task line) against auth and activities-api. The feature widens this from two scopes to four.
  Acceptable (the sub allowlist and the short life limit it; the shared audience is the existing service-token design), but a
  per-receiver token with only the needed scope would remove it; note it for the next credential review.

## Surface 8: data at rest and logs (A02, A09)

Sound:
- Migration `20261126120100_meeting_scheduling`: the channel token is stored as `tokenHash` only; participant `email` has a shape CHECK
  (lower-case, <= 254) and a partial unique index; `payload` is nulled when a request is done; the participant email is a documented
  snapshot (ADR). Tables carry no free-form Google text.
- Log lines in the new modules are closed codes and counts. The one identifier-bearing line is
  `[calendar] deactivation: event left to Google meeting=<id>` (a cuid, an identifier, not content). The plan's wording
  "kind, closed codes and counts only" should say "identifiers" for it.
- README and the env-doctor manifest: no secrets, `MEETINGS_CALENDAR_SA_KEY` listed as secret, `MEETINGS_CALENDAR=off` default.

F3 (low, known D1): `meetings-api/src/lib/db.ts:16-19` (unchanged by this feature, last touched in c30a110c).
`new PrismaClient({ log: ["error"] })` makes Prisma print the failed invocation including its data arguments through the console.
Before this feature the arguments were titles and external names; the feature adds participant addresses, organiser addresses and
task ids to the same calls, so a failed `meetingParticipant.create`, `scheduleRequest.createMany` (the payload holds invitee emails)
or `meeting.update` now logs addresses. The code already expects some failures to be logged by the client
(`scheduleRequests.ts:175-176`, `channels.ts` `isUniqueViolation`). `logPrivacy.test.ts:1154` keeps it as `it.failing`.
Fix: drop the `log` option outside development, or install an `$on("error")` handler that logs only `e.name` and `e.code`; then flip
the `it.failing` to a normal test.

F4 (low): `meetings-api/src/index.ts:94-99`. For any thrown error with a numeric `status`, the response `title` is `err.message`
(only `detail` is hidden outside development). Hono's own HTTPException messages are generic, but any library error that carries a
numeric `status` (gaxios errors from the AI Google clients do) would put its message, which can hold a project id, a service
account address or Google error text, in the body of a response to the caller. The calendar adapter is not a source (it maps to
closed errors), so this is a pre-existing exposure that the new routes do not worsen.
Fix: use a fixed title per status (a small map, `Error` otherwise), as `lib/problem.ts` TITLES does, and never `err.message`.

Info:
- I1. The production environment template files were not read (hook block, see top). Re-check that the meetings-api template has
  `MEETINGS_CALENDAR=off`, no `MEETINGS_CALENDAR_SA_KEY` value, and that auth's template gains the four meetings-api scopes only
  with the auth release. `tools/env-doctor/check.test.ts` in the diff covers the same points.
- I9. The incremental sync reads title and attendee addresses of EVERY changed event on an organiser's calendar (the mask must
  include them for the merge) and drops non-Operai ones in memory before anything is stored or logged (`sync.ts` id check first,
  `dropped` counter). Correct as designed; mention it in the privacy notice, since personal events pass through the process.

## UI side (A03, A01)

`meetings-ui` SchedulePage, CalendarPage, CalendarGrid, CalendarEvent, and the `projects-ui` / `crm-ui` ScheduledMeetingLine:
- No `dangerouslySetInnerHTML`, `innerHTML`, `eval`, `window.open` or `location` assignment in any changed non-test file (grep over the
  diff). Google event titles, meeting titles and external names are rendered as React text children.
- Links to a meeting are built from the id with `encodeURIComponent` (`projects-ui lib/meetings.ts:44`, `crm-ui ActivityItem.tsx:174`);
  the task link carries a title only inside `URLSearchParams`. The host back link uses an `href` that meetings-api already restricted
  to a suite path. The schedule page reads `title`, `hostApp`, `hostType`, `hostId`, `originTask` from the query and sends them as
  data to the API, which re-verifies host and task as the caller, so a crafted link can prefill but not authorise anything.
- `target="_blank"` in the diff has `rel="noreferrer noopener"` (CompanyDetailPage, pre-existing). No open redirect found.
- The UI's `can` and role gates are cosmetic; every action is enforced server-side as listed above.

## Items handed over by earlier stages: disposition

| item | disposition |
|------|-------------|
| D1 Prisma `log: ["error"]` | confirmed, low (F3), fix given |
| `onError` echoes `err.message` | confirmed, low (F4), pre-existing, fix given |
| External emails visible to every reader incl. host readers (T10) | confirmed, low (F5), role-gate the field |
| SA key handling | no defect: secret-listed, validated, never logged, not in templates; add the equal-account guard (I2) |
| 24 h pruning of `schedule_request` (orphan risk) | confirmed, low (F2), prune `done` only and record abandonment |
| Webhook global 600/min cap | low (F1): spendable by unauthenticated traffic; effect limited to push latency, reconcile covers it |
| Plan §8 wording "kind, codes, counts only" | add "identifiers" (one cuid in the EVENT_LEFT_TO_GOOGLE line) |

## Checklist coverage (2021 edition)

A01 reviewed on every route (guards, creator control, identical 404, host and task verification, sync organiser scoping); A02 key
custody, token hashing, email exposure (F5); A03 no raw SQL with input, no shell, no `dangerouslySetInnerHTML`, URL and path
encoding; A04 rate limits (F1, F6, F7), idempotency, creator control; A05 CORS unchanged, switch off by default, fake provider
refused in production, error handler (F4); A06 no dependency added by the feature beyond `google-auth-library` (versions not
re-audited here, the gate's audit is the enforcement point); A07 JWT and service-token checks, no email change in auth; A08 no
deserialization of untrusted objects, no dynamic code; A09 closed log vocabulary (F3, I6); A10 no user-supplied URL is ever
fetched (all targets come from the environment or the host registry).

## Disposition after fix rounds (QE re-verification, 2026-11-26, at 023ed8b6)

Checked by reading each fix against the finding's exploit and by executing its tests on isolated Postgres (meetings-api full suite:
3552 pass, 0 fail in two of three runs; the third had one unrelated timing flake in `summarize.test.ts`, see qe-report E7). The
owner decisions are plan.md "Amendments during implementation" 6. No new finding was raised by the fixes.

| id | sev | closing commit(s) | state | what the code does now and what proves it |
|----|-----|-------------------|-------|-------------------------------------------|
| F1 | low | d9e31ee5 (T74), test 115855d6 | CLOSED | `webhook.routes.ts`: per-source window (120/min) is spent first by every request (429 and no database read above it); verification next; only a verified push spends the global window (600/min); the `ignored` line is throttled to one per 10 s. `webhook.test.ts`: 1 000 unverified pushes from many sources leave the global window untouched and a verified push right after queues one sync; 600 verified then 429 + Retry-After |
| F2 | low | 2433c442 (T71), 5895c104 (T79) | CLOSED | `scheduleRequests.ts` prunes only `done` rows older than 24 h; a `pending` row older than 24 h loses only its `payload` (title, names, addresses) and keeps ids, `googleEventId`, `organiserEmail`; the give-up line is `[calendar] orphan event NOT removed request=<id>`. `schedule.idempotency.test.ts` (25 h pending: payload null, 23 h keeps it, done gone; same-key resume on a cleared row) and `scheduleRecovery.test.ts` (orphan of a cleared row still deleted with sendUpdates=all) |
| F3 | low | f42d4785 (T76) | CLOSED | `lib/db.ts`: `log` is `["info","warn","error"]` only with `NODE_ENV=development`, `[]` otherwise; the only `new PrismaClient` outside generated code. `logPrivacy.test.ts`: the former `it.failing` is a plain test (a failing call prints none of its arguments, the error is still thrown) plus a static check that `db.ts` names no level outside the development branch. Cosmetic: the explanatory comment is duplicated (lines 16-17) |
| F4 | low | af8cc714 (T78) | CLOSED | `index.ts` `onError` titles with `titleFor(status)` (`"Error"` if unlisted), `err.message` only in `detail` and only in development; exported for a test-local Hono app (T82, 043a9be6). `onError.test.ts` (3 pass alone), `lib/problemTitles.test.ts`; the five shared `problem.ts` copies are identical (`check-shared-copies` green) |
| F5 | low | c2bef17c (T73), test fix febe32cf | CLOSED | `meetings/view.ts:323`: `email` only for `creator` and `participant`, `null` for `host_reader`, name and organisation kept; no other route returns a participant address (participants PUT answers the creator). `meetings/view.test.ts` creator / participant / host_reader cases, `scheduledRules.test.ts` |
| F6 | low | 32a1d8e8 (T75) | CLOSED | `availability.ts` bounds `from >= now - 24 h`, `to <= now + 366 d` (422 naming the field, edges inclusive); `dailyCap.ts` 1 000 person-lookups per caller per UTC day, 429 `availability_daily_limit` + Retry-After to UTC midnight, one counts-only log line per day with the opaque user id. `availability.test.ts` (32 calls of 31 pass, the 33rd is 429 with no Google call; per caller; resets at UTC midnight), `dailyCap.test.ts` |
| F7 | low | c042c7b1 (T77) | CLOSED | `writeBudget.ts`: 10/min and 60/h per user across create, add to calendar, change and cancel, plus 200 distinct new external addresses per UTC day; checked after validation and before any write or Google call; 429 `schedule_rate_limited` with `retryAfterSeconds` and `Retry-After`; DELETE exempt. `schedule.rateLimit.test.ts` (11th write refused and nothing changed, per-user, replay counts, invalid request free, 61st per hour, 200-address day, an address already on the meeting is not new), `writeBudget.test.ts`. Documented deviation: a PATCH counts once If-Match and the participant list validate, before the service's other checks (stricter) |

Info items:

| id | state | note |
|----|-------|------|
| I1 | NOT RE-READ | the two production environment templates are still unread by a reviewer (a repository hook blocks reading env-file paths); `mise run env:doctor` passes for meetings-api and auth and `tools/env-doctor/check.test.ts` covers the same points. Owner or an unblocked reviewer to confirm `MEETINGS_CALENDAR=off`, no SA key value, the four scopes only with the auth release |
| I2 | OPEN (info) | no code guard that the calendar service account differs from the AI one (`lib/env.ts` validates the key shape only); cheap guard: refuse an equal `client_email` |
| I3 | OPEN (owner) | all six ADRs still `Status: Proposed`; amendment 6 approves them, T64 sets `Accepted` after the refresh against the code |
| I4 | N/A | design note (erase-holder delete acts as the stored organiser; `meetingDeletion.via = erase` audit row exists) |
| I5 | OPEN (owner) | verify once on Railway that the platform appends the client address as the last `X-Forwarded-For` element (T63); F1's global window holds either way |
| I6 | CLOSED | T74 throttles the `ignored` line to one per 10 s |
| I7 | N/A | by design, no finding |
| I8 | ACCEPTED | one service token carries all four meetings-api scopes to every receiver; note for the next credential review |
| I9 | OPEN (doc) | mention the incremental sync's pass over non-Operai events in the privacy notice; plan section 8 wording "kind, closed codes and counts only" (plan.md:823) still lacks "identifiers" for the `EVENT_LEFT_TO_GOOGLE` meeting id; the F2 line now also carries a request id |

Result: F1 to F7 all closed, none open. Remaining items are owner or documentation steps (I1, I3, I5, I9) and one optional hardening (I2).
A narrow owasp re-look at F1 and F7 is optional (both are in-process counters, per replica, as the plan accepts); nothing in the fixes
touches auth, input parsing or a new dependency beyond what is listed.
