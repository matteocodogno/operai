---
"@operai/meetings-api": minor
---

Calendar scheduling is configured by environment and ships dark: `MEETINGS_CALENDAR` (`off` by default and in the production template), `MEETINGS_CALENDAR_PROVIDER` (`fake` refused in production), `MEETINGS_CALENDAR_SA_KEY` (secret, set on Railway only), `MEETINGS_CALENDAR_SCOPES`, `MEETINGS_CALENDAR_DOMAINS`, `MEETINGS_CALENDAR_WEBHOOK_URL`, `MEETINGS_CALENDAR_WEBHOOK_HOSTS`, `SUITE_PUBLIC_URL` and `ACTIVITIES_API_URL`. The service client `meetings-api` at auth now needs the scopes `notifications.push host-notices.send users.status.read task-meetings.write`; the env-doctor manifest and production templates check both sides.
