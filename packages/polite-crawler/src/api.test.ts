import { describe, expect, it } from "vitest";
import {
  API_MAX_BYTES,
  API_TIMEOUT_MS,
  ApiError,
  BodyLimitError,
  TOKEN_MARGIN_MS,
  fetchTransport,
  poll,
  readGrant,
  send,
  sendWithToken,
  statusLine,
  tokenStore,
  type ApiScheduler,
  type Condition,
  type Exchange,
  type FetchLike,
  type Grant,
  type Pace,
  type Redact,
  type Reply,
  type Send,
  type Tokens,
  type Transport,
} from "./api.ts";
import { HostScheduler, VALIDATOR_MEMO, type Clock } from "./politeness.ts";
import { fakeClock } from "./test-helpers.ts";

const SECRET = "s3cr3t-Value_9";
const MARK = "[secret]";
const HOST = "api.example.com";

/** A redact function for the tests: it puts the mark in the place of each raw secret. */
const mark: Redact = (text, secrets) =>
  secrets.reduce((out, secret) => (secret === "" ? out : out.split(secret).join(MARK)), text);

/** A pace on a real scheduler with a fake clock. The jitter is always the middle value. */
const fakePace = (): { pace: Pace; clock: Clock; scheduler: HostScheduler } => {
  const clock = fakeClock();
  const scheduler = new HostScheduler(clock, 4);
  return { pace: { scheduler, now: clock.now, random: () => 0.5 }, clock, scheduler };
};

const reply = (
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
  statusText = "",
): Reply => ({
  status,
  statusText,
  headers,
  body: typeof body === "string" ? body : JSON.stringify(body),
});

interface Sent {
  readonly exchange: Exchange;
  readonly at: number;
}

/** A transport that records each exchange with its time. The handler gives the answer, or an error to throw. */
const fakeTransport = (
  clock: Clock,
  handler: (exchange: Exchange, index: number) => Reply | Error,
): { transport: Transport; sent: Sent[] } => {
  const sent: Sent[] = [];
  const transport: Transport = (exchange, signal) => {
    sent.push({ exchange, at: clock.now() });
    if (signal?.aborted === true) return Promise.reject(signal.reason as Error);
    const answer = handler(exchange, sent.length - 1);
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };
  return { transport, sent };
};

/** This function gives the error of a promise that rejects with an error. */
const failure = async (promise: Promise<unknown>): Promise<Error> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error) return error;
    throw new Error(`The promise rejected with a value that is not an error: ${String(error)}`);
  }
  throw new Error("The promise did not reject.");
};

const input = (changes: Partial<Send> = {}): Send => ({
  source: "Example",
  host: HOST,
  minIntervalMs: 500,
  what: "the thing",
  exchange: { method: "GET", url: `https://${HOST}/thing`, headers: {}, body: null },
  secrets: [SECRET],
  redact: mark,
  ...changes,
});

describe("statusLine", () => {
  it("gives the status and the reason phrase with no control character", () => {
    expect(statusLine(reply(404, "", {}, "Not Found"))).toBe("404 Not Found");
    expect(statusLine(reply(404, ""))).toBe("404");
    expect(statusLine(reply(400, "", {}, "Bad\r\nInjected: yes"))).toBe("400 Bad  Injected: yes");
  });
});

