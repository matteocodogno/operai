---
"@operai/auth": minor
"@operai/notify-api": minor
"@operai/activities-api": minor
"@operai/projects-api": minor
"@operai/projects-ui": minor
"@operai/ui": minor
"@operai/shell": patch
"@operai/desk-portal": minor
---

The service desk opens to its guests: they sign in to their own portal with a code sent by email, follow their desk's tickets and open and edit their own, with files (specs/20261221-service-desk-portal, ADR 20261221-a-guest-is-a-principal-of-projects-api-signed-in-with-an-emailed-code-and-an-opaque-session-never-an-operai-account).

- **desk-portal (new):** the guests' app, outside the Operai suite, in English and Italian.
- **projects-api:** the portal's routes under `/portal/v1` (sign-in by emailed code, 24-hour session, desks, tickets and files, with rate limits); adding a guest sends them an access email and says whether it went; a guest can be picked from the client company's CRM contacts; a desk can have its own title; a closed or cancelled project's desk now also takes the removal of a guest.
- **projects-ui:** the desk card offers the CRM contacts, shows the access email's outcome and edits the desk's title; a ticket's drawer says what the desk's guests see, and marks what a guest uploaded.
- **activities-api:** service routes for a desk's tickets and their files, for projects-api only; a ticket opened by a guest has no author.
- **notify-api:** two emails to guests, the access notice and the sign-in code, in English, under the desk's title; a guest's address is not kept.
- **auth:** the service scope `desk-tickets.write`.
- **ui:** rules moved to `tokens.core.css` (`tokens.css` adds the Google Fonts import); attachments can carry a note and be kept from removal; the rich-text editor can leave its styles to the page; a menu taller than the window scrolls, and takes focus when first opened.
- **shell:** rebuilt with the library.

Operators (infra/README.md § Service desk portal release): three pushes, auth first; set each variable before the push that reads it; the portal is not opened to guests before the go-live items. New migrations in projects-api, activities-api and notify-api. projects-api now requires `ACTIVITIES_INTERNAL_URL`, `DESK_PORTAL_URL` and `DESK_CODE_PEPPER` in production; `DESK_DEFAULT_TITLE` is optional.
