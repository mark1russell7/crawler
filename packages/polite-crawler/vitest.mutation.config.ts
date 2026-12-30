// The test files of the mutation lane: the tests of the modules that `mutation.json` mutates.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "src/hoststate.test.ts",
      "src/lookup.test.ts",
      "src/quota.test.ts",
      "src/robots.conformance.test.ts",
      "src/robots.corpus.test.ts",
      "src/robots.property.test.ts",
      "src/robots.test.ts",
      "src/units.test.ts",
      "src/urls.test.ts",
      "src/validators.test.ts",
    ],
    // Each property test has one fixed seed. Thus each mutant sees the same cases.
    setupFiles: ["./fast-check.config.ts"],
    // The clock of the lane (`timeoutMS` and `dryRunTimeoutMinutes`) stops a mutant. The added code of Stryker makes each test slower.
    testTimeout: 120_000,
  },
});
