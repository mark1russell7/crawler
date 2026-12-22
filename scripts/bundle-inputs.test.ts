// The tests of scripts/bundle-inputs.ts.
//
//   node --test scripts/bundle-inputs.test.ts
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import {
  QUANTITY_TIME_FILES,
  filesOfPackage,
  keptInputs,
  unexpectedFiles,
} from "./bundle-inputs.ts";

const QUANTITY = "@mark1russell7/quantity";
const at = (file: string): string =>
  `node_modules/.pnpm/@mark1russell7+quantity@0.5.4_zod@4.6.7/node_modules/${QUANTITY}/build/${file}`;

void describe("filesOfPackage", () => {
  void it("gives the files of one package, with no folder and no extension, and each one one time", () => {
    const inputs = [
      at("system.js"),
      at("time.js"),
      at("system.js"),
      "node_modules/@mark1russell7/rational/build/index.js",
      "<stdin>",
    ];
    assert.deepEqual(filesOfPackage(inputs, QUANTITY), ["system", "time"]);
  });

  void it("reads a path of Windows and a flat install", () => {
    assert.deepEqual(
      filesOfPackage(
        [`C:\\app\\node_modules\\@mark1russell7\\quantity\\build\\dimensions.js`],
        QUANTITY,
      ),
      ["dimensions"],
    );
    assert.deepEqual(filesOfPackage([`app/node_modules/${QUANTITY}/build/units.js`], QUANTITY), [
      "units",
    ]);
  });

  void it("does not take a package with the same start of its name", () => {
    assert.deepEqual(
      filesOfPackage([`node_modules/${QUANTITY}-extra/build/units.js`], QUANTITY),
      [],
    );
  });
});

void describe("unexpectedFiles", () => {
  void it("accepts the files of the time entry", () => {
    const inputs = QUANTITY_TIME_FILES.map((file) => at(`${file}.js`));
    assert.deepEqual(unexpectedFiles(inputs, QUANTITY, QUANTITY_TIME_FILES), []);
  });

  void it("names the files of the root entry, so the gate fails when the limiter imports it", () => {
    const inputs = [...QUANTITY_TIME_FILES, "units", "format", "parse"].map((file) =>
      at(`${file}.js`),
    );
    assert.deepEqual(unexpectedFiles(inputs, QUANTITY, QUANTITY_TIME_FILES), [
      "format",
      "parse",
      "units",
    ]);
  });
});

void describe("keptInputs", () => {
  void it("leaves out a file that the bundler read and then dropped", () => {
    const outputs = {
      "out.js": {
        inputs: {
          [at("system.js")]: { bytesInOutput: 12 },
          [at("units.js")]: { bytesInOutput: 0 },
        },
      },
    };
    assert.deepEqual(filesOfPackage(keptInputs(outputs), QUANTITY), ["system"]);
  });
});
