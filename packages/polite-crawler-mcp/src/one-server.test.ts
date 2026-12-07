/**
 * The tools of polite-crawler in the one procedures server. The dev-tools server of
 * `@procedures/mcp-dev-tools` loads the module entry (`src/module.ts`) through `MCP_BUNDLES`. The
 * one server must list the same tools as the own server of this package, give the same
 * instructions, and give the same text blocks for each call, with the same envelopes of web text.
 *
 * The one server names a tool by its path with dots, for example `crawl.fetch`. An MCP client that
 * permits only letters, digits, `_` and `-` in a tool name, for example Claude Code, changes each
 * other character to `_`. So the test compares `crawl.fetch` with `crawl_fetch`.
 *
 * Each server has its own copy of one seeded store, so the calls send no request. An envelope has
 * a random id and a copy has an age, so the test replaces the two before it compares.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { cp } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PoliteCrawler } from "polite-crawler";
import { openCrawler } from "polite-crawler";
import {
  TSX,
  childEnv,
  removeDir,
  seedStore,
  tempDir,
} from "../../polite-crawler/src/test-surfaces.ts";
import type { CrawlMcpServer } from "./server.ts";
import { createMcpServer } from "./server.ts";
import { TOOL_NAMES } from "./tool-names.ts";
import { SERVER_NAME } from "./version.ts";

const packageDir = fileURLToPath(new URL("..", import.meta.url));
const moduleFile = fileURLToPath(new URL("./module.ts", import.meta.url));
// The package gives only its main entry, so the bin is next to it
const oneServerBin = join(
  dirname(createRequire(import.meta.url).resolve("@procedures/mcp-dev-tools")),
  "bin.js",
);

/** A tool name as an MCP client that permits only letters, digits, `_` and `-` gives it. */
const clientName = (name: string): string => name.replace(/[^A-Za-z0-9_-]/g, "_");

type Result = Awaited<ReturnType<Client["callTool"]>>;
type Tools = Awaited<ReturnType<Client["listTools"]>>["tools"];

/** The parts of each tool that the model reads, by the name that the client gives, in the order of the names. */
const shape = (tools: Tools) =>
  tools
    .map((t) => ({
      name: clientName(t.name),
      title: t.title,
      description: t.description,
      inputSchema: t.inputSchema,
      outputSchema: t.outputSchema,
      annotations: t.annotations,
    }))
    .toSorted((a, b) => (a.name < b.name ? -1 : 1));

/** This function replaces the random id of each envelope and the age of each copy in a value. */
const steady = (value: unknown): unknown => {
  if (typeof value === "string")
    return value.replace(/ id="[0-9a-f]{8}"/g, ' id="ID"').replace(/"age":"[^"]*"/g, '"age":"AGE"');
  if (Array.isArray(value)) return value.map(steady);
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        key === "age" && typeof item === "string" ? "AGE" : steady(item),
      ]),
    );
  return value;
};

/** The parts of a result of a tool that the model reads. */
const partsOf = (result: Result) =>
  steady({
    content: result.content,
    structuredContent: result.structuredContent,
    isError: result.isError === true,
  });

const SLOW = 60_000;
let storeOwn: string;
let storeOne: string;
let crawler: PoliteCrawler;
let server: CrawlMcpServer;
let own: Client;
let one: Client;

beforeAll(async () => {
  storeOwn = await tempDir("own-store");
  storeOne = await tempDir("one-store");
  await seedStore(storeOwn);
  await cp(storeOwn, storeOne, { recursive: true });
  crawler = openCrawler({ dir: storeOwn, renderer: false });
  server = createMcpServer(crawler);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  own = new Client({ name: "test", version: "0.0.0" });
  await own.connect(clientSide);
  // tsx loads the module entry from its TypeScript source, as in a working copy of the repository
  one = new Client({ name: "test", version: "0.0.0" });
  await one.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["--import", TSX, oneServerBin],
      cwd: packageDir,
      env: childEnv({
        MCP_BUNDLES: moduleFile,
        MCP_SERVER_NAME: SERVER_NAME,
        POLITE_CRAWLER_DIR: storeOne,
      }) as Record<string, string>,
      stderr: "ignore",
    }),
  );
}, SLOW);

afterAll(async () => {
  await one?.close();
  await own?.close();
  await server?.close();
  await crawler?.close();
  await removeDir(storeOne);
  await removeDir(storeOwn);
}, SLOW);

/** This function gives the document id of a stored page from the own server. The stored copy answers. */
const docOf = async (url: string): Promise<string> => {
  const result = await own.callTool({
    name: "crawl_fetch",
    arguments: { urls: [url], max_age: "3650d" },
  });
  const doc = (result.structuredContent as { pages: Array<{ doc: string | null }> }).pages[0]?.doc;
  expect(doc, url).toBeTypeOf("string");
  return doc!;
};

describe("the tools of polite-crawler in the one procedures server", () => {
  it("lists the same nine tools, with the same descriptions, schemas and hints", async () => {
    const ownTools = shape((await own.listTools()).tools);
    expect(ownTools.map((t) => t.name)).toEqual(TOOL_NAMES.toSorted());
    expect(shape((await one.listTools()).tools)).toEqual(ownTools);
  });

  it("gives the same instructions to the client", () => {
    expect(own.getInstructions()).toBeDefined();
    expect(one.getInstructions()).toBe(own.getInstructions());
  });

  it(
    "gives the same text blocks for each call, with the envelopes of web text",
    async () => {
      const bakery = await docOf("https://bakery.example/");
      const members = await docOf("https://members.example/");
      const calls: ReadonlyArray<{
        readonly tool: string;
        readonly arguments: Record<string, unknown>;
        readonly web?: true;
        readonly refused?: true;
      }> = [
        { tool: "find", arguments: { q: "bread" }, web: true },
        {
          tool: "fetch",
          arguments: { urls: ["https://bakery.example/"], max_age: "3650d" },
          web: true,
        },
        { tool: "read", arguments: { doc: bakery, length: 300 }, web: true },
        {
          tool: "verify",
          arguments: { doc: bakery, quote: "baked every morning before dawn" },
          web: true,
        },
        // a page that asks not to be AI input: the two servers hold back its text
        { tool: "read", arguments: { doc: members } },
        { tool: "watch_list", arguments: {} },
        { tool: "read", arguments: { doc: "no-such-document" }, refused: true },
      ];
      for (const call of calls) {
        const label = `${call.tool} ${JSON.stringify(call.arguments)}`;
        const ownResult = await own.callTool({
          name: `crawl_${call.tool}`,
          arguments: call.arguments,
        });
        const oneResult = await one.callTool({
          name: `crawl.${call.tool}`,
          arguments: call.arguments,
        });
        // the two servers must not agree only because the two refuse the call
        expect(ownResult.isError === true, label).toBe(call.refused === true);
        // the second block holds the web text in envelopes
        const blocks = ownResult.content as Array<{ type: string; text: string }>;
        expect(blocks[1]?.text.includes("<untrusted-web-content") === true, label).toBe(
          call.web === true,
        );
        expect(partsOf(oneResult), label).toEqual(partsOf(ownResult));
      }
    },
    SLOW,
  );
});
