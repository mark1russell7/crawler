#!/usr/bin/env node
// The copy of the model for the test of the real model (the jobs "The model copy" and "The real model" of ci.yml).
//
//   node scripts/test-model.ts <folder>
//
// The script fills the folder with the pinned files of packages/polite-crawler/test/model/all-minilm-l6-v2.json.
// A file with the correct SHA-256 makes no request, so a folder from the cache of CI makes none.
//
// It writes "ready" to GITHUB_OUTPUT. When the Hugging Face Hub does not answer, "ready" is false and the job of
// the test is skipped. The script then writes a warning and a line in the job summary: the test did not run, and
// that is not a pass. When a pin is not correct, the script fails, because a later run gives the same result.
import { appendFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { pinnedClient } from "../packages/polite-crawler/src/pinned.ts";
import {
  copyModel,
  MODEL_PINS,
  type ModelCopy,
} from "../packages/polite-crawler/src/test-model.ts";

/** The time limit of all the downloads. The job has a limit of 10 min. */
const LIMIT_MS = 5 * 60_000;

/** What the script tells CI about a copy. */
export interface CopyReport {
  /** True when the test of the real model can run. */
  readonly ready: boolean;
  /** The exit code of the script. */
  readonly code: 0 | 1;
  /** One line for the log and the job summary. */
  readonly line: string;
}

/** This function gives the report of a copy. It reads only its input. */
export function reportOf(copy: ModelCopy, name: string): CopyReport {
  const reasons = copy.reasons.join("; ");
  if (copy.state === "ready")
    return { ready: true, code: 0, line: `The copy of ${name} is complete.` };
  if (copy.state === "wrong")
    return { ready: false, code: 1, line: `A pin of ${name} is not correct. ${reasons}` };
  return {
    ready: false,
    code: 0,
    line: `The test of the real model did NOT run. This is not a pass. No copy of ${name}: ${reasons}`,
  };
}

// engines.node allows Node 23, which has no import.meta.main, so the check compares the real paths.
if (
  process.argv[1] !== undefined &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  const folder = process.argv[2];
  if (folder === undefined) throw new Error("Give the folder: node scripts/test-model.ts <folder>");
  const client = pinnedClient({ userAgent: "model-copy/1.0" });
  const copy = await copyModel(client, folder, MODEL_PINS, {
    signal: AbortSignal.timeout(LIMIT_MS),
  });
  const report = reportOf(copy, `${MODEL_PINS.model}@${MODEL_PINS.revision}`);
  const mark = report.ready ? "" : report.code === 0 ? "::warning::" : "::error::";
  console.log(`${mark}${report.line}`);
  const env = process.env;
  if (env["GITHUB_OUTPUT"]) appendFileSync(env["GITHUB_OUTPUT"], `ready=${report.ready}\n`);
  if (env["GITHUB_STEP_SUMMARY"]) appendFileSync(env["GITHUB_STEP_SUMMARY"], `${report.line}\n`);
  process.exitCode = report.code;
}
