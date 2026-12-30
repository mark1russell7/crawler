import { join } from "node:path";
import { context, propagation, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import type { ReadableSpan } from "@opentelemetry/sdk-trace";
import type { ScriptedRoute, ScriptedServer } from "@mark1russell7/rigor-testkit/http";
import { startScriptedServer } from "@mark1russell7/rigor-testkit/http";
import { redactSecrets } from "@mark1russell7/text/redact";
import type { OwnSdkTelemetryCapture } from "@mark1russell7/rigor-testkit/otel";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Pace } from "./api.ts";
import {
  checkLink,
  fetchTransport,
  poll,
  readGrant,
  send,
  sendWithToken,
  tokenStore,
} from "./api.ts";
import { FileBlobStore } from "./blobs.ts";
import type { CrawlerOptions } from "./crawler.ts";
import { Crawler } from "./crawler.ts";
import { DocIndex } from "./docs.ts";
import { CaptureLog } from "./log.ts";
import { HostScheduler } from "./politeness.ts";
import { fakeClock, removeDir, tempDir } from "./test-helpers.ts";
import { errorType, RETRY_EVENT, traceAllowed, WAIT_EVENT } from "./trace.ts";

/**
 * The acceptance tests of the spans. A scripted HTTP server answers, and the capture of the
 * OpenTelemetry SDK keeps the spans. No test sends a request off this computer.
 */

const KEY = "k3y-Value_7Q";
const CLIENT_SECRET = "cl1ent-Secret_8Z";
const ACCESS_TOKEN = "acc3ss-Token_9X";
const BEARER = "b3arer-Header_4W";

let capture: OwnSdkTelemetryCapture;
let unregister: () => void;
const servers: ScriptedServer[] = [];
const logs: CaptureLog[] = [];
let dir: string | undefined;

beforeEach(() => {
  capture = captureTelemetry();
  unregister = capture.register();
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
});

afterEach(async () => {
  unregister();
  context.disable();
  propagation.disable();
  await capture.shutdown();
  for (const server of servers.splice(0)) await server.close();
  for (const log of logs.splice(0)) await log.close();
  if (dir !== undefined) await removeDir(dir);
  dir = undefined;
});

const serve = async (routes: readonly ScriptedRoute[]): Promise<ScriptedServer> => {
  const server = await startScriptedServer({ routes });
  servers.push(server);
  return server;
};

/** A pace on a real scheduler with a fake clock, so the rest of a host takes no real time. */
const fakePace = (traceparentHosts?: readonly string[]): Pace => {
  const clock = fakeClock();
  return {
    scheduler: new HostScheduler(clock, 4),
    now: clock.now,
    random: () => 0.5,
    ...(traceparentHosts === undefined ? {} : { traceparentHosts }),
  };
};

const transport = fetchTransport({ userAgent: "trace-test/1.0 (ops@example.com)" });

/** The text of each attribute and each event of the spans, to search for a secret. */
const spanText = (spans: readonly ReadableSpan[]): string =>
  JSON.stringify(
    spans.map((span) => ({
      name: span.name,
      attributes: span.attributes,
      events: span.events.map((event) => ({ name: event.name, attributes: event.attributes })),
      status: span.status,
    })),
  );

const clientSpans = (spans: readonly ReadableSpan[]): ReadableSpan[] =>
  spans.filter((span) => span.kind === SpanKind.CLIENT);

const traceparentOf = (span: ReadableSpan): string =>
  `00-${span.spanContext().traceId}-${span.spanContext().spanId}-01`;

/** This function runs a task in an active span of the test, and gives the span context of that span. */
const inParent = async <T>(
  task: () => Promise<T>,
): Promise<{ result: T; traceId: string; spanId: string }> =>
  trace.getTracer("trace-test").startActiveSpan("parent", async (parent) => {
    try {
      const result = await task();
      return { result, ...parent.spanContext() };
    } finally {
      parent.end();
    }
  });

