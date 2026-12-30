import type { Server } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { OwnSdkTelemetryCapture } from "@mark1russell7/rigor-testkit/otel";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { context, SeverityNumber, SpanKind } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { Agent, buildConnector, fetch as undiciFetch } from "undici";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FetchLike } from "./api.ts";
import { fetchTransport, send } from "./api.ts";
import { FileBlobStore } from "./blobs.ts";
import type { CrawlerOptions } from "./crawler.ts";
import { Crawler } from "./crawler.ts";
import { DocIndex } from "./docs.ts";
import type { EgressResolve } from "./egress.ts";
import { egressLookup } from "./egress.ts";
import { CaptureLog } from "./log.ts";
import type { LookupAnswer } from "./lookup.ts";
import {
  connectAgain,
  HOST_LOOKUP_ATTRIBUTES as KEYS,
  HOST_LOOKUP_EVENT,
  HOST_LOOKUP_METRIC,
  HOST_LOOKUP_SCOPE,
  lookUpAgain,
  unreachableAddresses,
} from "./lookup.ts";
import { HostScheduler } from "./politeness.ts";
import { fakeClock, removeDir, tempDir } from "./test-helpers.ts";

/**
 * The second lookup of a host after a wrong first answer. A false resolver gives a list of answers, and a server on the
 * loopback answers the requests. No test sends a request off this computer.
 */

const HOST = "news.example";
const V6_ONLY = ["2001:4860:4860::8888", "2001:4860:4860::8844"];
const GOOD = ["127.0.0.1"];
const USER_AGENT = "lookup-test/1.0 (ops@example.com)";

const cleanups: (() => Promise<void>)[] = [];
let capture: OwnSdkTelemetryCapture;
let unregister: () => void;

beforeEach(() => {
  capture = captureTelemetry();
  unregister = capture.register();
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
});

afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  unregister();
  context.disable();
  await capture.shutdown();
});

/** This function starts a server on the loopback. It keeps the method, the path and the body of each request. */
const serve = async (): Promise<{ readonly port: number; readonly seen: string[] }> => {
  const seen: string[] = [];
  const server: Server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (part: string) => (body += part));
    request.on("end", () => {
      seen.push(`${request.method ?? ""} ${request.url ?? ""} ${body}`.trim());
      response.writeHead(200, { "content-type": "text/plain" }).end("fresh news");
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  });
  return { port: (server.address() as AddressInfo).port, seen };
};

/** This function gives the error of Node.js for a connection to an address with no route. */
const noRoute = (address: string, code = "ENETUNREACH"): Error =>
  Object.assign(new Error(`connect ${code} ${address}`), { code, syscall: "connect", address });

/**
 * This function makes a dispatcher on a false network: it has no route for IPv6. The resolver gives each answer of the
 * list in turn, and then the last one again.
 */
const networkWithNoIPv6 = (
  ...answers: readonly (readonly string[])[]
): { readonly dispatcher: Agent; readonly lookups: () => number } => {
  let lookups = 0;
  const connect = buildConnector({});
  const dispatcher = new Agent({
    connect: (options, callback) => {
      const answer = answers[Math.min(lookups, answers.length - 1)]!;
      lookups += 1;
      const address = answer.find((one) => !one.includes(":"));
      if (address !== undefined) {
        connect({ ...options, hostname: address }, callback);
        return;
      }
      const errors = answer.map((one) => noRoute(one));
      const error =
        errors.length === 1
          ? errors[0]!
          : Object.assign(new AggregateError(errors), { code: "ENETUNREACH" });
      setImmediate(() => callback(error, null));
    },
  });
  cleanups.push(() => dispatcher.close());
  return { dispatcher, lookups: () => lookups };
};

