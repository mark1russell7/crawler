---
"polite-crawler": patch
---

A wrong first lookup of a host does not fail a read. A name lookup can give only addresses with no route for a short time, for example only IPv6 addresses on a network with only IPv4.

- `fetch` of the crawler and `fetchTransport` of `polite-crawler/api` wait for at most 1 second, and then ask one more time. The first request did not start, so the host gets one request.
- The counter `http.host.lookups` counts these lookups by outcome. Each one gives the event `http.host.lookup` on a span, and each wrong answer writes a WARN log record.
- The new entry point `polite-crawler/lookup` has the functions for a different HTTP client: `connectAgain`, `lookUpAgain` and `unreachableAddresses`.
- `fetchTransport` has the new option `clock`, for a test. `polite-crawler/api` exports the type `Clock`.