describe("send", () => {
  it("keeps the pace of the source between two exchanges to one host", async () => {
    const { pace, clock } = fakePace();
    const { transport, sent } = fakeTransport(clock, () => reply(200, {}));
    await send(pace, transport, input());
    await send(pace, transport, input());
    expect(sent[1]!.at - sent[0]!.at).toBe(500);
  });

  it("keeps the API interval of the policy when the source has no documented pace", async () => {
    const { pace, clock } = fakePace();
    const { transport, sent } = fakeTransport(clock, () => reply(200, {}));
    await send(pace, transport, input({ minIntervalMs: undefined }));
    await send(pace, transport, input({ minIntervalMs: undefined }));
    expect(sent[1]!.at - sent[0]!.at).toBe(1000);
  });

  it("sends the method, the headers and the body of the exchange as they are", async () => {
    const { pace, clock } = fakePace();
    const { transport, sent } = fakeTransport(clock, () => reply(200, {}));
    const exchange: Exchange = {
      method: "POST",
      url: `https://${HOST}/oauth/token`,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "grant_type=client_credentials",
    };
    await send(pace, transport, input({ exchange }));
    expect(sent[0]!.exchange).toEqual(exchange);
  });

  it("waits the Retry-After of a 429 before the next exchange, and gives the 429", async () => {
    const { pace, clock } = fakePace();
    const { transport, sent } = fakeTransport(clock, (_, index) =>
      index === 0 ? reply(429, {}, { "retry-after": "30" }) : reply(200, {}),
    );
    const first = await send(pace, transport, input());
    expect(first.reply.status).toBe(429);
    expect(first.classified.outcome).toBe("rate-limited");
    await send(pace, transport, input());
    expect(sent[1]!.at - sent[0]!.at).toBe(30_000);
  });

  it("parks the host for a backoff after a 503 with no Retry-After, and after an error 500", async () => {
    for (const status of [503, 500]) {
      const { pace, clock } = fakePace();
      const { transport, sent } = fakeTransport(clock, (_, index) =>
        reply(index === 0 ? status : 200, {}),
      );
      await send(pace, transport, input());
      await send(pace, transport, input());
      // the first step of the backoff is 5 s: half of it, and half of the rest at random 0.5
      expect(sent[1]!.at - sent[0]!.at).toBe(3750);
    }
  });

  it("parks the host after a 425 as after a 503, with and with no Retry-After", async () => {
    const exchange = async (status: number, headers: Record<string, string>) => {
      const { pace, clock } = fakePace();
      const { transport, sent } = fakeTransport(clock, (_, index) =>
        index === 0 ? reply(status, {}, headers) : reply(200, {}),
      );
      const first = await send(pace, transport, input());
      await send(pace, transport, input());
      return { first: first.classified, waitMs: sent[1]!.at - sent[0]!.at };
    };
    for (const [headers, waitMs] of [
      [{}, 3750],
      [{ "retry-after": "30" }, 30_000],
    ] as const) {
      const early = await exchange(425, headers);
      expect(early.waitMs).toBe(waitMs);
      expect(early.first.outcome).toBe("unavailable");
      expect(early).toEqual(await exchange(503, headers));
    }
  });

  it("stops the host for a Retry-After longer than 1 hour", async () => {
    const { pace, clock, scheduler } = fakePace();
    const { transport, sent } = fakeTransport(clock, () =>
      reply(503, {}, { "retry-after": "7200" }),
    );
    await send(pace, transport, input());
    expect(scheduler.stopOf(HOST)).toEqual({
      until: clock.now() + 7_200_000,
      reason: "asked to wait 7200 s",
    });
    const error = await failure(send(pace, transport, input()));
    expect(error).toBeInstanceOf(ApiError);
    expect(error.message).toBe(
      `The client of Example did not send the thing: ${HOST} stopped: asked to wait 7200 s`,
    );
    expect(sent).toHaveLength(1);
  });

  it("stops the host after a 403, and the next exchange does not go", async () => {
    const { pace, clock } = fakePace();
    const { transport, sent } = fakeTransport(clock, () => reply(403, {}));
    expect((await send(pace, transport, input())).reply.status).toBe(403);
    const error = await failure(send(pace, transport, input()));
    expect(error).toBeInstanceOf(ApiError);
    expect(error.name).toBe("ApiError");
    expect(error.message).toContain("The client of Example did not send the thing");
    expect(sent).toHaveLength(1);
  });

  it("stops the host after 5 exchanges in sequence with no answer, and no message has the secret", async () => {
    const { pace, clock } = fakePace();
    const { transport, sent } = fakeTransport(
      clock,
      () => new Error(`connect failed for https://${HOST}/?key=${SECRET}`),
    );
    for (let round = 0; round < 5; round += 1) {
      const error = await failure(send(pace, transport, input()));
      expect(error).toBeInstanceOf(ApiError);
      expect(error.message).toBe(
        `Example gave no answer to the thing: connect failed for https://${HOST}/?key=${MARK}`,
      );
    }
    const stopped = await failure(send(pace, transport, input()));
    expect(stopped.message).toContain("5 failures in a row");
    expect(sent).toHaveLength(5);
  });

  it("gives the text of each cause of a fetch failure, with the secret redacted", async () => {
    const { pace, clock } = fakePace();
    const cause = Object.assign(new Error(`connect ETIMEDOUT for https://${HOST}/?key=${SECRET}`), {
      code: "ETIMEDOUT",
    });
    const { transport } = fakeTransport(clock, () => new TypeError("fetch failed", { cause }));
    const error = await failure(send(pace, transport, input()));
    expect(error.message).toBe(
      `Example gave no answer to the thing: fetch failed: connect ETIMEDOUT for https://${HOST}/?key=${MARK}`,
    );
    expect(error.cause).toBeUndefined();
  });

  it("changes no message with the default redact function", async () => {
    const { pace, clock } = fakePace();
    const { transport } = fakeTransport(clock, () => new Error(`failed with ${SECRET}`));
    const error = await failure(send(pace, transport, input({ redact: undefined })));
    expect(error.message).toBe(`Example gave no answer to the thing: failed with ${SECRET}`);
  });

  it("does not stop the host for a client error 400 or a 404", async () => {
    const { pace, clock } = fakePace();
    const { transport, sent } = fakeTransport(clock, (_, index) =>
      reply(index % 2 === 0 ? 400 : 404, {}),
    );
    for (let round = 0; round < 8; round += 1) await send(pace, transport, input());
    expect(sent).toHaveLength(8);
  });

  it("gives the reason of the signal when the signal stops the exchange, and counts no failure", async () => {
    const { pace, clock, scheduler } = fakePace();
    const { transport } = fakeTransport(clock, () => reply(200, {}));
    const controller = new AbortController();
    const reason = new Error("stopped by the test");
    controller.abort(reason);
    const error = await failure(send(pace, transport, input(), controller.signal));
    expect(error).toBe(reason);
    // the method failed records one failure and gives the count, so 1 shows that the abort counted none
    expect(scheduler.failed(HOST)).toBe(1);
  });

  it("counts no failure for an exchange that the signal stops in the transport", async () => {
    const { pace, scheduler } = fakePace();
    const controller = new AbortController();
    const reason = new Error("stopped in flight");
    const transport: Transport = () => {
      controller.abort(reason);
      return Promise.reject(reason);
    };
    expect(await failure(send(pace, transport, input(), controller.signal))).toBe(reason);
    expect(scheduler.failed(HOST)).toBe(1);
  });

  it("shares one pace for each host with other tasks of the scheduler", async () => {
    const { pace, clock, scheduler } = fakePace();
    const { transport, sent } = fakeTransport(clock, () => reply(200, {}));
    await send(pace, transport, input());
    const at = await scheduler.run(HOST, () => Promise.resolve({ value: clock.now(), delayMs: 0 }));
    expect(at - sent[0]!.at).toBe(500);
  });
});

