# Secret scan over the whole history, classified (2026-12-28)

Scan: betterleaks 1.9.0, the gates' `betterleaks.toml`, every commit reachable from `8652ba16`, with the
repository's `.betterleaksignore`. 41 findings, all in commits before `a7182369` and on `origin/main`; none from this
feature. Classified by the orchestrator, from the flagged line at its own commit. No value is repeated here.

| Findings | Where | What they are |
|---|---|---|
| 12 | `compose.yaml` (5), `mise.toml` (6), `.github/workflows/letterhead-api.yml` (1) | the public defaults of the local Postgres and MinIO, mostly as the fallback of a variable |
| 5 | `meetings-api/src/calendar/*.test.ts` | UUIDs used as idempotency keys in tests |
| 2 | `tools/env-doctor/check.test.ts` | a key whose decoded text says it is synthetic |
| 16 | tests of accounting-api, auth, estimai-api, letterhead-api, meetings-api, notify-api, refund-api | made-up user and password in an address, for a local or refused host |
| 6 | four older reports under `specs/` | the same made-up addresses, quoted |

No real credential among them. The scan is still red over the whole history: these findings need allowlisting before a CI
quality workflow is wired. That is separate work, not this feature's.