describe("the spans of polite-crawler/api", () => {
  it("makes a CLIENT span that is a child of the active span, with no query and no secret", async () => {
    const server = await serve([{ path: "/items", replies: [{ status: 200, body: "[]" }] }]);
    const { traceId, spanId } = await inParent(() =>
      send(fakePace(), transport, {
        source: "Example API",
        host: new URL(server.url).host,
        what: "the items",
        exchange: {
          method: "GET",
          url: `${server.url}/items?api_key=${KEY}#part`,
          headers: { authorization: `Bearer ${BEARER}` },
          body: null,
        },
      }),
    );
    const spans = clientSpans(await capture.spans());
    expect(spans).toHaveLength(1);
    const span = spans[0]!;
    expect(span.name).toBe("GET");
    expect(span.spanContext().traceId).toBe(traceId);
    expect(span.parentSpanContext?.spanId).toBe(spanId);
    expect(span.attributes).toMatchObject({
      "http.request.method": "GET",
      "http.response.status_code": 200,
      "url.full": `${server.url}/items`,
      "server.address": "127.0.0.1",
      "server.port": server.port,
      "polite_crawler.outcome": "ok",
    });
    expect(span.events.map((event) => event.name)).toContain(WAIT_EVENT);
    const text = spanText(spans);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain(BEARER);
    expect(text).not.toContain("api_key");
    // the server reads the query, and it gets no trace context
    expect(server.requests[0]!.target).toBe(`/items?api_key=${KEY}`);
    expect(server.requests[0]!.fields["traceparent"]).toBeUndefined();
  });

  it("sends traceparent only to a host of the allow-list, and it names the span", async () => {
    const listed = await serve([{ path: "/a", replies: [{ status: 200, body: "a" }] }]);
    const other = await serve([{ path: "/b", replies: [{ status: 200, body: "b" }] }]);
    const pace = fakePace([new URL(listed.url).host]);
    await inParent(async () => {
      for (const [server, path] of [
        [listed, "/a"],
        [other, "/b"],
      ] as const) {
        await send(pace, transport, {
          source: "Example API",
          host: new URL(server.url).host,
          what: path,
          exchange: { method: "GET", url: `${server.url}${path}`, headers: {}, body: null },
        });
      }
    });
    const spans = clientSpans(await capture.spans());
    const toListed = spans.find((span) => span.attributes["url.full"] === `${listed.url}/a`)!;
    expect(listed.requests[0]!.fields["traceparent"]).toBe(traceparentOf(toListed));
    expect(other.requests[0]!.fields["traceparent"]).toBeUndefined();
  });

  it("marks the error status of an answer 400 or more", async () => {
    const server = await serve([{ path: "/gone", replies: [{ status: 404 }] }]);
    await send(fakePace(), transport, {
      source: "Example API",
      host: new URL(server.url).host,
      what: "a lost item",
      exchange: { method: "GET", url: `${server.url}/gone`, headers: {}, body: null },
    });
    const [span] = clientSpans(await capture.spans());
    expect(span!.attributes["error.type"]).toBe("404");
    expect(span!.status.code).toBe(SpanStatusCode.ERROR);
  });

  it("masks a key in the path of the URL before the span starts, and the server gets the key", async () => {
    const path = `/csv/${KEY}/all`;
    const server = await serve([{ path, replies: [{ status: 200, body: "a" }, { status: 503 }] }]);
    const input = {
      source: "Example API",
      host: new URL(server.url).host,
      what: "the table",
      exchange: { method: "GET", url: `${server.url}${path}?key=${KEY}`, headers: {}, body: null },
      secrets: [KEY],
      redact: redactSecrets,
    };
    expect((await send(fakePace(), transport, input)).reply.status).toBe(200);
    expect((await poll(fakePace(), transport, new Map(), input)).reply.status).toBe(503);
    const noAnswer = (): Promise<never> => Promise.reject(new Error(`no route to ${path}`));
    await expect(send(fakePace(), noAnswer, input)).rejects.toThrow(
      "no route to /csv/[secret]/all",
    );
    const spans = clientSpans(await capture.spans());
    expect(spans.map((span) => span.attributes["url.full"])).toEqual(
      Array.from({ length: 3 }, () => `${server.url}/csv/[secret]/all`),
    );
    expect(spanText(spans)).not.toContain(KEY);
  });

  it("masks the secrets of a link check, and a key in the host name, with no redact function", async () => {
    const path = `/csv/${KEY}`;
    const server = await serve([{ path, method: "HEAD", replies: [{ status: 200 }] }]);
    const link = { url: `${server.url}${path}`, secrets: [KEY] };
    expect((await checkLink(fakePace(), transport, link)).verdict).toBe("live");
    const answer = { status: 200, statusText: "OK", headers: {}, body: "" };
    const exchange = {
      method: "GET",
      url: `https://${KEY}.example.com/v1`,
      headers: {},
      body: null,
    };
    const input = { source: "Example API", host: "key.example.com", what: "the data", exchange };
    await send(fakePace(), () => Promise.resolve(answer), { ...input, secrets: [KEY] });
    const spans = clientSpans(await capture.spans());
    expect(spans.map((span) => span.attributes["url.full"])).toEqual([
      `${server.url}/csv/[secret]`,
      undefined,
    ]);
    expect(spanText(spans).toLowerCase()).not.toContain(KEY.toLowerCase());
  });

  it("shows a new try as an event, and the token call as a span with no secret", async () => {
    const server = await serve([
      {
        method: "POST",
        path: "/token",
        replies: [
          { status: 200, body: JSON.stringify({ access_token: ACCESS_TOKEN, expires_in: 3600 }) },
          {
            status: 200,
            body: JSON.stringify({ access_token: `${ACCESS_TOKEN}2`, expires_in: 3600 }),
          },
        ],
      },
      {
        path: "/data",
        replies: [{ status: 401 }, { status: 200, body: "{}" }],
      },
    ]);
    const pace = fakePace();
    const host = new URL(server.url).host;
    const basic = Buffer.from(`client:${CLIENT_SECRET}`).toString("base64");
    const tokens = tokenStore(async (signal) => {
      const issuedAt = pace.now();
      const { reply } = await send(
        pace,
        transport,
        {
          source: "Example token",
          host,
          what: "a token",
          exchange: {
            method: "POST",
            url: `${server.url}/token`,
            headers: {
              authorization: `Basic ${basic}`,
              "content-type": "application/x-www-form-urlencoded",
            },
            body: `grant_type=client_credentials&client_secret=${CLIENT_SECRET}`,
          },
          secrets: [CLIENT_SECRET, basic],
        },
        signal,
      );
      return readGrant(reply, "Example token", issuedAt);
    }, pace.now);
    const answer = await sendWithToken(
      pace,
      transport,
      tokens,
      {
        source: "Example API",
        host,
        what: "the data",
        exchange: { method: "GET", url: `${server.url}/data?key=${KEY}`, headers: {}, body: null },
      },
      (token) => ({ authorization: `Bearer ${token}` }),
    );
    expect(answer.reply.status).toBe(200);
    const spans = await capture.spans();
    const tokenSpans = spans.filter((span) => span.name === "polite_crawler.token");
    expect(tokenSpans.map((span) => span.attributes["polite_crawler.token.reason"])).toEqual([
      "first",
      "dropped",
    ]);
    for (const tokenSpan of tokenSpans) {
      expect(tokenSpan.kind).toBe(SpanKind.INTERNAL);
      expect(tokenSpan.attributes["polite_crawler.token.life_ms"]).toBeGreaterThan(0);
      // the POST to the token endpoint is a child of the span of the token call
      const post = spans.find(
        (span) => span.parentSpanContext?.spanId === tokenSpan.spanContext().spanId,
      );
      expect(post?.attributes).toMatchObject({
        "http.request.method": "POST",
        "url.full": `${server.url}/token`,
      });
    }
    const data = clientSpans(spans).filter(
      (span) => span.attributes["url.full"] === `${server.url}/data`,
    );
    expect(data.map((span) => span.attributes["http.response.status_code"])).toEqual([401, 200]);
    expect(data[0]!.events.map((event) => event.name)).not.toContain(RETRY_EVENT);
    const retry = data[1]!.events.find((event) => event.name === RETRY_EVENT);
    expect(retry?.attributes).toMatchObject({
      "http.request.resend_count": 1,
      "polite_crawler.retry.reason": "status 401",
    });
    expect(data[1]!.attributes["http.request.resend_count"]).toBe(1);
    const text = spanText(spans);
    for (const secret of [CLIENT_SECRET, basic, ACCESS_TOKEN, KEY])
      expect(text).not.toContain(secret);
  });

  it("shows the GET after a failed HEAD of a link check as a new try", async () => {
    const server = await serve([
      { method: "HEAD", path: "/cited", replies: [{ status: 404 }] },
      { method: "GET", path: "/cited", replies: [{ status: 200, body: "ok" }] },
    ]);
    const result = await checkLink(fakePace(), transport, { url: `${server.url}/cited` });
    expect(result.verdict).toBe("live");
    const spans = clientSpans(await capture.spans());
    expect(spans.map((span) => span.name)).toEqual(["HEAD", "GET"]);
    expect(spans[1]!.events.find((event) => event.name === RETRY_EVENT)?.attributes).toMatchObject({
      "polite_crawler.retry.reason": "HEAD not-found",
    });
  });
});