describe("readGrant", () => {
  const issuedAt = Date.parse("2026-11-12T18:00:00Z");

  it("keeps a token until 1 minute before its end, or for half of a short life", () => {
    expect(TOKEN_MARGIN_MS).toBe(60_000);
    expect(
      readGrant(reply(200, { access_token: "token-0001", expires_in: 599 }), "X", issuedAt),
    ).toEqual({
      token: "token-0001",
      until: issuedAt + 539_000,
    });
    expect(
      readGrant(reply(200, { access_token: "token-0001", expires_in: 60 }), "X", issuedAt).until,
    ).toBe(issuedAt + 30_000);
  });

  it("gives an error with no part of the body for each bad answer", () => {
    const cases: [Reply, string][] = [
      [reply(401, { error: SECRET }, {}, "Unauthorized"), "X refused the token: 401 Unauthorized."],
      [reply(200, `<html>${SECRET}</html>`), "The token answer of X is not JSON."],
      [reply(200, [SECRET]), "The token answer of X has no valid access_token."],
      [
        reply(200, { access_token: "no space allowed", expires_in: 10 }),
        "The token answer of X has no valid access_token.",
      ],
      [
        reply(200, { access_token: "token-0001", expires_in: 0 }),
        "The token answer of X has no valid expires_in.",
      ],
      [
        reply(200, { access_token: "token-0001", expires_in: "600" }),
        "The token answer of X has no valid expires_in.",
      ],
    ];
    for (const [answer, message] of cases) {
      expect(() => readGrant(answer, "X", issuedAt, [SECRET], mark)).toThrow(new ApiError(message));
    }
  });

  it("gives the status line of a refusal to the redact function", () => {
    const refusal = reply(400, {}, {}, `Bad client ${SECRET}`);
    expect(() => readGrant(refusal, "X", issuedAt, [SECRET], mark)).toThrow(
      new ApiError(`X refused the token: 400 Bad client ${MARK}.`),
    );
  });
});

describe("tokenStore", () => {
  const start = Date.parse("2026-11-12T18:00:00Z");

  it("gets one token for two exchanges that wait at one time, and a new token after its end", async () => {
    let time = start;
    let grants = 0;
    const tokens = tokenStore(
      () => {
        grants += 1;
        return Promise.resolve({
          token: `token-000${String(grants)}`,
          until: time + 1000,
        } satisfies Grant);
      },
      () => time,
    );
    expect(await Promise.all([tokens.get(), tokens.get()])).toEqual(["token-0001", "token-0001"]);
    expect(grants).toBe(1);
    time += 999;
    expect(await tokens.get()).toBe("token-0001");
    time += 1;
    expect(await tokens.get()).toBe("token-0002");
    tokens.drop();
    expect(await tokens.get()).toBe("token-0003");
  });

  it("drops only the token that it gets, so an old token does not drop a newer token", async () => {
    let grants = 0;
    const tokens = tokenStore(
      () => {
        grants += 1;
        return Promise.resolve({
          token: `token-000${String(grants)}`,
          until: Number.POSITIVE_INFINITY,
        });
      },
      () => start,
    );
    expect(await tokens.get()).toBe("token-0001");
    tokens.drop("token-0001");
    expect(await tokens.get()).toBe("token-0002");
    tokens.drop("token-0001");
    expect(await tokens.get()).toBe("token-0002");
  });

  it("asks again after a grant that failed", async () => {
    let grants = 0;
    const tokens = tokenStore(
      () => {
        grants += 1;
        if (grants === 1) return Promise.reject(new ApiError("no token"));
        return Promise.resolve({ token: "token-0002", until: Number.POSITIVE_INFINITY });
      },
      () => start,
    );
    await expect(tokens.get()).rejects.toThrow("no token");
    expect(await tokens.get()).toBe("token-0002");
  });
});

