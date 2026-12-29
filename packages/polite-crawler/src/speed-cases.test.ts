import { fileURLToPath } from "node:url";
import { canonicalJson, sha256Hex } from "@mark1russell7/rigor-generators";
import { describe, expect, it } from "vitest";
import { CASES, PACKAGE_CASES, requestsOf, robotsOf } from "../bench/speed-cases.ts";
import { decide, parseRobots } from "./robots.ts";

// The test uses only the folder of the package, because a mutation run copies only that folder.
const FOLDER = fileURLToPath(new URL("..", import.meta.url));

// This test reads no time. The speed gate reads the times in CI (`bench/speed-gate.ts`).
describe("the cases of the speed gate", () => {
  it.each(Object.keys(PACKAGE_CASES))("%s: gives one result for the same input", async (id) => {
    const [first, second] = [await PACKAGE_CASES[id]?.(FOLDER), await PACKAGE_CASES[id]?.(FOLDER)];
    expect(first?.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(second?.hash).toBe(first?.hash);
    // A second call in the same process gives the same result too.
    expect(sha256Hex(canonicalJson(first?.run()))).toBe(first?.hash);
    expect(Object.keys(CASES)).toContain(id);
  });

  it("have requests that the schedule sends, delays and refuses", async () => {
    const arm = await PACKAGE_CASES["schedule 5000 requests on 1000 hosts"]?.(FOLDER);
    const sum = arm?.run() as Record<"sent" | "waited" | "refused", number>;
    expect(sum.sent).toBeGreaterThan(1000);
    expect(sum.waited).toBeGreaterThan(0);
    expect(sum.refused).toBeGreaterThan(100);
    expect(new Set(requestsOf(5000, 1000).map(({ host }) => host)).size).toBeGreaterThan(900);
  });

  it("have paths that robots.txt permits and paths that it refuses", async () => {
    const arm = await PACKAGE_CASES["decide 300 paths against a robots.txt of 200 rules"]?.(FOLDER);
    expect(new Set(arm?.run() as boolean[])).toEqual(new Set([true, false]));
    expect(decide(parseRobots(robotsOf(200)), ["ExampleBot"], "/").crawlDelaySeconds).toBe(2);
  });
});
