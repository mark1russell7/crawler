# polite-crawler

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
