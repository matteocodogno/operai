---
"@operai/crm-ui": minor
---

A CRM task shows one "Scheduled meeting: <date-time>" line per meeting scheduled from it, in planned order, with a Cancelled badge; the meeting's title shows as a link only to a reader who can open it (the title is asked of meetings-api in one batched lookup per list), anyone else sees the date-time alone. Holders of `meetings:access` get "Schedule meeting" as the first action of a task that has a parent (its deal, else its company), which opens Meetings' schedule page with that parent as host and the task as origin.
