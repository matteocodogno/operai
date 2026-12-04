---
"@operai/activities-api": minor
"@operai/crm-ui": minor
---

CRM Tasks: an "Only overdue" filter on the open and in-progress views. activities-api's `GET /tasks` takes `dueBefore=YYYY-MM-DD` (open tasks due before that day; 422 `due_before_not_for_done` with `status=done`).
