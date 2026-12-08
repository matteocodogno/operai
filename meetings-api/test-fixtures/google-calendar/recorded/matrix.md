# Google Calendar spike (T1)

| method | calendar.events.owned | calendar.events | calendar.events.freebusy | calendar.freebusy |
|---|---|---|---|---|
| events.insert | pass | pass | - | - |
| events.get | pass | pass | - | - |
| events.patch | FAIL 412 failedPrecondition | pass | - | - |
| events.list | pass | pass | - | - |
| events.list(syncToken) | pass | pass | - | - |
| events.list(410) | pass | pass | - | - |
| events.watch | pass | pass | - | - |
| channels.stop | pass | pass | - | - |
| events.delete | pass | pass | - | - |
| freebusy.query | - | - | pass | pass |

## Suggested scope pair

- events: calendar.events (FALLBACK)
- free/busy: calendar.events.freebusy (preferred)

## Notes

- calendar.events.owned: Meet createRequest status on insert: success (R12)
- calendar.events.owned: etag changed between insert and get: no
- calendar.events.owned: unmasked get: conferenceData present, 3 entry point(s)
- calendar.events.owned: channel registered at 2026-12-08T17:14:49.528Z on the notifications URL; Google sends a `sync` message at once and an `exists` message after the next change
- calendar.events.owned: poke after watch sent; waited 10 s for the push
- calendar.events: Meet createRequest status on insert: success (R12)
- calendar.events: etag changed between insert and get: no
- calendar.events: unmasked get: conferenceData present, 3 entry point(s)
- calendar.events: channel registered at 2026-12-08T17:15:04.575Z on the notifications URL; Google sends a `sync` message at once and an `exists` message after the next change
- calendar.events: poke after watch sent; waited 10 s for the push

## Cleanup

- every test event deleted and every channel stopped