const makeCrawler = async (options: Partial<CrawlerOptions>): Promise<Crawler> => {
  const dir = await tempDir("lookup");
  const log = new CaptureLog(join(dir, "crawl"));
  const index = new DocIndex(":memory:");
  const crawler = new Crawler({
    token: "PoliteCrawler",
    userAgent: USER_AGENT,
    log,
    blobs: new FileBlobStore(join(dir, "blobs")),
    index,
    random: () => 0,
    ...options,
  });
  cleanups.push(async () => {
    await crawler.close();
    index.close();
    await removeDir(dir);
  });
  return crawler;
};

/** This function gives the count of the lookups by outcome, with the scope of each point of the counter. */
const countsOf = async (): Promise<Record<string, unknown>> =>
  Object.fromEntries(
    (await capture.metricPoints())
      .filter((point) => point.name === HOST_LOOKUP_METRIC)
      .map((point) => {
        expect(Object.keys(point.attributes)).toEqual([KEYS.outcome]);
        return [String(point.attributes[KEYS.outcome]), point.value];
      }),
  );

describe("a page of the crawler", () => {
  it("reads the page when the first lookup gives only addresses with no route", async () => {
    const site = await serve();
    const network = networkWithNoIPv6(V6_ONLY, GOOD);
    const clock = fakeClock();
    const crawler = await makeCrawler({ dispatcher: network.dispatcher, clock });
    const url = `http://${HOST}:${String(site.port)}/today`;
    const page = await crawler.fetch({ url, mode: "api", recipe: "t" });
    expect(page).toMatchObject({ outcome: "ok", status: 200 });
    expect(site.seen).toEqual(["GET /today"]);
    expect(network.lookups()).toBe(2);
    expect(clock.slept).toContain(1_000);

    expect(await countsOf()).toEqual({ again: 1, recovered: 1 });
    const span = (await capture.spans()).find((one) => one.kind === SpanKind.CLIENT)!;
    const events = span.events.filter((event) => event.name === HOST_LOOKUP_EVENT);
    expect(events.map((event) => event.attributes)).toEqual([
      {
        [KEYS.host]: HOST,
        [KEYS.outcome]: "again",
        [KEYS.number]: 1,
        [KEYS.addresses]: V6_ONLY,
        [KEYS.elapsed]: 0,
        [KEYS.fault]: "unreachable",
      },
      {
        [KEYS.host]: HOST,
        [KEYS.outcome]: "recovered",
        [KEYS.number]: 2,
        [KEYS.addresses]: [],
        [KEYS.elapsed]: 1,
        [KEYS.fault]: "unreachable",
      },
    ]);
    const records = await capture.logRecords();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      severityNumber: SeverityNumber.WARN,
      body: "A host has only addresses with no route from this computer, and the client looks it up again",
      instrumentationScope: { name: HOST_LOOKUP_SCOPE },
      spanContext: { spanId: span.spanContext().spanId },
    });
  });

  it("asks one more time only, and then gives the error of the connection", async () => {
    const site = await serve();
    const network = networkWithNoIPv6(["2001:4860:4860::8888"]);
    const crawler = await makeCrawler({ dispatcher: network.dispatcher, clock: fakeClock() });
    const url = `http://${HOST}:${String(site.port)}/today`;
    const page = await crawler.fetch({ url, mode: "api", recipe: "t" });
    expect(page).toMatchObject({
      outcome: "error",
      status: 0,
      note: "no response: connect ENETUNREACH 2001:4860:4860::8888",
    });
    expect(network.lookups()).toBe(2);
    expect(site.seen).toEqual([]);
    expect(await countsOf()).toEqual({ again: 1, refused: 1 });
  });

  it("does not wait for a second lookup when the deadline of the request comes first", async () => {
    const network = networkWithNoIPv6(V6_ONLY, GOOD);
    const clock = fakeClock();
    const crawler = await makeCrawler({ dispatcher: network.dispatcher, clock });
    const page = await crawler.fetch({
      url: `http://${HOST}/today`,
      mode: "api",
      recipe: "t",
      deadline: clock.now() + 2_000,
    });
    expect(page.outcome).toBe("error");
    expect(network.lookups()).toBe(1);
    expect(await countsOf()).toEqual({ refused: 1 });
  });

  it("does not count the wait as a time of the server", async () => {
    const site = await serve();
    const network = networkWithNoIPv6(V6_ONLY, GOOD);
    const responses: number[] = [];
    const crawler = await makeCrawler({
      dispatcher: network.dispatcher,
      clock: fakeClock(),
      onEvent: (event) => {
        if (event.type === "response") responses.push(event.elapsedMs);
      },
    });
    await crawler.fetch({
      url: `http://${HOST}:${String(site.port)}/today`,
      mode: "api",
      recipe: "t",
    });
    expect(responses).toEqual([0]);
  });
});

