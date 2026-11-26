---
"@operai/crm-api": minor
---

New `POST /meeting-host/v1/invitees` (the caller's own JWT) for a deal or a company: answers the organisation name and up to 200 non-archived contacts that have an email, `closed` for a caller without `crm:access` (never a name or an address) and `missing` for an unknown id. The contacts are copied by meetings-api; nothing links a meeting to a contact.
