# Notes: patches that wait

Each file here is a patch for a different repository, or for a file that needs a separate change. Delete a patch after it lands.

## `client-http-lookup-home.patch`

The patch is for [`mark1russell7/client`](https://github.com/mark1russell7/client). It deletes the module `packages/http/src/lookup-again.ts`. The host check of `@procedures/http` then imports `lookUpAgain` from `polite-crawler/lookup`, so the code has one home.

- Until the patch lands in `client`, the code has two homes. This repository cannot land it.
- It waits for no release: `polite-crawler` 0.8.11 is the first version on npm with the entry `/lookup`. The patch names `^0.8.11`.
- It applies to the commit `5463ed429` of `client`. An earlier copy did not apply after the option `loopbackNames` came into `packages/http/src/policy.ts`.
- Run `git apply` with the patch, then `pnpm install`. The patch does not contain the lockfile.
- The metric `http.host.lookups`, the event, the records and their scope `@procedures/http` stay the same. The event and the records get the attribute `http.host.lookup.fault`.
- The type check, the API report and the 283 tests of `packages/http` passed with `polite-crawler` 0.8.12 from npm. With no second lookup in `checkHost`, 20 of these tests fail.
