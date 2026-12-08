---
spec: 20261126
status: approved
approved: 2026-11-26
---

# Plan: Meeting scheduling — plan a meeting in Google Calendar from a deal, a company, a project or a task

Sources read: `spec.md` (approved 2026-11-26, amendments A1 to A5), `design.md` (Needs N1 to N14), specs/20261104-meetings
(spec + plan: host contract, A18, AC-4.6, AC-5.1, AC-5.11, AC-11.x, US-14), specs/20261110-activities, specs/20261111-push-notifications,
specs/20261112-meeting-hours, specs/20261101-crm (AC-2.4), `AGENTS.md`, the ADRs cited below, and the code of `meetings-api`
(`src/hosts/*`, `src/jobs/*`, `src/lib/google/auth.ts`, `src/lib/env.ts`, `src/lib/identities.ts`, `src/meetings/*`, `prisma/schema.prisma`),
`crm-api` (`src/meeting-host/*`, `src/contacts`, `src/system/contacts.routes.ts`), `projects-api` (`src/meeting-host`, `Project.companyId`),
`activities-api` (`prisma/schema.prisma`, `src/system/*`, `src/activities/view.ts`), `auth` (`src/system/*`, `src/authz/directory.routes.ts`,
`src/authz/identities.routes.ts`, `src/authz/seed.ts`), `notify-api` (`/system/notifications` idempotency key) and `.railway/railway.ts`.

The owner decisions of the spec's Constraints (real Google events with invitations; a service account with domain-wide delegation
impersonating the caller; bidirectional sync through watch channels with a verification token, renewal and periodic reconciliation; an
automatic Meet link; everything in meetings-api) are taken as given and are not reopened here.

## Architecture

### Components

