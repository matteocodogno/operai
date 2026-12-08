# Owner steps: calendar scheduling (specs/20261126-meeting-scheduling)

Runbook for the person who releases and operates this feature. Everything here is an owner step: releases, Railway variables, the
Google Workspace Admin console and the final switch are never agent tasks (tasks.md, Owner-dependent). Sources: plan.md
§ Deployment and owner steps, risks R1/R2/R3/R5/R8; ADR `20261126-calendar-events-are-made-as-the-caller-through-domain-wide-delegation-confined-to-their-own-calendar-and-the-availability-of-the-people-they-invite`;
`meetings-api/src/lib/env.ts`; `tools/env-doctor/templates/production/meetings-api.env` and `auth.env`; `meetings-api/README.md` § Calendar scheduling.

Conventions: `<...>` is a placeholder you fill in; no value, key or secret is ever written in a file, a ticket or a chat. The feature ships
**dark**: `MEETINGS_CALENDAR=off` until step 7. **Rollback line of every step: set `MEETINGS_CALENDAR=off` on meetings-api in Railway
(a variable change, redeploy of meetings-api only)**, plus the step's own line.

Fixed names used below:

| Item | Value |
|---|---|
| Calendar service account | `<calendar-sa>@<gcp-project>.iam.gserviceaccount.com`, **a new account, never the Speech/Vertex one** (`MEETINGS_GCP_SERVICE_ACCOUNT_KEY`) |
| Secret | Railway variable `MEETINGS_CALENDAR_SA_KEY` on meetings-api only (base64 of the JSON key) |
| Scopes (the pair the T1 spike passed, 2026-12-08, [plan § Risks](plan.md#risks)) | `https://www.googleapis.com/auth/calendar.events`, `https://www.googleapis.com/auth/calendar.events.freebusy` |
| Scopes rejected by the spike | `calendar.events.owned` (refuses the conditional patch with `412`), `calendar.freebusy` (not needed); meetings-api still accepts all four names, but neither is part of the grant |
| Domains | `welld.ch` and `welld.it` (one Workspace, O2) |
| Webhook | `https://meetings-api.operai.welld.io/google/calendar/v1/notifications` (a path on the existing domain; no new domain) |
| auth scopes for meetings-api | `notifications.push host-notices.send users.status.read task-meetings.write` |

Checklist M (the manual smoke) is defined in plan.md § Test strategy (level **M**) and is recorded by T63 in
`specs/20261126-meeting-scheduling/qe-manual.md`. Step 6 points to it.

## 1. Deploy order (R8): auth, activities-api, crm-api and projects-api, meetings-api dark

The receiving services have strict bodies: a meetings-api that sends new keys before they accept them gets 422 (permanent). Release
in this order, each only after the previous one is healthy. Releases follow the usual release procedure (never by hand from a branch).

1. [ ] **auth** (new scopes `users.status.read`, `task-meetings.write`, and the users-status read route) is deployed and live.
   Do **not** edit `SERVICE_CLIENTS` yet (step 5).
   - Verify: auth's healthcheck is green in Railway; `GET https://auth.operai.welld.io/auth/jwks` answers 200 with keys.
2. [ ] **activities-api** (migration, task-meeting routes, mirror) is deployed and live.
   - Verify: Railway shows the new deployment healthy and its migration applied (deploy log shows the migration name, no error).
3. [ ] **crm-api** and **projects-api** (company host, invitees, notice fields) are deployed and live.
   - Verify: both healthchecks green.
4. [ ] **meetings-api** is deployed with `MEETINGS_CALENDAR=off` (the committed template value; if the variable is unset it also defaults to `off`).
   Migrations `20261126120000_scheduling_enums` and `20261126120100_meeting_scheduling` apply on this deploy.
   - Verify: healthcheck green; deploy log shows both migrations applied; `env:doctor` against the production template passes
     (`mise run env:doctor`, run locally with read-only inputs); the existing meetings features still work.
5. [ ] The UIs (meetings-ui, crm-ui, projects-ui, shell, operai-ui) are **not** released yet: they follow step 7.

Rollback: stop at the first failing service and redeploy its previous version; nothing downstream has been released yet. If meetings-api
is already up, `MEETINGS_CALENDAR=off` keeps every calendar path closed.

## 2. Dedicated service account, Calendar API, key (R3)

Done in the Google Cloud console as a person with the right to create service accounts. Use the dedicated Google Cloud project of
your choice for this account (no project-level roles are needed; the account holds **no** IAM roles).

1. [ ] Create the service account `<calendar-sa>` (display name e.g. "Operai calendar delegation"). It must differ from the account behind
   `MEETINGS_GCP_SERVICE_ACCOUNT_KEY` (Speech and Vertex). Never reuse that one: a leak of this key reaches every calendar of the domain.
   - Verify: Console, IAM and Admin, Service accounts: two distinct accounts, different emails; the new one lists no roles.
2. [ ] Enable the **Google Calendar API** (`calendar-json.googleapis.com`) in the project that owns the account.
   - Verify: Console, APIs and Services, Enabled APIs lists "Google Calendar API".
3. [ ] Note the account's numeric **client id** (Service account details, "Unique ID", the value you will paste in step 3).
4. [ ] Create one JSON key for `<calendar-sa>`; base64-encode it on your own machine without printing it, and store **only** as the
   Railway secret `MEETINGS_CALENDAR_SA_KEY` of meetings-api (step 5). Then delete the downloaded file. The key is in no repository,
   no template, no ticket, no chat; a password manager entry is allowed as the owner's backup, never as a file in the checkout.
   - Verify: the account's key list shows exactly one key with today's date; `ls` of your download folder no longer shows the file.
5. [ ] **Rotation every 90 days**: put the next rotation date in your calendar now. Rotation: create a second key, set the new base64
   value in Railway, redeploy meetings-api, observe a clean start, then delete the old key in the console.
   - Verify: after rotation the account's key list shows one key, meetings-api is healthy, and the smoke item "create and cancel" passes.

Rollback: `MEETINGS_CALENDAR=off`; to revoke access entirely, delete the key (and/or the delegation of step 3). Nothing else depends on it.

## 3. Domain-wide delegation in the Workspace Admin console (O2, R3)

Done by a Workspace super administrator in the Admin console (Security, Access and data control, API controls, Domain-wide delegation).
`welld.ch` and `welld.it` are the same Workspace, so **one** grant covers both domains; no second grant is needed, and no other domain
is ever added.

1. [ ] Grant exactly the pair the T1 spike chose ([plan § Risks, "Spike outcome, 2026-12-08"](plan.md#risks)) and nothing more:
   `https://www.googleapis.com/auth/calendar.events` and `https://www.googleapis.com/auth/calendar.events.freebusy`
   (`.owned` refuses the conditional patch the change path needs, so the wider events scope is used; the code only ever addresses the
   caller's `primary` calendar, so the confinement of the ADR is kept by code, not by the scope). If the spike's temporary grant of
   the other two scopes is still in place (step 6.1), reduce it to this pair now: changing scopes is an Admin console change, not only a deploy.
2. [ ] Add new API client: client id = the number from step 2.3, scopes = the comma-separated pair above, then authorise.
   - Verify: the delegation list shows exactly one entry for that client id with exactly the two scopes and no others (compare
     character by character with the table; a stray `calendar` or `calendar.readonly` scope is a defect, remove it).
3. [ ] Do **not** set `MEETINGS_CALENDAR_SCOPES` on meetings-api: unset means the default pair in `src/lib/env.ts`, which T60 set to the
   pair of step 3.1. Set it only if a later change of the grant needs another of the four known scopes (comma separated). The code
   refuses at startup any scope outside the four it knows, and with `on` it needs one events scope and one free/busy scope.
   - Verify: with `MEETINGS_CALENDAR=on` and the variable unset, meetings-api starts and asks Google for exactly the two scopes of step
     3.1; an unknown scope in the variable makes it exit 1 naming the variable, not its value.

Rollback: remove the client id entry in the Admin console (immediate; every calendar call then maps to `not_available`), and set
`MEETINGS_CALENDAR=off`.

## 4. Webhook domain verification: not needed per the spike, kept as a fallback (R2)

**Outcome of the spike (2026-12-08, [plan § Risks](plan.md#risks)): not needed.** Google registered the watch channel on
`meetings-api.operai.welld.io` with no domain verification error, under both events scopes. Skip this step. Actual push delivery to the
host cannot be observed before the receiving route is deployed; it is checked in the T63 smoke (the push latency item). Do the steps
below only if T63 shows that pushes do not arrive and Google reports a domain verification problem.

Google pushes changes to `https://meetings-api.operai.welld.io/google/calendar/v1/notifications`. It may refuse a channel on a host whose
domain is not verified for the Cloud project.

1. [ ] If a domain verification error is reported for `meetings-api.operai.welld.io` (the spike reported none): verify the domain `operai.welld.io` (or the
   host, as Google offers) in Google Search Console, with the account that is an owner of the Cloud project, then add the verified
   domain under the Cloud project's "Domain verification" (APIs and Services, Domain verification, the "Add domain" page). The
   DNS TXT record Google gives you is added by whoever manages the `welld.io` DNS zone. No new domain or service is created.
2. [ ] Re-run the watch part of the spike (step 6.2).
   - Verify: the spike records a registered channel and a push delivery to the host (the matrix row `watch` passes).
3. [ ] If push cannot be made to work, do not block: reconciliation every 20 minutes alone still meets AC-5.7 (changes made in Google
   are applied within the hour), but not AC-5.1 to AC-5.4 (prompt pushes). Record that in the plan note and decide with the owner.

Rollback: remove the DNS TXT record and the domain from Search Console; `MEETINGS_CALENDAR=off`.

## 5. Railway variables and the auth `SERVICE_CLIENTS` change

Set on **meetings-api** (the names below are the contract of `tools/env-doctor/templates/production/meetings-api.env` and
`meetings-api/src/lib/env.ts`). Values marked placeholder are never written to a file.

1. [ ] Set the secret directly on the meetings-api service (not as a shared variable, not in the template):
   `MEETINGS_CALENDAR_SA_KEY=<set in Railway>` (base64 of the JSON key from step 2.4). Do it while `MEETINGS_CALENDAR` is still `off`.
2. [ ] Check the committed variables are present with these values (they come from the template; set any that are missing):
   - `MEETINGS_CALENDAR=off` (stays `off` until step 7)
   - `MEETINGS_CALENDAR_PROVIDER=real` (`fake` is refused in production)
   - `MEETINGS_CALENDAR_DOMAINS=welld.ch,welld.it`
   - `MEETINGS_CALENDAR_WEBHOOK_URL=https://meetings-api.operai.welld.io/google/calendar/v1/notifications`
   - `MEETINGS_CALENDAR_WEBHOOK_HOSTS=meetings-api.operai.welld.io`
   - `SUITE_PUBLIC_URL=https://operai.welld.io`
   - `ACTIVITIES_API_URL=http://${{activities-api.RAILWAY_PRIVATE_DOMAIN}}:${{activities-api.PORT}}`
   - `MEETINGS_CALENDAR_SCOPES` unset (the default is the spike's pair, step 3.1)
   - `MEETINGS_TEST_HOSTS` NOT set (refused in production)
   - Verify: Railway Variables tab of meetings-api lists these names; `mise run env:doctor` passes against the template.
3. [ ] **Only after the new auth (step 1.1) is live**: edit auth's `SERVICE_CLIENTS` so the `meetings-api` entry reads scope
   `notifications.push host-notices.send users.status.read task-meetings.write` (the secret reference
   `${{shared.MEETINGS_SERVICE_CLIENT_SECRET}}` is unchanged; no other client is touched). auth refuses to start with a scope it does not
   know, which is why this waits for the new auth; redeploy auth afterwards.
   - Verify: auth is healthy after the redeploy; in the Variables tab the shared reference inside the JSON resolved; meetings-api's log
     shows no `users.status.read` or `task-meetings.write` token refusal once `on` (step 7). Credentials already minted expire within 5 minutes.
4. [ ] Redeploy meetings-api (variables apply on restart).
   - Verify: healthcheck green with `MEETINGS_CALENDAR=off`. (With `on`, a missing required variable makes it exit 1 naming the variable.)

Rollback: unset `MEETINGS_CALENDAR_SA_KEY` only together with `MEETINGS_CALENDAR=off` (never leave `on` without the key); revert the
`meetings-api` scope string in `SERVICE_CLIENTS` to `notifications.push host-notices.send` and redeploy auth (the deployed code
tolerates the narrower set while `off`).

## 6. The T1 spike and the T63 smoke test, with the real Workspace

### 6.1 Prerequisites (owner)

- Steps 2 and 3 are done; for the spike all four candidate scopes were granted temporarily (the spike runs each method under each
  scope), and the grant is reduced to the final pair of step 3.1 afterwards.
- A **test user** in the Workspace (not a person's account), and a second test or colleague account for free/busy and invitation answers.
- The key is provided to the script through the process environment only, from your password manager, never on a command line,
  in a file of the checkout or in shell history.

### 6.2 T1 spike (R1, R2)

1. [ ] Run `meetings-api/scripts/spike-google-calendar.ts` as the test user (its header documents the exact invocation and variables).
   It runs every Calendar method the plan uses: `events.insert` (with `conferenceData.createRequest`), `patch`, `delete`, `get`,
   `list` (syncToken and the 410 case), `watch`, `channels.stop`, and `freebusy.query` (a colleague), each under {`calendar.events.owned`,
   `calendar.events`} and {`calendar.events.freebusy`, `calendar.freebusy`}.
   - Verify: the rendered method/scope matrix is filled with pass or fail per cell; the scrubbed recordings are written under
     `meetings-api/test-fixtures/google-calendar/recorded/` (the scrubber removes every email, summary, token and id other than the
     test event's; review the files for anything left before committing them).
2. [ ] The `watch` row registers a channel on `meetings-api.operai.welld.io`. Observe push delivery to the host, or the verification
   error that step 4 resolves.
   - Verify: matrix row `watch` passes and a notification arrives (or step 4 is done and the row is re-run).
3. [x] Choose the pair: the preferred pair if every method passes under it; otherwise the fallback for the failing group. Write it, dated,
   as the plan note under § Risks R1/R2 (via the orchestrator; T1's touch list). Then T60 adopts the recordings and sets the default
   `MEETINGS_CALENDAR_SCOPES`; T60 also names the pair in this file.
   **Done 2026-12-08** ([plan § Risks, "Spike outcome, 2026-12-08"](plan.md#risks)): `calendar.events` + `calendar.events.freebusy`; T60
   adopted the recordings and made the pair the default.
   - Verify: the plan note exists and the scope pair in step 3.1 of this runbook equals it. Reduce the Admin console grant to exactly that pair.

Rollback: delete the spike's test events and stop its channels (`channels.stop`; the script does so on exit); remove the temporary
extra scopes from the delegation.

### 6.3 T63 smoke test M (real Workspace, before `on`)

Run it where the owner decides: temporarily `MEETINGS_CALENDAR=on` is allowed **only** if the owner decides to smoke in
production with test users and a test meeting; otherwise smoke on a separate environment. Either way the go in step 7 is given only
after this passes.

1. [ ] Work through checklist **M** (plan.md § Test strategy, level M; recorded in `specs/20261126-meeting-scheduling/qe-manual.md`):
   online and in-person with an external address, Meet link present, move and cancel from a phone, answer from another account, push
   latency, cancel and delete from Operai, a colleague's availability, the Calendar page, the scopes actually granted, deactivation
   of a test user (R5, step 8).
   - Verify: `qe-manual.md` records, dated, a pass per M item, the observed push latency (at most 5 minutes) and the granted scopes
     (equal to step 3.1), and your written go for `MEETINGS_CALENDAR=on`.

Rollback: cancel the test events from Operai (or in the test user's calendar), and `MEETINGS_CALENDAR=off`.

## 7. Switch `MEETINGS_CALENDAR=on`, release the UIs, and switch it off again

Preconditions (all must hold; check them in order): steps 1 to 5 done; T60 adopted (default scopes equal the spike's pair); T62 owasp
verdict PASS; T63 passed with your go recorded.

1. [ ] Set `MEETINGS_CALENDAR=on` on meetings-api in Railway (a Railway variable change; never edit the template, which stays `off`), redeploy.
   - Verify: healthcheck green; the deploy log shows the service started (a missing required variable would exit 1 naming it); the
     `calendar_reconcile` and `calendar_channels` jobs appear in the job log within 20 minutes; a test schedule from the test user creates
     an event and a channel exists.
2. [ ] Release the UIs in this order: meetings-ui, crm-ui, projects-ui, shell, operai-ui.
   - Verify: the "Schedule meeting" action appears on a deal and a task; scheduling a test meeting end to end works.

**Rollback (switch it off again).** Set `MEETINGS_CALENDAR=off` on meetings-api and redeploy: scheduling answers `calendar_not_available`,
the webhook and the jobs stop acting on Google, existing meetings and their data stay (an event already in Google stays there and is
not touched). To also stop pushes for good, stop the active channels first (or let them expire, at most about a week) and, if the key
may be compromised, delete it (step 2) and remove the delegation (step 3). The UIs tolerate `off`; no UI rollback is required.
- Verify: scheduling a meeting now answers the not-available message; `GET` of the notifications route still answers 204.

## 8. Deactivating a person (R5)

Impersonation fails for a suspended or deleted Workspace account, so Operai can no longer cancel that person's events.
Order, every time somebody leaves:

1. [ ] **Deactivate the person in Operai first** (auth user deactivation).
2. [ ] Wait for the next `calendar_deactivation` run (every 20 minutes) and check that their future scheduled meetings are cancelled
   (the log shows the closed outcome; the events are gone from invitees' calendars).
   - Verify: the person's future scheduled meetings show as cancelled in Operai and the Google events are cancelled.
3. [ ] **Then suspend (or delete) the account in the Workspace Admin console.**

If the Workspace account was suspended first: the cancellation cannot be done by Operai; it is logged for the admin (PA-2), and an admin
cancels those events by hand in Google. Nothing else is needed.

Rollback: reactivating the person in Operai does not restore cancelled events; schedule again.

## Done when (for the owner)

Both domains are covered by one delegation entry with exactly the chosen pair; the key exists in Railway only; `qe-manual.md` holds the
dated M pass and your go; `MEETINGS_CALENDAR=on` is a Railway setting, and the next key rotation date is in your calendar.
