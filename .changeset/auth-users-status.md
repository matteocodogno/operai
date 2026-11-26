---
"@operai/auth": minor
---

Adds `POST /system/users/status`, a status-only service read (`active`, `deleted` or `unknown` for 1 to 100 user ids; no name, no email) for meetings-api, so a deactivated person's scheduled meetings can be cancelled. The service scopes `users.status.read` and `task-meetings.write` are now known, and meetings-api's documented client holds both.
