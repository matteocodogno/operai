---
"@operai/ui": minor
"@operai/shell": patch
"@operai/meetings-ui": patch
---

Menu: the open list is placed in window coordinates (fixed, kept inside the window, above the trigger when it does not fit below), so a scrolling page no longer clips it and the sidebar no longer covers it; a new `triggerVariant="icon"` draws the trigger as a small secondary icon button, and the `more` icon's dots are solid and larger. The meeting summary's "More actions" uses it. The shell ships the library, so it carries the fix to every app.