describe("sendWithToken", () => {
  const tokens = (): { store: Tokens; count: () => number } => {
    let grants = 0;
    const store = tokenStore(
      () => {
        grants += 1;
        return Promise.resolve({
          token: `token-000${String(grants)}`,
          until: Number.POSITIVE_INFINITY,
        });
      },
      () => 0,
    );
    return { store, count: () => grants };
  };
  const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });

  it("gets a new token after a 401, and sends the exchange one more time", async () => {
    const { pace, clock, scheduler } = fakePace();
    const { transport, sent } = fakeTransport(clock, (_, index) =>
      reply(index === 0 ? 401 : 200, {}),
    );
    const { store, count } = tokens();
    const answer = await sendWithToken(pace, transport, store, input(), bearer);
    expect(answer.reply.status).toBe(200);
    expect(count()).toBe(2);
    expect(sent.map(({ exchange }) => exchange.headers["authorization"])).toEqual([
      "Bearer token-0001",
      "Bearer token-0002",
    ]);
    expect(scheduler.stopOf(HOST)).toBeUndefined();
  });

  it("stops the host after a second 401", async () => {
    const { pace, clock } = fakePace();
    const { transport, sent } = fakeTransport(clock, () => reply(401, {}));
    const { store } = tokens();
    expect((await sendWithToken(pace, transport, store, input(), bearer)).reply.status).toBe(401);
    await expect(sendWithToken(pace, transport, store, input(), bearer)).rejects.toThrow(ApiError);
    expect(sent).toHaveLength(2);
  });

  it("stops the host after a 403, with no new token", async () => {
    const { pace, clock } = fakePace();
    const { transport, sent } = fakeTransport(clock, () => reply(403, {}));
    const { store, count } = tokens();
    expect((await sendWithToken(pace, transport, store, input(), bearer)).reply.status).toBe(403);
    await expect(sendWithToken(pace, transport, store, input(), bearer)).rejects.toThrow(ApiError);
    expect(count()).toBe(1);
    expect(sent).toHaveLength(1);
  });

  it("puts the token among the secrets of a message", async () => {
    const { pace, clock } = fakePace();
    const { transport } = fakeTransport(
      clock,
      (exchange) => new Error(`failed with ${exchange.headers["authorization"] ?? ""}`),
    );
    const { store } = tokens();
    const error = await failure(sendWithToken(pace, transport, store, input(), bearer));
    expect(error.message).toBe(`Example gave no answer to the thing: failed with Bearer ${MARK}`);
  });
});

/** A fetch function that records each call and gives a fixed answer. With `bytes`, the answer has `arrayBuffer`. */
const fakeFetch = (
  answer: {
    status: number;
    statusText?: string;
    headers?: Record<string, string>;
    body?: string;
    bytes?: Uint8Array;
  } = { status: 200 },
): { fetch: FetchLike; calls: { url: string; init: Parameters<FetchLike>[1] }[] } => {
  const calls: { url: string; init: Parameters<FetchLike>[1] }[] = [];
  const { bytes } = answer;
  const fetch: FetchLike = (url, init) => {
    calls.push({ url, init });
    return Promise.resolve({
      status: answer.status,
      statusText: answer.statusText ?? "",
      headers: new Headers(answer.headers ?? {}),
      text: () => Promise.resolve(answer.body ?? ""),
      ...(bytes === undefined ? {} : { arrayBuffer: () => Promise.resolve(bytes.slice().buffer) }),
    });
  };
  return { fetch, calls };
};

/** A fetch function that answers only when the signal stops it, with the reason of the signal. */
const stuckFetch: FetchLike = (_, init) =>
  new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => {
      reject(init.signal.reason as Error);
    });
  });

const get = (headers: Record<string, string> = {}): Exchange => ({
  method: "GET",
  url: `https://${HOST}/`,
  headers,
  body: null,
});

