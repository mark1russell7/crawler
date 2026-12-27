---
"polite-crawler": patch
"polite-crawler-mcp": patch
---

`fetch` has the option `maxBytes`: the most bytes of a page to keep for this call. A call with no option keeps 5 MiB, as before. The result has `truncated`, true when the crawler cut the page, also for a page from the store. A cut page in the store is read again when a call gives a larger limit. In `polite-crawler-mcp`, `crawl_fetch` has the input `max_bytes`, and each page of `crawl_fetch` and `crawl_site` has `truncated`.
