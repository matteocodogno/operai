---
"@operai/meetings-api": patch
---

A summary no longer fails when the model leaves out a section's "not discussed" flag or writes it as text: absent reads as "the section is empty", "true"/"false" as the booleans. Any other wrong member is still refused, now with a precise code in the log (`section_extra_member`, `section_missing_member`, `body_not_string`, `not_discussed_not_boolean`).