describe("fetchTransport", () => {
  it("sends the User-Agent, the method, the headers and the body, and follows no redirect", async () => {
    const { fetch, calls } = fakeFetch({
      status: 201,
      statusText: "Created",
      headers: { ETag: '"v1"', "Content-Type": "application/json" },
      body: "{}",
    });
    const transport = fetchTransport({ userAgent: "example-app/1.0 (ops@example.com)", fetch });
    const answer = await transport(
      {
        method: "POST",
        url: `https://${HOST}/thing`,
        headers: { accept: "application/json" },
        body: "x=1",
      },
      undefined,
    );
    expect(calls[0]!.url).toBe(`https://${HOST}/thing`);
    expect(calls[0]!.init).toMatchObject({
      method: "POST",
      headers: { "user-agent": "example-app/1.0 (ops@example.com)", accept: "application/json" },
      body: "x=1",
      redirect: "manual",
    });
    expect(answer).toEqual({
      status: 201,
      statusText: "Created",
      headers: { etag: '"v1"', "content-type": "application/json" },
      body: "{}",
    });
  });

  it("keeps the user-agent header of an exchange, and sends no body for a null body", async () => {
    const { fetch, calls } = fakeFetch();
    const transport = fetchTransport({ userAgent: "default/1.0", fetch });
    await transport(get({ "user-agent": "own/2.0" }), undefined);
    expect(calls[0]!.init.headers["user-agent"]).toBe("own/2.0");
    expect("body" in calls[0]!.init).toBe(false);
  });

  it("gives a binary body byte for byte to an exchange that reads bytes", async () => {
    // the bytes of a gzip header, and two bytes that are not UTF-8
    const binary = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0xff, 0xfe]);
    const { fetch } = fakeFetch({ status: 200, body: "not read", bytes: binary });
    const transport = fetchTransport({ userAgent: "app/1.0", fetch });
    const answer = await transport({ ...get(), read: "bytes" }, undefined);
    expect(answer.body).toBe("");
    expect(answer.bytes).toEqual(binary);
    const text = await transport({ ...get(), read: "text" }, undefined);
    expect(text.body).toBe("not read");
    expect("bytes" in text).toBe(false);
  });

  it("refuses to read bytes with a fetch function that gives no arrayBuffer", async () => {
    const { fetch } = fakeFetch({ status: 200, body: "x" });
    const transport = fetchTransport({ userAgent: "app/1.0", fetch });
    const error = await failure(transport({ ...get(), read: "bytes" }, undefined));
    expect(error).toBeInstanceOf(ApiError);
    expect(error.message).toContain("arrayBuffer");
  });

  it("counts a refusal of the client as no failure of the host, and gives the refusal as it is", async () => {
    const { pace, scheduler } = fakePace();
    const { fetch, calls } = fakeFetch({ status: 200, body: "x" });
    const transport = fetchTransport({ userAgent: "app/1.0", fetch });
    const bytes = input({ exchange: { ...input().exchange, read: "bytes" } });
    for (let round = 0; round < 6; round += 1) {
      const error = await failure(send(pace, transport, bytes));
      expect(error).toBeInstanceOf(ApiError);
      expect(error.message).toBe(
        "The fetch function gives no arrayBuffer, so the transport cannot read bytes.",
      );
    }
    expect(scheduler.store.record(HOST, "neutral")).toEqual({ failures: 0, waits: 0 });
    expect((await send(pace, transport, input())).reply.body).toBe("x");
    expect(calls).toHaveLength(7);
  });

  it("gives the host no rest after a refusal of the client, so the next request goes at once", async () => {
    const { pace, clock } = fakePace();
    const refuse = new ApiError("The client refused the exchange.");
    const { transport, sent } = fakeTransport(clock, (_, index) =>
      index === 0 ? refuse : reply(200, {}),
    );
    expect(await failure(send(pace, transport, input()))).toBe(refuse);
    await send(pace, transport, input());
    expect(sent).toHaveLength(2);
    expect(sent[1]!.at - sent[0]!.at).toBe(0);
  });

  it("keeps the rest of the host after a request that reached it and failed", async () => {
    const { pace, clock } = fakePace();
    const { transport, sent } = fakeTransport(clock, (_, index) =>
      index === 0 ? new Error("socket hang up") : reply(200, {}),
    );
    await failure(send(pace, transport, input()));
    await send(pace, transport, input());
    expect(sent[1]!.at - sent[0]!.at).toBeGreaterThanOrEqual(500);
  });

  it("refuses a User-Agent that is empty, that is not ASCII, or that has a control character", () => {
    for (const userAgent of ["", " app/1.0", "app/1.0 ", "app\r\nx: y", "äpp/1.0", "a".repeat(513)])
      expect(() => fetchTransport({ userAgent })).toThrow(ApiError);
    expect(() => fetchTransport({ userAgent: "a".repeat(512) })).not.toThrow();
  });

  it("refuses a time limit that is not a positive number", () => {
    for (const timeoutMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY])
      expect(() => fetchTransport({ userAgent: "app/1.0", timeoutMs })).toThrow(ApiError);
    expect(API_TIMEOUT_MS).toBe(30_000);
  });

  it("stops a request after the time limit with an error that tells the limit", async () => {
    const transport = fetchTransport({ userAgent: "app/1.0", timeoutMs: 20, fetch: stuckFetch });
    const error = await failure(transport(get(), undefined));
    expect(error.message).toBe("no answer in 1 s");
  });

  it("gives the reason of the signal when the signal stops the request", async () => {
    const transport = fetchTransport({ userAgent: "app/1.0", fetch: stuckFetch });
    const controller = new AbortController();
    const reason = new Error("the caller stopped");
    const pending = transport(get(), controller.signal);
    controller.abort(reason);
    expect(await failure(pending)).toBe(reason);
  });

  it("counts a request that the time limit stopped as a failure of the host", async () => {
    const { pace } = fakePace();
    const transport = fetchTransport({ userAgent: "app/1.0", timeoutMs: 5, fetch: stuckFetch });
    for (let round = 0; round < 5; round += 1) {
      const error = await failure(send(pace, transport, input()));
      expect(error).toBeInstanceOf(ApiError);
      expect(error.message).toBe(
        "Example gave no answer to the thing: no answer in 1 s: The operation was aborted due to timeout",
      );
    }
    const stopped = await failure(send(pace, transport, input()));
    expect(stopped.message).toContain("5 failures in a row");
  });
});

/** A record of what the transport did with the stream of a body. */
interface StreamLog {
  /** This value is the number of reads that the stream answered. */
  pulls: number;
  /** This value is the reason of the cancel, or undefined when nothing cancelled the stream. */
  cancelled: unknown;
  /** This value is true after a call of `text` or `arrayBuffer`. */
  buffered: boolean;
  /** This value is the signal of the last request. */
  signal: AbortSignal | undefined;
}

/**
 * A fetch function that gives the body as a stream of chunks, as the `Response` of `fetch` does.
 * Each read gives one chunk. With `endless`, the stream gives the last chunk again after the list.
 */
const streamFetch = (
  chunks: readonly Uint8Array[],
  options: { status?: number; headers?: Record<string, string>; endless?: boolean } = {},
): { fetch: FetchLike; log: StreamLog } => {
  const log: StreamLog = { pulls: 0, cancelled: undefined, buffered: false, signal: undefined };
  const fetch: FetchLike = (_url, init) => {
    log.signal = init.signal;
    let index = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          const chunk = chunks[index] ?? (options.endless === true ? chunks.at(-1) : undefined);
          index += 1;
          if (chunk === undefined) {
            controller.close();
            return;
          }
          log.pulls += 1;
          controller.enqueue(chunk.slice());
        },
        cancel(reason) {
          log.cancelled = reason;
        },
      },
      { highWaterMark: 0 },
    );
    const buffered = (): never => {
      log.buffered = true;
      throw new Error("The transport read a stream body with a buffered method.");
    };
    return Promise.resolve({
      status: options.status ?? 200,
      statusText: "OK",
      headers: new Headers(options.headers ?? {}),
      text: () => Promise.resolve(buffered()),
      arrayBuffer: () => Promise.resolve(buffered()),
      body,
    });
  };
  return { fetch, log };
};

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

