---
"@operai/refund-api": patch
---

Deleting a draft that was submitted and withdrawn answers 409 ("prior submission history") again instead of 500: newer Postgres reports the refused `ON DELETE RESTRICT` as SQLSTATE 23001, which Prisma's pg adapter does not map to P2003, so the refusal is now recognised in both shapes (`lib/dbErrors.ts`).
