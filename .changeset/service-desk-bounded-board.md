---
"@operai/ui": minor
"@operai/shell": patch
"@operai/projects-ui": patch
---

The task board of a project's page no longer grows with its cards: each lane's card list is capped at `min(34rem, 60vh)` and scrolls inside the lane, while the lane's title, count, header note and "Load more" / "Show older" stay in view, so the cards below it (Meetings, the purchase order or terms) are a page scroll away (specs/20261221-service-desk, AC-6.9 to AC-6.11). `@operai/ui`'s `Board` gains the `bounded` option and its `.board-bounded` rules in `tokens.css`, and no list scrolls during a pointer drag; My tasks and the CRM pipeline are unchanged. `onMove` now says how a card was dropped (`'pointer'` or `'keyboard'`), and on the project page a card that was moved is brought into view in its new lane and, after a keyboard drop, takes the focus (AC-6.12, AC-6.13). The shell has no source change but is rebuilt from this commit, because it carries the stylesheet (infra/README.md § Service desk release).