describe("fetchTransport and the limit of the body", () => {
  it("gives a text body under the limit and at the limit, and refuses one byte more", async () => {
    const at = streamFetch([utf8("01234"), utf8("56789")]);
    const transport = fetchTransport({ userAgent: "app/1.0", maxBytes: 10, fetch: at.fetch });
    expect((await transport(get(), undefined)).body).toBe("0123456789");
    const under = streamFetch([utf8("0123"), utf8("4")]);
    expect(
      (
        await fetchTransport({ userAgent: "app/1.0", maxBytes: 10, fetch: under.fetch })(
          get(),
          undefined,
        )
      ).body,
    ).toBe("01234");
    expect([at.log.cancelled, at.log.buffered]).toEqual([undefined, false]);
    const over = streamFetch([utf8("01234"), utf8("567890"), utf8("never read")]);
    const error = await failure(
      fetchTransport({ userAgent: "app/1.0", maxBytes: 10, fetch: over.fetch })(get(), undefined),
    );
    expect(error).toBeInstanceOf(BodyLimitError);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.message).toBe("The body of the answer is larger than the limit of 10 bytes.");
    expect((error as BodyLimitError).limit).toBe(10);
    expect(over.log.pulls).toBe(2);
    expect(over.log.cancelled).toBe(error);
    expect(over.log.signal?.aborted).toBe(true);
  });

  it("gives a binary body under the limit and at the limit, and refuses one byte more", async () => {
    const binary = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0xff, 0xfe]);
    const read = { ...get(), read: "bytes" as const };
    const at = streamFetch([binary.subarray(0, 4), binary.subarray(4)]);
    const answer = await fetchTransport({ userAgent: "app/1.0", maxBytes: 6, fetch: at.fetch })(
      read,
      undefined,
    );
    expect(answer.body).toBe("");
    expect(answer.bytes).toEqual(binary);
    const under = streamFetch([binary.subarray(0, 5)]);
    expect(
      (
        await fetchTransport({ userAgent: "app/1.0", maxBytes: 6, fetch: under.fetch })(
          read,
          undefined,
        )
      ).bytes,
    ).toEqual(binary.subarray(0, 5));
    const over = streamFetch([binary, new Uint8Array([0])]);
    const error = await failure(
      fetchTransport({ userAgent: "app/1.0", maxBytes: 6, fetch: over.fetch })(read, undefined),
    );
    expect(error).toBeInstanceOf(BodyLimitError);
    expect(error.message).toBe("The body of the answer is larger than the limit of 6 bytes.");
    expect(over.log.cancelled).toBe(error);
  });

  it("stops a body that does not end at the limit, after few reads", async () => {
    const { fetch, log } = streamFetch([new Uint8Array(1024)], { endless: true });
    const transport = fetchTransport({ userAgent: "app/1.0", maxBytes: 4096, fetch });
    const error = await failure(transport({ ...get(), read: "bytes" }, undefined));
    expect(error).toBeInstanceOf(BodyLimitError);
    expect(log.pulls).toBe(5);
    expect(log.cancelled).toBe(error);
  });

  it("lets the limit of an exchange replace the limit of the transport, in each direction", async () => {
    const body = [utf8("0123456789")];
    const small = fetchTransport({
      userAgent: "app/1.0",
      maxBytes: 4,
      fetch: streamFetch(body).fetch,
    });
    expect((await small({ ...get(), maxBytes: 10 }, undefined)).body).toBe("0123456789");
    expect(await failure(small(get(), undefined))).toBeInstanceOf(BodyLimitError);
    const large = fetchTransport({ userAgent: "app/1.0", fetch: streamFetch(body).fetch });
    const error = await failure(large({ ...get(), maxBytes: 9 }, undefined));
    expect(error.message).toBe("The body of the answer is larger than the limit of 9 bytes.");
  });

  it("stops before the read when the content-length is larger than the limit", async () => {
    const { fetch, log } = streamFetch([utf8("0123456789x")], {
      headers: { "content-length": "11" },
    });
    const transport = fetchTransport({ userAgent: "app/1.0", maxBytes: 10, fetch });
    const error = await failure(transport(get(), undefined));
    expect(error).toBeInstanceOf(BodyLimitError);
    expect(error.message).toBe(
      "The answer has a content-length of 11 bytes. That is larger than the limit of 10 bytes.",
    );
    expect(log.pulls).toBe(0);
    expect(log.cancelled).toBe(error);
    expect(log.signal?.aborted).toBe(true);
    // a content-length at the limit is correct
    const at = streamFetch([utf8("0123456789")], { headers: { "content-length": "10" } });
    expect(
      (
        await fetchTransport({ userAgent: "app/1.0", maxBytes: 10, fetch: at.fetch })(
          get(),
          undefined,
        )
      ).body,
    ).toBe("0123456789");
  });

  it("does not use the content-length of a coded body, of a HEAD or of a 304", async () => {
    const large = { "content-length": "999" };
    const coded = streamFetch([utf8("short")], {
      headers: { ...large, "content-encoding": "gzip" },
    });
    const options = { userAgent: "app/1.0", maxBytes: 10 };
    expect((await fetchTransport({ ...options, fetch: coded.fetch })(get(), undefined)).body).toBe(
      "short",
    );
    const head = streamFetch([], { headers: large });
    const answer = await fetchTransport({ ...options, fetch: head.fetch })(
      { ...get(), method: "HEAD" },
      undefined,
    );
    expect(answer.body).toBe("");
    const unchanged = streamFetch([], { status: 304, headers: large });
    expect(
      (await fetchTransport({ ...options, fetch: unchanged.fetch })(get(), undefined)).status,
    ).toBe(304);
  });

  it("decodes a text body as text() of fetch does: no byte order mark, U+FFFD for bad bytes", async () => {
    // a byte order mark, a character of 4 bytes cut across two chunks, and two bytes that are not UTF-8
    const bytes = new Uint8Array([
      0xef, 0xbb, 0xbf, 0x61, 0xf0, 0x9f, 0x98, 0x80, 0xff, 0xc3, 0x62,
    ]);
    const { fetch } = streamFetch([bytes.subarray(0, 6), bytes.subarray(6)]);
    const answer = await fetchTransport({ userAgent: "app/1.0", fetch })(get(), undefined);
    expect(answer.body).toBe(await new Response(bytes).text());
    expect(answer.body).toBe("a\u{1f600}��b");
  });

  it("examines the size of a body after the read for a fetch function with no body stream", async () => {
    const options = { userAgent: "app/1.0", maxBytes: 6 };
    // three characters of 2 bytes each in UTF-8, and a character of 4 bytes
    const text = (body: string) =>
      fetchTransport({ ...options, fetch: fakeFetch({ status: 200, body }).fetch });
    expect((await text("ééé")(get(), undefined)).body).toBe("ééé");
    expect(await failure(text("éééa")(get(), undefined))).toBeInstanceOf(BodyLimitError);
    expect((await text("ab\u{1f600}")(get(), undefined)).body).toBe("ab\u{1f600}");
    expect(await failure(text("abc\u{1f600}")(get(), undefined))).toBeInstanceOf(BodyLimitError);
    expect(await failure(text("1234567")(get(), undefined))).toBeInstanceOf(BodyLimitError);
    const bytes = (length: number) =>
      fetchTransport({
        ...options,
        fetch: fakeFetch({ status: 200, bytes: new Uint8Array(length) }).fetch,
      })({ ...get(), read: "bytes" }, undefined);
    expect((await bytes(6)).bytes).toHaveLength(6);
    expect(await failure(bytes(7))).toBeInstanceOf(BodyLimitError);
  });

  it("stops a fetch function with no body stream before the read when the content-length is too large", async () => {
    let read = false;
    let signal: AbortSignal | undefined;
    const fetch: FetchLike = (_url, init) => {
      signal = init.signal;
      return Promise.resolve({
        status: 200,
        statusText: "OK",
        headers: new Headers({ "content-length": "7" }),
        text: () => {
          read = true;
          return Promise.resolve("1234567");
        },
      });
    };
    const error = await failure(
      fetchTransport({ userAgent: "app/1.0", maxBytes: 6, fetch })(get(), undefined),
    );
    expect(error).toBeInstanceOf(BodyLimitError);
    expect(read).toBe(false);
    expect(signal?.aborted).toBe(true);
  });

  it("refuses a limit that is not a positive whole number", async () => {
    for (const maxBytes of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => fetchTransport({ userAgent: "app/1.0", maxBytes })).toThrow(ApiError);
      const transport = fetchTransport({ userAgent: "app/1.0", fetch: streamFetch([]).fetch });
      const error = await failure(transport({ ...get(), maxBytes }, undefined));
      expect(error).toBeInstanceOf(ApiError);
      expect(error).not.toBeInstanceOf(BodyLimitError);
    }
  });

  it("keeps the function of a client with no limit: the default is 64 MiB", async () => {
    expect(API_MAX_BYTES).toBe(67_108_864);
    const chunk = new Uint8Array(1024 * 1024).fill(0x61);
    const { fetch, log } = streamFetch([chunk, chunk, chunk]);
    const answer = await fetchTransport({ userAgent: "app/1.0", fetch })(get(), undefined);
    expect(answer.body).toHaveLength(3 * 1024 * 1024);
    expect([log.pulls, log.cancelled, log.buffered]).toEqual([3, undefined, false]);
  });

  it("counts a body past the limit as a failure of the host, and gives the error as it is", async () => {
    const { pace } = fakePace();
    const { fetch } = streamFetch([utf8("0123456789")]);
    const transport = fetchTransport({ userAgent: "app/1.0", maxBytes: 4, fetch });
    for (let round = 0; round < 5; round += 1) {
      const error = await failure(send(pace, transport, input()));
      expect(error).toBeInstanceOf(BodyLimitError);
      expect(error.message).toBe("The body of the answer is larger than the limit of 4 bytes.");
    }
    const stopped = await failure(send(pace, transport, input()));
    expect(stopped).not.toBeInstanceOf(BodyLimitError);
    expect(stopped.message).toContain("5 failures in a row");
  });
});

