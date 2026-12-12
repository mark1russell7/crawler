import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import {
  contextValue,
  defineContextKeys,
  incomingContext,
  withContext,
  withInternalCall,
} from "@mark1russell7/otel-ts/context";
import { startNodeTelemetry } from "@mark1russell7/otel-ts/node";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import type { PropagationTransport } from "@mark1russell7/rigor-testkit/propagation";
import {
  formatPropagationReport,
  localTransport,
  propagationGate,
} from "@mark1russell7/rigor-testkit/propagation";
import { context, SpanKind, trace } from "@opentelemetry/api";
import type { ReadableSpan } from "@opentelemetry/sdk-trace";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchTransport, send } from "./api.ts";
import { FileBlobStore } from "./blobs.ts";
import { Crawler } from "./crawler.ts";
import { DocIndex } from "./docs.ts";
import { CaptureLog } from "./log.ts";
import { HostScheduler } from "./politeness.ts";
import { fakeClock, removeDir, tempDir } from "./test-helpers.ts";
import { TRACER_NAME } from "./trace.ts";

/**
 * The propagation gate of rigor-testkit over HTTP. A polite fetch in a context sends `traceparent`
 * and `baggage` to a server on the loopback. The server reads the context of the request, as a
 * service does. The context id must go to the client span, the server span, and the span, the log
 * records and the metrics of the handler. The SDK is the one of otel-ts, as in a program. Thus a
 * release cannot drop the context of the caller.
 */

const KEY = "request.id";
const SERVER_SPAN = "GET /gate";

/** The capture of rigor-testkit. The SDK of otel-ts exports to it, as in a program. */
const capture = captureTelemetry({ sdk: "external" });

let telemetry: ReturnType<typeof startNodeTelemetry> | undefined;
let handler: (() => Promise<void>) | undefined;
let base = "";
let host = "";
let dir = "";
let log: CaptureLog | undefined;
let crawler: Crawler | undefined;
/** The count of the calls, for a new path in each call: a stored copy sends no request. */
let calls = 0;

/**
 * The server of the gate. The request starts in the context that the headers give, and not in the
 * context of the test process. Thus only the headers can take the context id to the handler. The
 * client is the test itself, so the server trusts the baggage of each request.
 */
const server = createServer((request, response) => {
  const path = new URL(request.url ?? "/", "http://gate").pathname;
  if (!path.startsWith("/gate/")) {
    response.statusCode = 404;
    response.end();
    return;
  }
  void context.with(incomingContext(request.headers, { trust: "all" }), () =>
    trace
      .getTracer("gate-server")
      .startActiveSpan(
        SERVER_SPAN,
        { kind: SpanKind.SERVER, attributes: { "http.request.method": "GET", "url.path": path } },
        async (span) => {
          try {
            if (handler !== undefined) await handler();
            response.end("ok");
          } finally {
            span.end();
          }
        },
      ),
  );
});

