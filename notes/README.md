# Notes: patches that wait

Each file here is a patch for a different repository, or for a file that needs a separate change. Delete a patch after it lands.

## `client-http-lookup-home.patch`

The patch is for [`mark1russell7/client`](https://github.com/mark1russell7/client). It deletes the module `packages/http/src/lookup-again.ts`. The host check of `@procedures/http` then imports `lookUpAgain` from `polite-crawler/lookup`, so the code has one home.

- It waits for the first npm release of `polite-crawler` with the entry `/lookup`. The patch names that version as `^0.8.11`.
- Correct the version in `packages/http/package.json` if the release has a different number.
- Run `git apply` with the patch, then `pnpm install`. The patch does not contain the lockfile.
- The metric `http.host.lookups`, the event, the records and their scope `@procedures/http` stay the same. The event and the records get the attribute `http.host.lookup.fault`.
- The type check, the lint of the prose and the 278 tests of `packages/http` passed with a local build of this repository.
