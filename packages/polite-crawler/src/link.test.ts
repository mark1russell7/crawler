import { describe, expect, it } from "vitest";
import {
  ApiError,
  checkLink,
  fetchTransport,
  LINK_MAX_HOPS,
  type Exchange,
  type FetchLike,
  type Pace,
  type Reply,
  type Transport,
} from "./api.ts";
import { HostScheduler } from "./politeness.ts";
import { fakeClock } from "./test-helpers.ts";

/** A pace on a real scheduler with a fake clock. */
const fakePace = (): { pace: Pace; scheduler: HostScheduler } => {
  const clock = fakeClock();
  const scheduler = new HostScheduler(clock, 4);
  return { pace: { scheduler, now: clock.now, random: () => 0.5 }, scheduler };
};

const reply = (status: number, headers: Record<string, string> = {}, statusText = ""): Reply => ({
  status,
  statusText,
  headers,
  body: "",
});

/** A transport that records each exchange. The handler gives the answer, or an error to throw. */
const fakeTransport = (
  handler: (exchange: Exchange, index: number) => Reply | Error,
): { transport: Transport; sent: Exchange[] } => {
  const sent: Exchange[] = [];
  const transport: Transport = (exchange) => {
    sent.push(exchange);
    const answer = handler(exchange, sent.length - 1);
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };
  return { transport, sent };
};

describe("checkLink", () => {
  it("gives live for a 2xx HEAD, with one request that reads no body", async () => {
    const { transport, sent } = fakeTransport(() => reply(200, {}, "OK"));
    const result = await checkLink(fakePace().pace, transport, {
      url: "https://a.example/x",
      headers: { accept: "text/html" },
    });
    expect(result).toEqual({
      url: "https://a.example/x",
      verdict: "live",
      status: 200,
      finalUrl: "https://a.example/x",
      hops: [],
      reason: "the link answers 200 OK",
    });
    expect(sent).toEqual([
      {
        method: "HEAD",
        url: "https://a.example/x",
        headers: { accept: "text/html" },
        body: null,
        read: "none",
      },
    ]);
  });

  it("asks with GET when a server refuses the HEAD or gives a wrong status for it", async () => {
    for (const status of [405, 501, 404, 400]) {
      const { transport, sent } = fakeTransport((e) =>
        e.method === "HEAD" ? reply(status) : reply(200),
      );
      const result = await checkLink(fakePace().pace, transport, { url: "https://a.example/" });
      expect(result.verdict).toBe("live");
      expect(sent.map((e) => [e.method, e.read])).toEqual([
        ["HEAD", "none"],
        ["GET", "none"],
      ]);
    }
  });

  it("gives broken for a 404 or 410 of the HEAD and the GET", async () => {
    for (const status of [404, 410]) {
      const { transport, sent } = fakeTransport(() => reply(status, {}, "Gone"));
      const result = await checkLink(fakePace().pace, transport, { url: "https://a.example/old" });
      expect(result).toMatchObject({
        verdict: "broken",
        status,
        reason: `the link answers ${status} Gone`,
      });
      expect(sent).toHaveLength(2);
    }
  });

  it("gives unknown for a bot wall, a rate limit or an error of the server, with no GET after a stop of the host", async () => {
    for (const status of [401, 403, 425, 429, 503]) {
      const { transport, sent } = fakeTransport(() => reply(status));
      const result = await checkLink(fakePace().pace, transport, { url: "https://a.example/" });
      expect(result).toMatchObject({ verdict: "unknown", status });
      expect(sent).toHaveLength(1);
    }
    // a 500 gets a GET, and a 500 again stays unknown
    const { transport } = fakeTransport(() => reply(500));
    expect(
      (await checkLink(fakePace().pace, transport, { url: "https://a.example/" })).verdict,
    ).toBe("unknown");
  });

  it("follows each redirect at the pace of its own host, and resolves a relative location", async () => {
    const { pace } = fakePace();
    const answers: Record<string, Reply> = {
      "https://a.example/x": reply(301, { location: "https://b.example/y" }),
      "https://b.example/y": reply(302, { location: "/z?q=1" }),
      "https://b.example/z?q=1": reply(200),
    };
    const { transport, sent } = fakeTransport((e) => answers[e.url] ?? reply(500));
    const result = await checkLink(pace, transport, { url: "https://a.example/x" });
    expect(result).toEqual({
      url: "https://a.example/x",
      verdict: "live",
      status: 200,
      finalUrl: "https://b.example/z?q=1",
      hops: ["https://a.example/x", "https://b.example/y"],
      reason: "the link answers 200",
    });
    expect(sent.map((e) => e.url)).toEqual([
      "https://a.example/x",
      "https://b.example/y",
      "https://b.example/z?q=1",
    ]);
  });

  it("gives broken after more than maxHops redirects, and for a redirect to a URL that is not http or https", async () => {
    const loop = fakeTransport(() => reply(302, { location: "https://a.example/again" }));
    const looped = await checkLink(fakePace().pace, loop.transport, { url: "https://a.example/" });
    expect(looped).toMatchObject({
      verdict: "broken",
      reason: `the link gives more than ${LINK_MAX_HOPS} redirects`,
    });
    expect(loop.sent).toHaveLength(LINK_MAX_HOPS + 1);
    const none = fakeTransport(() => reply(302, { location: "https://a.example/again" }));
    expect(
      (await checkLink(fakePace().pace, none.transport, { url: "https://a.example/", maxHops: 0 }))
        .verdict,
    ).toBe("broken");
    const other = fakeTransport(() => reply(301, { location: "ftp://a.example/file" }));
    expect(
      (await checkLink(fakePace().pace, other.transport, { url: "https://a.example/" })).verdict,
    ).toBe("broken");
  });

  it("gives unknown for a redirect with no location, or a 3xx that is not a redirect", async () => {
    for (const r of [reply(302), reply(300, { location: "/x" }), reply(304)]) {
      const { transport } = fakeTransport(() => r);
      expect(
        (await checkLink(fakePace().pace, transport, { url: "https://a.example/" })).verdict,
      ).toBe("unknown");
    }
  });

  it("gives broken with no request for a URL that is not http or https", async () => {
    for (const url of ["not a url", "mailto:x@example.com", "file:///etc/hosts"]) {
      const { transport, sent } = fakeTransport(() => reply(200));
      expect(await checkLink(fakePace().pace, transport, { url })).toMatchObject({
        verdict: "broken",
        status: null,
        finalUrl: url,
      });
      expect(sent).toHaveLength(0);
    }
  });

  it("gives unknown when no answer comes, with the redacted message", async () => {
    const { transport } = fakeTransport(() => new TypeError("fetch failed token-1"));
    const result = await checkLink(fakePace().pace, transport, {
      url: "https://a.example/",
      source: "proof",
      redact: (t) => t.replace("token-1", "[x]"),
    });
    expect(result.verdict).toBe("unknown");
    expect(result.status).toBeNull();
    expect(result.reason).toBe(
      "proof gave no answer to the link https://a.example/: fetch failed [x]",
    );
  });

  it("throws the reason of the signal, and refuses a bad maxHops", async () => {
    const stop = new AbortController();
    const reason = new Error("stopped");
    const { transport } = fakeTransport(() => {
      stop.abort(reason);
      return reason;
    });
    await expect(
      checkLink(fakePace().pace, transport, { url: "https://a.example/" }, stop.signal),
    ).rejects.toBe(reason);
    const { transport: ok } = fakeTransport(() => reply(200));
    await expect(
      checkLink(fakePace().pace, ok, { url: "https://a.example/", maxHops: -1 }),
    ).rejects.toBeInstanceOf(ApiError);
    await expect(
      checkLink(fakePace().pace, ok, { url: "https://a.example/", maxHops: 1.5 }),
    ).rejects.toBeInstanceOf(ApiError);
  });
});

