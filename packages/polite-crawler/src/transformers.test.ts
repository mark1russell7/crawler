import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Embedder } from "./embed.ts";
import { removeDir, tempDir } from "./test-helpers.ts";
import { MODEL_DIR_VARIABLE, MODEL_PINS, modelFaults } from "./test-model.ts";
import { tinyVector, writeTinyModel } from "./test-tiny-model.ts";
import type { FeatureExtractor, TransformersModule } from "./transformers.ts";
import { NO_TRANSFORMERS, TRANSFORMERS_MODELS, transformersEmbedder } from "./transformers.ts";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface Loaded {
  readonly model: string;
  readonly options: Parameters<TransformersModule["pipeline"]>[2];
}

/** This function gives a mock of the module: a pipeline that gives a vector of the length of each text. */
const mockModule = (
  width = 3,
): {
  readonly load: () => Promise<TransformersModule>;
  readonly loads: Loaded[];
  readonly calls: Array<{ texts: string[]; pooling: string; normalize: boolean }>;
  readonly disposed: { count: number };
  shape: ((texts: string[]) => readonly number[]) | undefined;
} => {
  const loads: Loaded[] = [];
  const calls: Array<{ texts: string[]; pooling: string; normalize: boolean }> = [];
  const disposed = { count: 0 };
  const mock = {
    loads,
    calls,
    disposed,
    shape: undefined as ((texts: string[]) => readonly number[]) | undefined,
    load: (): Promise<TransformersModule> =>
      Promise.resolve({
        pipeline: (_task, model, options) => {
          loads.push({ model, options });
          const run = ((texts: string[], call: { pooling: string; normalize: boolean }) => {
            calls.push({ texts, ...call });
            const data = new Float32Array(texts.length * width);
            texts.forEach((text, row) => {
              data[row * width] = text.length;
              data[row * width + 1] = row;
            });
            return Promise.resolve({ data, dims: mock.shape?.(texts) ?? [texts.length, width] });
          }) as FeatureExtractor;
          run.dispose = () => {
            disposed.count += 1;
            return Promise.resolve();
          };
          return Promise.resolve(run);
        },
      }),
  };
  return mock;
};