describe("poll", () => {
  const url = `https://${HOST}/thing`;
  const DATE = "Sat, 14 Nov 2026 12:00:00 GMT";

  it("sends the validators of the last answer, and gives changed false for a 304", async () => {
    const { pace, clock } = fakePace();
    const { transport, sent } = fakeTransport(clock, (_, index) =>
      index === 0 ? reply(200, "body 1", { etag: '"v1"', "last-modified": DATE }) : reply(304, ""),
    );
    const conditions = new Map<string, Condition>();
    const first = await poll(pace, transport, conditions, input());
    expect(first.changed).toBe(true);
    expect(sent[0]!.exchange.headers).toEqual({});
    expect(conditions.get(url)).toMatchObject({ etag: '"v1"', lastModified: DATE });
    const second = await poll(pace, transport, conditions, input());
    expect(sent[1]!.exchange.headers).toEqual({
      "if-none-match": '"v1"',
      "if-modified-since": DATE,
    });
    expect(second.changed).toBe(false);
    expect(second.reply.status).toBe(304);
    expect(second.classified.outcome).toBe("not-modified");
    expect(sent[1]!.at - sent[0]!.at).toBe(500);
  });

  it("gives changed false for the same body, and true for a new body", async () => {
    const { pace, clock } = fakePace();
    const bodies = ["a", "a", "b"];
    const { transport } = fakeTransport(clock, (_, index) => reply(200, bodies[index] ?? ""));
    const conditions = new Map<string, Condition>();
    const changed: boolean[] = [];
    for (let round = 0; round < bodies.length; round += 1)
      changed.push((await poll(pace, transport, conditions, input())).changed);
    expect(changed).toEqual([true, false, true]);
    // the SHA-256 of "b"
    expect(conditions.get(url)?.digest).toBe(
      "3e23e8160039594a33894f6564e1b1348bbd7a0088d42c4acb73eeaed59c009d",
    );
  });

  it("compares the bytes of a body that reads bytes, also where their text is the same", async () => {
    const { pace, clock } = fakePace();
    // as text, each body is two U+FFFD characters
    const bodies = [
      new Uint8Array([0xff, 0xfe]),
      new Uint8Array([0xff, 0xfe]),
      new Uint8Array([0xff, 0xfd]),
    ];
    const { transport } = fakeTransport(clock, (_, index) => ({
      ...reply(200, ""),
      bytes: bodies[index],
    }));
    const conditions = new Map<string, Condition>();
    const changed: boolean[] = [];
    const bytes = input({ exchange: { ...input().exchange, read: "bytes" } });
    for (let round = 0; round < bodies.length; round += 1)
      changed.push((await poll(pace, transport, conditions, bytes)).changed);
    expect(changed).toEqual([true, false, true]);
    // the SHA-256 of the bytes ff fd
    expect(conditions.get(url)?.digest).toBe(
      "e37ebf9386af53684064f4c6053faf2ee35662571e72eabdad46108d841bd892",
    );
  });

  it("sends only the date to a host whose ETag does not match, as the crawler does", async () => {
    const { pace, clock, scheduler } = fakePace();
    const { transport, sent } = fakeTransport(clock, () =>
      reply(200, "same", { etag: '"unstable"', "last-modified": DATE }),
    );
    const conditions = new Map<string, Condition>();
    for (let round = 0; round <= VALIDATOR_MEMO.misses + 1; round += 1)
      await poll(pace, transport, conditions, input());
    expect(scheduler.store.validators?.(HOST)?.skipEtag).toBe(true);
    expect(sent.at(-1)!.exchange.headers).toEqual({ "if-modified-since": DATE });
  });

  it("polls with a store that has no validator memo, and sends both validators", async () => {
    const { clock, scheduler: full } = fakePace();
    // The type check of this file proves that a store of only `record` and `stop` is a store of the scheduler.
    const scheduler: ApiScheduler = {
      run: full.run.bind(full),
      store: { record: full.store.record.bind(full.store), stop: full.store.stop.bind(full.store) },
    };
    const pace: Pace = { scheduler, now: clock.now, random: () => 0.5 };
    const { transport, sent } = fakeTransport(clock, (_, index) =>
      index === 0 ? reply(200, "body 1", { etag: '"v1"', "last-modified": DATE }) : reply(304, ""),
    );
    const conditions = new Map<string, Condition>();
    const first = await poll(pace, transport, conditions, input());
    expect(first.changed).toBe(true);
    expect(sent[0]!.exchange.headers).toEqual({});
    const second = await poll(pace, transport, conditions, input());
    expect(sent[1]!.exchange.headers).toEqual({
      "if-none-match": '"v1"',
      "if-modified-since": DATE,
    });
    expect(second.changed).toBe(false);
    // The poll wrote no memo: the store that it saw has no noteValidators.
    expect(full.store.validators?.(HOST)).toBeUndefined();
  });

  it("keeps the conditions after an answer that is not 2xx", async () => {
    const { pace, clock } = fakePace();
    const { transport } = fakeTransport(clock, (_, index) =>
      index === 0 ? reply(200, "body", { etag: '"v1"' }) : reply(404, "missing"),
    );
    const conditions = new Map<string, Condition>();
    await poll(pace, transport, conditions, input());
    const kept = conditions.get(url);
    const missing = await poll(pace, transport, conditions, input());
    expect(missing.changed).toBe(false);
    expect(missing.reply.status).toBe(404);
    expect(conditions.get(url)).toBe(kept);
  });

  it("refuses a method that is not GET, and sends nothing", async () => {
    const { pace, clock } = fakePace();
    const { transport, sent } = fakeTransport(clock, () => reply(200, ""));
    const exchange: Exchange = { method: "POST", url, headers: {}, body: "x" };
    const error = await failure(poll(pace, transport, new Map(), input({ exchange })));
    expect(error).toBeInstanceOf(ApiError);
    expect(sent).toHaveLength(0);
  });
});
