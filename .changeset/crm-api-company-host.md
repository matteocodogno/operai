---
"@operai/crm-api": minor
---

The meeting host contract accepts a company as a meeting's host: `resolve` answers `open` (name, `/crm/companies/<id>`, financials visibility), `closed` or `missing` for it, and notices accept `entity.type: "company"`, the `cancelled` event and `meeting.scheduled`, forwarding a company meeting to the activities mirror without a deal.
