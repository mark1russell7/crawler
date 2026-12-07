#!/usr/bin/env node
import { UsageError, optionsOf } from "./options.ts";

// This file imports only Node.js, the version and the tool names at start (through `options.ts`),
// so `--version` and `--help` answer at once. The server loads the crawler and the MCP host.

// node:sqlite of Node.js 22 writes "SQLite is an experimental feature" to the standard error at
// each start. The command removes only that warning, before the store loads node:sqlite.
const emitWarning = process.emitWarning.bind(process) as (
  warning: string | Error,
  ...rest: unknown[]
) => void;
process.emitWarning = ((warning: string | Error, ...rest: unknown[]): void => {
  const first: unknown = rest[0];
  const kind =
    typeof first === "string"
      ? first
      : typeof first === "object" && first !== null && "type" in first
        ? first.type
        : warning instanceof Error
          ? warning.name
          : undefined;
  const text = typeof warning === "string" ? warning : warning.message;
  if (kind === "ExperimentalWarning" && text.startsWith("SQLite is an experimental feature"))
    return;
  emitWarning(warning, ...rest);
}) as typeof process.emitWarning;

const main = async (args: readonly string[]): Promise<number> => {
  const parsed = await optionsOf(args, process.env);
  if (typeof parsed === "string") {
    process.stdout.write(`${parsed}\n`);
    return 0;
  }
  const { startMcpServer } = await import("./server.ts");
  await startMcpServer({
    ...parsed.options,
    allowUserProvided: parsed.allowUserProvided,
    tools: parsed.tools,
  });
  return 0;
};

main(process.argv.slice(2)).then(
  (code) => {
    if (code !== 0) process.exitCode = code;
  },
  (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    const usage = error instanceof UsageError;
    process.stderr.write(
      `polite-crawler-mcp: ${message}${usage ? " (polite-crawler-mcp --help lists the options)" : ""}\n`,
    );
    process.exitCode = usage ? 2 : 1;
  },
);