describe("an exchange of polite-crawler/api", () => {
  const exchangeOver = async (dispatcher: Agent, port: number, timeoutMs?: number) => {
    const clock = fakeClock();
    const fetchOver: FetchLike = (url, init) =>
      undiciFetch(url, { ...init, dispatcher }) as unknown as ReturnType<FetchLike>;
    const transport = fetchTransport({ userAgent: USER_AGENT, fetch: fetchOver, clock, timeoutMs });
    return send({ scheduler: new HostScheduler(clock, 4), now: clock.now }, transport, {
      source: "Example API",
      host: `${HOST}:${String(port)}`,
      what: "the news",
      exchange: {
        method: "POST",
        url: `http://${HOST}:${String(port)}/items`,
        headers: {},
        body: "one item",
      },
    });
  };

  it("sends the exchange one time when the first lookup gives only addresses with no route", async () => {
    const site = await serve();
    const network = networkWithNoIPv6(V6_ONLY, GOOD);
    const { reply } = await exchangeOver(network.dispatcher, site.port);
    expect(reply).toMatchObject({ status: 200, body: "fresh news" });
    expect(site.seen).toEqual(["POST /items one item"]);
    expect(network.lookups()).toBe(2);
    expect(await countsOf()).toEqual({ again: 1, recovered: 1 });
    // the events and the record go to the span of the request, also when the caller has no active span
    const span = (await capture.spans()).find((one) => one.kind === SpanKind.CLIENT)!;
    const events = span.events.filter((event) => event.name === HOST_LOOKUP_EVENT);
    expect(events.map((event) => event.attributes?.[KEYS.outcome])).toEqual(["again", "recovered"]);
    const records = await capture.logRecords();
    expect(records.map((record) => record.spanContext?.spanId)).toEqual([
      span.spanContext().spanId,
    ]);
  });

  it("asks one more time only, and then throws the error with its cause", async () => {
    const network = networkWithNoIPv6(["2001:4860:4860::8888"]);
    await expect(exchangeOver(network.dispatcher, 80)).rejects.toThrow(
      /connect ENETUNREACH 2001:4860:4860::8888/,
    );
    expect(network.lookups()).toBe(2);
    expect(await countsOf()).toEqual({ again: 1, refused: 1 });
  });

  it("does not wait when the time limit has no room for a second lookup", async () => {
    const network = networkWithNoIPv6(V6_ONLY, GOOD);
    await expect(exchangeOver(network.dispatcher, 80, 2_000)).rejects.toThrow(/ENETUNREACH/);
    expect(network.lookups()).toBe(1);
  });
});

