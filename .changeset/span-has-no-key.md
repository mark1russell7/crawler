---
"polite-crawler": patch
---

The span of a request has no secret in its URL. `send` and `poll` of `polite-crawler/api` remove the `secrets` of the request from the URL before the span starts. Thus a key in the path of a URL does not get into the trace. The transport gets the URL with no change.

`checkLink` has the new option `secrets`, so the spans of a link check have no secret too.
