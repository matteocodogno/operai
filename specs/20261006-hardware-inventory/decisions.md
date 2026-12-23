# Agent decisions: hardware inventory

Decisions agents made for the owner, recorded from the 2026-12-23 fix round (after the official eval FAIL 62.4). Disagree with one? It is drift: amend the spec or plan and re-sync, don't edit the code quietly.

- reinterpretation: the reminder claim is a lease that expires (`reminderClaimedAt`, 5 min); the clock, count and history move in one transaction only after notify-api took the push — why: the old claim moved the clock before the push, so a crash recorded a reminder as sent that never went out (AC-15.4) — where: `inventory-api/src/assignments/reminders.ts` (backend-dev)
- assumption: lease 5 min; back-off 15 min, 1 h, then every 4 h, reset on success — why: the push timeout is 5 s and the tick 15 min — where: `inventory-api/src/assignments/reminderClock.ts` (backend-dev)
- scope: the back-off counts automatic failures only; a refused forced send releases its lease and changes nothing else — why: the route's "nothing changed" 502 contract — where: `reminders.ts` (backend-dev, plan A6)
- assumption: test teardown disables the TRUNCATE guards per table inside its own transaction rather than a bypass in the trigger function — why: a production bypass would weaken the guard — where: `inventory-api/src/test-support/dbCleanup.ts` (backend-dev)
- scope: no `GET /offices/{id}/changes` read route; `office_change` is written, not yet shown — why: not required this round, and it needs a route-matrix row — where: `inventory-api/src/offices` (backend-dev)
- default: one `office_change` row per changed concern in one PATCH; a field sent with its current value writes none — where: `offices.routes.ts` (backend-dev, plan A6)
- assumption: the shown next automatic reminder is the later of the cadence time and the back-off's `reminderRetryAt`; an expired lease does not move it — why: AC-15.3 — where: `reminderClock.ts`, `assets/view.ts` (backend-dev)
- assumption: accepted risk R-11 — a push notify-api stores whose email fails counts as delivered, and a repeat of the turn's key never emails again, so that turn's email can be lost; within AC-15.4's boundary (delivery to the notification service) — where: plan A8 (architect)
