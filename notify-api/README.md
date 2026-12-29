# notify-api

The suite's notification backend: persistence, an SSE push stream authenticated by a short-lived
ticket (ADR 20260713-sse-stream-auth-short-lived-ticket/0009), an email channel via Resend (ADR 20260714-notify-api-email-channel-service-trust) and the internal `/system/*` routes
other services call. Bun + Hono + Prisma, port **8081**. Live API reference at
`http://localhost:8081/docs`. The service-wide conventions are in the repository's `AGENTS.md`;
this file records the service-to-service contract.

## The system routes

`POST /system/notifications` (scope `notifications.push`) and `POST /system/emails` (scope
`emails.send`) accept one credential: a 5-minute service JWT minted by `auth`
(`POST /system/service-token`, ADR 20261006-scoped-service-jwt-fourth-notify-caller/0049) with `aud = SERVICE_AUDIENCE`. Every failure answers the
same `401`. Each caller authenticates as itself (`sub = system:<client>`) and is **bound to the
origin apps it may raise** (`SERVICE_ORIGIN_BINDINGS` in `src/system/systemAuth.middleware.ts`); a
body naming another `originApp` is `403`, and a `system:*` caller with no binding may raise none.

| Caller (`sub`) | May raise `originApp` |
|---|---|
| `system:inventory-api` | `inventory` |
| `system:refund-api` | `refund` |
| `system:estimai-api` | `estimai` |
| `system:crm-api` | `crm` |
| `system:projects-api` | `projects` (specs/20261103-projects-handoff) |

### The `projects` origin (specs/20261103-projects-handoff, AC-4.3)

projects-api pushes **one notification** to a purchase order's ops-manager after a won deal is taken
into a project: severity `info`, English only, a title naming the project, a body naming the company
and asking for the project manager, and a link to `/projects/<projectId>`. It carries no contact data,
and it is best effort on the caller's side (a failure here never fails the take). notify-ui labels the
origin "Projects" / "Progetti" in the notification centre.

Adding an origin app is a code change in three places: the binding above, the `originApp` enum in
`src/notifications/notifications.schemas.ts` and notify-ui's labels.

### The service desk guest emails (specs/20261221-service-desk-portal)

Two templates of `POST /system/emails`, for a desk's guests, who are people outside Operai known only by an email address.

| `template` | `data` (closed: any other member is a 400) | Says |
|---|---|---|
| `desk_access` | `{ deskName, title? }` (1 to 200 characters) | the address was added to that desk, and how to sign in |
| `desk_sign_in_code` | `{ code, validMinutes, title? }` (8 digits; `10`) | the sign-in code and how long it is valid |

- **Caller:** `system:projects-api` only (403 `template_not_allowed` otherwise), with scope `emails.send`.
- **Addressed by `to` only** (a `recipientId` is a 400). For these two templates `to` is what a desk's list can hold: a
  local part of unquoted atoms (`r&d@client.example` included) and projects-api's domain rule. Every other template
  keeps its stricter email rule.
- English only, subject included, whatever the desk or the guest's language (D53).
- **`title`** (1 to 120 UTF-16 units) is the title guests see: it replaces the Operai name in the header and the footer,
  shown whole and escaped, and it is the **sender's name**. Without it all three say "Service desk WellD". Direction
  characters are left out of all three. It is written in no log line and no row.
- **The sender:** the address is always the one of `RESEND_FROM` (a name already there is dropped). The name loses
  control characters and line separators, and `"` `\` `<` `>` `@`, and an `=` that stands before a `?` (the start of
  an encoded word), are sent as their full-width twins, so no title can change the address or add a recipient or a
  header (`src/channels/senderName.ts`). If `RESEND_FROM` is not exactly one
  address it is used unchanged, without the name, with a log line that does not hold it. No other template and no other
  member of a body sets a sender name.
- The portal link is built from `DESK_PORTAL_URL`. A caller cannot send a URL.
- **Nothing about the guest is kept:** the delivery row's `to` is NULL, and a failed send is stored, answered and
  logged only as `send_failed`, because the provider's own text can quote the address.
- **Without `DESK_PORTAL_URL`:** 200 `{ "status": "skipped", "reason": "not_configured" }`, no row, nothing sent.
- Repeat protection is the route's `idempotencyKey`, which must never hold an address.

## Commands

```bash
bun install
bun run db:deploy     # applies the migrations to the database DATABASE_URL names
bun run dev           # http://localhost:8081
bun run typecheck
bun test
```

`direnv exec .` loads the environment, as for every backend (`cd notify-api && direnv exec . bun test`).
