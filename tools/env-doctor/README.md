# env-doctor

Validate the Operai suite's **cross-service** environment contract for a target
environment **before** you deploy — replacing the "deploy → prod 401/503/CORS →
bisect" loop with a red ✗ and a one-line fix.

```bash
mise run env:doctor -- --env production            # check the committed templates (offline, CI-safe)
mise run env:doctor -- --env production --resolve  # also resolve ${OP:…} secrets via `op read`
mise run env:doctor -- --env production --live      # check the ACTUAL deployed values on Railway
mise run env:doctor -- --env local                 # check this machine's services (dotenv file + direnv)
```

A bare `mise run env:doctor` checks the **production templates**, not your machine.

## Where values come from (source precedence)

1. **`--dir <path>`** — one pre-resolved `<service>.env` (plain `KEY=VALUE`) per
   service. You produce them however you like; the doctor just checks them.
2. **`templates/<env>/`** — committed per-environment templates (**the default**,
   no flag needed). This is Phase 2: one command, nothing to hand-assemble.
3. **local** (`--env local`, no templates for that name) — each service as it
   starts on this machine: its dotenv file, overlaid with the environment
   **direnv** resolves for it. A service's `.envrc` exports variables its
   dotenv file does not hold (e.g. `DATABASE_URL`, built from `POSTGRES_*`), so
   reading the file alone would report them missing. When `direnv` is installed
   and the service has an `.envrc`, the doctor runs `direnv exec <service> env -0`
   (20 s timeout), parses stdout in memory and never prints it. `direnv exec`
   hands its child the caller's *whole* environment, so the doctor first takes
   the shell's own baseline (`env -0`, once per run) and keeps only what the
   `.envrc` contributes: keys the shell does not hold, or holds with a different
   value. A variable exported in your shell therefore cannot make a service look
   configured; it is reported missing unless the file or the `.envrc` provides
   it (1Password references in the `.envrc` resolve exactly as before, since
   direnv still runs with your untouched environment). Known limit: an `.envrc`
   value byte-identical to the same variable in your shell is not told apart
   and is dropped, which can only produce a false "missing", never hide one.
   If the baseline cannot be read the service falls back to its file with a
   warning rather than trusting the unfiltered environment. If the direnv run fails
   (direnv not allowed, 1Password locked, timeout) it falls back to the file and
   emits one warning naming the service and the reason (classified from the exit
   status; raw direnv output is never echoed). With no direnv, or no `.envrc`,
   it falls back to the file silently. CI never runs direnv: it checks templates.

## The templates (`templates/production/*.env`)

Each template is the exact env you set on that service, and doubles as the source
of truth behind `infra/README.md § Variable reference`. Four value shapes, each
checked differently:

| Shape | Example | How the doctor treats it |
|---|---|---|
| **literal** (public identity / browser-facing URL) | `AUTH_ISSUER=https://auth.operai.welld.io` | fully CHECKED (https, public, consistent, CORS) |
| **`${{railway.ref}}`** (internal DNS / shared var) | `AUTH_JWKS_URL=http://${{auth.RAILWAY_PRIVATE_DOMAIN}}:${{auth.PORT}}/auth/jwks` | shape-checked; value deferred (Railway resolves it, drift-proof) |
| **`${OP:vault/item/field}`** (1Password secret) | `BETTER_AUTH_SECRET=${OP:Employee/Paperclip - BETTER_AUTH_SECRET/password}` | left verbatim offline; `--resolve` expands it via `op read` |
| **`${{shared.X}}`** (suite-wide constant/secret) | `AUTH_AUDIENCE=${{shared.AUTH_AUDIENCE}}` | identity is drift-proof by construction; a stray literal alongside it WARNs |

The `${OP:…}` spelling is deliberately **not** a literal `op://…`, so committed
template files never trip the secret scanner's 1password-reference rule. `--resolve` resolves
each `${OP:path}` one reference at a time via `op read` (the assembled op-scheme
reference — the same call `.envrc` uses) — **not** `op inject`, whose own
`{{ }}` template language collides
with Railway's `${{railway.refs}}`. Resolved values are held in memory, never
written to disk.

