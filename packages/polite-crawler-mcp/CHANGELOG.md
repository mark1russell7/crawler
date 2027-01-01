# Changelog

This file records the changes to `polite-crawler-mcp` in each version. The changes to the library are in the [changelog of polite-crawler](../../CHANGELOG.md).

`polite-crawler-mcp` uses semantic versioning. Before version 1.0.0, a minor version can break the API, and its section here tells you what to change. A patch version corrects errors or adds features.

## Unreleased

## 0.8.13 - 2027-01-01

- **The server uses polite-crawler 0.8.13.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.8.12 - 2026-12-30

- **The server uses polite-crawler 0.8.12.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.8.11 - 2026-12-30

- **The server uses polite-crawler 0.8.11.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.8.10 - 2026-12-29

- **The server uses polite-crawler 0.8.10.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.8.9 - 2026-12-27

- `fetch` has the option `maxBytes`: the most bytes of a page to keep for this call. A call with no option keeps 5 MiB, as before. The result has `truncated`, true when the crawler cut the page, also for a page from the store. A cut page in the store is read again when a call gives a larger limit. In `polite-crawler-mcp`, `crawl_fetch` has the input `max_bytes`, and each page of `crawl_fetch` and `crawl_site` has `truncated`.

## 0.8.8 - 2026-12-27

- **The server uses polite-crawler 0.8.8.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.8.7 - 2026-12-23

- **The server uses polite-crawler 0.8.7.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.8.6 - 2026-12-23

- **The server uses polite-crawler 0.8.6.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.8.5 - 2026-12-07

- **The entry `polite-crawler-mcp/module` gives the tools to the one procedures server.** The dev-tools server of `@procedures/mcp-dev-tools` loads it through `MCP_BUNDLES`. It gives the same tools, instructions and text blocks as the own server. The entry reads the variables of the server, and the crawler opens at the first use of a tool.
- **`crawlContent` finds a tool by its procedure path.** A host that names the tool `crawl.fetch` now gets the same first block as `crawl_fetch`.
- **The server uses `@procedures/client` and `@procedures/mcp-server` 0.71.4.**

## 0.8.4 - 2026-12-07

- **The server uses polite-crawler 0.8.4.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.8.3 - 2026-12-06

- **The server uses polite-crawler 0.8.3.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.8.2 - 2026-12-03

- **The server uses polite-crawler 0.8.2.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.8.1 - 2026-11-29

- **The server uses polite-crawler 0.8.1.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.8.0 - 2026-11-29

- **The server uses polite-crawler 0.8.0.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.7.14 - 2026-11-29

- **The server uses polite-crawler 0.7.14.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.7.13

An automated dependency update changes the shipped files, so this PATCH ships them.

## 0.7.12 - 2026-11-24

- **The server uses polite-crawler 0.7.12.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.7.11 - 2026-11-24

- **The server uses polite-crawler 0.7.11.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.7.10 - 2026-11-18

- **The server uses polite-crawler 0.7.10.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.7.9 - 2026-11-17

- **The server uses polite-crawler 0.7.9.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.7.8 - 2026-11-17

- **The server uses polite-crawler 0.7.8.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.7.7 - 2026-11-16

- **The server uses polite-crawler 0.7.7.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.7.6 - 2026-11-15

- **The server uses polite-crawler 0.7.6.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.7.5 - 2026-11-15

- **The server uses polite-crawler 0.7.5.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.7.4 - 2026-11-15

- **The server uses polite-crawler 0.7.4.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.7.3 - 2026-11-15

- **The server uses polite-crawler 0.7.3.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.7.2 - 2026-11-15

- **The server uses polite-crawler 0.7.2.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.7.1 - 2026-11-15

- **The server uses polite-crawler 0.7.1.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.7.0 - 2026-11-15

- **The server uses polite-crawler 0.7.0.** The changes of `polite-crawler/api` (a list of gates for two quotas, the guards `isApiError` and `isQuotaError`, the entry point `polite-crawler/text`) are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.6.3 - 2026-11-15

- **The server uses polite-crawler 0.6.3.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.6.2 - 2026-11-14

- **The server uses polite-crawler 0.6.2.** The new polls of `polite-crawler/api` (`fetchTransport` and `poll`) are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.6.1 - 2026-11-13

- **The server uses polite-crawler 0.6.1.** The new entry point `polite-crawler/api` is in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.6.0

The release train changes the range of `@procedures/client`, `@procedures/mcp-server` to a version outside the old range. The public types name @procedures/client, @procedures/mcp-server, so its new version outside the old range can change them.

### Breaking

- The range `^0.48.0` of `@procedures/client` in `dependencies` does not hold `0.55.0`, so it changes.
- The range `^0.48.0` of `@procedures/mcp-server` in `dependencies` does not hold `0.55.0`, so it changes.

## 0.5.2 - 2026-11-08

- **The server uses polite-crawler 0.5.2.** A render reads a page that navigates again and again: refer to the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.5.1 - 2026-11-08

- **The server uses polite-crawler 0.5.1.** The new entry point `polite-crawler/urls` is in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.5.0 - 2026-11-05

- **The server uses polite-crawler 0.5.0.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.4.0 - 2026-11-05

- **The server uses polite-crawler 0.4.0.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.3.1 - 2026-11-05

- **The server uses polite-crawler 0.3.1.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.3.0 - 2026-11-02

- **The server uses polite-crawler 0.3.0.** The changes of the library are in the [changelog of polite-crawler](../../CHANGELOG.md). The server does not change.

## 0.2.4 - 2026-10-25

