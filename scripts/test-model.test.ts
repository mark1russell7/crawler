// The tests of scripts/test-model.ts.
//
//   node --test scripts/test-model.test.ts
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { reportOf } from "./test-model.ts";

void describe("reportOf", () => {
  void it("lets the test run only with a full copy", () => {
    const report = reportOf({ state: "ready", reasons: [] }, "m@1");
    assert.deepEqual(report, { ready: true, code: 0, line: "The copy of m@1 is complete." });
  });

  void it("says that the test did not run when the server did not answer, and does not fail", () => {
    const report = reportOf({ state: "no-read", reasons: ["config.json: 429"] }, "m@1");
    assert.equal(report.ready, false);
    assert.equal(report.code, 0);
    assert.match(report.line, /did NOT run\. This is not a pass\..*config\.json: 429/);
  });

  void it("fails when a pin is not correct", () => {
    const report = reportOf({ state: "wrong", reasons: ["config.json: 404"] }, "m@1");
    assert.equal(report.ready, false);
    assert.equal(report.code, 1);
    assert.match(report.line, /config\.json: 404/);
  });
});
