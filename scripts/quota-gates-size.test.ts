// The cost of the quota gates in a browser bundle.
//
//   node --test scripts/quota-gates-size.test.ts
//
// scripts/smoke.ts holds the size of all of `polite-crawler/api`. That size also has the telemetry, the
// mask of the secrets and the SigV4 signer, so it can hide a growth of the gates. This test holds only
// the bytes that `quotaGate` and `withQuota` add to the entry. It uses the packages of the lockfile, so
// the same commit always gives the same size.
import { strict as assert } from "node:assert";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";

const packageDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "packages",
  "polite-crawler",
);
const GATES: readonly string[] = ["quotaGate", "withQuota"];

/**
 * This count is the most bytes after gzip that the gates add. The gates added 9635 B on 2027-01-01, with
 * @mark1russell7/service 0.13.9 and @mark1russell7/quantity 0.5.4. The budget adds 5 percent.
 */
const BUDGET = 10_100;

/**
 * This part of the budget is the smallest cost that passes. A smaller cost is a gain, and the budget then
 * comes down with it. Thus a later growth to the old cost fails. The patch of the units in `notes/` gives
 * 9276 B, which is below this limit of 9393 B.
 */
const NEAR = 0.93;

interface Bundle {
  /** The size after the minifier and gzip. */
  readonly size: number;
  /** The names that the bundle exports. */
  readonly exports: readonly string[];
}

/** This function bundles a module for a browser. The record `alias` puts a different module in the place of a package. */
const bundle = async (contents: string, alias: Record<string, string> = {}): Promise<Bundle> => {
  const result = await build({
    stdin: { contents, resolveDir: packageDir, loader: "js" },
    bundle: true,
    platform: "browser",
    format: "esm",
    minify: true,
    write: false,
    metafile: true,
    alias,
    logLevel: "silent",
  });
  const [file] = result.outputFiles;
  const [output] = Object.values(result.metafile.outputs);
  if (file === undefined || output === undefined) throw new Error("esbuild gave no output");
  return { size: gzipSync(file.contents).length, exports: output.exports };
};

/** This function gives the bytes that the gates add to the entry `polite-crawler/api`. */
const costOfGates = async (alias?: Record<string, string>): Promise<number> => {
  const all = await bundle(`export * from "./src/api.ts";`, alias);
  for (const gate of GATES) assert.ok(all.exports.includes(gate), `the entry exports ${gate}`);
  const rest = all.exports.filter((name) => !GATES.includes(name));
  const without = await bundle(`export { ${rest.join(", ")} } from "./src/api.ts";`, alias);
  return all.size - without.size;
};

void describe("the size of the quota gates in a browser", () => {
  void it("is in the budget, and the budget is near the size", async () => {
    const cost = await costOfGates();
    assert.ok(cost <= BUDGET, `the gates add ${String(cost)} B, the budget is ${String(BUDGET)} B`);
    assert.ok(
      cost >= BUDGET * NEAR,
      `the gates add ${String(cost)} B: make the budget ${String(Math.ceil(cost * 1.05))} B`,
    );
  });

  void it("breaks the budget with the table of all units", async () => {
    const ofPackage = createRequire(join(packageDir, "package.json"));
    const ofLimiter = createRequire(ofPackage.resolve("@mark1russell7/service/limiter"));
    const cost = await costOfGates({
      "@mark1russell7/quantity/time": ofLimiter.resolve("@mark1russell7/quantity"),
    });
    assert.ok(cost > BUDGET, `the gates add ${String(cost)} B with all units`);
  });
});
