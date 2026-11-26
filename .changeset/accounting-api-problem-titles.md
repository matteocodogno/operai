---
"@operai/accounting-api": patch
---

Problem JSON titles now cover `412`, `501` and `504` through `titleFor` (unknown statuses fall back to `Error`), and the error handler never echoes an error message into the response.
