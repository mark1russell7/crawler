import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { DownloadOptions, PinnedClient } from "./pinned.ts";
import { isNoRead, pinnedFile, sha256Of } from "./pinned.ts";

/**
 * These helpers are for the tests of the package. They are not part of the API.
 *
 * The test of the real model reads a copy of the model from a folder. `test/model/*.json` names the
 * revision of the model and the SHA-256 of each file. `scripts/test-model.ts` fills the folder in CI.
 */

/** The pins of a model on the Hugging Face Hub: its name, its commit and the SHA-256 of each file. */
export interface ModelPins {
  /** This value is the name of the model, for example `Xenova/all-MiniLM-L6-v2`. */
  readonly model: string;
  /** This value is the commit of the model on the Hub. */
  readonly revision: string;
  /** These are the files that the embedder reads: the path in the model, and the SHA-256 of its bytes. */
  readonly files: Readonly<Record<string, string>>;
}

/** The pins of the model of the test. */
export const MODEL_PINS: ModelPins = JSON.parse(
  readFileSync(new URL("../test/model/all-minilm-l6-v2.json", import.meta.url), "utf8"),
) as ModelPins;

/** This environment variable names the folder with the copy of the model. */
export const MODEL_DIR_VARIABLE = "POLITE_CRAWLER_MODEL_DIR";

/** This function gives the faults of a copy: each file that is missing, and each file with different bytes. */
export function modelFaults(folder: string, pins: ModelPins = MODEL_PINS): string[] {
  const faults: string[] = [];
  for (const [file, sha256] of Object.entries(pins.files)) {
    const path = join(folder, pins.model, file);
    if (!existsSync(path)) {
      faults.push(`${file} is missing`);
      continue;
    }
    const found = sha256Of(readFileSync(path));
    if (found !== sha256) faults.push(`the SHA-256 of ${file} is ${found}, not ${sha256}`);
  }
  return faults;
}

/** The result of `copyModel`. */
export interface ModelCopy {
  /** The value `ready` is a full copy. The value `no-read` is a server that did not answer. The value `wrong` is a pin that is not correct. */
  readonly state: "ready" | "no-read" | "wrong";
  /** This text gives the reason for each file with no copy. */
  readonly reasons: readonly string[];
}

/** The statuses that can change at the next request. Each other 4xx status tells that the pin is not correct. */
const PASSING = new Set(["408", "425", "429"]);

/** This function tells if the last try shows a pin that is not correct: different bytes, or a file that the Hub does not have. */
const isWrong = (result: string): boolean =>
  result.startsWith("the SHA-256 is") ||
  (/^4\d\d\b/.test(result) && !PASSING.has(result.slice(0, 3)));

/**
 * This function fills a folder with the pinned files of a model. A file with the correct bytes makes no request. It tries each file,
 * so one run gives the reason of each file that has no copy.
 */
export async function copyModel(
  client: PinnedClient,
  folder: string,
  pins: ModelPins = MODEL_PINS,
  options: DownloadOptions = {},
): Promise<ModelCopy> {
  const reasons: string[] = [];
  let wrong = false;
  for (const [file, sha256] of Object.entries(pins.files)) {
    const url = `https://huggingface.co/${pins.model}/resolve/${pins.revision}/${file}`;
    try {
      await pinnedFile(
        client,
        join(folder, pins.model, dirname(file)),
        basename(file),
        { url, sha256 },
        options,
      );
    } catch (error) {
      if (!isNoRead(error)) {
        if (options.signal?.aborted !== true) throw error;
        reasons.push(`${file}: the time limit of the download passed`);
        continue;
      }
      const last = error.tries.at(-1)?.result ?? "no try";
      wrong ||= isWrong(last);
      reasons.push(`${file}: ${last}`);
    }
  }
  if (reasons.length === 0) return { state: "ready", reasons };
  return { state: wrong ? "wrong" : "no-read", reasons };
}