describe("the spans of the page path", () => {
  const crawlerOf = async (options: Partial<CrawlerOptions> = {}): Promise<Crawler> => {
    dir = await tempDir("trace");
    const log = new CaptureLog(join(dir, "crawl"));
    logs.push(log);
    return new Crawler({
      token: "PoliteCrawler",
      userAgent: "PoliteCrawler/0.1 (test)",
      log,
      blobs: new FileBlobStore(join(dir, "blobs")),
      index: new DocIndex(":memory:"),
      clock: fakeClock(),
      random: () => 0.5,
      egress: { allowPrivate: true },
      ...options,
    });
  };

  it("makes a CLIENT span that is a child of the active span, with no query and no traceparent", async () => {
    const server = await serve([{ path: "/works", replies: [{ status: 200, body: "{}" }] }]);
    const crawler = await crawlerOf();
    const { result, traceId, spanId } = await inParent(() =>
      crawler.fetch({
        url: `${server.url}/works?api_key=${KEY}`,
        mode: "api",
        recipe: "test.works",
        secretParams: ["api_key"],
      }),
    );
    await crawler.close();
    expect(result.status).toBe(200);
    const spans = clientSpans(await capture.spans());
    expect(spans).toHaveLength(1);
    const span = spans[0]!;
    expect(span.spanContext().traceId).toBe(traceId);
    expect(span.parentSpanContext?.spanId).toBe(spanId);
    expect(span.attributes).toMatchObject({
      "http.request.method": "GET",
      "http.response.status_code": 200,
      "url.full": `${server.url}/works`,
      "server.port": server.port,
      "polite_crawler.outcome": "ok",
    });
    expect(span.events.map((event) => event.name)).toContain(WAIT_EVENT);
    expect(spanText(spans)).not.toContain(KEY);
    expect(server.requests[0]!.fields["traceparent"]).toBeUndefined();
  });

  it("marks the span of a body that the crawler cut, and no other span", async () => {
    const replies = [{ status: 200, body: "0123456789" }];
    const server = await serve([
      { path: "/cut", replies },
      { path: "/whole", replies },
    ]);
    const crawler = await crawlerOf();
    await inParent(async () => {
      for (const [path, maxBytes] of [
        ["cut", 9],
        ["whole", 10],
      ] as const) {
        await crawler.fetch({
          url: `${server.url}/${path}`,
          mode: "api",
          recipe: "test.limit",
          maxBytes,
        });
      }
    });
    await crawler.close();
    const spans = clientSpans(await capture.spans());
    expect(
      spans.map((span) => [
        String(span.attributes["url.full"]).split("/").at(-1),
        span.attributes["polite_crawler.truncated"],
      ]),
    ).toEqual([
      ["cut", true],
      ["whole", undefined],
    ]);
  });

  it("sends traceparent to a host of the allow-list, and it names the span", async () => {
    const server = await serve([{ path: "/works", replies: [{ status: 200, body: "{}" }] }]);
    const crawler = await crawlerOf({ traceparentHosts: [new URL(server.url).host] });
    await inParent(() =>
      crawler.fetch({ url: `${server.url}/works`, mode: "api", recipe: "test.works" }),
    );
    await crawler.close();
    const [span] = clientSpans(await capture.spans());
    expect(server.requests[0]!.fields["traceparent"]).toBe(traceparentOf(span!));
  });

  it("gives the type of the error of a request with no answer, and not its message", async () => {
    const server = await serve([{ path: "/down", replies: [{ status: 200 }] }]);
    const url = `${server.url}/down`;
    await server.close();
    servers.splice(0);
    const crawler = await crawlerOf();
    const fetched = await crawler.fetch({ url, mode: "api", recipe: "test.down" });
    await crawler.close();
    expect(fetched.status).toBe(0);
    const [span] = clientSpans(await capture.spans());
    expect(span!.status.code).toBe(SpanStatusCode.ERROR);
    expect(span!.attributes["error.type"]).toMatch(/^[\w.-]+$/);
  });
});

describe("the helpers of the spans", () => {
  it("matches a host of the allow-list with or without its port", () => {
    const url = new URL("https://API.example.org:8443/x?k=1");
    expect(traceAllowed(url, undefined)).toBe(false);
    expect(traceAllowed(url, [])).toBe(false);
    expect(traceAllowed(url, ["api.example.org"])).toBe(true);
    expect(traceAllowed(url, ["api.example.org:8443"])).toBe(true);
    expect(traceAllowed(url, ["api.example.org:443"])).toBe(false);
    expect(traceAllowed(url, ["example.org", " "])).toBe(false);
  });

  it("gives the code or the name of an error, never its message", () => {
    expect(errorType(Object.assign(new Error("secret text"), { code: "ECONNREFUSED" }))).toBe(
      "ECONNREFUSED",
    );
    expect(errorType(new TypeError("secret text"))).toBe("TypeError");
    expect(errorType("secret text")).toBe("_OTHER");
    expect(errorType({ name: "has space" })).toBe("_OTHER");
  });
});
