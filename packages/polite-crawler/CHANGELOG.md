# polite-crawler

## 0.8.13

### Patch Changes

- 84001d4: A 425 (Too Early, RFC 8470) passes with time, as a 503 does. `classify` gives the outcome `unavailable` for it, not `error`, and `isClientError` gives `false`. The host waits for the time of `Retry-After`, or for a backoff with jitter. Before, the host got only its usual rest.
  
  Two results of a 425 change too. The archive fallback can give a copy of the page, and a link check sends no second request with GET.
  
  A robots.txt that answers 425 is unreachable, as with a 429 or a 503. The last good copy still applies, and the crawler asks again after some minutes. Before, a 425 permitted each path for 24 hours.

## 0.8.12

### Patch Changes

- 882f590: The span of a request has no secret in its URL. `send` and `poll` of `polite-crawler/api` remove the `secrets` of the request from the URL before the span starts. Thus a key in the path of a URL does not get into the trace. The transport gets the URL with no change.
  
  `checkLink` has the new option `secrets`, so the spans of a link check have no secret too.

## 0.8.11

### Patch Changes

- 126d802: A wrong first lookup of a host does not fail a read. A name lookup can give only addresses with no route for a short time, for example only IPv6 addresses on a network with only IPv4.
  
  - `fetch` of the crawler and `fetchTransport` of `polite-crawler/api` wait for at most 1 second, and then ask one more time. The first request did not start, so the host gets one request.
  - The counter `http.host.lookups` counts these lookups by outcome. Each one gives the event `http.host.lookup` on a span, and each wrong answer writes a WARN log record.
  - The new entry point `polite-crawler/lookup` has the functions for a different HTTP client: `connectAgain`, `lookUpAgain` and `unreachableAddresses`.
  - `fetchTransport` has the new option `clock`, for a test. `polite-crawler/api` exports the type `Clock`.

## 0.8.10

### Patch Changes

- 2a58fb7: The PDF reader uses `unpdf` 3. PATCH: the public API does not change.

## 0.8.9

### Patch Changes

- edf3159: `fetch` has the option `maxBytes`: the most bytes of a page to keep for this call. A call with no option keeps 5 MiB, as before. The result has `truncated`, true when the crawler cut the page, also for a page from the store. A cut page in the store is read again when a call gives a larger limit. In `polite-crawler-mcp`, `crawl_fetch` has the input `max_bytes`, and each page of `crawl_fetch` and `crawl_site` has `truncated`.

## 0.8.8

### Patch Changes

- f2fed94: The range of `@mark1russell7/service` is `^0.13.9`. The old range `^0.8.20` stayed below 0.13, the first version with the shared context of telemetry.

## 0.8.7

### Patch Changes

- c63998b: The PDF reader uses `unpdf` 2.

## 0.8.6

### Patch Changes

- 43d0c04: `send` of `polite-crawler/api` gives the host no rest after a refusal of the client, because the request did not reach the host. The next request to that host goes at once.