beforeAll(async () => {
  defineContextKeys({ [KEY]: { cardinality: "high", propagate: "internal" } });
  telemetry = startNodeTelemetry({
    enabled: true,
    stopOnSignals: false,
    env: {},
    traceExporter: capture.spanExporter,
    logExporter: capture.logExporter,
    metricReaders: [capture.metricReader],
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  host = `127.0.0.1:${String(port)}`;
  base = `http://${host}`;
  dir = await tempDir("gate");
  log = new CaptureLog(join(dir, "crawl"));
  crawler = new Crawler({
    token: "PoliteCrawler",
    userAgent: "PoliteCrawler/0.1 (gate)",
    log,
    blobs: new FileBlobStore(join(dir, "blobs")),
    index: new DocIndex(":memory:"),
    clock: fakeClock(),
    random: () => 0.5,
    egress: { allowPrivate: true },
    traceparentHosts: [host],
  });
});

afterAll(async () => {
  await crawler?.close();
  await log?.close();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await telemetry?.shutdown();
  if (dir !== "") await removeDir(dir);
});

/**
 * This function gives each fault of the client span and the server span of one request: the two
 * must be in the trace of the caller with the value of `KEY`, and the client span of
 * polite-crawler must be the parent of the server span.
 */
const spanFaults = (
  spans: readonly ReadableSpan[],
  url: string,
  traceId: string | undefined,
  value: string | undefined,
): string[] => {
  if (traceId === undefined || value === undefined)
    return ["the caller has no active span or no value of the key"];
  const client = spans.find(
    (span) =>
      span.instrumentationScope.name === TRACER_NAME &&
      span.kind === SpanKind.CLIENT &&
      span.attributes["url.full"] === url,
  );
  const path = new URL(url).pathname;
  const served = spans.find(
    (span) => span.name === SERVER_SPAN && span.attributes["url.path"] === path,
  );
  const faults: string[] = [];
  for (const [name, span] of [
    ["client", client],
    ["server", served],
  ] as const) {
    if (span === undefined) {
      faults.push(`no ${name} span of the request was recorded`);
      continue;
    }
    if (span.spanContext().traceId !== traceId)
      faults.push(`the ${name} span is not in the trace of the caller`);
    if (span.attributes[KEY] !== value)
      faults.push(`the ${name} span has no attribute ${KEY}=${value}`);
  }
  if (
    client !== undefined &&
    served !== undefined &&
    served.parentSpanContext?.spanId !== client.spanContext().spanId
  )
    faults.push("the client span of polite-crawler is not the parent of the server span");
  return faults;
};

/**
 * A transport of the gate: one request of polite-crawler to the server, with the internal mark,
 * because the propagator of otel-ts sends the baggage only on an internal call. After the request,
 * the call examines the client span and the server span.
 */
const crawlerTransport = (
  name: string,
  request: (url: string) => Promise<number>,
): PropagationTransport => ({
  name,
  call: async (run) => {
    const url = `${base}/gate/${String(++calls)}`;
    const traceId = trace.getActiveSpan()?.spanContext().traceId;
    const value = contextValue(KEY);
    handler = run;
    try {
      const status = await withInternalCall(() => request(url));
      if (status !== 200)
        throw new Error(`the request of the gate got the status ${String(status)}`);
    } finally {
      handler = undefined;
    }
    const faults = spanFaults(await capture.spans(), url, traceId, value);
    if (faults.length > 0) throw new Error(faults.join("; "));
  },
});

/** The transport `page-path`: `Crawler.fetch`, with the server in `traceparentHosts`. */
const pagePath = crawlerTransport("page-path", async (url) => {
  const fetched = await crawler!.fetch({ url, mode: "api", recipe: "gate" });
  return fetched.status;
});

/** The transport `api`: `send` of polite-crawler/api, with the server in `traceparentHosts`. */
const api = crawlerTransport("api", async (url) => {
  const clock = fakeClock();
  const answer = await send(
    { scheduler: new HostScheduler(clock, 4), now: clock.now, traceparentHosts: [host] },
    fetchTransport({ userAgent: "PoliteCrawler/0.1 (gate)" }),
    {
      source: "Gate",
      host,
      what: "the gate",
      exchange: { method: "GET", url, headers: {}, body: null },
    },
  );
  return answer.reply.status;
});

describe("the propagation gate", () => {
  it("takes the context id of a polite fetch to the server, and into each span, log record and metric", async () => {
    const report = await propagationGate({
      key: KEY,
      transports: [localTransport(withInternalCall), pagePath, api],
      capture,
      withValue: (key, value, fn) => withContext({ [key]: value }, fn),
      readValue: (key) => contextValue(key),
    });
    const text = formatPropagationReport(report);
    // In CI, the report goes to the summary of the job
    if (process.env["GITHUB_STEP_SUMMARY"] !== undefined)
      appendFileSync(process.env["GITHUB_STEP_SUMMARY"], `${text}\n\n`);
    expect(text).not.toMatch(/\| fail \|/);
    expect(report.lines.map((line) => [line.transport, line.verdict, line.faults])).toEqual([
      ["local", "pass", []],
      ["page-path", "pass", []],
      ["api", "pass", []],
    ]);
    expect(report.ok).toBe(true);
  });
});
