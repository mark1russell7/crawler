import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * These helpers are for the tests of the package. They are not part of the API.
 *
 * The tiny model is a real ONNX model with a real tokenizer, which the test writes to a folder. Its one
 * node reads a row of a table for each token. Thus transformers.js and its runtime do their full work
 * with no download, and a test can calculate each vector.
 */

/** This value is the length of each vector, the same as in `all-MiniLM-L6-v2`. */
export const TINY_DIMENSIONS = 384;

const SPECIAL = ["[PAD]", "[UNK]", "[CLS]", "[SEP]"] as const;

/** The words of one group have a similar meaning: they share one dimension. */
const GROUPS: readonly (readonly string[])[] = [
  ["cat", "kitten"],
  ["sits", "resting"],
  ["mat", "rug"],
  ["stock", "market"],
  ["fell", "sharply", "today"],
];

/** These words have almost no meaning, so their weight is small. */
const SMALL = ["the", "a", "is", "on", "."];

const VOCABULARY: readonly string[] = [...SPECIAL, ...GROUPS.flat(), ...SMALL];

/** This function gives the row of one token in the table of the model. */
const rowOf = (token: string): Float32Array => {
  const row = new Float32Array(TINY_DIMENSIONS);
  const own = GROUPS.length + VOCABULARY.indexOf(token);
  const group = GROUPS.findIndex((words) => words.includes(token));
  if (group !== -1) {
    row[group] = 1;
    row[own] = 0.25;
  } else {
    // The pad has a very large row, so a mean that counts the pads is far from the correct vector.
    row[own] = token === "[PAD]" ? 100 : 0.125;
  }
  return row;
};

/** This function calculates the vector that the tiny model gives for a text: the mean of its tokens, with a length of 1. */
export const tinyVector = (text: string): Float32Array => {
  const words = text.toLowerCase().match(/[a-z]+|\./g) ?? [];
  const sum = new Float32Array(TINY_DIMENSIONS);
  for (const token of ["[CLS]", ...words, "[SEP]"]) {
    rowOf(VOCABULARY.includes(token) ? token : "[UNK]").forEach((value, at) => {
      sum[at]! += value;
    });
  }
  const length = Math.hypot(...sum);
  return sum.map((value) => value / length);
};

// The part of the protobuf format that an ONNX file needs: numbers, and fields with a length.
const varint = (value: number): Buffer => {
  const bytes: number[] = [];
  let rest = value;
  while (rest > 127) {
    bytes.push((rest % 128) + 128);
    rest = Math.floor(rest / 128);
  }
  bytes.push(rest);
  return Buffer.from(bytes);
};
const int = (field: number, value: number): Buffer =>
  Buffer.concat([varint(field * 8), varint(value)]);
const block = (field: number, ...parts: readonly (Buffer | string)[]): Buffer => {
  const body = Buffer.concat(parts.map((part) => Buffer.from(part as string)));
  return Buffer.concat([varint(field * 8 + 2), varint(body.length), body]);
};

const FLOAT = 1;
const INT64 = 7;

/** This function gives a `ValueInfoProto`: the name, the type and the shape of an input or an output. */
const valueInfo = (
  field: number,
  name: string,
  type: number,
  shape: readonly (string | number)[],
): Buffer => {
  const dims = shape.map((dim) => block(1, typeof dim === "number" ? int(1, dim) : block(2, dim)));
  return block(field, block(1, name), block(2, block(1, int(1, type), block(2, ...dims))));
};

/** This function gives the bytes of the ONNX model: one `Gather` of the table by `input_ids`. */
const onnxModel = (): Buffer => {
  const table = Buffer.alloc(VOCABULARY.length * TINY_DIMENSIONS * 4);
  VOCABULARY.forEach((token, row) => {
    rowOf(token).forEach((value, column) => {
      table.writeFloatLE(value, (row * TINY_DIMENSIONS + column) * 4);
    });
  });
  const tokens = ["batch", "tokens"];
  const graph = block(
    7,
    block(
      1,
      block(1, "table"),
      block(1, "input_ids"),
      block(2, "last_hidden_state"),
      block(4, "Gather"),
    ),
    block(2, "tiny"),
    block(
      5,
      int(1, VOCABULARY.length),
      int(1, TINY_DIMENSIONS),
      int(2, FLOAT),
      block(8, "table"),
      block(9, table),
    ),
    valueInfo(11, "input_ids", INT64, tokens),
    valueInfo(11, "attention_mask", INT64, tokens),
    valueInfo(11, "token_type_ids", INT64, tokens),
    valueInfo(12, "last_hidden_state", FLOAT, [...tokens, TINY_DIMENSIONS]),
  );
  // the version of the format is 8, and the version of the operators is 13
  return Buffer.concat([int(1, 8), graph, block(8, int(2, 13))]);
};

/** This function writes the tiny model to a cache folder of transformers.js, with the name of a model of the Hub. */
export const writeTinyModel = async (cacheDir: string, model: string): Promise<void> => {
  const folder = join(cacheDir, model);
  await mkdir(join(folder, "onnx"), { recursive: true });
  const id = (token: string): number => VOCABULARY.indexOf(token);
  const special = SPECIAL.map((content) => ({
    id: id(content),
    content,
    single_word: false,
    lstrip: false,
    rstrip: false,
    normalized: false,
    special: true,
  }));
  const token = (name: string): object => ({ SpecialToken: { id: name, type_id: 0 } });
  const files: Readonly<Record<string, object>> = {
    "config.json": { model_type: "bert", hidden_size: TINY_DIMENSIONS },
    "tokenizer_config.json": {
      tokenizer_class: "BertTokenizer",
      model_max_length: 512,
      pad_token: "[PAD]",
      unk_token: "[UNK]",
      cls_token: "[CLS]",
      sep_token: "[SEP]",
    },
    "tokenizer.json": {
      version: "1.0",
      truncation: null,
      padding: null,
      added_tokens: special,
      normalizer: {
        type: "BertNormalizer",
        clean_text: true,
        handle_chinese_chars: true,
        strip_accents: null,
        lowercase: true,
      },
      pre_tokenizer: { type: "BertPreTokenizer" },
      post_processor: {
        type: "TemplateProcessing",
        single: [token("[CLS]"), { Sequence: { id: "A", type_id: 0 } }, token("[SEP]")],
        pair: [],
        special_tokens: Object.fromEntries(
          ["[CLS]", "[SEP]"].map((name) => [name, { id: name, ids: [id(name)], tokens: [name] }]),
        ),
      },
      decoder: { type: "WordPiece", prefix: "##", cleanup: true },
      model: {
        type: "WordPiece",
        unk_token: "[UNK]",
        continuing_subword_prefix: "##",
        max_input_chars_per_word: 100,
        vocab: Object.fromEntries(VOCABULARY.map((word, at) => [word, at])),
      },
    },
  };
  for (const [name, value] of Object.entries(files))
    await writeFile(join(folder, name), JSON.stringify(value));
  await writeFile(join(folder, "onnx", "model_quantized.onnx"), onnxModel());
};