- **A server can no longer stop the MCP server through undici.** The server needs undici 8.12.3 or later (CVE-2026-109869). The [changelog of polite-crawler](../../CHANGELOG.md) tells the fault.
- **A robots.txt or a query with many repeated characters no longer stops the server.** The parser of robots.txt and the reader of the `crawl_find` query took polynomial time. With this version, they take linear time. The [changelog of polite-crawler](../../CHANGELOG.md) gives the inputs.

## 0.2.3 - 2026-10-25

- **A shorter tool list.** A session reads the tool definitions and the instructions of the server in each turn. The text is approximately 28% shorter, by the count of part A of the eval (the cl100k proxy tokenizer).
  - With all nine tools, the count goes from 8,268 to 5,972 tokens. The instructions go from 220 to 131, and the tool list from 8,048 to 5,841. The name, the description and the input schema of each tool, with the instructions, go from 3,351 to 2,372 tokens. The Claude API takes only these fields of a tool.
  - The descriptions keep the purpose of each tool, when to use it, its key parameters and the safety rules. The schemas give the types, the defaults and the limits, so the text does not tell them again. The README and the site keep the long explanations.
  - The names of the tools and of the parameters, the schemas and the results do not change. `INSTRUCTIONS` has a new text, and its type is `string`.
  - A test (`src/tool-cost.test.ts`) prints the counts and stops them from growing again.
- **The option `tools` gives fewer tools.** `--tools quote` gives only `crawl_fetch`, `crawl_find`, `crawl_read` and `crawl_verify`, at 2,404 tokens (1,039 for the fields that the Claude API takes). `--tools` also takes tool names with commas.
  - `createMcpServer`, `startMcpServer`, `startMcpHttpServer` and `crawlTools` take the same names in the option `tools` (`CrawlToolOptions`). The default stays all nine tools.
  - The instructions of the server name only the chosen tools. A name that is not a tool stops the server at start, and the command line exits with code 2.
- **`crawl_read` tells where its text stops.** The text of a document stops at 50,000 characters. The description tells the model that `crawl_verify` also finds a quote past that point.
- **The server uses polite-crawler 0.2.3.** The new options of the watch list are in the [changelog of polite-crawler](../../CHANGELOG.md).

## 0.2.2 - 2026-10-25

- **An error of the embedder no longer stops the server.** The server uses polite-crawler 0.2.2. With `--embedder`, two hybrid searches that shared a text and both failed stopped the process with an unhandled rejection. With this version, the error goes only to the tool calls.

## 0.2.1 - 2026-10-19

- **The tiers of the API.** The package has a report of its API that CI compares (`api/index.api.md`). `crawlHostOptions`, `crawlTools`, `crawlContent`, `serveMcpHttp` and `INSTRUCTIONS` have the tag `@beta`: a minor version can change them. The server, its options and the rules of the token are stable. [`docs/API-REVIEW.md`](https://github.com/mark1russell7/crawler/blob/main/docs/API-REVIEW.md) gives the reasons.
- **The loopback Host rule also on a remote bind.** With `allowRemote`, the HTTP server accepted any `Host` header. A request that comes to a loopback address (127.0.0.1 or ::1) needs a loopback name in `Host`, also when the server listens on other addresses too. Thus a web page cannot reach the server through 127.0.0.1 by DNS rebinding. A request to another address of the server does not change.

## 0.2.0 - 2026-10-19

- **The first version.** The MCP server of polite-crawler moves out of the entry point `polite-crawler/mcp` into this package, so the library depends on no MCP SDK and no `zod`. The version starts at 0.2.0, the version of polite-crawler that it goes with, so the MCP registry entry keeps a version above 0.1.4.
  - `npx -y polite-crawler-mcp` starts the server on the standard input and output. It takes the options of `polite-crawler mcp`.
  - The nine tools (`crawl_fetch`, `crawl_find`, `crawl_read`, `crawl_verify`, `crawl_extract`, `crawl_discover`, `crawl_site`, `crawl_diff` and `crawl_watch_list`) keep their names, their parameters, their answers and the envelope of the page text.
  - The tools are procedures on the shared MCP host of `@procedures/mcp-server` (`createMcpHost`). The host gives the stdio and Streamable HTTP faces, the MCP tasks of `crawl_site` and `crawl_discover`, elicitation and progress.
  - A client sees these differences from `polite-crawler mcp` 0.1.4. A GET of `/mcp` without a session gets 404, not 400. A tool error also carries `_meta.code`. The text of an error in the parameters comes from the validator of the procedure, not from the MCP SDK.
  - Over HTTP, the refusals of the endpoint itself (no session, the session limit, a body that is too large) carry the JSON-RPC code -32001 with `data.code`, not -32000. The listener of the package checks the token, the host and the origin as in 0.1.4. The face of the host does not check the host or the token again.
  - The HTTP server keeps at most 32 sessions, as before. Before, a new session above the limit closed the session that was idle longest. In 0.2.0, a session with an open stream or a call in progress is not idle. When each of the 32 sessions is busy, the new session gets 503 with `Retry-After`.
  - `createMcpServer` gives a `CrawlMcpServer` with `connect(transport)` and `close()`. Before, it gave an `McpServer` of the MCP SDK.
  - The store of the tasks is `McpTaskStore` of `@procedures/mcp-server`, in place of `CrawlTaskStore`. Its `running()` gives `createdAt` and `updatedAt`.
  - `startMcpHttpServer`, `mcpHttpHost` (the MCP host of the daemon of polite-crawler), `MCP_HTTP_DEFAULTS`, `makeToken`, `sameToken` and `checkToken` keep their behavior.
  - `crawlTools`, `crawlHostOptions` and `crawlContent` put the tools on an MCP host of your own.
