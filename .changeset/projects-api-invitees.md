---
"@operai/projects-api": minor
---

New `POST /meeting-host/v1/invitees` (the caller's own JWT) for a project: answers `via` the CRM company of an open project with a client company, `none` for an internal project, `closed` for a caller without `projects:access` and `missing` for an unknown id. It returns no contact and no email itself; meetings-api follows the `via` hop to crm-api as the caller.
