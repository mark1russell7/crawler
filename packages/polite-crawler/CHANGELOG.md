# polite-crawler

## 0.8.8

### Patch Changes

- f2fed94: The range of `@mark1russell7/service` is `^0.13.9`. The old range `^0.8.20` stayed below 0.13, the first version with the shared context of telemetry.

## 0.8.7

### Patch Changes

- c63998b: The PDF reader uses `unpdf` 2.

## 0.8.6

### Patch Changes

- 43d0c04: `send` of `polite-crawler/api` gives the host no rest after a refusal of the client, because the request did not reach the host. The next request to that host goes at once.