// Linux gives ENETUNREACH for a TCP connection to a multicast address, with IPv6 and with no IPv6. Thus this test has
// the real error of a socket on each network, and sends no packet.
describe.runIf(process.platform === "linux")("the real sockets of Linux", () => {
  it("reads the page and the API after an address with no route", async () => {
    const site = await serve();
    let lookups = 0;
    const resolve: EgressResolve = (_host, _options, callback) => {
      lookups += 1;
      callback(
        null,
        lookups % 2 === 1
          ? [
              { address: "ff0e::1", family: 6 },
              { address: "ff0e::2", family: 6 },
            ]
          : [{ address: "127.0.0.1", family: 4 }],
      );
    };
    const agent = (): Agent => {
      const made = new Agent({
        connect: { lookup: egressLookup({ allowPrivate: true }, resolve) },
      });
      cleanups.push(() => made.close());
      return made;
    };
    const url = `http://${HOST}:${String(site.port)}/real`;
    const crawler = await makeCrawler({ dispatcher: agent(), clock: fakeClock() });
    expect(await crawler.fetch({ url, mode: "api", recipe: "t" })).toMatchObject({ outcome: "ok" });
    expect(lookups).toBe(2);

    const dispatcher = agent();
    const transport = fetchTransport({
      userAgent: USER_AGENT,
      clock: fakeClock(),
      fetch: (to, init) =>
        undiciFetch(to, { ...init, dispatcher }) as unknown as ReturnType<FetchLike>,
    });
    const reply = await transport({ method: "GET", url, headers: {}, body: null }, undefined);
    expect(reply.body).toBe("fresh news");
    expect(lookups).toBe(4);
  });
});

describe("unreachableAddresses", () => {
  it("reads the error of one address, of each address, and of a cause", () => {
    expect(unreachableAddresses(noRoute("2001:db8::1"))).toEqual(["2001:db8::1"]);
    expect(unreachableAddresses(noRoute("192.0.2.1", "EHOSTUNREACH"))).toEqual(["192.0.2.1"]);
    expect(unreachableAddresses(noRoute("2001:db8::1", "EADDRNOTAVAIL"))).toEqual(["2001:db8::1"]);
    const group = new AggregateError([noRoute("2001:db8::1"), noRoute("2001:db8::2")]);
    expect(unreachableAddresses(new TypeError("fetch failed", { cause: group }))).toEqual([
      "2001:db8::1",
      "2001:db8::2",
    ]);
  });

  it("gives no value when the computer reached an address, or when the request started", () => {
    const refused = Object.assign(new Error("connect ECONNREFUSED"), {
      code: "ECONNREFUSED",
      syscall: "connect",
    });
    expect(unreachableAddresses(refused)).toBeUndefined();
    expect(
      unreachableAddresses(new AggregateError([noRoute("2001:db8::1"), refused])),
    ).toBeUndefined();
    const read = Object.assign(new Error("read"), { code: "EHOSTUNREACH", syscall: "read" });
    expect(unreachableAddresses(read)).toBeUndefined();
    expect(unreachableAddresses(new AggregateError([]))).toBeUndefined();
    for (const value of [undefined, null, "ENETUNREACH", new Error("no")])
      expect(unreachableAddresses(value)).toBeUndefined();
    const loop = new Error("a loop");
    loop.cause = loop;
    expect(unreachableAddresses(loop)).toBeUndefined();
  });
});

