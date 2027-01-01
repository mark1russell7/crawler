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

## `systems-time-entry-no-products.patch`

The patch is for [`metrograph-labs/systems`](https://github.com/metrograph-labs/systems). It makes the quota gates of `polite-crawler/api` smaller in a browser. The gates use `@mark1russell7/service/limiter`, which converts times with `@mark1russell7/quantity/time`.

- The entry `/time` leaves out the table of all units. But its unit system is one object, and a bundler cannot drop a function of an object. Thus each bundle has the code of the products, the quotients and the factors of units.
- The patch divides the unit system into `unitTable` (read and convert) and `withProducts`. The API of `quantity` stays the same, and its API report does not change.
- The functions `keyedQuota`, `takeQuotas` and `quotaProblems` go from 8501 B to 7975 B after gzip. The new test `packages/service/src/limiter-bytes.test.ts` holds 8370 B, so it fails without the change.
- `polite-crawler/api` goes from 28,248 B to 27,889 B, measured with the time entry of the patch in the bundle of this repository.
- The patch does not bring the entry to 13,500 B, its size of 2026-11. The entry is 18,613 B with no quota gates, because it also has the telemetry, the mask of the secrets and the check of a link. No change to the units can reach that size.
- Until the patch lands in `systems`, no release has the smaller units. This repository cannot land it.
- It applies to the commit `f4b68abe` of `systems`. Run `git apply` with the patch. It has a changeset for a PATCH version of `quantity`, and it needs no new package.
- All tests of `packages/quantity`, three test files of `packages/service` and the type checks of the two packages passed on 2027-01-01.
- After the release, this repository needs a version of `service` that uses the new `quantity`. The test `scripts/quota-gates-size.test.ts` then fails, and its message gives the lower budget.