**Offline (default) is still a real check:** every literal (URLs, origins,
audience, issuer, CORS) is validated, and identical `${{shared.X}}` / `${OP:…}`
strings across services still prove the shared var references the same thing.
`--resolve` adds one guarantee on top: the 1Password items actually **exist** and
are non-empty (catches a typo'd vault path / an unpopulated prod vault).

## `--live` — checking what's actually deployed (Phase 3)

Templates catch *authoring* mistakes; they trust that what you committed is what
you deployed. `--live` closes that gap — it pulls each backend's real variables
from Railway (`railway variable list --service <svc> --environment <env> --json`)
and does two things:

1. **Runs the same cross-service invariants on the live values** — an audience
   drift or a `localhost` that only exists in the dashboard is caught here.
2. **Diffs the deployed public literals against the committed template** — e.g.
   "the dashboard's `AUTH_ISSUER` no longer matches the contract". Railway refs
   and `${OP:…}`/secret vars are skipped (no comparable literal); extra
   Railway-injected keys are ignored.

Requirements: the `railway` CLI **logged in** (`railway login`) with the project
**linked** (`railway link`), or a `RAILWAY_TOKEN` in CI. The environment name
(`production`/`preview`) is passed straight to `--environment`.

> **Why the doctor passes `--project` itself.** Railway CLI 5.30.1 can report
> `railway link` as succeeding — and write a perfectly correct
> `~/.railway/config.json` — while every subsequent command still fails with
> `Project not found`. Following the CLI's own instructions then loops forever.
> So `linkedProjectId()` (`live.ts`) reads the project id the CLI just wrote and
> forwards it explicitly:
>
> 1. `RAILWAY_PROJECT_ID` if set (CI, alongside `RAILWAY_TOKEN`; also the manual
>    override) — **ignored if it still looks like an unexpanded `${…}`
>    placeholder**, which the repo's root `.envrc` can cache when its `op read`
>    doesn't resolve;
> 2. otherwise the `projects` map in `~/.railway/config.json`, matched against
>    the cwd or its nearest ancestor;
> 3. otherwise nothing — the CLI's own resolution is left to try.
>
> Only the `projects` map is read. That file also holds your access/refresh
> tokens; they are never read, logged, or forwarded.

**Secrets never leak.** `railway … --json` prints raw values; the doctor holds
them only in memory, never writes them to disk, and never echoes the raw output.
Any value that reaches a finding is run through `showValue()` — secret-typed vars
(`manifest.ts` `SECRET_VARS`: tokens, `DATABASE_URL`, OAuth/JWT/Resend/S3 creds)
become a `sha256:xxxx` fingerprint, so a drift is still visible (two different
fingerprints) without exposing the secret. Any other URL is shown without its
userinfo (`user:pass@`), query string and fragment, with a fingerprint of the
original appended so a change in the stripped part stays visible; a value that
fails URL parsing is shown as a fingerprint only, since it may still hold a
credential.

## CI gate

`.github/workflows/env-doctor.yml` runs on PRs touching `tools/env-doctor/**` or
`infra/**`:

- **offline job (active, no secrets):** `bun test tools/env-doctor/` + the
  offline template check — fails the PR if the committed contract is broken.
- **live job (commented opt-in):** the `--live` diff against deployed values.
  Uncomment it and add a `RAILWAY_TOKEN` repo secret to gate a pre-deploy /
  manual-dispatch context. It's off by default because it needs a secret and
  hits real infrastructure.

## What it checks

Per-service (Layer A): required keys present (the criticals + invariant inputs;
the authoritative per-service schema stays each service's own `src/lib/env.ts`,
run at startup).

Cross-service invariants (Layer B) — the ones no single schema can see:

| Invariant | Bug it catches |
|---|---|
| `AUTH_AUDIENCE` identical across all five backends | suite-wide 401 on drift |
| `AUTH_ISSUER` == auth's `BETTER_AUTH_URL` (all resource servers) | token `iss` mismatch |
| Internal URLs (`AUTH_JWKS_URL`, `AUTH_BASE_URL`, `NOTIFY_INTERNAL_URL`) are `http://` + `*.railway.internal` (prod) + port == the **target's** `PORT` | `AUTH_BASE_URL=localhost` → 503; notify `:8081` vs `:8080` |
| Public URLs (`AUTH_ISSUER`, `BETTER_AUTH_URL`, `UI_HOME_URL`, `REFUND_APP_BASE_URL`) are `https://` public — never localhost/`.railway.internal` in prod | the `iss`-internal trap |
| `ALLOWED_ORIGINS` ⊇ every frontend origin the backend serves (CORS) | admin-ui origin missing on refund-api → CORS |

Added with specs/20261006-hardware-inventory (service tokens, `inventory-api`):

| Invariant | Bug it catches |
|---|---|
| `SERVICE_AUDIENCE` identical across `auth` + `notify-api` | service tokens rejected by notify-api (the push silently 401s) |
| `SERVICE_AUDIENCE` != `AUTH_AUDIENCE` on the same service (also when both are the same `${{shared.X}}` reference) | a service token valid on user routes / a user JWT valid on `/system/notifications` (both services exit at startup) |
| Each caller's (`inventory-api`, `estimai-api`, `refund-api`) `SERVICE_CLIENT_ID` is a key of `auth`'s `SERVICE_CLIENTS` JSON, the entry's secret equals its `SERVICE_CLIENT_SECRET`, the entry's scopes equal exactly the caller's required set (`notifications.push`; plus `emails.send` for `refund-api` and `inventory-api`) — a missing OR an extra scope fails; id/secret shapes valid | token endpoint answers 401, or a client holds a capability it does not need |
| No backend may hold `NOTIFY_INTERNAL_TOKEN` (flagged by NAME on all five, even with an empty value; the value is never shown) — specs/20261013-notify-service-credentials / ADR 20261013-all-notify-callers-scoped-credentials-shared-token-retired | the retired shared notify token left on a service; pinned in code by `retiredToken.test.ts`, which also asserts the name appears in no service's `src/` |
| `meetings-api` requires the Google Cloud variables (`MEETINGS_SPEECH_LOCATION`, `MEETINGS_VERTEX_LOCATION`, `MEETINGS_VERTEX_MODEL_ID`, `MEETINGS_GCP_PROJECT_ID`, `MEETINGS_GCP_SERVICE_ACCOUNT_KEY`, `MEETINGS_GCS_TRANSIENT_BUCKET`), and must not hold the seven retired Azure/Bedrock/AWS names (`AZURE_SPEECH_REGION/KEY/ENDPOINT`, `BEDROCK_REGION/MODEL_ID`, `MEETINGS_AWS_ACCESS_KEY_ID/SECRET_ACCESS_KEY`), flagged by NAME even when empty; `MEETINGS_GCP_SERVICE_ACCOUNT_KEY` is a secret, never printed — specs/20261104-meetings plan G-7 / ADR 20261105-meetings-ai-providers-google-cloud-eu | a stray Azure or AWS credential left on the service, or the service starting without its Google configuration (it exits at startup) |
| `*_S3_ENDPOINT` host vs `*_S3_EU_ENDPOINT_HOSTS` (non-AWS) or an EU region (AWS), for `refund-api` and `inventory-api` | service refuses to start (data residency) |
| `SERVICE_AUDIENCE` (auth, notify-api) and `SERVICE_CLIENTS` (auth) are required keys | `SERVICE_CLIENTS` is optional in `env.ts`, but unset silently leaves every caller without a credential |

Added with specs/20261112-time-tracking (`hours-api`, ADR 20261112-hours-api-time-entries-own-service-hours-catalog, 20261112-time-bookability-asked-of-owners-meeting-hosts-system-route, 20261112-hours-ui-ungated-remote; `hours-api` is a Railway backend, `hours-ui` a Vercel frontend with origin `https://hours.operai.welld.io`, local `:5184`):

| Invariant | Bug it catches |
|---|---|
| `hours-api` requires every variable its own `src/lib/env.ts` requires at start: `DATABASE_URL`, `ALLOWED_ORIGINS`, `AUTH_ISSUER`, `AUTH_JWKS_URL`, `AUTH_BASE_URL`, `AUTH_AUDIENCE`, the four owner URLs (`PROJECTS_API_URL`, `CRM_API_URL`, `ACTIVITIES_API_URL`, `MEETINGS_API_URL`), `SERVICE_CLIENT_ID`, `SERVICE_CLIENT_SECRET`, `SERVICE_AUDIENCE`, `PORT` (nothing optional, so a missing one is a start failure, here a red ✗) | the service exiting at start on a deploy that never set one of them |
| `hours-api` joins `AUTH_AUDIENCE` (identical across backends) and `AUTH_ISSUER` (== auth's `BETTER_AUTH_URL`, public `https://`) like every resource server; `AUTH_JWKS_URL`, `AUTH_BASE_URL` and the four owner URLs are `http://` + `*.railway.internal` (prod) + the **target's** `PORT` (auth 3001, projects-api 8086, crm-api 8084, activities-api 8087, meetings-api 8085) | a public or wrong-port owner URL (every booking answers 503 `host_unavailable`), a token `aud`/`iss` mismatch |
| `hours-api` `ALLOWED_ORIGINS` ⊇ the shell's origin (hours-ui, its Settings tab with the time lists included, runs inside it; specs/20261112-time-tracking D51) | CORS failure on My hours or on its Settings tab |
| `SERVICE_AUDIENCE` identical across `auth`, `notify-api`, `crm-api`, `estimai-api`, `projects-api`, `activities-api`, **`meetings-api` and `hours-api`**, and different from `AUTH_AUDIENCE` on `meetings-api` and `hours-api` (both exit at start on an equal pair). Required on `hours-api` in every environment; on `meetings-api` **in production only** (its `env.ts` keeps it optional on purpose: unset, `GET /system/meetings/hosts` answers 401 to everyone and a service that holds recordings still starts) | hours-api's service JWT rejected by meetings-api (every deal-filtered read refused 503, by-deal totals that cannot name a meeting's deal), or a user JWT accepted on a system route |
| `hours-api`'s `SERVICE_CLIENT_ID` is a key of `auth`'s `SERVICE_CLIENTS`, the secrets match, and the entry holds **exactly** `meetings.hosts.read` — no `notifications.push` (it sends nothing), no scope of another owner (every other owner is asked as the caller with the forwarded JWT, never with a service credential) | the token endpoint answering 401 to hours-api, or a client holding a capability it does not need |
| No `NOTIFY_INTERNAL_TOKEN` on `hours-api` (the retired-token rule covers every backend) | the retired shared token reappearing on a new service |

`hours-api` has no notify, storage or AI variable, so none is required or checked for it. The
production order matters (plan R7, `infra/README.md` § Time tracking): add the `hours-api` entry to
production `SERVICE_CLIENTS` only **after** the auth that knows `meetings.hosts.read` is live — an
unknown scope stops auth (ADR 20261108-crm-pushes-deal-links-to-estimai). The doctor checks the contract, not the order.

Added with specs/20261112-meeting-hours (`meetings-api` also posts a meeting's hours facts to `hours-api`, which records the automatic entries from them; ADR 20261124-meeting-hours-facts-pushed-by-their-owner-as-a-versioned-state-built-at-send-time-through-an-until-delivered-outbox-and-applied-by-hours-api-only-when-not-older; no new service and no new secret):

| Invariant | Bug it catches |
|---|---|
| `meetings-api`'s `HOURS_API_URL` is an internal URL like every other call: `http://` + `*.railway.internal` (production) + the **target's** `PORT` (hours-api 8090); a Railway `${{hours-api.…}}` reference is accepted as self-consistent. Its own `env.ts` requires it with `NODE_ENV=production` and defaults it to `http://localhost:8090` elsewhere, so the doctor requires it for production and preview only (`PRODUCTION_REQUIRED_KEYS`), never for `--env local` | a missing value (meetings-api exits at start in production, or, were it optional, no meeting would ever give anyone an automatic entry), a public hours-api URL (the service token would travel over the public domain) or a wrong port (every notice fails and the entries stay late) |
| `meetings-api`'s `SERVICE_CLIENTS` entry holds **exactly** `notifications.push host-notices.send users.status.read task-meetings.write meeting-hours-notices.send`, in `auth`'s template and live: a missing OR an extra scope fails, and the same exact-set rule fails any other listed client (`crm-api`, `hours-api`, …) that holds `meeting-hours-notices.send` | notices answered 401 by hours-api (the scope missing: meetings-api keeps them and retries every 30 minutes until it is added), or a second client able to write automatic entries |
| `SERVICE_AUDIENCE` (the existing rule: byte-identical across `auth`, `notify-api`, `crm-api`, `estimai-api`, `projects-api`, `activities-api`, `meetings-api` and `hours-api`, and different from `AUTH_AUDIENCE` on `meetings-api` and `hours-api`) is now also what `hours-api` **verifies**, on `POST /system/meeting-hours/v1/notices` (scope `meeting-hours-notices.send`, `sub` `system:meetings-api`). No new check: the rule already covers it | hours-api answering one 401 to every notice of meetings-api |

`hours-api` gains no variable. The production order matters here as it did for `meetings.hosts.read` (`infra/README.md` § Meeting hours release): add
`meeting-hours-notices.send` to the `meetings-api` entry of production `SERVICE_CLIENTS` only **after** the auth that knows it is live, and set
`HOURS_API_URL` on `meetings-api` **before** its release deploys. The doctor checks the contract, not the order.

Added with specs/20261221-service-desk-portal (the guests' portal: `desk-portal`, a standalone Vercel frontend at `https://desk.operai.welld.io`, local `:5190`, never a remote of the shell and in no `CORS_REQUIREMENTS`):

| Invariant | Bug it catches |
|---|---|
| `DESK_PORTAL_URL` identical in `projects-api` and `notify-api`, and exactly the portal's origin (no path, no final slash). `notify-api`'s own `env.ts` is looser than `projects-api`'s, so the rule is applied to both | a portal every request of which the browser refuses; guest emails linking somewhere else; `projects-api` refusing to start |
| Production and preview require `ACTIVITIES_INTERNAL_URL`, `DESK_PORTAL_URL` and `DESK_CODE_PEPPER` on `projects-api`, and `DESK_PORTAL_URL` on `notify-api` | `projects-api` exiting at start; every guest email skipped |
| `projects-api`'s `SERVICE_CLIENTS` entry also holds `emails.send` and `desk-tickets.write` (eight scopes, exactly) | the ticket routes of the portal answering `desk_unconfigured`, access emails and sign-in codes never leaving |
| The portal's origin is in no backend's `ALLOWED_ORIGINS` | the suite's CORS (and, on `auth`, its trusted origins) opened to an outsider's page |
| `ACTIVITIES_INTERNAL_URL` on `projects-api`: `http://` + `*.railway.internal` (production) + `activities-api`'s `PORT` | guest tickets failing, or the service token leaving the private network |
| `DESK_CODE_PEPPER`, when its value can be read: standard base64 of at least 32 bytes; a secret, never printed | `projects-api` exiting at start |
| `ENABLE_TEST_AUTH` off on `projects-api` in production | `projects-api` exiting at start (`POST /test/desk-session` signs a guest in without a code) |
| `desk-portal`'s `VITE_PROJECTS_API_URL` public `https://` without a path; `VITE_PRIVACY_NOTICE_URL`, when set, public `https://` and no `.invalid` host | the portal's build failing |

`VITE_PRIVACY_NOTICE_URL` is not a required key: management gives the address, and until then the portal's production build is the guard. The doctor cannot see bucket CORS, the Vercel project, DNS or the deploy order: `infra/README.md` § Service desk portal release.

What it cannot express: two *different* `${{shared.X}}` references (e.g. `SERVICE_AUDIENCE`
vs `AUTH_AUDIENCE`) or a reference vs a literal cannot be compared offline — that is a
warning for the secret match and silent for the distinctness check; use `--dir` with resolved
files or `--live` to compare real values. `SERVICE_CLIENTS` that is wholly a reference (not
JSON) is deferred. The inventory bucket name and the S3 credentials are set directly on
Railway and are not in the template, so their presence is not checked (the service's own
`env.ts` exits at startup). Bucket CORS and the shell CSP are not env state. Secret values
are never printed: findings carry names, lengths and yes/no outcomes only, and
`SERVICE_CLIENTS`, `SERVICE_CLIENT_SECRET` and `INVENTORY_S3_*` credentials are in
`SECRET_VARS` so `--live` redacts them.

A Railway `${{svc.…}}` reference is accepted as self-consistent (Railway resolves
it, so it can't drift). A secret reference (`op://…`/`${OP:…}`) that survives a
run you asked to be **resolved** (`--dir`, or `--resolve`) is a **warning**.

## Extending it

Everything lives in `manifest.ts` — the machine-checked contract. Add a shared
var, a CORS requirement, a frontend origin, etc. there; `check.ts` enforces it,
`check.test.ts` proves it, and `resolve.test.ts` re-runs the shipped templates
through the doctor so a bad template edit fails offline. Confirm the
`ORIGINS.production` domains (placeholders marked `null` make that CORS check
WARN, not ERROR).

## Files

| File | Role |
|---|---|
| `manifest.ts` | the contract (shared/internal/public/secret vars, CORS, origins, ref predicates) |
| `check.ts` | pure checker over a resolved suite → findings (+ secret redaction) |
| `resolve.ts` | Phase 2 — load `templates/<env>/`, optional in-memory `op read` |
| `live.ts` | Phase 3 — pull deployed vars from Railway + literal-drift diff |
| `local.ts` | local check — the dotenv file overlaid with the `direnv exec` environment (in memory) |
| `parse.ts` | shared `KEY=VALUE` parser |
| `index.ts` | CLI (source selection, `--resolve`, `--live`, colored output) |
| `templates/<env>/*.env` | the committed per-env contract |
| `*.test.ts` | `bun test tools/env-doctor/` |

## Roadmap

- **Phase 1 (done):** the checker + manifest + CLI, offline.
- **Phase 2 (done):** committed per-env templates + one-command run, resolving
  `${OP:…}` secrets through `op read` in memory (`--resolve`).
- **Phase 3 (done):** `--live` diffs the deployed Railway values against the
  contract (with secret redaction) + a PR CI gate. Vercel frontends aren't pulled
  yet — the doctor has no frontend-env invariants, so it would be inert; add
  frontend checks to the manifest first, then a `vercel env`-backed loader.
