---
"@operai/meetings-api": patch
---

A summary reply refused by the validator is logged with its closed reason and its shape in numbers (`[summaries] invalid_output id=… sample=… reason=… expected=… sections=… longestBody=…`), never the model's words, so a summary that fails twice can be diagnosed.
