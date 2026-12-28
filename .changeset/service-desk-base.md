---
"@operai/activities-api": minor
"@operai/projects-api": minor
"@operai/projects-ui": minor
---

A project with a client company can have a service desk: a list of client email addresses (guests) let in, a default assignee, and tickets among the project's tasks (specs/20261221-service-desk, ADR 20261221-a-guests-identity-lives-only-in-projects-api-and-other-services-hold-an-opaque-guest-id).

- **projects-ui:** a project's page gets a Service desk card to activate a desk, choose its default assignee and manage its list of guests; project tasks can be tickets, with a Ticket badge, the ticket owner in the task's drawer, a Tickets only filter and a Ticket for field when adding a task. English and Italian.
- **projects-api:** new routes `GET`, `POST` and `PATCH /projects/{id}/desk`, `POST /projects/{id}/desk/guests` and `DELETE /projects/{id}/desk/guests/{guestId}`; an address on one of Operai's own domains is refused; a closed project takes no desk change but a deactivation; the resolve answers a desk's guests to activities-api.
- **activities-api:** a project task may carry the immutable mark of its owner, a guest of the project's desk. `POST /activities` takes `ticketOwnerGuestId`, `GET /tasks` and `GET /activities` take `ticket=only`, and every activity view says its ticket owner; the lookup by id answers the owner's id and state only.

Operators (infra/README.md § Service desk release): deploy activities-api, then projects-api, then projects-ui. Migrations `20261221120000_desk_tickets` and `20261221120000_service_desk`. projects-api now requires `ALLOWED_SIGNUP_DOMAINS`, with auth's value, before it deploys.