describe("transformersEmbedder with a mock of transformers.js", () => {
  it("loads the q8 model one time, with the pooling of the model and normalized vectors", async () => {
    const mock = mockModule(384);
    const embedder = transformersEmbedder({ cacheDir: "/tmp/models", batch: 2 }, mock.load);
    expect(embedder.id).toBe("transformers:Xenova/bge-small-en-v1.5:q8:cls");
    expect(embedder.dimensions).toBe(384);
    expect(embedder.maxInputTokens).toBe(512);
    expect(mock.loads).toEqual([]);
    const vectors = await embedder.embed(["a", "bb", "ccc"], {});
    expect(mock.loads).toEqual([
      {
        model: "Xenova/bge-small-en-v1.5",
        options: { dtype: "q8", cache_dir: "/tmp/models" },
      },
    ]);
    expect(mock.calls).toEqual([
      { texts: ["a", "bb"], pooling: "cls", normalize: true },
      { texts: ["ccc"], pooling: "cls", normalize: true },
    ]);
    expect(vectors.map((vector) => vector.length)).toEqual([384, 384, 384]);
  });

  it("gives one vector for each text, and adds the prefix of a question", async () => {
    const mock = mockModule();
    const embedder = transformersEmbedder(
      { model: "Xenova/all-MiniLM-L6-v2", quantized: false, localOnly: true, dimensions: 3 },
      mock.load,
    );
    expect(embedder.id).toBe("transformers:Xenova/all-MiniLM-L6-v2:fp32:mean");
    const vectors = await embedder.embed(["one", "three"], { purpose: "document" });
    expect(vectors.map((vector) => [...vector])).toEqual([
      [3, 0, 0],
      [5, 1, 0],
    ]);
    await embedder.embed(["q"], { purpose: "query" });
    expect(mock.calls.map((call) => [call.texts, call.pooling])).toEqual([
      [["one", "three"], "mean"],
      [["q"], "mean"],
    ]);
    expect(mock.loads[0]!.options).toEqual({ dtype: "fp32", local_files_only: true });
    const bge = transformersEmbedder({ dimensions: 3 }, mockModule().load);
    await bge.embed(["what is rye"], { purpose: "query" });
    expect(await bge.embed([], {})).toEqual([]);
    expect(TRANSFORMERS_MODELS["Xenova/bge-small-en-v1.5"]!.queryPrefix).toMatch(/^Represent/);
  });

  it("learns the dimensions of a model that it does not know, and checks the shape", async () => {
    const mock = mockModule(5);
    const embedder = transformersEmbedder(
      { model: "someone/model", documentPrefix: "passage: " },
      mock.load,
    );
    expect(embedder.dimensions).toBe(0);
    expect(embedder.maxInputTokens).toBe(256);
    expect(embedder.id).toMatch(/^transformers:someone\/model:q8:mean#[0-9a-f]{8}$/);
    await embedder.embed(["x"], {});
    expect(embedder.dimensions).toBe(5);
    expect(mock.calls[0]!.texts).toEqual(["passage: x"]);
    mock.shape = () => [1, 7];
    await expect(embedder.embed(["x"], {})).rejects.toThrow(/7 dimensions, not 5/);
    mock.shape = () => [2, 5];
    await expect(embedder.embed(["x"], {})).rejects.toThrow(/shape \[2, 5\]/);
    mock.shape = () => [1, 0];
    await expect(embedder.embed(["x"], {})).rejects.toThrow(/shape/);
    expect(() => transformersEmbedder({ model: "" })).toThrow(RangeError);
    expect(() => transformersEmbedder({ pooling: "max" as never })).toThrow(/pooling/);
  });

  it("says how to install transformers.js when it is missing, and tries again later", async () => {
    let installed = false;
    const mock = mockModule();
    const embedder = transformersEmbedder({ dimensions: 3 }, () =>
      installed ? mock.load() : Promise.reject(new Error("Cannot find package")),
    );
    const error = await embedder.embed(["x"], {}).then(
      () => undefined,
      (failure: unknown) => failure as Error,
    );
    expect(error?.message).toBe(NO_TRANSFORMERS);
    expect(error?.message).toMatch(/npm install @huggingface\/transformers/);
    expect((error!.cause as Error).message).toBe("Cannot find package");
    installed = true;
    expect(await embedder.embed(["x"], {})).toHaveLength(1);
  });

  it("stops at the signal, and releases the model at close", async () => {
    const mock = mockModule();
    const embedder = transformersEmbedder({ dimensions: 3, batch: 1 }, mock.load);
    const controller = new AbortController();
    controller.abort(new Error("stopped"));
    await expect(embedder.embed(["x"], { signal: controller.signal })).rejects.toThrow("stopped");
    await embedder.close?.();
    expect(mock.disposed.count).toBe(0);
    await embedder.embed(["x"], {});
    await embedder.close?.();
    expect(mock.disposed.count).toBe(1);
    // a close does not stop a later use: the model loads again
    await embedder.embed(["x"], {});
    expect(mock.loads).toHaveLength(2);
    const failing = transformersEmbedder({ dimensions: 3 }, () => Promise.reject(new Error("no")));
    await expect(failing.embed(["x"], {})).rejects.toThrow(NO_TRANSFORMERS);
    await failing.close?.();
  });
});

const SENTENCES = [
  "The cat sits on the mat.",
  "A kitten is resting on a rug.",
  "The stock market fell sharply today.",
];

/** This function examines the vectors of the sentences: the length, the norm, and that similar sentences are closer. */
const expectSimilarSentences = async (embedder: Embedder): Promise<Float32Array[]> => {
  const vectors = await embedder.embed(SENTENCES, {});
  const [cat, kitten, market] = vectors;
  expect(embedder.dimensions).toBe(384);
  for (const vector of [cat, kitten, market]) {
    expect(vector).toHaveLength(384);
    expect(Math.hypot(...vector!)).toBeCloseTo(1, 3);
  }
  const cosine = (a: Float32Array, b: Float32Array): number =>
    a.reduce((sum, value, at) => sum + value * b[at]!, 0);
  expect(cosine(cat!, kitten!)).toBeGreaterThan(cosine(cat!, market!) + 0.1);
  return vectors;
};

/**
 * This function gives a load of the real transformers.js that reads only one folder. The option `localOnly` is not
 * sufficient: `pipeline` of transformers.js 4.3 lists its files with no `cache_dir` and no `local_files_only`, so it
 * asks the Hub. Thus the load also sets `env`, and a request that it does not stop fails here.
 */
const localTransformers = (
  cacheDir: string,
): { readonly load: () => Promise<TransformersModule>; readonly requests: string[] } => {
  const requests: string[] = [];
  return {
    requests,
    load: async () => {
      const module = await import("@huggingface/transformers");
      module.env.cacheDir = cacheDir;
      module.env.allowRemoteModels = false;
      module.env.fetch = (input: string | URL) => {
        requests.push(String(input));
        return Promise.reject(new Error(`a test makes no request: ${String(input)}`));
      };
      return module as unknown as TransformersModule;
    },
  };
};

// transformers.js, its tokenizer and its runtime are real here. The model is tiny, and the test writes it.
describe("transformersEmbedder with transformers.js and a tiny local model", () => {
  // transformers.js keeps the list of files of each model name, so each test has its own name
  const tiny = async (
    model: string,
  ): Promise<{ folder: string; embedder: Embedder; requests: string[] }> => {
    const cacheDir = await tempDir("tiny-model");
    cleanups.push(() => removeDir(cacheDir));
    await writeTinyModel(cacheDir, model);
    const { load, requests } = localTransformers(cacheDir);
    const embedder = transformersEmbedder({ model, cacheDir, localOnly: true }, load);
    cleanups.push(() => embedder.close?.());
    return { folder: join(cacheDir, model), embedder, requests };
  };

  it("gives the mean of the tokens with no request, and similar sentences are closer", async () => {
    const { embedder, requests } = await tiny("example/tiny");
    const vectors = await expectSimilarSentences(embedder);
    // the sentences have different lengths, so the shorter ones have pads, which do not count
    vectors.forEach((vector, row) => {
      const wanted = tinyVector(SENTENCES[row]!);
      vector.forEach((value, at) => expect(value).toBeCloseTo(wanted[at]!, 5));
    });
    expect(requests).toEqual([]);
  });

  it("rejects when a file of the model is not in the folder, and makes no request", async () => {
    const { folder, embedder, requests } = await tiny("example/tiny-with-no-weights");
    await rm(join(folder, "onnx", "model_quantized.onnx"));
    await expect(embedder.embed(["x"], {})).rejects.toThrow(/model_quantized\.onnx/);
    expect(requests).toEqual([]);
  });
});

// The one test with the real model (about 23 MB). It makes no request: it reads a copy with a pinned revision, and it
// examines the SHA-256 of each file first. The job "The real model" of ci.yml gives it the copy from the cache of CI.
describe("transformersEmbedder with the real model", () => {
  it("loads Xenova/all-MiniLM-L6-v2, and similar sentences are closer", async ({ skip }) => {
    const cacheDir = process.env[MODEL_DIR_VARIABLE];
    if (cacheDir === undefined || cacheDir === "")
      return skip(`the real model did not run: ${MODEL_DIR_VARIABLE} names no copy of the model`);
    expect(modelFaults(cacheDir)).toEqual([]);
    const { load, requests } = localTransformers(cacheDir);
    const embedder = transformersEmbedder(
      { model: MODEL_PINS.model, cacheDir, localOnly: true },
      load,
    );
    cleanups.push(() => embedder.close?.());
    await expectSimilarSentences(embedder);
    expect(requests).toEqual([]);
  }, 180_000);
});
