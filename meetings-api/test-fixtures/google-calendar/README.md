# Google Calendar fixtures (contract tests of `src/calendar/googleCalendar.ts`)

The contract test (`src/calendar/googleCalendar.contract.test.ts`) answers the adapter's `fetch` from two kinds of files.

1. **Recordings** (`recorded/`, task T1, adopted by T60): what Google really answered in the owner's spike of 2026-12-08, run as a
   disposable test user of the wellD Workspace, scrubbed by the spike script (every email, summary, token and id other than the test
   event's replaced). Each file holds `{ scope, call, request, response: { status, headers, body } }`; `matrix.md` is the
   method/scope result and names the pair the spike chose. The test uses the `calendar.events` recordings (`events.*`), the
   `calendar.events.freebusy` one (`events-freebusy.*`) and, for the one failed-precondition answer, `events-owned.events.patch` (the
   rejected `calendar.events.owned` scope, which answered the conditional patch with `412 failedPrecondition`). Left unused: the other
   `events-owned.*` files, `freebusy.freebusy.query` (the other free/busy scope), and `events.events.watch-poke`.
   A recording is never edited. The scrubber blanks Google's free text (`message` is `[scrubbed]`) and zeroes the busy times; where a
   test needs the free text back (to prove none of it reaches the thrown error) or a variation (a `pending` Meet, an insert without
   `conferenceData`), it derives that **in the test, from the recording** (`replay(name, derive)`), not in a file.
2. **Hand-built fixtures** (the `*.json` files of this folder): an answer Google was **not made to produce** in the spike. They are
   shaped from Google's public API reference, are **not recordings**, and no real account, key or token was involved.

Rules for a hand-built fixture:

- It may exist only where no recording has the shape (the table below says which shape is missing). When a spike run records that
  shape, the fixture is replaced by the recording and deleted. A fixture whose shape a recording covers is not kept.
- It is listed in the table below; a test pins that the table and the folder agree, so a file added without a line here fails.
- Every address uses a reserved `example.test` domain; every id, etag, token and resource id is made up. A fixture must never be
  copied from a real response without the scrubber of T1 (it removes every email, summary, token and id other than the test event's).
- The `error-*.json` and `token-error-*.json` bodies carry a **message with an email address and an event title on purpose**
  (`alice.rossi@example.test`, `Board review Q4`): the contract test asserts that none of that text ever reaches the thrown
  `CalendarError`, its `message`, its JSON or its string form (plan § Google client, "never Google's text"). The recorded error bodies
  are given the same text in the test (`withLeakedText`).

## Hand-built fixtures

| File | Answer to | Why it is not a recording |
|---|---|---|
| `error-unauthorized.json` | any call, `401` | the spike's token was never refused |
| `error-forbidden.json`, `error-insufficient-permissions.json` | any call, `403` (scope or delegation) | every scope of the matrix was granted |
| `error-rate-limit-exceeded.json`, `error-user-rate-limit-exceeded.json`, `error-quota-exceeded.json` | any call, `403` with a quota reason | quota cannot be provoked on request |
| `error-too-many-requests.json` | any call, `429` | same |
| `error-backend.json`, `error-service-unavailable.json` | any call, `500` / `503` | Google's own failure cannot be provoked |
| `error-bad-request.json` | any call, `400` | the spike sent only valid requests |
| `error-not-found.json` | `events.delete` / `channels.stop` of an unknown id, `404` | the spike deleted and stopped only what it made |
| `error-duplicate.json` | `events.insert` of an id already used, `409` | the spike never inserted the same id twice |
| `error-gone.json` | `events.delete` / `events.get` of a gone event, `410` | the recorded `410` is the sync-token one (`fullSyncRequired`), a different reason |
| `token-error-*.json` | `POST https://oauth2.googleapis.com/token` refused (`unauthorized_client`, `access_denied`, `invalid_grant`, `invalid_scope`) | the spike recorded API calls, not the token exchange; the success answer is a one-line stub in the test |
| `events-list-first-page.json` | `events.list` with a `nextPageToken` (fields `nextPageToken,nextSyncToken`) | the spike's calendar never filled a page |
| `events-list-sync.json` | `events.list` with a sync token, holding the shapes the sync (T25) must survive: a changed event with attendees (one with an answer outside the four known), a recurring master (`recurrence`), an instance (`recurringEventId`, status `tentative`), a deleted item that carries only `id` and `status`, an all-day event (`date`, no `dateTime`) | the spike's event was single, timed, had no attendees and was never deleted; the recorded sync page (`events.events.list-sync-page1`) covers the plain changed event and the token |
| `list-window-first-page.json`, `list-window-last-page.json`, `list-window-empty.json` | `events.list` of a window (`singleEvents`, `orderBy`, `maxAttendees=1`), the Calendar page's read (T65) | the spike ran no window read; the fixtures also carry fields the mask never asks for, to prove they are not copied |
| `freebusy-errors.json` | `freebusy.query` with a per-calendar `errors[]` and a free-text `reason` | the spike asked only for a calendar Google could read; shows that only short machine codes survive |

## Recordings used, by call

| Call | Recording |
|---|---|
| `events.insert` (with a `createRequest` Meet) | `recorded/events.events.insert.json` |
| `events.patch` (with `If-Match`) | `recorded/events.events.patch.json` |
| `events.patch`, precondition failed (`412`) | `recorded/events-owned.events.patch.json` |
| `events.get` (masked, and unmasked) | `recorded/events.events.get.json`, `recorded/events.events.get-full.json` |
| `events.delete` | `recorded/events.events.delete.json` |
| `events.list` with no sync token (token only), with a sync token, and the invalidated token (`410`) | `recorded/events.events.list-page1.json`, `…list-sync-page1.json`, `…list-410.json` |
| `events.watch`, `channels.stop` | `recorded/events.events.watch.json`, `recorded/events.channels.stop.json` |
| `freebusy.query` | `recorded/events-freebusy.freebusy.query.json` |
