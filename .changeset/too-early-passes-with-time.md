---
"polite-crawler": patch
---

A 425 (Too Early, RFC 8470) passes with time, as a 503 does. `classify` gives the outcome `unavailable` for it, not `error`, and `isClientError` gives `false`. The host waits for the time of `Retry-After`, or for a backoff with jitter. Before, the host got only its usual rest.

Two results of a 425 change too. The archive fallback can give a copy of the page, and a link check sends no second request with GET.

A robots.txt that answers 425 is unreachable, as with a 429 or a 503. The last good copy still applies, and the crawler asks again after some minutes. Before, a 425 permitted each path for 24 hours.
