---
"polite-crawler": patch
---

`send` of `polite-crawler/api` gives the host no rest after a refusal of the client, because the request did not reach the host. The next request to that host goes at once.
