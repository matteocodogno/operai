---
"@operai/activities-api": minor
---

Adds `PUT`/`DELETE /system/v1/task-meetings/{meetingId}` for meetings-api (scope `task-meetings.write`), ordered by seq with a tombstone, and `scheduledMeetings: [{ meetingId, plannedStart, cancelled }]` on every task in every payload, by planned start and without a title.