describe("connectAgain", () => {
  it.each(["http://192.0.2.1/", "http://[2001:db8::1]/"])(
    "does not start a request again for the address %s, because it has no lookup",
    async (url) => {
      const error = noRoute("192.0.2.1");
      const request = vi.fn<() => Promise<string>>(() => Promise.reject(error));
      await expect(connectAgain(url, request, { clock: fakeClock() })).rejects.toBe(error);
      expect(request).toHaveBeenCalledTimes(1);
      expect(await countsOf()).toEqual({});
    },
  );

  it("does not start a request again after a different error", async () => {
    const error = new Error("socket hang up");
    const request = vi.fn<() => Promise<string>>(() => Promise.reject(error));
    await expect(connectAgain(`http://${HOST}/`, request)).rejects.toBe(error);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("gives the error of the second request, and counts it as failed", async () => {
    const lost = Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
    const request = vi
      .fn<() => Promise<string>>(() => Promise.reject(lost))
      .mockRejectedValueOnce(noRoute("2001:db8::1"));
    await expect(connectAgain(`http://${HOST}/`, request, { clock: fakeClock() })).rejects.toBe(
      lost,
    );
    expect(await countsOf()).toEqual({ again: 1, failed: 1 });
  });

  it("takes the time of the first request from the time that is left", async () => {
    const clock = fakeClock();
    const request = vi.fn<() => Promise<string>>(() => {
      clock.advance(2_000);
      return Promise.reject(noRoute("2001:db8::1"));
    });
    await expect(
      connectAgain(`http://${HOST}/`, request, { clock, remainingMs: 4_000 }),
    ).rejects.toThrow(/ENETUNREACH/);
    expect(request).toHaveBeenCalledTimes(1);
  });
});

describe("lookUpAgain", () => {
  const LOOPBACK: LookupAnswer = { addresses: ["127.0.0.2"], usable: false, wrong: "loopback" };
  const PUBLIC: LookupAnswer = { addresses: ["93.184.216.34"], usable: true };

  it("waits 1, 2, 4 and then 8 seconds, and ends near the limit", async () => {
    const clock = fakeClock();
    const started = clock.now();
    const at: number[] = [];
    // the clock of this test moves at each wait, so the limit is the time that the call has left
    const end = await lookUpAgain({
      hostname: HOST,
      first: LOOPBACK,
      lookUp: () => {
        at.push(clock.now() - started);
        return Promise.resolve(LOOPBACK);
      },
      remainingMs: 31_000,
      clock,
      random: () => 0,
      scope: "a-client",
    });
    expect(at).toEqual([1_000, 3_000, 7_000, 15_000, 23_000, 29_000]);
    expect(end).toEqual({ answer: LOOPBACK, lookups: 7, elapsedMs: 29_000 });
    expect(await countsOf()).toEqual({ again: 6, refused: 1 });
    const records = await capture.logRecords();
    expect(records.at(-1)).toMatchObject({
      body: "A public host has only loopback addresses, and the client refuses it",
      instrumentationScope: { name: "a-client" },
    });
  });

  it("ends at the limit when a lookup gives no answer", async () => {
    vi.useFakeTimers();
    const end = lookUpAgain({
      hostname: HOST,
      first: LOOPBACK,
      lookUp: () => new Promise<LookupAnswer>(() => undefined),
      limitMs: 5_000,
      random: () => 0,
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await end).toEqual({ answer: LOOPBACK, lookups: 2, elapsedMs: 5_000 });
    expect(vi.getTimerCount()).toBe(0);
    expect(await countsOf()).toEqual({ again: 1, failed: 1 });
  });

  it("gives a usable answer before the limit, and leaves no timer", async () => {
    vi.useFakeTimers();
    const end = lookUpAgain({
      hostname: HOST,
      first: LOOPBACK,
      lookUp: () => Promise.resolve(PUBLIC),
      limitMs: 30_000,
      random: () => 0,
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await end).toEqual({ answer: PUBLIC, lookups: 2, elapsedMs: 1_000 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops at the abort of the signal, throws its reason and looks up no more", async () => {
    vi.useFakeTimers();
    const caller = new AbortController();
    const reason = new Error("the caller went away");
    const lookUp = vi.fn<() => Promise<LookupAnswer>>(() => Promise.resolve(LOOPBACK));
    const end = lookUpAgain({ hostname: HOST, first: LOOPBACK, lookUp, signal: caller.signal });
    const thrown = end.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(500);
    caller.abort(reason);
    expect(await thrown).toBe(reason);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(lookUp).not.toHaveBeenCalled();
    await expect(
      lookUpAgain({ hostname: HOST, first: LOOPBACK, lookUp, signal: caller.signal }),
    ).rejects.toBe(reason);
  });

  it("does nothing for a first answer with no fault", async () => {
    const lookUp = vi.fn<() => Promise<LookupAnswer>>(() => Promise.resolve(PUBLIC));
    expect(await lookUpAgain({ hostname: HOST, first: PUBLIC, lookUp })).toEqual({
      answer: PUBLIC,
      lookups: 1,
      elapsedMs: 0,
    });
    expect(lookUp).not.toHaveBeenCalled();
    expect(await countsOf()).toEqual({});
  });
});