describe("fetchTransport with read none", () => {
  it("cancels the stream of the body and gives an empty body, also past the limit of the body", async () => {
    let cancelled = false;
    let reads = 0;
    const fetch: FetchLike = () =>
      Promise.resolve({
        status: 200,
        statusText: "OK",
        headers: new Headers({ "content-length": "999999" }),
        text: () => Promise.reject(new Error("the transport reads no text")),
        body: {
          getReader: () => ({
            read: () => {
              reads += 1;
              return Promise.resolve({ done: true });
            },
            cancel: () => {
              cancelled = true;
              return Promise.resolve();
            },
          }),
        },
      });
    const transport = fetchTransport({ userAgent: "app/1.0", fetch, maxBytes: 10 });
    const answer = await transport(
      { method: "HEAD", url: "https://a.example/", headers: {}, body: null, read: "none" },
      undefined,
    );
    expect(answer).toEqual({
      status: 200,
      statusText: "OK",
      headers: { "content-length": "999999" },
      body: "",
    });
    const got = await transport(
      { method: "GET", url: "https://a.example/", headers: {}, body: null, read: "none" },
      undefined,
    );
    expect(got.body).toBe("");
    expect(cancelled).toBe(true);
    expect(reads).toBe(0);
  });

  it("drops the text of a fetch with no stream", async () => {
    const fetch: FetchLike = () =>
      Promise.resolve({
        status: 404,
        statusText: "",
        headers: new Headers(),
        text: () => Promise.resolve("a page"),
      });
    const transport = fetchTransport({ userAgent: "app/1.0", fetch });
    expect(
      (
        await transport(
          { method: "GET", url: "https://a.example/", headers: {}, body: null, read: "none" },
          undefined,
        )
      ).body,
    ).toBe("");
  });
});
