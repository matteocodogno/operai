# Google Calendar fixtures (contract tests of `src/calendar/googleCalendar.ts`)

Hand-built JSON answers of the Calendar API v3 and of the OAuth token endpoint, shaped from Google's public API
reference. They are **not recordings**: nothing here was captured from Google, and no real account, key or token was ever
involved. (Scrubbed recordings of the owner's spike live in `recorded/`, task T1, and are used by T60.)

Rules for a fixture in this folder:

- Every address uses a reserved `example.test` domain; every id, etag, token and resource id is made up. A fixture must
  never be copied from a real response without the scrubber of T1 (it removes every email, summary, token and id other
  than the test event's).
- The `error-*.json` and `token-error-*.json` bodies carry a **message with an email address and an event title on
  purpose** (`alice.rossi@example.test`, `Board review Q4`): the contract test asserts that none of that text ever reaches
  the thrown `CalendarError`, its `message`, its JSON or its string form (plan § Google client, "never Google's text").
- `events-list-sync.json` holds the shapes the sync (T25) must survive: a changed event of ours, a recurring master
  (`recurrence`), an instance (`recurringEventId`, status `tentative`), a deleted item that carries only `id` and
  `status`, and an all-day event (`date`, no `dateTime`).
- `freebusy-response.json` holds a per-calendar `errors[]` with a free-text `reason`, to show that only short machine
  codes survive.

| File | Answer to |
|---|---|
| `token-ok.json` | `POST https://oauth2.googleapis.com/token` |
| `token-error-*.json` | the same, refused (`unauthorized_client`, `access_denied`, `invalid_grant`, `invalid_scope`) |
| `insert-online-response.json`, `insert-in-person-response.json`, `patch-response.json` | `events.insert` / `events.patch` with `fields=id,etag,updated,status,conferenceData/createRequest/status` |
| `event-get.json` | `events.get` |
| `events-list-sync.json` | `events.list` with a sync token |
| `events-list-first-page.json`, `events-list-last-page.json` | `events.list` with no sync token (`fields=nextPageToken,nextSyncToken`) |
| `watch-response.json` | `events.watch` |
| `freebusy-response.json` | `freebusy.query` |
| `error-*.json` | Google API error bodies by status and reason |
