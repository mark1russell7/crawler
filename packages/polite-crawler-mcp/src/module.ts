/*
 * The module entry of the tools of polite-crawler. A procedures server that loads modules serves
 * the nine tools in its own process, with no second MCP server. The dev-tools server of
 * `@procedures/mcp-dev-tools` loads this entry when `MCP_BUNDLES` names it.
 *
 * The entry reads its options from the environment, as `polite-crawler-mcp` with no arguments
 * reads them (`envOptions`). A mistake in a variable stops the load with a message. The import
 * registers nothing, starts nothing and opens no store: the crawler opens at the first use of a
 * tool (`openServerCrawler`, as the own server opens it). The tools give the same text blocks as
 * the own server, because the module gives its content hook (`crawlContent`) to the server.
 */
import type { AnyProcedure, ProcedureContext, ProcedureModule } from "@procedures/client";
import { defineModule } from "@procedures/client";
import type { McpToolContentHook } from "@procedures/mcp-server";
import type { PoliteCrawler } from "polite-crawler";
import { envOptions } from "./options.ts";
import { openServerCrawler } from "./server.ts";
import { CRAWL_NAMESPACE, chooseTools } from "./tool-names.ts";
import type { CrawlToolOptions } from "./tools.ts";
import { crawlContent, crawlTools, instructionsFor } from "./tools.ts";

const { options, allowUserProvided, tools } = await envOptions(process.env);
const toolOptions: CrawlToolOptions = { allowUserProvided, tools };

// crawlTools reads only `hybrid` of the crawler when it makes the tools: the find tool takes rank
// hybrid when there is an embedder. Thus a stand-in gives the tool list before the store opens.
const listing = {
  hybrid: options.embedder === undefined ? undefined : { embedder: options.embedder },
} as unknown as PoliteCrawler;

/** The tools over the real crawler, by procedure path, after the first use of a tool. */
let opened: Promise<ReadonlyMap<string, AnyProcedure>> | undefined;
const openTools = (): Promise<ReadonlyMap<string, AnyProcedure>> => {
  opened ??= openServerCrawler(options).then(
    ({ crawler, renderOff }) =>
      new Map(
        crawlTools(crawler, { ...toolOptions, renderOff }).map((one) => [one.path.join("."), one]),
      ),
    (error: unknown) => {
      // the next call tries again
      opened = undefined;
      throw error;
    },
  );
  return opened;
};

/** Each tool has the schemas of the tool list, and its handler opens the crawler at the first use of a tool. */
const procedures = crawlTools(listing, toolOptions).map((shape): AnyProcedure => ({
  ...shape,
  handler: async (input: unknown, ctx: ProcedureContext): Promise<unknown> => {
    const key = shape.path.join(".");
    const real = (await openTools()).get(key);
    if (real?.handler === undefined) throw new Error(`the tool ${key} has no handler`);
    return real.handler(input, ctx);
  },
}));

/**
 * This module holds the procedures of the chosen tools. Their handlers open the crawler at the first use of a tool.
 *
 * @beta
 */
const crawlModule: ProcedureModule = defineModule("polite-crawler", procedures);
export default crawlModule;

/**
 * These are the namespaces of the tools of the module: a server exposes these procedures as tools.
 *
 * @beta
 */
export const mcpNamespaces: readonly string[] = [CRAWL_NAMESPACE];

/**
 * These are the instructions of the own server for the same tools. The server gives them to the model.
 *
 * @beta
 */
export const mcpInstructions: string = instructionsFor(chooseTools(tools));

/**
 * This content hook gives the text blocks of the own server: the JSON of the crawler, then the web text.
 *
 * @beta
 */
export const mcpContent: McpToolContentHook = crawlContent;
