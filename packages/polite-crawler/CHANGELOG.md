# polite-crawler

## 0.8.7

### Patch Changes

- c63998b: The PDF reader uses `unpdf` 2.

## 0.8.6

### Patch Changes

- 43d0c04: `send` of `polite-crawler/api` gives the host no rest after a refusal of the client, because the request did not reach the host. The next request to that host goes at once.
