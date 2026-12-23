---
"@operai/inventory-api": patch
---

Assignment reminders are now delivered at least once and never twice for the same turn: each push carries the idempotency key `reminder:<assignment>:<turn>`, an attempt in flight holds a short lease and the reminder is recorded as sent only after notify-api took it (a crash or a failed history write leads to a retry, not a lost or doubled reminder), and automatic retries of a failing assignment back off from 15 minutes to every 4 hours. The append-only tables now also refuse TRUNCATE, office changes are recorded in an append-only `office_change` table, and `exceljs` (used only by the one-off register import script) moved to dev dependencies. Run `prisma migrate deploy` with this release; the `inventory-api` entry of auth's `SERVICE_CLIENTS` needs the `emails.send` scope.
