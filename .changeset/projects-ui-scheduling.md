---
"@operai/projects-ui": minor
---

A project task shows one "Scheduled meeting: <date-time>" line per meeting scheduled from it, on the project page and in My tasks, with a Cancelled badge; the meeting's title shows as a link only to a reader who can open it (the title is asked of meetings-api in one batched lookup per list), anyone else sees the date-time alone. Next to "Start a meeting", holders of `meetings:access` get "Schedule meeting" on a project task, which opens Meetings' schedule page with the project as host and the task as origin.
