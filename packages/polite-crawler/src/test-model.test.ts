import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Reply, Transport } from "./api.ts";
import type { PinnedClient } from "./pinned.ts";
import { sha256Of } from "./pinned.ts";
import { HostScheduler } from "./politeness.ts";
import { fakeClock, removeDir, tempDir } from "./test-helpers.ts";
import type { ModelPins } from "./test-model.ts";
import { copyModel, MODEL_PINS, modelFaults } from "./test-model.ts";

const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0)) await removeDir(folder);
});
const folderOf = async (): Promise<string> => {
  const folder = await tempDir("model-copy");
  folders.push(folder);
  return folder;
};

const config = new TextEncoder().encode("{}");
const weights = new TextEncoder().encode("weights");
const pins: ModelPins = {
  model: "someone/model",
  revision: "0123abc",
  files: { "config.json": sha256Of(config), "onnx/model.onnx": sha256Of(weights) },
};
const base = "https://huggingface.co/someone/model/resolve/0123abc";

/** A client with a fake clock. Its transport gives the answer of each URL, or a 429 for each other URL. */
const clientOf = (
  answers: Readonly<Record<string, Reply>>,
): { readonly client: PinnedClient; readonly requests: string[] } => {
  const clock = fakeClock();
  const requests: string[] = [];
  const transport: Transport = (exchange) => {
    requests.push(exchange.url);
    return Promise.resolve(answers[exchange.url] ?? reply(429));
  };
  const pace = { scheduler: new HostScheduler(clock, 2), now: clock.now, random: () => 0 };
  return { client: { pace, transport }, requests };
};
const reply = (status: number, bytes?: Uint8Array): Reply => ({
  status,
  statusText: "",
  headers: {},
  body: "",
  ...(bytes === undefined ? {} : { bytes }),
});

describe("copyModel", () => {
  it("fills the folder from the pinned revision, and a full copy makes no request", async () => {
    const folder = await folderOf();
    const answers = {
      [`${base}/config.json`]: reply(200, config),
      [`${base}/onnx/model.onnx`]: reply(200, weights),
    };
    const first = clientOf(answers);
    expect(await copyModel(first.client, folder, pins)).toEqual({ state: "ready", reasons: [] });
    expect(first.requests).toEqual([`${base}/config.json`, `${base}/onnx/model.onnx`]);
    expect(modelFaults(folder, pins)).toEqual([]);
    const second = clientOf({});
    expect((await copyModel(second.client, folder, pins)).state).toBe("ready");
    expect(second.requests).toEqual([]);
  });

  it("gives no read, not a full copy, when the server asks to wait", async () => {
    const folder = await folderOf();
    const { client } = clientOf({ [`${base}/config.json`]: reply(200, config) });
    const copy = await copyModel(client, folder, pins, { tries: 2 });
    expect(copy.state).toBe("no-read");
    expect(copy.reasons).toEqual([expect.stringMatching(/^onnx\/model\.onnx: 429/)]);
    expect(modelFaults(folder, pins)).toEqual(["onnx/model.onnx is missing"]);
  });

  it("gives wrong for different bytes and for a file that the server does not have", async () => {
    const folder = await folderOf();
    const { client } = clientOf({
      [`${base}/config.json`]: reply(200, weights),
      [`${base}/onnx/model.onnx`]: reply(404),
    });
    const copy = await copyModel(client, folder, pins);
    expect(copy.state).toBe("wrong");
    expect(copy.reasons).toEqual([
      `config.json: the SHA-256 is ${sha256Of(weights)}, not ${sha256Of(config)}`,
      expect.stringMatching(/^onnx\/model\.onnx: 404/),
    ]);
  });

  it("gives no read when the time limit passes", async () => {
    const { client } = clientOf({});
    const signal = AbortSignal.abort(new Error("the time limit"));
    const copy = await copyModel(client, await folderOf(), pins, { signal });
    expect(copy.state).toBe("no-read");
    expect(copy.reasons).toHaveLength(2);
  });
});

describe("modelFaults", () => {
  it("names a file with different bytes", async () => {
    const folder = await folderOf();
    const { client } = clientOf({
      [`${base}/config.json`]: reply(200, config),
      [`${base}/onnx/model.onnx`]: reply(200, weights),
    });
    await copyModel(client, folder, pins);
    await writeFile(join(folder, pins.model, "config.json"), weights);
    expect(modelFaults(folder, pins)).toEqual([
      `the SHA-256 of config.json is ${sha256Of(weights)}, not ${sha256Of(config)}`,
    ]);
    await rm(join(folder, pins.model, "config.json"));
    expect(modelFaults(folder, pins)).toEqual(["config.json is missing"]);
  });
});

describe("MODEL_PINS", () => {
  it("pins a commit and the SHA-256 of each file", () => {
    expect(MODEL_PINS.revision).toMatch(/^[0-9a-f]{40}$/);
    for (const sha256 of Object.values(MODEL_PINS.files)) {
      expect(sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(sha256).not.toMatch(/^0+$/);
    }
  });
});
