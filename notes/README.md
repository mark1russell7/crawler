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
- The functions `keyedQuota`, `takeQuotas` and `quotaProblems` go from 9741 B to 9163 B after gzip. The new test `packages/service/src/limiter-bytes.test.ts` holds 9620 B, so it fails without the change.
- It applies to the commit `29bf910e` of `systems`. An earlier copy did not apply after `quantity` got new rules for rare units. Run `git apply` with the patch. It has a changeset for a PATCH version of `quantity`, and it needs no new package.
- All tests of `packages/quantity`, the limiter tests and the size tests of `packages/service`, and the type checks of the two packages passed on 2027-01-01.
- Until the patch lands in `systems`, no release has the smaller units. This repository cannot land it.

The table gives the size of `polite-crawler/api` in the bundle of this repository, in bytes after gzip. Each row takes `service` and `quantity` from one place.

| `service` and `quantity` | `polite-crawler/api` | Added by the quota gates |
| --- | --- | --- |
| 0.13.9 and 0.5.4, the versions of the lockfile | 28,258 | 9637 |
| `systems` at `29bf910e` | 29,599 | 10,978 |
| `systems` at `29bf910e` with the patch | 28,974 | 10,353 |

- The entry does not go back to 13,500 B, its size of 2026-11. It is 18,621 B with no quota gates, because it also has the telemetry, the mask of the secrets and the check of a link. No change to the units can reach that size.
- The units of `systems` are larger than 0.5.4, also with the patch. Thus a raise of `service` breaks the budget of 10,100 B in `scripts/quota-gates-size.test.ts`, with the patch or without it.
- Without the patch, the raise also breaks the budget of 29,057 B in `scripts/smoke.ts`. With the patch, the entry is 83 B below that budget. Land the patch before the raise.