| Component | Change |
|---|---|
| `meetings-api` | New module `src/calendar/` (Google client behind an interface, scheduling service, sync, channels, webhook, reminders, deactivation), new routes (§ API contracts), new tables (§ Data model), new job kinds, `cancelled` status, the `crm/company` host, the origin-task outbox to activities-api. Feature switch `MEETINGS_CALENDAR=on|off` (default `off`): with `off` every calendar route answers 404 and no job of the new kinds is enqueued, so the code ships dark until the owner's Workspace step is done. |
| `crm-api` | `POST /meeting-host/v1/resolve` accepts `entityType: "company"`; `POST /system/meeting-host/v1/notices` accepts `entity.type: "company"`, the event `cancelled` and `meeting.scheduled`; new `POST /meeting-host/v1/invitees` (caller's JWT) for `deal` and `company`. No migration. |
| `projects-api` | New `POST /meeting-host/v1/invitees` for `project`: answers `via crm/company/<companyId>` for an open project with a client company, `none` otherwise (§ Host contract additions; see Proposed spec amendment PA-1). No migration. |
| `activities-api` | Meeting mirror: company-hosted meeting activity (no deal), `cancelled`, `scheduled`; new table `task_scheduled_meeting` + `task_meeting_state`; new system routes `PUT`/`DELETE /system/v1/task-meetings/{meetingId}` for `system:meetings-api` (scope `task-meetings.write`); every task in every payload gains `scheduledMeetings`; meeting activities gain `meeting.scheduled` / `meeting.cancelled`. |
| `auth` | New system route `POST /system/users/status` (scope `users.status.read`, sub allowlist `system:meetings-api`); scopes `users.status.read` and `task-meetings.write` added to `KNOWN_SERVICE_SCOPES`; `DOCUMENTED_CLIENT_SCOPES["meetings-api"]` becomes `notifications.push host-notices.send users.status.read task-meetings.write`. No migration. |
| `notify-api` | Nothing: reminders use the existing `POST /system/notifications` with `idempotencyKey` (ADR 20261117-notify-api-system-routes-protect-against-repeats-…). Check only: `meetings` is not an origin excluded from push (specs/20261111-push-notifications AC-6.4). |
| `meetings-ui` | Per design.md: `SchedulePage` (3 modes), `CalendarPage` + `CalendarGrid`, `AvailabilityStrip`, `CancelMeetingDialog`, `ScheduledBadge`, meeting page / list / `HostMeetings` deltas, copy files `schedule.ts`, `calendar.ts`. |
| `crm-ui` | Company page Meetings card (generalised `MeetingsSection`), `ActivityItem` Cancelled mark + scheduled byline + "Schedule meeting" task action, `ScheduledMeetingLine`. `CompanyDetailPage.meetings.test.tsx` rewritten (AC-11.7 amended). |
| `projects-ui` | `ProjectTaskItem` / `MyTasksPageRow`: "Schedule meeting" action, `ScheduledMeetingLine`. |
| `shell` | `UserMenu` "My calendar" for `meetings:access` holders (design G1). |
| `operai-ui` | `formatTime`, `formatDateTimeRange`, `formatWeekday` (design #24). |
| `infra` / tooling | Railway variables only (§ Deployment and owner steps); env-doctor manifest gains the new meetings-api variables and scopes; `infra/check.sh` unchanged. No new service, no new domain: the webhook is a path on the existing public `meetings-api.operai.welld.io` (D4). |

### Shape and flow

```
 meetings-ui ──JWT──▶ meetings-api ──────────────────────────────────▶ Google Calendar API
                       │  src/calendar/googleCalendar.ts               (SA JWT, sub = organiser email,
                       │  (the ONLY module that signs a delegated       scopes per call, § Google client)
                       │   assertion; interface CalendarClient)                 │
                       │                                                         │ push: X-Goog-* headers
                       ├──▶ crm-api / projects-api   resolve, invitees (caller JWT)│
                       ├──▶ activities-api           GET /activities/{id} (caller JWT, origin task check)
                       ├──▶ auth                     directory (caller JWT, invitee emails),
                       │                             /system/users/status (service JWT)
                       ├──outbox──▶ crm-api notices ──▶ activities-api meeting mirror
                       ├──outbox──▶ activities-api /system/v1/task-meetings (origin task line)
                       └──▶ notify-api /system/notifications (reminders, idempotency key)
 Google ──HTTPS POST──▶ meetings-api /google/calendar/v1/notifications (public, channel id + token) ──▶ calendar_sync job
```

Why this shape:

- **One calendar adapter, one place that chooses whom to impersonate.** `CalendarAccess` (in `src/calendar/access.ts`) is the only
  caller of the Google client and accepts a subject from exactly two sources: the verified `email` claim of the current request's
  JWT (create, change, cancel, delete, read my calendar, availability), or the `organiserEmail` stored on a `calendar_event` /
  `calendar_channel` row that the same person created (sync, renewal, reconciliation, deactivation cancel). No route takes an email
  to impersonate from a body or a query. A static test pins that no other module imports the signer. This is how the Constraint
  "only the caller's own calendar and the availability of the people they schedule with" is made structural, not a convention
  (ADR candidate C1, drafted).
- **Google first, database second, with a caller-chosen event id** (ADR 20261110-caller-chosen-ids-replace-cross-service-transactions):
  the meeting row exists only after Google accepted the event, so AC-1.5 ("no meeting without its event") holds without a hidden
  "pending" meeting that every read path would have to filter. A short-lived `schedule_request` row carries the idempotency key and
  a recovery job compensates a crash between the two (§ Atomicity).
- **Sync per organiser calendar, not per event**: one watch channel per creator with at least one followed meeting, incremental
  `events.list?syncToken=` on every push, the same incremental sync run every 20 minutes for every channel (reconciliation,
  AC-5.7), and per-event `events.get` only when a sync token is lost (HTTP 410).
- **Everything periodic runs in the durable job runner** (ADR 20261104-durable-job-runner-work-queued-state-derived) as
  self-rescheduling singleton jobs; nothing becomes true by a sweeper writing state by time: reminders are one-shot jobs requested by
  the scheduling change (the derived "is it still due?" is re-checked when they run), and Google changes and deactivations are
  external facts applied when observed (ADR candidate C4).
- **Hosts stay data** (ADR 20261104-meeting-host-contract-resolve-and-notices): `crm/company` is a registry entry; the new
  `invitees` question is an optional capability of the contract, answered by each host, with one bounded `via` hop.
- **The task line lives in activities-api** (where tasks are read and access is already decided) and carries no title; the title and
  link come from meetings-api, which answers only the people who can open the meeting (A1 withheld server-side, ADR candidate C3).

Rejected:

- **Database first with a provisional meeting row** (status draft, flagged "creating"): every list, host panel, My meetings, hours
  lookup and system route would need a filter; one missed filter shows a meeting with no event. Rejected for the request row.
- **Watch channel per event**: N channels to renew per organiser and still blind to the organiser's own edits between renewals; the
  per-calendar channel is one renewal per person per week.
- **Polling only (no channels)**: rejected by the owner's Constraint; also 5 minutes for AC-5.1 to 5.4 would need a 1-minute poll of
  every organiser.
- **Impersonating each colleague for availability**: needs the delegation to act as people who did not ask; `freebusy.query` as the
  caller returns exactly what Workspace sharing lets the caller see, and nothing else (Constraint, US-8).
- **activities-api carrying the meeting title in task payloads, decided by asking meetings-api as the caller on every task list**
  (design N9 as written): a three-service chain (activities-api → meetings-api → crm-api resolve) on every task list, coupling task
  availability to meetings and hosts. The security property N9 asks for (title never reaches a reader who cannot open the meeting) is
  kept by the two-read shape instead (§ Tasks).
- **A Railway cron or a second worker service**: Constraint D4 (no new service) and ADR 20261104-durable-job-runner (no time-driven sweep).
- **Reusing the AI service account** (`MEETINGS_GCP_SERVICE_ACCOUNT_KEY`) for the delegation: a leak of either key would then
  grant both Vertex/Speech and every calendar of the domain. A separate service account and a separate secret (§ Google client).

### Google client (question 1)

- **Identity.** A dedicated service account (owner step: created in wellD's Google Cloud project, domain-wide delegation granted in the
  Workspace Admin console to its client id for exactly the scopes below, covering `welld.ch` and `welld.it`, spec O2). Its JSON key,
  base64, is the Railway secret `MEETINGS_CALENDAR_SA_KEY` on meetings-api only; parsed at startup with the existing
  `parseServiceAccountKey` posture (variable named, value never echoed), never logged, never written to disk.
- **Token.** google-auth-library `JWT({ email, key, scopes, subject })`, one client per `(subject, scope set)`, held in an in-process
  LRU (500 entries, the library caches the access token until 5 minutes before expiry). `subject` comes only from `CalendarAccess`
  (above). Token exchange timeout 10 s, no library retry (same `gaxios` settings as `src/lib/google/auth.ts`).
- **Scopes, minimal, per call** (each call asks only its own scope set, so a token minted for availability cannot write):

  | Use | Preferred scope | Fallback if the early check (R1) shows the preferred one does not cover the method |
  |---|---|---|
  | insert / patch / delete / get / list / watch own events, `channels.stop` | `https://www.googleapis.com/auth/calendar.events.owned` | `https://www.googleapis.com/auth/calendar.events` |
  | `freebusy.query` for colleagues | `https://www.googleapis.com/auth/calendar.events.freebusy` | `https://www.googleapis.com/auth/calendar.freebusy` |

  The Admin console grant lists exactly the two scopes chosen (owner step); the code refuses at startup a configured scope outside this
  table (`MEETINGS_CALENDAR_SCOPES`, default the preferred pair).

  **Amended 2026-12-08 (T1 spike, see § Risks):** `calendar.events.owned` refuses the conditional `events.patch` (412), so the events
  row uses the fallback. The chosen and default pair is `calendar.events` + `calendar.events.freebusy`; the `.owned` and
  `calendar.freebusy` scopes stay accepted by the startup check but are not granted.
- **Calendar.** Always `calendars/primary` of the subject. No other calendar id is ever built (static test).
- **Domains.** `MEETINGS_CALENDAR_DOMAINS=welld.ch,welld.it`: a caller whose JWT email is outside them is `calendar_not_available`
  (AC-1.9) without any Google call.
- **Errors** map to a closed set, never Google's text: token `unauthorized_client` / `access_denied` (delegation not granted) and
  `invalid_grant` (no such user, suspended) → `not_available`; 401/403 `forbidden`/`insufficientPermissions` → `not_available`;
  400/404/409(not ours)/412 → `refused` (412 → `changed`); 403 `rateLimitExceeded`/`userRateLimitExceeded`/`quotaExceeded`, 429,
  5xx, timeout, network → `unavailable` (transient). Request timeout 8 s.
- **Dev and test.** `MEETINGS_CALENDAR_PROVIDER=real|fake` (fake refused in production by env.ts, like `MEETINGS_AI_PROVIDER`).
  `FakeGoogleCalendar` (in-memory, `src/calendar/fakeGoogleCalendar.ts`) implements the same `CalendarClient` interface with
  deterministic etags/`updated`, sync tokens and 410, watch/stop, free/busy, and failure injection per method (unavailable, refused,
  "committed then timed out", 409 duplicate, 412). Tests never reach Google: the real adapter is tested against a stubbed `fetch`
  with recorded request/response fixtures (contract tests), and a test asserts `globalThis.fetch` is never called with a
  `googleapis.com` URL in the suite.

### Atomicity of create and change (question 2; AC-1.4 to AC-1.6, AC-4.1 to AC-4.4)

**Create** (`POST /meetings/schedule`, and `POST /meetings/:id/schedule` for US-7):

1. Validate the body (AC-1.3, US-2), verify the host **as the caller** (`verifyHostReference`, fail closed), verify the origin task
   as the caller (§ Tasks), resolve the Operai participants' emails through `auth GET /authz/users/directory` with the caller's JWT
   (the caller holds `meetings:access`, which opens the directory, ADR 20261104-user-directory-gate-meetings-access; any id not in the
   active roster is a 422 on `participants[i]`; `auth` down is 503). Nothing has been written yet.
2. Idempotency: the `Idempotency-Key` header (UUID, required) with the caller's id. In one transaction: look up
   `schedule_request (creatorUserId, idempotencyKey)`:
   - `done` → answer 200 with the meeting it produced (a different body hash → 422 `idempotency_key_reused`);
   - `pending` and leased → 409 `schedule_in_progress` with `Retry-After: 2`;
   - absent, or `pending` with an expired lease → claim it (insert or CAS on the lease), choosing **the meeting id** (cuid) and **the
     Google event id** (`"op" + base32hex(sha256(creatorUserId + ":" + key))[0..40]`, lowercase a–v0–9, Google's allowed alphabet), store
     the validated payload and enqueue a `schedule_recovery` job due in 3 minutes. Commit.
3. Google `events.insert` on `primary`, `sendUpdates=all`, `conferenceDataVersion=1`, body: `id`, `summary` = title, `description` =
   recording notice + blank line + `https://operai.welld.io/my-meetings/m/<meetingId>` (nothing else, AC-3.1 to 3.3),
   `start`/`end` (UTC instants plus the caller's IANA `timeZone`), `attendees` = the organiser and every invitee (Operai participants'
   directory email; externals with `displayName`), `guestsCanInviteOthers=false`, `guestsCanModify=false`,
   `extendedProperties.private = { operaiMeetingId, operaiRequestId }` (the `schedule_request.id`, amendment 5), and for `online` only
   `conferenceData.createRequest = { requestId: "<meetingId>-<scheduleVersion>", conferenceSolutionKey: { type: "hangoutsMeet" } }`
   (AC-1.7). The `fields` mask asks back only `id,etag,updated,status,conferenceData/createRequest/status`.
   - **409 duplicate id** (a previous attempt landed): `events.get` the id and continue only if its `operaiRequestId` is this
     request's id (amendment 5).
   - **definite refusal** (`refused` / `not_available`): delete the request row and its job, answer 502 `calendar_refused` or
     422 `calendar_not_available`. Nothing exists.
   - **transient / timeout** (the insert may or may not have landed): one `events.get(id)`. 404 → delete the request, answer 503
     `calendar_unavailable`; found → continue as success; the get also fails → leave the request `pending` (lease released), answer
     503 `calendar_unavailable`. A retry with the same key resumes at step 3 (409 → get → continue); without a retry, the recovery
     job (below) removes the event.
4. One transaction (re-checking the claim): create the meeting (`status=draft`, `source=recorded`, N12), participants with
   `email`, the `calendar_event` row (event id, organiser, etag, `updated`), `originTaskId`, the `linked` host notice and the
   `linked` task notice, the two reminder jobs, ensure the organiser's watch channel (`calendar_channels` wake-up), mark the request
   `done` (payload nulled), delete the recovery job. Then the one awaited notice attempt (as today) and 201.
   If this transaction fails (database fault), the route makes one `events.delete(id, sendUpdates=all)` and answers 503; the recovery
   job repeats it if that also failed.
5. **`schedule_recovery` job** (request still `pending`, lease expired, 3 minutes later): `events.get(id)` as the organiser; if the
   event exists, is ours (`operaiRequestId` = the request's id) and was not committed (no `calendar_event` row with that
   `googleEventId`, amendment 5) → `events.delete(sendUpdates=all)` (compensation: the person was told nothing was
   created); then delete the request. Transient Google errors retry (3 attempts, runner backoff), then loudly fail
   (`[calendar] orphan event NOT removed`, an operator alert, R4).
   Residual: invitees may receive an invitation followed by a cancellation in that window. Accepted (R4).

**Change** (`PATCH /meetings/:id/schedule`, If-Match `"s<scheduleVersion>"`, built by the UI from the view's `schedule.version`):

1. Creator control (`assertCreatorControl`: 403 `creator_only` / `frozen`), `status = draft` (else 409 `not_draft`, AC-4.6),
   scheduled (else 409 `not_scheduled`), version match (else 412 `stale`), same validation as create (AC-4.1).
2. Claim a write lease on `calendar_event` (`UPDATE … SET writeLeaseUntil = now()+30s WHERE meetingId=? AND scheduleVersion=? AND
   (writeLeaseUntil IS NULL OR writeLeaseUntil < now())`); 0 rows → 412 `stale`. The sync skips a leased meeting (re-queues itself
   in 30 s), so it never applies a half-made change.
3. Google `events.patch` with `If-Match: <stored etag>`, `sendUpdates=all`: title, time, description (notice in the possibly new
   language), attendees **set to the meeting's participants** (AC-5.5), and conference data added (`createRequest`) or removed
   (`conferenceData: null`) when the format changes. 412 → 409 `calendar_changed` (a Google-side change not yet synced; the UI shows
   the stale banner and the sync applies it within seconds). Any other failure → nothing changed, 503/502, lease released (AC-4.2).
4. One transaction: apply the change, bump `scheduleVersion`, store the new etag/`updated`, `changed` host notice (only if title or
   planned start changed, as today), `changed` task notice, new reminder jobs if the planned time moved (AC-9.3), release the lease.
   If this transaction fails after Google succeeded, the event already holds the new values: the next sync sees a newer `updated` and
   applies them, so the meeting converges on what the creator asked (R4).

**Cancel** (`POST /meetings/:id/cancel`) and **delete** of a scheduled draft whose planned end is in the future: Google
`events.delete(id, sendUpdates=all)` first (404/410 = already gone = success); any failure → 503/502 and nothing changed or deleted
(A3). Then one transaction: `status=cancelled`, `cancelledAt`, `cancelledVia=creator`, `cancelled` host notice (until delivered),
`cancelled` task notice — or, for delete, the existing delete transaction (the `deleted` host notice, a `deleted` task notice, the
`calendar_event` row cascades). Deleting a cancelled meeting, one whose planned end has passed, or one no longer in `draft` makes no
Google call (AC-4.4). If the transaction fails after Google cancelled, the next sync sees the cancellation and cancels the meeting
(the delete case then shows a cancelled meeting the creator deletes again).

### Sync from Google (question 4; US-5)

- **Channel**: `calendar_channel` per organiser (creator) while they have at least one *followed* meeting (scheduled, `draft`, not
  cancelled). `events.watch` on `calendars/primary/events` with `id` = random UUID, `type=web_hook`,
  `address = MEETINGS_CALENDAR_WEBHOOK_URL` (`https://meetings-api.operai.welld.io/google/calendar/v1/notifications`), `token` = 32
  random bytes base64url (per channel; stored as SHA-256 only), `params.ttl = 604800`. The answer's `resourceId` and `expiration` are
  stored; the initial sync token is obtained right after (paginated `events.list` with `fields=nextPageToken,nextSyncToken`, so no
  event content is read).
- **Webhook** `POST /google/calendar/v1/notifications`: outside the JWT middleware, body ignored (limit 1 KiB), rate limited
  (§ Security). Verified when ALL hold: `X-Goog-Channel-ID` is a UUID naming an `active` or `stopping` channel; the SHA-256 of
  `X-Goog-Channel-Token` equals the stored hash (`timingSafeEqual`); `X-Goog-Resource-ID` equals the stored `resourceId`. Verified and
  `X-Goog-Resource-State` ≠ `sync` → enqueue one `calendar_sync` job for that channel (partial unique index: at most one queued per
  channel; due in 3 s to coalesce bursts) and record `lastNotifiedAt`. Unverified → nothing changes (AC-5.8), one log line with a
  closed reason and no header value. The answer is **204 in every case** (no oracle telling a prober which check failed; Google does
  not retry a 2xx).
- **`calendar_sync` job** (one organiser): `events.list(primary, syncToken, showDeleted=true, maxResults=250,
  fields=items(id,etag,status,updated,summary,start,end,recurrence,recurringEventId,attendees(email,responseStatus,self,organizer)),nextPageToken,nextSyncToken)`,
  paginated. Every item whose `id` is not a `calendar_event.googleEventId` of this organiser is dropped at once, unread beyond the id
  check, never stored or logged (R7). For ours, in one transaction per meeting under `lockMeeting`:
  - meeting not `draft`, or cancelled → ignore entirely (AC-5.6);
  - item with a non-empty `recurrence` or a `recurringEventId` (the event was made recurring in Google) → `detach`: nothing is
    applied, now or on any later item that still carries them, and one log line with a closed code (A9 / PA-4, R9);
  - item `updated` ≤ stored `googleUpdatedAt` → ignore (AC-5.9: duplicates and out-of-order are no-ops; our own writes stored their
    `updated`, so their echo is a no-op);
  - `status = cancelled` → meeting `cancelled`, `cancelledVia=google`, `cancelled` host + task notice (AC-5.2);
  - start/end changed → `startsAt`/`plannedEndsAt` (AC-5.1), new reminder jobs (AC-9.3); `summary` changed → `title` (AC-5.3,
    trimmed and clipped to 200); either → a `changed` host notice only when the value actually differs from the stored one (so a
    replayed change sends none, AC-5.9) with policy until-delivered (no creator is there to press "Try again"), `changed` task
    notice, `scheduleVersion` + 1 (the UI's entity tag changes, N5);
  - `attendees[].responseStatus` mapped onto participants by lowercased email (`needsAction`→`no_answer`, `accepted`, `declined`,
    `tentative`); attendees not among the participants are ignored and participants are never added or removed (AC-5.4, AC-5.5);
    the organiser's own answer is not shown;
  - store `etag`, `googleUpdatedAt`, `lastSyncedAt`; save the new sync token on the channel only after every page committed.
  - 410 Gone → clear the token, `events.get` each followed meeting of the organiser (bounded by their count) with the same item
    `fields` mask (`id,etag,status,updated,summary,start,end,recurrence,recurringEventId,attendees(…)`), then mint a new token as
    at channel creation.
- **`calendar_reconcile`** (singleton, every 20 minutes): runs `calendar_sync` for every active channel (lost or delayed pushes are
  applied within 20 minutes plus run time, AC-5.7 asks 1 hour) and creates the missing channel of any organiser with a followed
  meeting and no healthy channel.
- **`calendar_channels`** (singleton, every hour, and woken on demand): renew a channel whose `expiresAt` is less than 24 h away
  (new channel first, then `channels.stop` the old; both verify during the overlap), stop channels of organisers with no followed
  meeting, retry failed creations. A channel that could not be created leaves the organiser on reconciliation only (degraded to
  20-minute latency; logged).

### Hosts (question 5; AC-6.1 to AC-6.5, AC-6.8, AC-2.2, AC-2.3)

- Registry gains `crm/company`: labels `Company`/`Azienda`, visibility hint "and can see deal financials" / "e possono vedere i dati
  economici delle opportunità", `offersHostVisible: true`, `hostVisibleRequirement: "deal:financials"` (AC-6.3), `notices: true`,
  `invitees: true`, same `CRM_API_URL`. `crm/deal` gains `invitees: true`; `projects/project` gains `invitees: true` (notices stay
  `false`, AC-6.8, A18). `GET /hosts` lists it (N8), so `HostMeetings` and `GET /hosts/crm/company/:id/meetings` work with no
  host-specific branch (AC-6.2).
- crm-api resolve for `company`: `open` with `title` = company name, `href = /crm/companies/<id>`, `hostVisible = deal:financials`
  for a `crm:access` holder; `closed` without; `missing` for an unknown id (the deal's rules, ADR 20261104-meeting-host-contract).
- Notices: crm-api forwards `entity.type: "company"` to the activities-api mirror as `{ company: { id } }` with no deal; the mirror
  creates the meeting activity on that company with `dealId = null` (AC-6.4, amends specs/20261104-meetings US-14). `cancelled`
  sets `activity.meetingCancelled = true` and keeps the row (AC-6.5); `deleted` / `unlinked` remove it as today. `linked`/`changed`
  carry `meeting.scheduled`, stored as `activity.meetingScheduled` (the "Scheduled by … for …" byline, design S4). The ordering guard
  (`meeting_mirror_state`) is unchanged.
- **Projects' client company (AC-2.3)**: projects-api has the link, `Project.companyId` (set iff the project is not `internal`). No
  invention needed. What the plan cannot do without a decision is show CRM contact **emails** to a project member who has no
  `crm:access` (CRM access is admin-assigned, `auth/src/authz/seed.ts`; crm-api's `/system/contacts` bulk mode deliberately carries
  no email, T18 M2). The plan therefore resolves project contacts **as the caller through crm-api** (`via` hop below): a caller who
  can read the CRM gets the contacts, one who cannot gets none. This narrows AC-2.3 and is proposed as amendment **PA-1**; if the
  owner rejects it, the delta is a new email-bearing `companyId` mode on crm-api `/system/contacts` for `system:projects-api`
  (an amendment of ADR 20261105-handoff-take-and-purchase-order-receive-capabilities-…), and projects-api answers `ok` itself.

### Tasks (question 6; AC-1.2, AC-6.6, AC-6.7, A1)

- **Stored in meetings-api**: `meeting.originTaskId` (activities-api activity id, set only at creation, never changed).
- **Verified at scheduling**: meetings-api `GET {ACTIVITIES_API_URL}/activities/{taskId}` with the caller's JWT (activities-api
  decides readability through the task's host, ADR 20261110-activities-service-access-delegated-to-host). Must be 200 and
  `type = task`; the host is derived from it (pre-sales: its deal, else its company; operational: its project) and must equal the
  request's `host` (422 `origin_task_host_mismatch`); a task with neither (no parent) is 422 `origin_task_without_parent`
  (AC-1.2, A5); 404 → 422 `origin_task_not_found`; activities-api down → 503 `activities_unavailable` (fail closed).
- **The line is mirrored to activities-api**, which serves it under its own access rules: meetings-api's new outbox
  `task_meeting_notice` (same pattern as `host_notice`, policy until-delivered for every event, own per-meeting `taskNoticeSeq`)
  calls `PUT /system/v1/task-meetings/{meetingId}` `{ seq, taskId, plannedStart, cancelled }` on link/change/cancel and
  `DELETE /system/v1/task-meetings/{meetingId}?seq=` on delete. activities-api applies by seq (tombstone in `task_meeting_state`,
  so a late `PUT` cannot resurrect a deleted line). A task deleted meanwhile: 200 `{ applied: false }`, settled.
- **Payload**: every task view (`GET /tasks`, `GET /activities`, `GET /activities/{id}`, CRM and project, My tasks) gains
  `scheduledMeetings: [{ meetingId, plannedStart, cancelled }]`, ordered by planned start, **no title**, shown to every reader of the
  task (A1 lets every reader see the date-time).
- **Title and link only for those who can open the meeting** (A1): `ScheduledMeetingLine` in crm-ui/projects-ui calls meetings-api
  `POST /meetings/lookup { ids }` (≤ 50), which answers `{ id, title }` only for meetings the caller can open (creator, Operai
  participant, host reader, the same `openMeeting` rule), nothing for the others and nothing distinguishing why. The title is thus
  withheld server-side; meetings-api down → the line falls back to the no-title form (safe direction). The href is built from the id
  only for ids that came back.

### Calendar page and availability (question 7; US-8)

- `GET /calendar/v1/events?from&to` (≤ 8 days): `CalendarClient.listWindow` (amendment 4 below), i.e. `events.list(primary,
  timeMin, timeMax, singleEvents=true, orderBy=startTime, maxAttendees=1,
  fields=items(id,status,summary,start,end,eventType,attendees(self,responseStatus)),nextPageToken)` as the caller, at most 4 pages
  of 250; `eventType = workingLocation` dropped (A10). Declined = the `self` attendee's `declined` (A5). The Operai join is by event id against `calendar_event`
  (the id is the same on the organiser's and the invitees' copies), then `openMeeting` per match: openable → `operai: { meetingId,
  host }`; not openable → an ordinary event with no hint (AC-8.3). Nothing is stored or logged. The answer always also carries
  `operaiMeetings`: the caller's own scheduled meetings (creator or Operai participant) of the period, from the database, so Google
  down (`google: "unavailable"`) or not available for the account (`google: "not_available"`) still shows them (AC-8.6, N10).
  Never another person's calendar (AC-8.4): the calendar id is always `primary` of the caller.
- `POST /calendar/v1/availability { from, to, userIds ≤ 31 }`: window ≤ 50 h and must cover whole days in the caller's time zone
  (the UI sends every day the planned time touches, A5). Ids resolved to emails through the directory as the caller; one
  `freebusy.query` as the caller with those emails; per user `{ state: "known", busy: [{start,end}] }` or `{ state: "unknown" }`
  (Google `errors[]` for that calendar, a non-domain user, or the whole call failed → every row unknown, AC-8.5). Only start and end
  ever leave the server (AC-8.4).

### Reminders, deactivation, quotas (question 8; US-9, US-10)

- **Reminders**: two `meeting_reminder` jobs enqueued in the scheduling transaction (and again on every planned-time change),
  `runAfter` = planned start (AC-9.1) and planned end + 15 min (AC-9.2), `attemptId = "<start|end>:<plannedStart ISO>"`. The handler
  re-derives due-ness: meeting exists, `draft`, scheduled, not cancelled, and its current planned start equals the one in
  `attemptId` (else it is a superseded job: done, nothing sent, AC-9.3). It sends through notify-api with
  `idempotencyKey = "meeting-reminder:<meetingId>:<kind>:<plannedStart epoch>"` (AC-9.4 at most once per planned time, safe under
  retries and two replicas), recipient the creator, actor `system:meetings-api`, link `/my-meetings/m/<id>`, kinds
  `meeting_starting` / `meeting_not_recorded` with the design S8 copy; the copy clips the meeting title so the sentence stays whole
  (N11). Push follows notify-api's existing rules (AC-9.1). Then `calendar_event.reminderStartFor`/`reminderEndFor` record what was
  sent (for tests and support). A reminder due while the service was down is sent when it comes back.
- **Deactivation (US-10)**: auth pushes nothing to resource servers on a soft delete (ADR 20260714-invitation-activation-hooks-soft-delete-lifecycle
  point 3: "resource servers do nothing at delete time"); meetings-api learns it today only on a request (frozen, AC-5.11). So a
  `calendar_deactivation` singleton job runs every 20 minutes: the distinct creators of scheduled `draft` meetings with a future
  planned start, asked in batches of 100 to auth's new `POST /system/users/status` (service JWT, `users.status.read`; answers
  `active | deleted | unknown` per id, nothing else). For each `deleted` creator, each such meeting: `events.delete(sendUpdates=all)`
  as the stored organiser email, then `cancelled` (`cancelledVia=deactivation`), notices; their channel is stopped. Detection ≤ 20
  min + run, so AC-10.1's 1 hour holds with two retries of margin. Google transient → retried next run; Google `not_available`
  (the Workspace account already suspended or deleted) → see PA-2. Reactivation changes nothing (AC-10.3): nothing un-cancels.
- **Quotas and rate limits**: per organiser at most 5 Google calls in flight (in-process semaphore keyed by subject); sync pages
  sequential; availability 20 calls/minute per caller and calendar page 30/minute per caller (in-process sliding window, the
  `AiRequest` pattern is not needed: no persistence). Google's per-user-per-minute and per-project quotas are far above wellD's scale
  (~50 users); `rateLimitExceeded`/429 are transient with the runner's backoff for jobs and `calendar_unavailable` for requests.
  Invitations to many external addresses can hit Workspace "calendar usage limits" (R6).

### Public webhook on Railway (question 9)

meetings-api already serves the public custom domain `meetings-api.operai.welld.io` (HTTPS, `.railway/railway.ts`), so the webhook
is a route there; no IaC change and no new domain. New Railway variables on meetings-api: `MEETINGS_CALENDAR`,
`MEETINGS_CALENDAR_PROVIDER`, `MEETINGS_CALENDAR_SA_KEY` (secret), `MEETINGS_CALENDAR_SCOPES`, `MEETINGS_CALENDAR_DOMAINS`,
`MEETINGS_CALENDAR_WEBHOOK_URL`, `SUITE_PUBLIC_URL` (`https://operai.welld.io`, the meeting link in the description),
`ACTIVITIES_API_URL` (private DNS). env.ts: with `MEETINGS_CALENDAR=on` all of them are required, the webhook URL must be `https:`
on a host listed in `MEETINGS_CALENDAR_WEBHOOK_HOSTS`, and fake provider is refused in production. Security of the endpoint:
§ Security.

### Deployment and owner steps

Order (strict bodies on the receiving side make it matter): (1) auth (scopes + route) → (2) activities-api (migration, routes, mirror)
→ (3) crm-api and projects-api (company host, invitees, notice fields) → (4) meetings-api with `MEETINGS_CALENDAR=off` (migrations,
`cancelled`, company host) → (5) owner: create the service account, grant domain-wide delegation for the two scopes on both domains,
put the key and variables on Railway, update `SERVICE_CLIENTS` for meetings-api's two new scopes → (6) owner smoke test with the
real Workspace (§ Test strategy, manual) → (7) `MEETINGS_CALENDAR=on` → (8) UIs (meetings-ui, crm-ui, projects-ui, shell, operai-ui).
Releases and production are owner steps.

## Data model

### meetings-api (Prisma 7, `prisma migrate`; two migrations because Postgres cannot use an enum value added in the same transaction)

**Migration 1 `20261126120000_scheduling_enums`** — `ALTER TYPE ... ADD VALUE` only:

```sql
ALTER TYPE "MeetingStatus" ADD VALUE 'cancelled';
ALTER TYPE "NoticeEvent"   ADD VALUE 'cancelled';
ALTER TYPE "JobKind" ADD VALUE 'schedule_recovery';
ALTER TYPE "JobKind" ADD VALUE 'calendar_sync';
ALTER TYPE "JobKind" ADD VALUE 'calendar_reconcile';
ALTER TYPE "JobKind" ADD VALUE 'calendar_channels';
ALTER TYPE "JobKind" ADD VALUE 'calendar_deactivation';
ALTER TYPE "JobKind" ADD VALUE 'meeting_reminder';
ALTER TYPE "JobKind" ADD VALUE 'deliver_task_notice';
```

**Migration 2 `20261126120100_meeting_scheduling`** — generated by Prisma, plus hand-written CHECKs and partial indexes:

```prisma
enum InviteAnswer      { no_answer accepted declined tentative }
enum CancelledVia      { creator google deactivation }
enum ScheduleReqState  { pending done }
enum ChannelState      { active stopping }

model Meeting {                       // additions only
  plannedEndsAt   DateTime?           // planned start is the existing `startsAt` (AC-1.3 amends meetings AC-1.3)
  originTaskId    String?             // activities-api task id; set at creation only
  cancelledAt     DateTime?
  cancelledVia    CancelledVia?
  scheduleVersion Int @default(0)     // If-Match of the schedule; bumped by Operai AND applied Google changes (N5)
  taskNoticeSeq   Int @default(0)
  calendarEvent   CalendarEvent?
}

model MeetingParticipant {            // additions only
  email      String?                  // external: required on a scheduled meeting (AC-2.5); Operai: the address invited (snapshot)
  answer     InviteAnswer?            // null on an unscheduled meeting
  answeredAt DateTime?
}

model CalendarEvent {
  meetingId        String   @id
  meeting          Meeting  @relation(fields: [meetingId], references: [id], onDelete: Cascade)
  googleEventId    String   @unique
  organiserUserId  String                     // = meeting.creatorUserId (CHECK via trigger-free app rule + test)
  organiserEmail   String                     // lowercased JWT email at scheduling; the only subject background jobs use
  timeZone         String                     // IANA, from the form
  conference       Boolean                    // online at last write
  etag             String
  googleUpdatedAt  DateTime                   // ordering guard (AC-5.9)
  lastSyncedAt     DateTime?                  // "Answers updated …" (N5)
  writeLeaseUntil  DateTime?                  // change in flight (§ Atomicity, Change step 2)
  reminderStartFor DateTime?                  // planned start the start reminder was sent for
  reminderEndFor   DateTime?
  createdAt        DateTime @default(now())
  @@index([organiserUserId])
  @@map("calendar_event")
}

model ScheduleRequest {
  id              String   @id @default(uuid())
  creatorUserId   String
  idempotencyKey  String                       // UUID from the header
  requestHash     String                       // sha256 of the canonical validated body
  meetingId       String                       // create: chosen up front; add to calendar: the existing meeting (amendment 5)
  googleEventId   String
  organiserEmail  String
  state           ScheduleReqState
  leaseUntil      DateTime?
  payload         Json?                        // validated body + resolved emails; nulled when done
  createdAt       DateTime @default(now())
  @@unique([creatorUserId, idempotencyKey])
  @@map("schedule_request")
}

model CalendarChannel {
  id              String   @id                 // our UUID = X-Goog-Channel-ID
  organiserUserId String
  organiserEmail  String
  resourceId      String
  tokenHash       String                       // sha256(base64url token); the token itself is never stored
  expiresAt       DateTime
  syncToken       String?
  state           ChannelState
  lastNotifiedAt  DateTime?
  lastSyncedAt    DateTime?
  createdAt       DateTime @default(now())
  @@index([organiserUserId])
  @@map("calendar_channel")
}

model TaskMeetingNotice {              // outbox to activities-api; no FK to meeting (outlives a deletion)
  id            String   @id @default(uuid())
  meetingId     String
  taskId        String
  seq           Int
  event         String                         // linked | changed | cancelled | deleted (CHECK)
  plannedStart  DateTime?                      // null for deleted
  cancelled     Boolean  @default(false)
  attempts      Int      @default(0)
  lastErrorCode String?
  createdAt     DateTime @default(now())
  @@index([meetingId])
  @@map("task_meeting_notice")
}

model HostNotice { scheduled Boolean @default(false) }   // carried on linked/changed
model MeetingJob { channelId String? }                    // calendar_sync target; no FK (a channel may be gone)
```

Hand-written SQL in migration 2 (the enforcement, not a duplicate):

```sql
-- a cancelled meeting carries when and why (that only a scheduled meeting is cancelled is an app rule: cross-table)
ALTER TABLE "meeting" ADD CONSTRAINT meeting_cancelled_fields
  CHECK ((status = 'cancelled') = (("cancelledAt" IS NOT NULL) AND ("cancelledVia" IS NOT NULL)));
-- a planned end only after the start; the 3 h bound is the route's (AC-1.3), since a Google-side move is taken as it is (PA-4)
ALTER TABLE "meeting" ADD CONSTRAINT meeting_planned_end_after_start
  CHECK ("plannedEndsAt" IS NULL OR ("plannedEndsAt" > "startsAt"));
-- an origin task only on a scheduled meeting is an app rule (cross-table); length CHECKs as elsewhere
ALTER TABLE "meeting" ADD CONSTRAINT meeting_origin_task_len CHECK ("originTaskId" IS NULL OR length("originTaskId") BETWEEN 1 AND 64);
ALTER TABLE "meeting_participant" ADD CONSTRAINT meeting_participant_email_shape
  CHECK (email IS NULL OR (length(email) BETWEEN 3 AND 254 AND email = lower(email) AND position('@' in email) > 1));
-- one email once per meeting (a duplicate invitee is a 422, the index is the backstop)
CREATE UNIQUE INDEX meeting_participant_email_key ON "meeting_participant" ("meetingId", email) WHERE email IS NOT NULL;
-- one active channel per organiser
CREATE UNIQUE INDEX calendar_channel_active_key ON "calendar_channel" ("organiserUserId") WHERE state = 'active';
-- coalesced sync: at most one queued sync per channel; singletons: at most one live job per periodic kind
CREATE UNIQUE INDEX meeting_job_sync_queued_key ON "meeting_job" ("channelId") WHERE kind = 'calendar_sync' AND state = 'queued';
CREATE UNIQUE INDEX meeting_job_singleton_key ON "meeting_job" (kind)
  WHERE kind IN ('calendar_reconcile','calendar_channels','calendar_deactivation') AND state IN ('queued','running');
ALTER TABLE "task_meeting_notice" ADD CONSTRAINT task_meeting_notice_event
  CHECK (event IN ('linked','changed','cancelled','deleted') AND ((event = 'deleted') = ("plannedStart" IS NULL)));
```

Notes: additive only, no applied migration edited (ADR 20261119-data-that-moves-…). Existing meetings get `plannedEndsAt = NULL`
(unscheduled). "Scheduled" is derived (`calendarEvent` row exists); "following the event" is derived (`status = draft`); "due"
reminders are derived when the job runs; nothing is written by time. `schedule_request` rows older than 24 h are deleted on insert
(the `AiRequest` pruning pattern), so the payload's personal data lives minutes to at most a day. The participant `email` of an
Operai user is a snapshot of the address the invitation was sent to — a fact about the event needed to map Google's answers, not an
identity attribute; it is refreshed from the directory on every Operai-side change and never shown (ADR candidate C6, an explicit
exception to ADR 20260807-live-identity-resolution-by-id-fail-soft).

### activities-api (migration `20261126130000_scheduled_meetings`)

```prisma
model Activity {                      // additions; CHECK: both only on type = meeting, false elsewhere
  meetingScheduled Boolean @default(false)
  meetingCancelled Boolean @default(false)
  scheduledMeetings TaskScheduledMeeting[]
}

model TaskScheduledMeeting {
  meetingId    String   @id
  taskId       String
  task         Activity @relation(fields: [taskId], references: [id], onDelete: Cascade)
  plannedStart DateTime
  cancelled    Boolean  @default(false)
  updatedAt    DateTime @updatedAt
  @@index([taskId, plannedStart])
  @@map("task_scheduled_meeting")
}

model TaskMeetingState {              // ordering guard + tombstone (as meeting_mirror_state)
  meetingId String   @id
  lastSeq   Int
  deleted   Boolean  @default(false)
  updatedAt DateTime @updatedAt
  @@map("task_meeting_state")
}
```

The existing CHECK `activity_host_shape` is relaxed for a `crm` meeting activity with `dealId IS NULL` (a company-hosted meeting);
`activity_meeting_id_only_on_meetings` is extended to the two new flags. The application rule "a `TaskScheduledMeeting.taskId` names
a `type = task` row" is checked in the route under the existing advisory-lock pattern.

### crm-api, projects-api, auth, notify-api

No schema change.

## API contracts

Conventions of specs/20261104-meetings plan (Problem+JSON with `code`, ISO 8601 with offset, ids as text ≤ 64, `can` flags as hints,
the identical 404). CORS of meetings-api adds `Idempotency-Key` and `If-None-Match` to `allowHeaders`.

### meetings-api — user routes

```ts
// GET /calendar/v1/preflight   (meetings:access)                              N2
200 { calendar: "available" | "unavailable",
      recordingNotice: { en: string, it: string } }    // from src/calendar/recordingNotice.ts, the same constant the description uses
503 { code: "calendar_unavailable" }                    // the check itself failed (Google/token endpoint down): the UI's F state
// "unavailable" = domain not allowed, delegation not granted, user unknown/suspended (AC-1.9). Result cached 5 min per caller.

// POST /meetings/schedule   (meetings:access)  Header: Idempotency-Key: <uuid> (required)          N1, AC-1.x, US-2
type ParticipantIn =
  | { kind: "user"; userId: string }
  | { kind: "external"; name: string /*1..100*/; organisation?: string /*..100*/; email: string /*valid, ..254*/ };
body {
  host: { app: string; entityType: string; entityId: string };     // required (Non-goals)
  originTaskId?: string;                                             // AC-1.2
  title: string;            // 1..200 trimmed
  format: "in_person" | "online";
  language: "en" | "it";
  plannedStart: string;     // ISO; > now
  plannedEnd: string;       // > plannedStart, <= plannedStart + 3h
  timeZone: string;         // IANA, validated with Intl
  participants: ParticipantIn[];   // <= 30, creator not included and refused if listed; no duplicate userId or email
}
201 Meeting  + ETag: "s<scheduleVersion>"        (200 with the same Meeting on an idempotent repeat)
422 { code: "validation", errors: [{ field: "title"|"plannedStart"|"plannedEnd"|"timeZone"|`participants[${i}].email`|…, code }] }
    // shape confirmed at implementation: `errors: [{ field, code }]`, no message text; meetings-ui (T42) maps each code to its copy
422 { code: "host_not_registered" | "host_entity_not_found" | "origin_task_not_found" | "origin_task_host_mismatch"
          | "origin_task_without_parent" | "calendar_not_available" | "idempotency_key_reused" }
403 { code: "meetings_access_required" }
409 { code: "schedule_in_progress" }  + Retry-After
502 { code: "calendar_refused" }      // Google rejected the event: nothing created
503 { code: "calendar_unavailable" | "host_unavailable" | "identity_unavailable" | "activities_unavailable" }

// POST /meetings/{id}/schedule   Add to calendar (US-7). Creator, draft, host set, no event.  Idempotency-Key required.
body { title; format; language; plannedStart; plannedEnd; timeZone; participants: ParticipantIn[] }   // the form's current values
// externals without email -> 422 participants[i].email "required" (AC-7.3)
409 { code: "not_draft" | "already_scheduled" | "no_host" }   403 creator_only | frozen   + every error of POST /meetings/schedule

// PATCH /meetings/{id}/schedule   If-Match: "s<schedule.version>" (428 if absent)                                 AC-4.1, AC-4.2, AC-4.5, AC-4.6
body { title?; format?; language?; plannedStart?; plannedEnd?; timeZone?; participants? }
200 Meeting + ETag
412 { code: "stale" }   409 { code: "calendar_changed" | "not_draft" | "not_scheduled" }   403 creator_only | frozen
502 calendar_refused   503 calendar_unavailable  — in every failure case nothing changed

// POST /meetings/{id}/cancel   (creator)                                                         AC-4.3, N6
200 Meeting (status "cancelled")   409 { code: "not_draft" | "not_scheduled" | "already_cancelled" }
502 calendar_refused   503 calendar_unavailable  — nothing changed (A3)

// DELETE /meetings/{id}   existing; new outcomes for a scheduled draft whose planned end is in the future     AC-4.4, N6
502 calendar_refused   503 calendar_unavailable  — nothing deleted (A3)   (erase path: see PA-3)

// GET /meetings/{id}/schedule-state   visibility as GET /meetings/{id}; If-None-Match → 304            N14, F8
200 { status, scheduled: true, plannedStart, plannedEnd, title, scheduleVersion, lastSyncedAt,
      answers: [{ participantId, answer }] }  + ETag: "s<scheduleVersion>.<lastSyncedAt epoch ms>"
// The client builds If-None-Match from the body (`scheduleVersion`, `lastSyncedAt`; "s<scheduleVersion>.0" when never synced), never
// from the header: an answer arriving changes lastSyncedAt without bumping the version, so a version-only tag would hide it.
// DB only: never calls Google; host resolve only for a host_reader (as GET /meetings/{id}).

// POST /meetings/lookup   (signed in)  body { ids: string[] /* 1..50 */ }                          A1, § Tasks
200 { items: [{ id, title }] }   // only the meetings the caller can open; the rest absent, indistinguishably

// GET /hosts/{app}/{type}/{id}/invitee-candidates   (meetings:access)                              N3, AC-2.2, AC-2.3
200 { state: "ok", organisation: string, contacts: [{ key: string, name: string, email: string }] }   // email non-null only
  | { state: "none" }                       // project without client company, or caller cannot read the CRM (PA-1)
422 host_not_registered | host_entity_not_found     503 host_unavailable

// GET /calendar/v1/events?from=<ISO>&to=<ISO>   (meetings:access; to - from <= 8 days)            N10, US-8
200 {
  google: "ok" | "unavailable" | "not_available",
  events: [{ id: string, title: string, start: string, end: string, allDay: boolean, declined: boolean,
             operai: { meetingId: string, host: HostView | null } | null }],
  operaiMeetings: MeetingRow[]          // caller's own scheduled meetings in the period (fallback, AC-8.6)
}
422 validation   429 + Retry-After

// POST /calendar/v1/availability   (meetings:access)                                               N4, AC-8.4, AC-8.5
body { from: string; to: string /* <= 50h */; userIds: string[] /* 1..31, caller allowed */ }
200 { items: [{ userId, state: "known", busy: [{ start: string, end: string }] } | { userId, state: "unknown" }] }
422 validation   429 + Retry-After   503 identity_unavailable
```

**Meeting view additions** (N5): `scheduled: boolean`; `schedule: { version: number /* = scheduleVersion */, plannedStart, plannedEnd,
timeZone, organiser: PersonRef, following: boolean /* false once not draft: "The event no longer follows this meeting" */,
lastSyncedAt: string | null } | null`;
`status` includes `"cancelled"`; `cancelled: { at, via: "creator" | "google" | "deactivation" } | null`; participants gain
`email` (externals only, and only to the creator and Operai participants: a host reader gets `email: null`, amendment 6 F5;
Operai participants' addresses are never returned) and `answer: "accepted" | "declined" | "tentative" |
"noAnswer" | null` (null when unscheduled); `ETag: "s<scheduleVersion>"` on GET, kept alongside `schedule.version` (the UI's
`requestJson` cannot read response headers, so it builds `If-Match` from the body). `can` gains `editSchedule`, `cancel`,
`addToCalendar`; for `cancelled` every `can.*` is false except `deleteMeeting` for the creator (AC-4.7). For a scheduled meeting
`can.edit` covers only what `PATCH /meetings/{id}` still accepts (below), `can.link` is false (AC-4.8).

**Row additions** (N7): `scheduled`, `plannedStart`, `plannedEnd`; status filter accepts `cancelled`.

**Existing routes, changed rules**: `PATCH /meetings/{id}` on a scheduled meeting refuses `title`, `startsAt`, `format`,
`language` while `draft` (409 `use_schedule`) and refuses `host` always (409 `scheduled_host_locked`, AC-4.8); after `draft`,
`title` is accepted and changes nothing in Google (AC-4.6). `PUT /meetings/{id}/participants` on a scheduled draft → 409
`use_schedule`. `GET /hosts/.../linkable-meetings` excludes meetings with a calendar event (AC-4.8, N13). Every capture, upload,
text, agenda, attachment, transcript, summary, conversation and notes write on a `cancelled` meeting → 409 `meeting_cancelled`
(AC-4.7). `POST /meetings` stays as today for unscheduled meetings (its `startsAt` may be in the past).

### meetings-api — public webhook

```
POST /google/calendar/v1/notifications        (no Operai auth; Google push)
Headers read: X-Goog-Channel-ID (uuid), X-Goog-Channel-Token (<=256), X-Goog-Resource-ID (<=256),
              X-Goog-Resource-State (sync|exists|not_exists), X-Goog-Message-Number
Body: ignored (limit 1 KiB, 413 above)
204 always (verified or not); 429 above the rate limit
```

### Host contract additions (v1, additive; ADR candidate C2)

```ts
// crm-api  POST /meeting-host/v1/resolve      entityType: "deal" | "company"   (unchanged shape)

// crm-api, projects-api  POST /meeting-host/v1/invitees   caller's JWT, 2 s timeout, registry flag `invitees: true`
body { entityType: string; id: string }
200 { state: "ok", organisation: string, contacts: [{ id: string, name: string, email: string }] }  // <= 200, non-archived, with email
  | { state: "none" }
  | { state: "via", host: { app: "crm", entityType: "company", entityId: string } }  // projects: open project with companyId
  | { state: "closed" | "missing" }
// meetings-api follows at most one `via`, only to a registered host with invitees: true; never forwards a contact id further.

// crm-api  POST /system/meeting-host/v1/notices   (strict; additive keys accepted from this release)
{ noticeId, seq, event: "linked" | "changed" | "unlinked" | "deleted" | "cancelled",
  meeting: { id, title: string | null, startsAt: string | null, creatorId, scheduled?: boolean },
  entity: { type: "deal" | "company", id } }
// cancelled: title and startsAt null (spec Amends AC-11.8: id, event, creator id only).
```

### activities-api

```ts
// PUT /system/v1/task-meetings/{meetingId}     service JWT scope task-meetings.write, sub system:meetings-api
body { seq: number; taskId: string; plannedStart: string; cancelled: boolean }
200 { applied: boolean }   // false: seq <= lastSeq, tombstoned, or task gone / not a task
// DELETE /system/v1/task-meetings/{meetingId}?seq=<n>   → 200 { applied }

// POST /system/v1/meeting-mirror   (from crm-api) gains
{ ..., event: ... | "cancelled", meeting: { ..., scheduled?: boolean }, deal?: { id, companyId? }, company?: { id } }  // exactly one of deal|company on linked

// Task views (every route that returns a task) gain:
scheduledMeetings: [{ meetingId: string, plannedStart: string, cancelled: boolean }]
// Meeting activity view `meeting` gains: { id, href, scheduled: boolean, cancelled: boolean }
```

### auth

```ts
// POST /system/users/status   service JWT, scope users.status.read, sub allowlist system:meetings-api
body { ids: string[] /* 1..100 */ }
200 { items: [{ id: string, status: "active" | "deleted" | "unknown" }] }   // no name, no email; limits per ADR 20261112-system-endpoints-limited-per-verified-service
```

## Test strategy

Levels: **U** unit (pure, `bun test`), **I** integration (meetings-api / crm-api / activities-api / auth route tests on the isolated
Postgres, `FakeGoogleCalendar`, the fake host and fake activities/auth/notify servers used by today's suites), **C** contract
(the real Google adapter against stubbed `fetch` fixtures; the host contract between meetings-api and crm-api/projects-api fakes),
**UI** component tests (vitest, meetings-ui / crm-ui / projects-ui / shell), **E** Playwright in `shell/e2e` with the fake provider
(owner step to run), **M** manual owner smoke with the real Workspace before `MEETINGS_CALENDAR=on`.

| AC | Level | What proves it |
|---|---|---|
| AC-1.1 | UI + E | `HostMeetings` shows Schedule meeting with `meetings`; SchedulePage prefills title and "Deal · <title>" from `GET /hosts/...`; e2e deal → form |
| AC-1.2 | I + UI | schedule with `originTaskId`: host derived from the task, mismatch 422, parentless 422; task row action present only with a parent |
| AC-1.3 | U + I + UI | validator table (title bounds, past start, end ≤ start, > 3 h); 422 names each field; form ErrorSummary |
| AC-1.4 | I | one meeting `draft`, one fake event: organiser = caller email, time, title, attendees, description = notice + link |
| AC-1.5 | I | fake `refused` / `unavailable` / `committed-then-timeout + get 404`: no meeting row, 502/503 codes; recovery job deletes a landed orphan; UI keeps values |
| AC-1.6 | I | same key twice, concurrent pair, retry after timeout → one meeting, one event (deterministic id, 409 path) |
| AC-1.7 | I + C | online → `createRequest hangoutsMeet` in the insert body; in_person → none; format change adds/removes it |
| AC-1.8 | I + UI | without `meetings:access` 403; host closed/missing 422 identical; button absent |
| AC-1.9 | I + U | email outside domains; token `unauthorized_client` / `invalid_grant` → `calendar_not_available`, nothing created; preflight `unavailable` |
| AC-2.1 | I + UI | 30 participants accepted, 31 refused; creator never counted, always an attendee |
| AC-2.2 | I + C | invitee-candidates for deal/company: contacts with email only, copied as external with name/organisation/email; no contact id stored (schema test) |
| AC-2.3 | I + C | project with companyId → `via` → contacts for a CRM reader; internal project → `none`; non-CRM reader → `none` (per PA-1) |
| AC-2.4 | U + I | typed external: name 1-100, invalid email → 422 `participants[i].email`, nothing created |
| AC-2.5 | I | scheduled meeting externals all have email and are attendees; no notify call for externals; externals have no access path (existing visibility tests extended) |
| AC-2.6 | I | crm contact changed/erased (crm-api + activities-api erase) → meetings-api participant untouched; meetings-api has no contact reference (static/schema test) |
| AC-3.1 | U + I | description builder: notice in the meeting language, then the link; re-written on every change incl. language change |
| AC-3.2 | U | exact owner text (O1) in it/en, one constant; preflight serves the same constant |
| AC-3.3 | U + I | description equals exactly notice + "\n\n" + link; host title, deal value, agenda absent |
| AC-3.4 | I | recording start on a scheduled draft without consent → refused as today (meetings AC-4.1) |
| AC-4.1 | I + UI | PATCH schedule changes the fake event the same way with `sendUpdates=all`; validation rules shared |
| AC-4.2 | I | fake failure on patch → meeting unchanged, lease released, 503/502; 412 from Google → 409 `calendar_changed` |
| AC-4.3 | I + UI | cancel → `cancelled` + fake event deleted with `sendUpdates=all`; Google failure → unchanged (A3); dialog error copy |
| AC-4.4 | I | delete future scheduled draft → event cancelled first, failure → nothing deleted; past end / not draft / cancelled → no Google call |
| AC-4.5 | I | participant / host reader get 403/404 on schedule, cancel; participant can still edit agenda |
| AC-4.6 | I | after recording start: schedule PATCH 409 `not_draft`; no Google call on any later change; PATCH title allowed, no Google call |
| AC-4.7 | I + UI | cancelled: every write 409 `meeting_cancelled`; creator delete 204; readers still open it; `can.*` all false but delete |
| AC-4.8 | I | PATCH host on scheduled → 409; linkable-meetings excludes scheduled meetings |
| AC-5.1 | I | fake Google moves the event → push → `calendar_sync` → planned time updated; time measured by fake clock < 5 min |
| AC-5.2 | I | fake cancels/deletes → meeting `cancelled`, `cancelledVia=google`, host + task notices |
| AC-5.3 | I | fake retitles → title follows, `changed` notice |
| AC-5.4 | I + UI | fake attendee answers → participant `answer`; no answer → `noAnswer`; card shows answers |
| AC-5.5 | I | fake adds/removes attendees → participants unchanged; next Operai PATCH sets attendees back to participants |
| AC-5.6 | I | non-draft meeting: Google retitle/move/cancel → nothing changes |
| AC-5.7 | I | push dropped; `calendar_reconcile` run applies the change; 410 path re-syncs by `events.get`; schedule cadence ≤ 20 min asserted |
| AC-5.8 | I | webhook with unknown channel, wrong token, wrong resource id, missing headers → 204 and no job, nothing changed |
| AC-5.9 | U + I | merge function: older/equal `updated` ignored; same change replayed and out of order → final state = latest, one host notice |
| AC-6.1 | I + UI | host meetings rows and My meetings rows carry `scheduled`, planned start, status under existing visibility |
| AC-6.2 | I + UI | `GET /hosts/crm/company/:id/meetings` lists company-hosted only, not the deals'; company page card with both actions |
| AC-6.3 | I + C | crm-api resolve company: `hostVisible` = `deal:financials`; host reader with/without it |
| AC-6.4 | I + C | company host → activity on the company (no deal); deal host → on the company with deal; occurredAt = planned start; follows changes |
| AC-6.5 | I + UI | `cancelled` notice → activity stays, `meeting.cancelled = true`; delete/unlink remove it; Cancelled badge |
| AC-6.6 | I + UI | task payload `scheduledMeetings` date-time to every reader; `/meetings/lookup` returns title only to openers; line without title/link for others; deleted → line gone |
| AC-6.7 | I + UI | two meetings from one task → two entries, ordered, both rendered |
| AC-6.8 | I | project host: no call to projects-api other than resolve/invitees (fake host records calls); project panel + task line show it |
| AC-7.1 | I + UI | Add to calendar on a hosted draft → scheduled, event created under US-1..3 rules |
| AC-7.2 | I + UI | standalone, not draft, not creator → 409/403; action absent |
| AC-7.3 | I + UI | external without email → 422 `participants[i].email` required; form asks per row |
| AC-8.1 | UI + E | Calendar tab and user-menu item only with `meetings:access`; week default, day view, keyboard paging (e2e with keyboard) |
| AC-8.2 | I + UI | fake calendar events listed with title/time; self-declined → `declined: true` → "Declined" mark |
| AC-8.3 | I + UI | event of an openable meeting → `operai` with host; not openable → `operai: null` |
| AC-8.4 | I + C | events read only from caller's `primary` (static test on calendar ids); availability returns only start/end; freebusy request as caller |
| AC-8.5 | I + UI | freebusy `errors[]`, non-domain user, call failure → `unknown`; submit still allowed |
| AC-8.6 | I + UI | Google unavailable → `google: "unavailable"` + `operaiMeetings`; page banner + Operai-only grid |
| AC-8.7 | UI | no create control on the Calendar page; each meeting links its host |
| AC-9.1 | I | reminder job at planned start → notify called with `meeting_starting`, creator recipient, link, idempotency key |
| AC-9.2 | I | still draft at end + 15 min → `meeting_not_recorded`; recorded meanwhile → none |
| AC-9.3 | I | cancelled/deleted/not draft → none; rescheduled → old job no-op, new job at new time |
| AC-9.4 | U + I | copy parity it/en, title clipped not the sentence; same planned time twice / retries → one idempotency key |
| AC-9.5 | I | scheduled draft and cancelled: `durationMs` null, hours-api system route unchanged, planned time never exposed as duration |
| AC-10.1 | I | auth fake says `deleted` → deactivation job cancels future scheduled drafts, events deleted with `sendUpdates=all`; cadence ≤ 20 min |
| AC-10.2 | I | those meetings' host activity and task line show cancelled; other meetings frozen as today (403 `frozen`) |
| AC-10.3 | I | reactivated → cancelled meetings stay cancelled |

Coverage check (run on this table against the spec, 2026-11-26): the spec defines 62 ACs (AC-1.1–1.9, 2.1–2.6, 3.1–3.4, 4.1–4.8,
5.1–5.9, 6.1–6.8, 7.1–7.3, 8.1–8.7, 9.1–9.5, 10.1–10.3); all 62 appear above with a level; no AC is unmappable. AC-2.3 is mapped
under the reading of PA-1. Beyond the ACs: a log-privacy test (no email, title, token or header value in any calendar log line, the
existing `logPrivacy.test.ts` extended), the static tests of § Architecture (one signer module, `primary` only), env tests (fake
refused in production; required group with `MEETINGS_CALENDAR=on`), and the **M** checklist: create online/in-person with an
external address, move/cancel in Google from a phone, answer from another account, check push latency, cancel and delete from Operai,
availability of a colleague, Calendar page, and the scopes actually granted.

## Risks

| # | Risk | Mitigation / early check |
|---|---|---|
| R1 | The granular scopes (`calendar.events.owned`, `calendar.events.freebusy`) may not cover every method used (watch, `channels.stop`, freebusy on colleagues) under delegation. | First task: a spike with a test Workspace user runs each method under each scope; the plan's fallback column is pre-decided and `MEETINGS_CALENDAR_SCOPES` selects it without code change. |
| R2 | Google may refuse push to the webhook host (domain verification of the receiving domain, certificate). | Same spike registers a channel on `meetings-api.operai.welld.io`; if verification is required, owner adds the domain in Search Console / the Cloud project (owner step). Reconciliation alone still meets AC-5.7 meanwhile, not AC-5.1–5.4. |
| R3 | The service account key reaches every calendar of the domain (O3). A leak = domain-wide calendar access. | Separate SA and secret; only two scopes granted in the Admin console; key only on meetings-api in Railway; never logged (tests); rotation every 90 days (owner runbook); `CalendarAccess` subject rule + static tests; OWASP review at frontier tier. |
| R4 | Crash/timeout between Google and the database: an invitation followed by a cancellation, or a change applied in Google and synced back. | Deterministic event id + `schedule_request` + recovery job; sync converges a change; loud log if compensation fails. Accepted residual, stated in the ADR. |
| R5 | The creator's Workspace account is suspended or deleted before (or at) their Operai deactivation: impersonation fails, AC-10.1's event cancellation cannot be done. | PA-2 (cancel in Operai, log for the admin); runbook: deactivate in Operai first, suspend in Workspace after the next deactivation run. |
| R6 | Workspace calendar usage limits for invitations to many external guests. | Mapped to `calendar_unavailable`/`refused` with no partial state; observed in M. |
| R7 | Incremental sync brings the organiser's personal events (titles) into memory. | `fields` mask; non-Operai items dropped on id check, never stored/logged; tested by the log-privacy test; stated in the ADR. |
| R8 | Host contract bodies are strict: a meetings-api sending new keys before crm-api/activities-api accept them gets 422 (permanent). | Deployment order § Deployment; `MEETINGS_CALENDAR=off` until all receivers are deployed; contract tests both sides. |
| R9 | A Google-side change produces a planned time that breaks Operai's rules (start in the past, longer than 3 h) or makes the event recurring. | PA-4; the sync applies time changes as they are except recurrence (a recurring event is treated as detached: ignored and logged). |
| R10 | Deactivation is detected by polling auth, not pushed. | 20-minute cadence; auth outage retried; ADR candidate C5 (the route is minimal: status only). |
| R11 | 60 s polling from open meeting pages (N14). | `schedule-state` is DB-only with 304; host resolve only for host readers. |
| R12 | Meet link creation is asynchronous and could fail on the Workspace side. | Insert response `createRequest.status` checked; `failure` is logged and the event kept (in_person-like); M checks it.

**Spike outcome, 2026-12-08 (T1, R1/R2/R12).** Owner run of `meetings-api/scripts/spike-google-calendar.ts` as a disposable test user of
the wellD Workspace, all four candidate scopes delegated; two runs, identical matrix (`meetings-api/test-fixtures/google-calendar/recorded/matrix.md`).

- R1: under `calendar.events.owned` every method passes **except `events.patch` with `If-Match`**, which answers `412 failedPrecondition` in
  both runs although the etag read just before is current (the second run records "etag changed between insert and get: no"). The change
  path (AC-3.x) needs that conditional patch, so the preferred events scope is out. Under `calendar.events` every method passes.
  `freebusy.query` on a colleague passes under both `calendar.events.freebusy` and `calendar.freebusy`.
- **Chosen pair: `calendar.events` (fallback) + `calendar.events.freebusy` (preferred).** The wider events scope also reaches calendars the
  impersonated person may write but does not own; the code only ever addresses `primary` (`googleCalendar.ts`), so the confinement of the
  ADR is kept by code, not by the scope. T60 makes this pair the default; the Admin console grant is reduced to exactly these two.
- R2: Google registered a watch channel on `https://meetings-api.operai.welld.io/google/calendar/v1/notifications` with no domain
  verification error under both events scopes, so the Search Console step (owner-steps § 4) is not needed. Actual delivery to the host is
  not observable before the receiving route is deployed; it is checked in the T63 smoke (push latency item).
- R12: Meet `createRequest` answered `success` on the insert itself in both runs; the unmasked get carries `conferenceData` with 3 entry points. |

## Security

**Security-sensitive: YES.** The feature adds outbound calls to Google under a credential with domain-wide delegation (every calendar
of `welld.ch` and `welld.it`), a public unauthenticated-by-Operai webhook, new personal data (client contacts' emails, colleagues'
invitee addresses, invitation answers, availability), two new service scopes and a new auth system route. The orchestrator schedules
an **`owasp-reviewer` pass in parallel with QE**, and because of the domain-wide delegation (O3: the owner made the ADR and the OWASP
review mandatory) it is **escalated to the frontier tier**.

Surfaces to review:

1. **Delegated identity** — `meetings-api/src/calendar/access.ts`, `googleCalendar.ts`: subject only from the JWT `email` claim or a
   stored organiser row; `primary` only; scopes per call; domain allowlist; key loading and non-logging; token cache keyed by
   (subject, scopes); error mapping drops Google text.
2. **Webhook** `POST /google/calendar/v1/notifications`: channel id + per-channel token (hashed at rest, constant-time compare) +
   resource id; uniform 204; body ignored and size-capped; rate limit 120/minute per source address first, then 600/minute
   global counted only for VERIFIED pushes (amendment 6 F1; in-process, per replica), beyond → 429; no header value logged; only enqueues a sync of a known channel (no user-controlled data reaches the
   database or Google); replay is harmless (sync is idempotent, AC-5.9).
3. **Scheduling routes** `POST /meetings/schedule`, `POST /meetings/{id}/schedule`, `PATCH /meetings/{id}/schedule`,
   `POST /meetings/{id}/cancel`, `DELETE /meetings/{id}`: creator control, host and origin-task verification as the caller (fail
   closed), idempotency key scoped to the caller, attendee email validation (header injection into Google fields is not possible
   through JSON, but lengths and shapes are checked), body limit 64 KiB, the identical 404.
4. **Availability** `POST /calendar/v1/availability`: busy intervals only; any `meetings:access` holder can ask for any active
   colleague (inherent to the form; Workspace sharing still applies because the query runs as the caller); per-caller rate limit;
   window ≤ 50 h; ≤ 31 people; `from` ≥ now − 1 day, `to` ≤ now + 366 days; 1 000 person-lookups per caller per UTC day
   (amendment 6 F6). Scheduling routes 3. also carry the per-user write budget of amendment 6 F7.
5. **Calendar page** `GET /calendar/v1/events`: caller's own calendar only; Operai join through `openMeeting` (no hint for
   non-openable meetings); window ≤ 8 days; no storage.
6. **Disclosure routes** `POST /meetings/lookup` (title only to openers, A1) and `GET /hosts/.../invitee-candidates` with the host
   endpoints `POST /meeting-host/v1/invitees` in crm-api and projects-api (contact emails as the caller; one `via` hop; PA-1).
7. **New service credentials**: auth `POST /system/users/status` (`users.status.read`, status only, per-service limits),
   activities-api `/system/v1/task-meetings/*` (`task-meetings.write`, sub allowlist), crm-api notices accepting `company` and
   `cancelled` (strict body).
8. **Data at rest and logs**: participant emails, `schedule_request.payload` (≤ 24 h, then cleared), channel token hashes; log
   lines carry kind, closed codes, counts and only two sanctioned internal identifiers (the schedule request id of the recovery's
   give-up line, the auth user id of the availability daily-cap line), never an address, a title, a token or a header value
   (existing posture, AC-4.10 of the meetings spec; amendment 7 e). The incremental sync reads the title and attendee addresses of
   EVERY changed event of an organiser's calendar, personal ones included, and drops non-Operai items in memory before anything is
   stored or logged (OWASP I9): to be stated in the privacy notice.

## N1–N14 → plan

| Need | Answered in |
|---|---|
| N1 atomic create/change, idempotency key, field errors, four failures | § Atomicity; API `POST /meetings/schedule`, `PATCH …/schedule` (`calendar_unavailable`, `calendar_refused`, `calendar_not_available`, 412 `stale` / 409 `calendar_changed`) |
| N2 preflight + notice text from the same source | API `GET /calendar/v1/preflight`; `src/calendar/recordingNotice.ts` used by preflight and description |
| N3 host company contacts with email, "no client company" distinct from failure | § Hosts; API `invitee-candidates` (`ok` / `none` / 503) and host `invitees` with `via`; PA-1 |
| N4 availability for ≤ 30 users, busy only or unknown, bounded cost, caller included | § Calendar page and availability; API `POST /calendar/v1/availability` (≤ 31 ids, one freebusy call) |
| N5 meeting resource fields, `can` flags, entity tag changing on Google changes | API "Meeting view additions"; `scheduleVersion` bumped by the sync |
| N6 cancel as its own action; delete cancels first with a definite failure | API `POST …/cancel`, `DELETE` outcomes; § Atomicity |
| N7 list/panel rows, `cancelled` filter | API "Row additions" |
| N8 company host registration, labels, list endpoint, host-visible rule | § Hosts (registry entry, crm-api resolve) |
| N9 task payloads with scheduled meetings, title only to openers | § Tasks: payload without title + `POST /meetings/lookup` (shape differs from N9's wording, property kept; see Architecture "Rejected") |
| N10 calendar events with Operai join, distinct outcomes, fallback list | API `GET /calendar/v1/events` |
| N11 notification kinds, title clipped not the sentence | § Reminders |
| N12 default source | `source = recorded` at scheduling; the existing switch changes it |
| N13 linkable meetings exclude scheduled | API "Existing routes, changed rules" (AC-4.8) |
| N14 polling cadence | API `GET /meetings/{id}/schedule-state` (DB only, ETag/304); R11 |

## Proposed spec amendments

All five accepted by the owner on 2026-11-26 and written into the spec as A6 to A10.

- **PA-1 (AC-2.3).** Proposed text: "Given a meeting whose host is a project that has a client company in the CRM, then the form
  offers that company's contacts as in AC-2.2 **to a person who can read the CRM**; given a project without one, **or a person who
  cannot read the CRM**, it offers none." Reason: CRM access is admin-assigned; contact emails are CRM personal data, and the CRM's
  service read for projects deliberately carries no email in bulk. Offering them to every project member would widen CRM access
  through Meetings. If rejected: crm-api gains an email-bearing service mode for projects-api (ADR amendment), projects-api answers
  the contacts itself.
- **PA-2 (AC-10.1).** Add: "If the creator's Google account can no longer be acted on (suspended or deleted in Google Workspace),
  the meeting still becomes `cancelled`; its event is left to Google, and the failure is recorded for an administrator." Reason:
  impersonation of a suspended or deleted Workspace user fails, so "its calendar event is cancelled" cannot always be done; without
  this, those meetings would stay `draft` forever.
- **PA-3 (AC-4.4, AC-4.6 of specs/20261104-meetings).** Add: "A holder of `meeting:erase` deleting a scheduled meeting in `draft`
  whose planned end is in the future cancels its event as in AC-4.3 first; if it cannot be cancelled, nothing is deleted." Reason:
  AC-4.4 speaks only of the creator; the erase path would otherwise leave an orphan invitation linking to a deleted meeting. The plan
  applies the same rule to both paths once confirmed.
- **PA-4 (AC-5.1, AC-1.3).** Add: "A planned time changed in Google is taken as it is, even if it is in the past or longer than 3
  hours; the rules of AC-1.3 apply to changes made in Operai. An event turned into a recurring one in Google is no longer followed."
  Reason: AC-5.1 and AC-1.3 conflict for Google-side changes, and recurrence is a non-goal with no stated behaviour. (The CHECK in
  § Data model then keeps only "end after start".)
- **PA-5 (AC-8.2).** Add: "Working-location entries are not shown." Reason: Google returns them as events (`eventType =
  workingLocation`, one per day); "every event" would fill each day with them. Out-of-office and focus-time entries are shown.

## ADR candidates

- **C1 (drafted, Proposed):** `docs/adr/20261126-calendar-events-are-made-as-the-caller-through-domain-wide-delegation-confined-to-their-own-calendar-and-the-availability-of-the-people-they-invite.md`
  — the service account with domain-wide delegation, the subject rule, scopes, key custody, the webhook verification, and what is
  rejected.
- **C2:** amendment of ADR 20261104-meeting-host-contract-resolve-and-notices — company host, `cancelled` event, `scheduled` field,
  until-delivered for changes not made by the creator, the optional `invitees` capability with one `via` hop.
- **C3:** the origin-task line is mirrored to activities-api by meetings-api's own outbox (scope `task-meetings.write`) and carries no
  title; the title comes from meetings-api to openers only (A1).
- **C4:** periodic duties of meetings-api (reconciliation, channel renewal, deactivation check) are self-rescheduling singleton jobs
  of the durable runner, and reminders are one-shot jobs re-derived when they run — extends ADR 20261104-durable-job-runner rule 5
  and answers ADR 20261118-assignment-reminders' "a second service needs a scheduled action".
- **C5:** auth `POST /system/users/status` (`users.status.read`): a status-only service read so a resource server can act on a
  deactivation it is not told about (relates ADR 20260714-invitation-activation-hooks-soft-delete-lifecycle).
- **C6:** invitee addresses are stored on meeting participants as a snapshot of the invitation, an explicit exception to ADR
  20260807-live-identity-resolution-by-id-fail-soft.
- **C7:** create/change ordering — Google first with a caller-chosen event id, a short-lived request row and a compensating job
  (an application of ADR 20261110-caller-chosen-ids-replace-cross-service-transactions to an outside provider).

## Amendments during implementation (2026-11-26)

Drift reported by the development tasks; the plan text above is already updated.

1. **(T39) Schedule version in the body.** The meeting view's `schedule` carries `version: number` (= `scheduleVersion`), because
   meetings-ui's `requestJson` cannot read the `ETag` header. `PATCH /meetings/{id}/schedule` sends `If-Match: "s<version>"` built from
   it; `GET /meetings/{id}/schedule-state`'s `If-None-Match` is built from its body (`"s<scheduleVersion>.<lastSyncedAt epoch ms>"`, so
   an answer update still invalidates it). The `ETag` headers stay.
2. **(T3) Recurrence fields in the sync masks.** The `events.list` (incremental sync) and `events.get` (410 path) `fields` masks
   include `recurrence` and `recurringEventId`, so an event made recurring in Google is detected and no longer followed (spec A9,
   PA-4): the merge returns `detach` and applies nothing.
3. **(T39) 422 field-error shape confirmed.** `{ code: "validation", errors: [{ field, code }] }` stays as specified; meetings-ui
   (T42) maps each `code` to its message.
4. **(T4) A window read for the Calendar page.** `CalendarClient.listEvents` (T3) is the sync's read only: a `syncToken` walk, or,
   without one, the token-only walk `fields=nextPageToken,nextSyncToken` (R7). It cannot return a window of items, so the Calendar
   page (`GET /calendar/v1/events`, T29) gets its own method rather than a mode on `listEvents`: a separate method keeps the sync's
   masks and the window's masks from ever being mixed, and the window's fixed parameters are not options a caller could change.

   ```ts
   interface ListWindowInput {
     readonly timeMin: string;        // RFC 3339 instant; the route has already checked timeMax - timeMin <= 8 days
     readonly timeMax: string;
     readonly pageToken?: string;
   }
   interface WindowEvent {
     readonly id: string;
     readonly status: "confirmed" | "tentative";      // cancelled instances are not returned (showDeleted=false)
     readonly summary?: string;                        // absent when Google gives none (shown as the UI's "(no title)")
     readonly start: { readonly dateTime?: string; readonly date?: string };   // `date` = all-day
     readonly end: { readonly dateTime?: string; readonly date?: string };
     readonly eventType?: string;                      // "default" | "outOfOffice" | "focusTime" | "workingLocation" | …
     readonly selfResponse?: ResponseStatus;           // the caller's own attendee entry, if any (A5 "Declined")
   }
   interface ListWindowResult { readonly items: readonly WindowEvent[]; readonly nextPageToken?: string }
   // CalendarClient gains:  listWindow(subject: string, input: ListWindowInput): Promise<ListWindowResult>;
   // CalendarMethod gains "listWindow" (failure injection, call log).
   ```

   - **Request** (fixed by the adapter, not by the caller): `GET calendars/primary/events?timeMin&timeMax&singleEvents=true&
     orderBy=startTime&showDeleted=false&maxAttendees=1&maxResults=250[&pageToken]`, events scope set (the read is covered by the
     events scope of § Google client). `maxAttendees=1` makes Google return only the caller's own attendee entry.
   - **Field mask** `WINDOW_FIELDS = items(id,status,summary,start,end,eventType,attendees(self,responseStatus)),nextPageToken`.
     The adapter maps `attendees[self=true].responseStatus` to `selfResponse` and drops the rest of `attendees`.
     `extendedProperties` is deliberately **not** read: the Operai join is by event id (the same on the organiser's and the
     invitees' copies, whereas private properties exist only on the organiser's copy), and a personal event's private properties
     (another app's data) have no business reaching Operai. No `description`, `location`, `attendees(email)` or
     `conferenceData`: the page shows title and time only (AC-8.2).
   - **Errors**: the same closed set as every method. The route maps `not_available` → `google: "not_available"`; `unavailable`
     → `google: "unavailable"`; `refused` (a bad window should not reach Google; logged with its status) → `google:
     "unavailable"`; `changed` cannot occur. In every Google failure the answer is 200 with `events: []` and `operaiMeetings`
     (AC-8.6). The route stops after 4 pages (1 000 items); a fifth `nextPageToken` is logged with a closed code and ignored.
   - **Fake**: `FakeGoogleCalendar.listWindow` expands recurring events into instances in the window, orders by start, omits
     cancelled ones, returns `selfResponse` of the subject's attendee entry and honours `maxResults`/`pageToken`; failure injection
     as for the other methods.
   - **Contract test**: the stubbed request carries exactly those parameters and the `WINDOW_FIELDS` mask, the path is
     `calendars/primary/events`, the token's `sub` is the subject and its scope the events set; an all-day item maps to `date`;
     `selfResponse` comes from the `self` entry; each row of the error table maps to its closed code.
5. **(T17 × T18) Ownership and commit of a schedule request, for both create and add to calendar.** T17's recovery decided
   "committed" by a meeting with `schedule_request.meetingId` existing and "ours" by `operaiMeetingId = schedule_request.meetingId`;
   T18 stores a fresh id in the request for Add to calendar while the event carries the real meeting's id. After an add-to-calendar
   crash between the Google insert and the commit, the orphan invitation was then never removed (and storing the real id would have
   made the first rule skip it instead). Decision, **no migration**:
   - **Ours** = the event's `extendedProperties.private.operaiRequestId` equals `schedule_request.id`. Both paths write it on insert
     (with `operaiMeetingId`, which the sync keeps using). The request id is unique per claim and stable across resumes of the same
     key, so it names exactly the insert this request made. Used by the 409 resume check (both paths) and by the recovery. An event
     without it, or with another value, is never deleted.
   - **Committed** = a `calendar_event` row with `googleEventId = schedule_request.googleEventId` exists (the row is written in the
     commit transaction of both paths; `probeCommit` already asks this). It replaces "a meeting with that id exists", which is true of
     an Add to calendar before anything was committed. A meeting's real `calendar_event` with another event id is therefore never
     looked at or touched.
   - `schedule_request.meetingId` holds the real meeting id for Add to calendar (no fresh id): the description, the Meet
     `requestId` and `operaiMeetingId` all name it, and nothing decides ownership or commit from it any more.
   - Rejected: a `kind: create|add` + `targetMeetingId` pair of columns (a migration, and the recovery would still branch on kind
     for the same two questions); "done" for add decided by any `calendar_event` of the meeting (a concurrent second key's orphan
     would then be kept because the first key committed).
   - Rows written before this change exist only in development (the feature ships dark); an event lacking `operaiRequestId` is left
     alone and the closed line is logged.
6. **(QE/OWASP fix round 2) Owner decisions of 2026-11-26** (via the orchestrator): F1, F3, F4, F5, F6, F7 and D4 are fixed, the
   F2 follow-up is done, D3 and D5 are ratified as built, and ADRs C1–C7 are approved: each is refreshed against the code and set
   to `Accepted` at close (T64). Contracts:
   - **F5: external addresses only to parties of the invitation.** In the meeting view an external participant's `email` is
     returned to the `creator` and Operai `participant` roles only; a `host_reader` gets `email: null` with name and organisation
     (the view already knows the role). The schedule form (creator only) is unaffected. Rows, lookup, schedule-state and the
     Calendar page carry no participant address (unchanged).
   - **F1: the webhook's global budget counts only verified pushes.** Order: (1) the per-source window (120/min per source
     address) is consumed first, by every request; above it → 429 `rate_limited` + `Retry-After`, nothing else done. (2) The
     request is verified (channel id, token hash, resource id). (3) Unverified → 204, nothing changed, and it never touches the
     global window; its `ignored` log line is throttled like the 429 line (one per 10 s). (4) Verified → it consumes the global
     window (600/min); above it → 429 + `Retry-After` (Google redelivers; the 20-minute reconcile covers a loss). Both windows are
     per process: with N replicas the effective caps are N times larger (accepted).
   - **F6: availability bounds and a daily cap.** `from` ≥ now − 24 h and `to` ≤ now + 366 days (scheduling up to a year ahead),
     on top of the existing 50 h window and ≤ 31 people; outside → 422 `validation` naming `from` / `to`. A per-caller daily
     budget of **1 000 person-lookups** (each call costs its number of `userIds`; UTC day; in-process) — about 32 full 31-person
     calls, far beyond a day of real scheduling. Above it → 429 `availability_daily_limit` + `Retry-After` (seconds to the next
     UTC midnight) and `retryAfterSeconds` in the body; the form's Availability card shows its existing "can't read availability"
     state and scheduling stays possible (AC-8.5). The first refusal of a day writes one line `[calendar] availability daily cap
     reached user=<auth user id> count=<n>` (an opaque id, no name or address; the one sanctioned id in a calendar log line,
     allowlisted in the log-privacy test) so abuse is visible.
   - **F7: a per-user write budget on create, add to calendar, change and cancel** (`POST /meetings/schedule`,
     `POST /meetings/{id}/schedule`, `PATCH /meetings/{id}/schedule`, `POST /meetings/{id}/cancel`; `DELETE` stays unlimited:
     removing your own data never depends on a budget). Per caller (auth user id, in-process, sliding windows): **10 per minute
     and 60 per hour**, all four routes together; and **200 distinct external addresses per UTC day** newly invited (create, add,
     or added by a change; an address already on the meeting does not count). Checked after validation and before any database
     write or Google call; a refused call changes nothing. Answer: `429` Problem `{ type, title: "Too Many Requests", status: 429,
     code: "schedule_rate_limited", detail: "Too many scheduling changes; try again later", retryAfterSeconds: <n> }` with header
     `Retry-After: <n>` (the body field because meetings-ui's `requestJson` cannot read headers, amendment 1). A replay of a
     key counts like any call (the per-minute allowance absorbs double clicks and timeouts). meetings-ui maps the code to its own
     EN/IT sentence with the minutes rounded up.
   - **F3: the Prisma client logs no query arguments.** meetings-api `lib/db.ts`: `log` is `["info", "warn", "error"]` only with
     `NODE_ENV=development` and `[]` otherwise, so a failed call is never printed by the client; errors still surface as thrown
     exceptions, which the handlers log by name and code only. The `it.failing` in `logPrivacy.test.ts` becomes a plain test.
   - **F4: `app.onError` never echoes `err.message`.** meetings-api `index.ts`: the response `title` is the fixed title of the
     status from `problem.ts` (`titleFor(status)`, `"Error"` for an unlisted one), `detail` stays the generic sentence outside
     development; `err.message` never reaches a body outside development.
   - **D4: `problem.ts` TITLES completed in every shared copy.** Adds `412: "Precondition Failed"`, `501: "Not Implemented"` and
     `504: "Gateway Timeout"` (the statuses the suite answers that were missing) and exports `titleFor(status)`, identically in all
     five copies of the `problem` group of `scripts/check-shared-copies.ts`: `crm-api`, `meetings-api`, `activities-api`,
     `accounting-api`, `hours-api` (`src/lib/problem.ts`). `mise run shared:check` stays green.
   - **F2 follow-up: a stale pending request keeps its trace, not its personal data.** On every insert, besides pruning `done`
     rows older than 24 h (T71), `pending` rows older than 24 h have `payload` set to `null` (the validated body: title,
     invitee names and addresses); `id`, `meetingId`, `googleEventId`, `organiserEmail`, `creatorUserId`, `idempotencyKey`,
     `requestHash` and `state` are kept for the recovery and the operator (the give-up line already names the request id). A same
     key arriving after 24 h is a new request (unchanged rule); recovery never reads `payload`.
   - **D3 ratified:** in Add to calendar mode the planned start and end start empty (AC-7.1 "asks for the planned time"); the new
     mode keeps the next-full-hour default. design.md F4's "(default offered …)" is superseded (the designer's file; noted for
     its refresh).
   - **D5 ratified:** after a schedule create, add to calendar or change commits, the newly added Operai colleagues get the
     existing `participant_added` notification (best effort, after commit, as `POST /meetings` and the participants route do);
     externals are never notified by Operai (AC-2.5); the actor is never notified.
7. **(eval round 1) Behaviours recorded from the implementation.**
   - **a. Erase rows carry `status`, `scheduled`, `plannedEnd` (T72).** `GET` erase list rows gain these three fields so the erase
     page's delete dialog can show the calendar line of a future scheduled draft (A8, design F7). The erase screen still SHOWS only
     title, date and creator (specs/20261104-meetings AC-4.7 unchanged as a screen); the data contract is wider than "only title,
     date and creator". Proposed wording for the spec's Amends list (the owner's, not written into spec.md by the plan):
     "specs/20261104-meetings, AC-4.7: the erase list's rows also carry the meeting's status, whether it is scheduled and its
     planned end, used only by the delete dialog; the screen still shows only title, date and creator."
   - **b. The write-budget order (T77) is stricter than "after validation", accepted.** A `PATCH /meetings/{id}/schedule` takes its
     minute/hour slot once `If-Match` and the participants have validated (before the stale and Google steps), and a refusal on the
     daily distinct-address cap happens after the minute/hour slot was taken, so that refused call still uses a slot. Effect: a
     burst of refused calls exhausts the budget a little sooner; nothing is ever written or sent for a refused call. Accepted as built.
   - **c. Deactivation treats Google `refused` like `not_available` (T28, `calendar/deactivation.ts:141`).** When cancelling a
     deactivated creator's event answers `refused` (other than 404/410, which are "already gone"), the meeting is cancelled in
     Operai and the event is left to Google, as A7 says for an account that can no longer be acted on. This is the implementers'
     reading of A7, **pending OWNER confirmation** at T64; the alternative is to retry `refused` like `unavailable` until the
     1-hour window passes, then leave it to Google.
   - **d. Recurrence detach is PERMANENT (spec A9 "no longer followed").** The stateless rule (amendment 2, T25) re-detached only
     items that still carried `recurrence`/`recurringEventId`, so an event made recurring and then single again would be followed
     again. Contract:
     - `calendar_event.detachedAt DateTime?` (plain column add, migration `meetings-api/prisma/migrations/20261126150000_calendar_event_detached`:
       `ALTER TABLE "calendar_event" ADD COLUMN "detachedAt" TIMESTAMP(3);` — no enum, so no two-migration split).
     - Set once, by the sync, in the meeting's merge transaction when T25 answers `detach` (`UPDATE … SET "detachedAt" = now()
       WHERE "meetingId" = ? AND "detachedAt" IS NULL`), with the existing single closed-code line; never cleared by any path.
     - The merge's input gains `detached: boolean`; a detached event yields `ignore` before every other rule (after the non-draft
       rule), whatever the item says (time, title, cancellation, answers). The sync's 410 path does not `events.get` detached
       events.
     - The view: `schedule.following = status === "draft" && detachedAt === null`; `can.editSchedule` is false for a detached
       meeting; `PATCH /meetings/{id}/schedule` answers 409 `not_following` with no Google call (the stored etag no longer tracks
       the event). Cancel and delete keep their rules (the creator may still cancel the event from Operai; delete of a future
       draft still cancels it first). Reminders keep the Operai planned time.
   - **e. § Security 8** names the identifiers that log lines may carry and the sync's in-memory pass over personal events (OWASP
     I9); updated above.
