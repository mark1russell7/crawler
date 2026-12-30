---
"polite-crawler": patch
---

The span of a request has no secret in its URL. `send` and `poll` of `polite-crawler/api` give the URL to the `redact` function of the request before the span starts. Thus a key in the path of a URL does not get into the trace. The transport gets the URL with no change.
