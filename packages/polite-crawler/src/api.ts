/**
 * The polite send of a documented API. It keeps the pace of each host with the scheduler of the
 * crawler (`HostScheduler`). As for the `Crawler`, `reactToOutcome` gives its reaction to each
 * answer. The send stores no page, because the terms of some APIs forbid a store.
 *
 * The transport is a port: a host gives `fetch` or a different HTTP client, and a test gives a fake.
 * The module imports no Node.js module, and it uses no type of a platform except the signal.
 *
 * The module also has the OAuth 2.0 client credentials grant (RFC 6749, section 4.4): `readGrant`,
 * `tokenStore` and `sendWithToken`. `fetchTransport` is a transport over `fetch` with a User-Agent,
 * a time limit and a limit of the body. `poll` sends conditional requests. `freshUntil` gives the end of the freshness
 * of an answer (RFC 9111), so a client that keeps answers knows when to ask again. `keptFetch` and
 * `keepAnswer` keep the last full answer of a GET with its body, so a 304 gives the kept answer. The
 * client decides where the store is: a store is data. Each export is beta: a minor version can
 * change it.
 *
 * `keptReplies` keeps the last full reply of each URL of a poll, with the body compressed.
 *
 * `checkLink` tells if a cited URL still answers: live, broken or unknown. It follows each redirect at the pace of its host.
 *
 * `signSigV4` signs a request with AWS Signature Version 4 for the S3 API and the stores that are
 * compatible with it. `signedFetch` signs each request of a `fetch`.
 */
import { errorChain } from "@mark1russell7/text/chain";
import { redactSecrets } from "@mark1russell7/text/redact";
import { ApiError, BodyLimitError } from "./api-error.ts";
import { cappedBytes } from "./capped.ts";
import type { Classified } from "./classify.ts";
import { classify } from "./classify.ts";
import type { Clock, HostStateStore, Paced, PolicyOptions, ValidatorAnswer } from "./politeness.ts";
import { policyFor, restAfter, validatorsToSend } from "./politeness.ts";
import type { OutcomeFacts } from "./reaction.ts";
import { outcomeResult, reactToOutcome } from "./reaction.ts";
import { isQuotaError } from "./quota.ts";
import {
  endWithError,
  endWithStatus,
  inSpan,
  noteRetry,
  noteWait,
  startRequestSpan,
  traceHeaders,
  withSpan,
} from "./trace.ts";
import { connectAgain } from "./lookup.ts";
import type { KeepOptions, KeptStore } from "./kept.ts";
import {
  hasValidator,
  isTextType,
  keepAnswer,
  KEPT_STATUSES,
  keptKey,
  keptRequestHeaders,
} from "./kept.ts";

export type { Clock } from "./politeness.ts";
export { ApiError, BodyLimitError, isApiError } from "./api-error.ts";
export type { Classified, Outcome } from "./classify.ts";
export { freshUntil } from "./freshness.ts";
export type { LinkCheck, LinkResult, LinkVerdict } from "./link.ts";
export { checkLink, LINK_MAX_HOPS } from "./link.ts";
export type { KeepOptions, Kept, KeptAnswer, KeptMemory, KeptStore } from "./kept.ts";
export {
  hasValidator,
  isTextType,
  keepAnswer,
  KEPT_BODY_MAX,
  KEPT_HEADERS,
  KEPT_STATUSES,
  keptKey,
  keptRequestHeaders,
  keptStore,
  readKept,
} from "./kept.ts";
export type { KeptReplies, KeptReply } from "./kept-replies.ts";
export { keptReplies } from "./kept-replies.ts";
export type { OpenedKept, SealOptions } from "./kept-seal.ts";
export { KEPT_SEAL_FORMAT, KEPT_SEAL_SECRET_MIN, openKept, sealKept } from "./kept-seal.ts";
export type { SigV4Credentials, SigV4Request, SigV4Signed, SignedFetchOptions } from "./sigv4.ts";
export { payloadHash, signedFetch, signSigV4, sigV4Encode, UNSIGNED_PAYLOAD } from "./sigv4.ts";
export type {
  HostCounts,
  HostResult,
  HostStateStore,
  HostStop,
  Paced,
  PolicyOptions,
  PolitenessPolicy,
  QuotaRecord,
  QuotaStore,
  ValidatorAnswer,
  ValidatorMemo,
  ValidatorReport,
  ValidatorVerdict,
} from "./politeness.ts";
export type { HostReaction, OutcomeFacts, ReactionContext } from "./reaction.ts";
export { outcomeResult, reactToOutcome } from "./reaction.ts";
export type {
  Quota,
  QuotaGate,
  QuotaGateOptions,
  QuotaHeaders,
  QuotaReading,
  QuotaState,
  QuotaWindow,
  WithQuotaOptions,
} from "./quota.ts";
export {
  isQuotaError,
  memoryQuotaStore,
  QuotaError,
  quotaGate,
  readQuotaHeaders,
  withQuota,
} from "./quota.ts";

/**
 * One request of a client to an API.
 *
 * @beta
 */
export interface Exchange {
  /** This value is the method of the request, for example `GET` or `POST`. */
  readonly method: string;
  readonly url: string;
  /** These are the headers of the request. Each name is in lowercase. */
  readonly headers: Readonly<Record<string, string>>;
  /** This value is the body of the request, or null. */
  readonly body: string | null;
  /**
   * This value tells how the transport reads the body of the answer. The default `text` gives the
   * body as text. With `bytes`, the reply has the body in `bytes`, and its `body` is empty. With
   * `none`, the transport cancels the body and the reply has an empty `body`, for example for a check of a link.
   */
  readonly read?: "text" | "bytes" | "none" | undefined;
  /**
   * This value is the limit of the body of the answer, in bytes, for this exchange. It replaces the
   * limit of the transport. `fetchTransport` reads it. A different transport can ignore it.
   */
  readonly maxBytes?: number | undefined;
}

/**
 * The answer of an API to one exchange.
 *
 * @beta
 */
export interface Reply {
  readonly status: number;
  /** This value is the reason phrase of the status line. HTTP/2 has no reason phrase, so it can be empty. */
  readonly statusText: string;
  /** These are the headers of the answer. Each name is in lowercase. */
  readonly headers: Readonly<Record<string, string>>;
  /** This value is the body as text. It is empty when the exchange reads `bytes`. */
  readonly body: string;
  /** This value is the body as bytes, when the exchange reads `bytes`. */
  readonly bytes?: Uint8Array | undefined;
}

/**
 * The part of a signal that the send reads. An `AbortSignal` has it.
 *
 * @beta
 */
export interface Signal {
  readonly aborted: boolean;
}

/**
 * A transport sends one exchange and gives the answer. It does not follow a redirect. It throws an
 * error when the API gives no answer, and when the signal stops the request.
 *
 * @beta
 */
export type Transport<S extends Signal = AbortSignal> = (
  exchange: Exchange,
  signal: S | undefined,
) => Promise<Reply>;

/**
 * The part of a `HostScheduler` that the send uses. A `HostScheduler` has each member.
 *
 * @beta
 */
export interface ApiScheduler<S extends Signal = AbortSignal> {
  run<T>(host: string, task: () => Promise<Paced<T>>, signal?: S): Promise<T>;
  /**
   * This store keeps the counts and the stops of each host. When it has the validator memo
   * (`validators` and `noteValidators`), `poll` uses it as the crawler does. The two members are optional, as in
   * `HostStateStore`, so a store of `record` and `stop` is sufficient.
   */
  readonly store: Pick<HostStateStore, "record" | "stop" | "validators" | "noteValidators">;
}

/**
 * The pace of the API clients of one process. Give one pace to each client, so each host keeps one pace.
 *
 * @beta
 */
export interface Pace<S extends Signal = AbortSignal> {
  /** This scheduler keeps one request in progress for each host. Give the scheduler of the crawler to share its pace. */
  readonly scheduler: ApiScheduler<S>;
  /** This function gives the time in milliseconds since the epoch. Give the clock of the scheduler. */
  readonly now: () => number;
  /** This value is the politeness policy. The default is `DEFAULT_POLICY`. */
  readonly policy?: PolicyOptions | undefined;
  /** This function gives a number in [0, 1) for the jitter of a backoff. The default is `Math.random`. */
  readonly random?: (() => number) | undefined;
  /**
   * These hosts get the header `traceparent` of the span of each send, for example `api.example.org`
   * or `127.0.0.1:8080`. An entry with no port matches each port. The default is no host, so the trace
   * context does not go to the servers of others.
   */
  readonly traceparentHosts?: readonly string[] | undefined;
}

/**
 * A new try of an earlier exchange. The span of the send gets the event `polite_crawler.retry` and
 * the attribute `http.request.resend_count`.
 *
 * @beta
 */
export interface Resend {
  /** This value is the number of the try: 1 for the first new try. */
  readonly count: number;
  /** This value tells why the client tries again, for example `status 401`. It holds no secret. */
  readonly reason: string;
}

/**
 * This function removes each secret from the text of an error. `secrets` holds the secrets of the
 * exchange: its keys and its token.
 *
 * @beta
 */
export type Redact = (text: string, secrets: readonly string[]) => string;

/**
 * One exchange of a client, and its context for the pace and the messages.
 *
 * @beta
 */
export interface Send {
  /** This value is the name of the API in a message, for example `Example API`. */
  readonly source: string;
  /** This value is the host of the URL. The scheduler keeps one pace for each host. */
  readonly host: string;
  /** This value is the documented pace of the API: the shortest time between two requests. The default is `apiIntervalMs` of the policy. */
  readonly minIntervalMs?: number | undefined;
  /** This value tells what the exchange asks for, in a message, for example `the product P-1`. */
  readonly what: string;
  readonly exchange: Exchange;
  /** These are the secrets of the exchange. The send gives them to `redact`, and no span has them. */
  readonly secrets?: readonly string[] | undefined;
  /**
   * This function removes the secrets from the text of each error, and from the URL of the span. The default changes no
   * error. For the URL of the span, the default is `redactSecrets` of `@mark1russell7/text`.
   * Give a function that removes each form of a secret, for example `redactSecrets`.
   */
  readonly redact?: Redact | undefined;
  /** With true, a 401 does not stop the host. The client then gets a new token one time. */
  readonly tokenRetry?: boolean | undefined;
  /** This value marks the exchange as a new try of an earlier exchange. The span of the send records it. */
  readonly resend?: Resend | undefined;
}

/**
 * An answer, and what it means for the host.
 *
 * @beta
 */
export interface Answer {
  readonly reply: Reply;
  readonly classified: Classified;
}

const unchanged: Redact = (text) => text;

// The message of a transport error has the text of each cause. The fetch of Node.js says only "fetch failed", and the
// fault (DNS, TLS, a time-out, a reset) is in its cause. The error keeps no cause object: only the redacted text.
const messageOf = (error: unknown): string => errorChain(error);

/**
 * This function gives the status line of an answer for a message, with no control character.
 *
 * @beta
 */
export function statusLine(reply: Reply): string {
  const reason = reply.statusText
    .replace(/\p{Cc}/gu, " ")
    .trim()
    .slice(0, 80);
  return reason === "" ? String(reply.status) : `${String(reply.status)} ${reason}`;
}

/**
 * This function sends one exchange at the pace of its host. The scheduler waits the rest of the
 * host first. After the answer, `reactToOutcome` sets the rest of the host and its stops, as for
 * the `Crawler`:
 *
 * - A 425, 429, 502, 503 or 504 parks the host for its `Retry-After`, or for a backoff with jitter.
 * - A 401 or a 403 stops the host for 1 hour. A 402 and a bot challenge stop it for 24 hours.
 * - An error 5xx and an exchange with no answer are failures. After 5 failures in sequence, the host stops.
 * - A `QuotaError` of the transport (`withQuota`) does not change the host.
 * - An `ApiError` of the transport is a refusal of the client, for example a `FetchLike` with no
 *   `arrayBuffer` for an exchange that reads bytes. The request did not reach the host, so the host
 *   gets no rest and its counts do not change. The next request to the host goes at once.
 * - A `BodyLimitError` of the transport is a failure of the host: the server sent a body that is too large.
 *
 * The function gives each answer, with each status. The caller reads the status.
 *
 * Each send is a span of kind CLIENT with the HTTP semantic conventions of OpenTelemetry. The event
 * `polite_crawler.host_wait` marks the end of the wait of the host schedule. The URL of the span
 * has no query. Only a host of `traceparentHosts` of the pace gets the header `traceparent`.
 *
 * @throws ApiError when the API gives no answer, or when the host is stopped. `redact` examined the message.
 * @throws QuotaError of the transport, as it is, when a quota refuses the exchange.
 * @throws the ApiError of the transport, as it is, when the transport refuses the exchange or the body is too large.
 * @throws the reason of the signal, when the signal stops the exchange.
 * @beta
 */
export async function send<S extends Signal = AbortSignal>(
  pace: Pace<S>,
  transport: Transport<S>,
  input: Send,
  signal?: S,
): Promise<Answer> {
  const { scheduler } = pace;
  const { host } = input;
  const policy = policyFor(pace.policy, host);
  const random = pace.random ?? Math.random;
  const redact = (text: string): string => (input.redact ?? unchanged)(text, input.secrets ?? []);
  const spare = input.tokenRetry === true ? [401] : undefined;
  // the reaction of the host, inside the slot of the request, as the crawler does it
  const settle = (facts: OutcomeFacts, elapsedMs: number): number => {
    const now = pace.now();
    const restMs = restAfter(policy, {
      kind: "api",
      elapsedMs,
      minIntervalMs: input.minIntervalMs,
    }).ms;
    const counts = scheduler.store.record(host, outcomeResult(facts));
    const reaction = reactToOutcome(facts, counts, { policy, now, restMs, random });
    if (reaction.stop !== undefined)
      scheduler.store.stop(host, reaction.stop.until, reaction.stop.reason);
    return reaction.restMs;
  };
  // The path of a URL can hold a key, and the span keeps the path. So the mask comes before the span.
  const { method, url } = input.exchange;
  const span = startRequestSpan(method, (input.redact ?? redactSecrets)(url, input.secrets ?? []));
  if (input.resend !== undefined) noteRetry(span, input.resend.count, input.resend.reason);
  const queued = pace.now();
  let attempt: Answer | { readonly error: unknown };
  try {
    attempt = await scheduler.run<Answer | { readonly error: unknown }>(
      host,
      async () => {
        const started = pace.now();
        noteWait(span, started - queued);
        const headers = traceHeaders(
          span,
          input.exchange.url,
          pace.traceparentHosts,
          input.exchange.headers,
        );
        const exchange =
          headers === input.exchange.headers ? input.exchange : { ...input.exchange, headers };
        let reply: Reply;
        try {
          reply = await withSpan(span, () => transport(exchange, signal));
        } catch (error) {
          // a quota refused the exchange before it started, so the host keeps its state and its pace.
          // The guard accepts a refusal of another copy of the package too.
          if (isQuotaError(error)) return { value: { error }, delayMs: 0 };
          // a request that the caller stopped is no fault of the host, and neither is a refusal of the
          // client. Only an ApiError of this copy is a refusal: an error of a different library can have its name.
          // A body past its limit is a fault of the server, so it counts as a failure.
          const refusal = error instanceof ApiError && !(error instanceof BodyLimitError);
          const neutral = signal?.aborted === true || refusal;
          const facts: OutcomeFacts = {
            outcome: "error",
            status: 0,
            ...(neutral ? { result: "neutral" as const } : {}),
          };
          const rest = settle(facts, pace.now() - started);
          // a request that never reached the host leaves it no rest: the next request goes at once
          return { value: { error }, delayMs: refusal ? 0 : rest };
        }
        const classified = classify(
          reply.status,
          (name) => reply.headers[name.toLowerCase()],
          pace.now(),
        );
        const facts: OutcomeFacts = {
          outcome: classified.outcome,
          status: reply.status,
          retryAfterMs: classified.retryAfterMs,
          spare,
        };
        return { value: { reply, classified }, delayMs: settle(facts, pace.now() - started) };
      },
      signal,
    );
  } catch (error) {
    endWithError(span, error);
    if (signal?.aborted === true) throw error;
    throw new ApiError(
      redact(`The client of ${input.source} did not send ${input.what}: ${messageOf(error)}`),
    );
  }
  if ("error" in attempt) {
    const { error } = attempt;
    endWithError(span, error, "error");
    if (signal?.aborted === true || isQuotaError(error) || error instanceof ApiError) throw error;
    throw new ApiError(
      redact(`${input.source} gave no answer to ${input.what}: ${messageOf(error)}`),
    );
  }
  endWithStatus(span, attempt.reply.status, attempt.classified.outcome);
  return attempt;
}

/**
 * The token of a client credentials grant, and the time when the client stops its use.
 *
 * @beta
 */
export interface Grant {
  readonly token: string;
  /** The client uses the token before this time, in milliseconds since the epoch. */
  readonly until: number;
}

/**
 * A client stops the use of a token this time before its end.
 *
 * @beta
 */
export const TOKEN_MARGIN_MS: number = 60_000;

/** A token is printable ASCII with no space, from 8 to 4096 characters, so it goes into a header. */
const TOKEN = /^[!-~]{8,4096}$/;

const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null && !Array.isArray(value) && Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined;

/**
 * This function reads the answer of a token endpoint of the OAuth 2.0 client credentials grant
 * (RFC 6749, section 4.4). The client uses the token until `TOKEN_MARGIN_MS` before its end, or
 * for half of a short life.
 *
 * @throws ApiError when the answer is not a 2xx with an `access_token` and an `expires_in`. The
 * message has no part of the body, and `redact` examined it.
 * @beta
 */
export function readGrant(
  reply: Reply,
  source: string,
  issuedAt: number,
  secrets: readonly string[] = [],
  redact: Redact = unchanged,
): Grant {
  if (reply.status < 200 || reply.status > 299) {
    throw new ApiError(redact(`${source} refused the token: ${statusLine(reply)}.`, secrets));
  }
  let body: unknown;
  try {
    body = JSON.parse(reply.body);
  } catch {
    throw new ApiError(`The token answer of ${source} is not JSON.`);
  }
  const token = fieldOf(body, "access_token");
  const expiresIn = fieldOf(body, "expires_in");
  if (typeof token !== "string" || !TOKEN.test(token)) {
    throw new ApiError(`The token answer of ${source} has no valid access_token.`);
  }
  if (typeof expiresIn !== "number" || !Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new ApiError(`The token answer of ${source} has no valid expires_in.`);
  }
  const lifeMs = expiresIn * 1000;
  return {
    token,
    until: issuedAt + (lifeMs > 2 * TOKEN_MARGIN_MS ? lifeMs - TOKEN_MARGIN_MS : lifeMs / 2),
  };
}

/**
 * A store of one token. The exchanges that wait for a token at one time share one grant.
 *
 * @beta
 */
export interface Tokens<S extends Signal = AbortSignal> {
  /** This method gives a token that the client can use. With no such token, it gets a new token. */
  get(signal?: S): Promise<string>;
  /**
   * This method forgets the token after an answer 401. With a token, it forgets only that token,
   * so a second 401 of an old token does not drop a newer token.
   */
  drop(token?: string): void;
}

/**
 * This function makes a store of one token. The store gets a new token from `grant` when the token
 * ends. `now` gives the time in milliseconds since the epoch.
 *
 * Each call of `grant` is a span `polite_crawler.token` of kind INTERNAL. The sends of the grant are
 * its children. The span holds no token and no secret: only the reason of the call and the life of
 * the token.
 *
 * @beta
 */
export function tokenStore<S extends Signal = AbortSignal>(
  grant: (signal: S | undefined) => Promise<Grant>,
  now: () => number,
): Tokens<S> {
  let held: Grant | undefined;
  let pending: Promise<Grant> | undefined;
  let dropped = false;
  return {
    async get(signal) {
      if (held !== undefined && now() < held.until) return held.token;
      const reason = held !== undefined ? "expired" : dropped ? "dropped" : "first";
      pending ??= inSpan(
        "polite_crawler.token",
        { "polite_crawler.token.reason": reason },
        async (span) => {
          const next = await grant(signal);
          span.setAttribute("polite_crawler.token.life_ms", Math.max(0, next.until - now()));
          return next;
        },
      ).finally(() => {
        pending = undefined;
      });
      const next = await pending;
      held = next;
      dropped = false;
      return next.token;
    },
    drop(token) {
      if (token === undefined || held?.token === token) {
        if (held !== undefined) dropped = true;
        held = undefined;
      }
    },
  };
}

/**
 * This function sends an exchange with a token. `headers` gives the headers of the token, for
 * example `authorization`. After an answer 401, the function forgets the token, gets a new token,
 * and sends the exchange one more time. A second 401 stops the host. The token goes into the
 * secrets of the messages. The span of the second send has the event `polite_crawler.retry`.
 *
 * @throws ApiError as `send` does, and the error of the grant.
 * @beta
 */
export async function sendWithToken<S extends Signal = AbortSignal>(
  pace: Pace<S>,
  transport: Transport<S>,
  tokens: Tokens<S>,
  input: Send,
  headers: (token: string) => Readonly<Record<string, string>>,
  signal?: S,
): Promise<Answer> {
  const once = async (
    tokenRetry: boolean,
    resend?: Resend,
  ): Promise<{ answer: Answer; token: string }> => {
    const token = await tokens.get(signal);
    const exchange = {
      ...input.exchange,
      headers: { ...input.exchange.headers, ...headers(token) },
    };
    const secrets = [...(input.secrets ?? []), token];
    const answer = await send(
      pace,
      transport,
      { ...input, exchange, secrets, tokenRetry, ...(resend === undefined ? {} : { resend }) },
      signal,
    );
    return { answer, token };
  };
  const first = await once(true);
  if (first.answer.reply.status !== 401) return first.answer;
  tokens.drop(first.token);
  return (await once(false, { count: (input.resend?.count ?? 0) + 1, reason: "status 401" }))
    .answer;
}

/**
 * The part of a `fetch` function that `fetchTransport` uses. The `fetch` of Node.js and of a
 * browser has it.
 *
 * @beta
 */
export type FetchLike = (
  url: string,
  init: {
    readonly method: string;
    readonly headers: Record<string, string>;
    readonly body?: string;
    readonly redirect: "manual";
    readonly signal: AbortSignal;
  },
) => Promise<{
  readonly status: number;
  readonly statusText: string;
  readonly headers: { forEach(callback: (value: string, name: string) => void): void };
  text(): Promise<string>;
  /** The transport uses this member only for an exchange that reads `bytes`, and only when `body` is absent. */
  arrayBuffer?(): Promise<ArrayBuffer>;
  /**
   * This value is the body as a stream of bytes. The `Response` of `fetch` has it. When it is
   * present, the transport reads it and stops at the limit of the body.
   */
  readonly body?: {
    getReader(): {
      read(): Promise<{ readonly done: boolean; readonly value?: Uint8Array | undefined }>;
      cancel(reason?: unknown): Promise<void>;
    };
  } | null;
}>;

/**
 * The default time limit of `fetchTransport`: 30 seconds for the request and its body.
 *
 * @beta
 */
export const API_TIMEOUT_MS: number = 30_000;

/**
 * The default limit of the body of one answer of `fetchTransport`: 64 MiB (67108864 bytes). The
 * limit is large, so a client that has no limit of its own keeps its function.
 *
 * @beta
 */
export const API_MAX_BYTES: number = 64 * 1024 * 1024;

/**
 * The options of `fetchTransport`.
 *
 * @beta
 */
export interface FetchTransportOptions {
  /**
   * This value names the client and a contact, for example `example-app/1.0 (ops@example.com)`.
   * Each request sends it, except a request with its own `user-agent` header. Some APIs, for
   * example `api.weather.gov`, refuse a request with no User-Agent.
   */
  readonly userAgent: string;
  /** This value is the time limit of one request and its body, in milliseconds. The default is `API_TIMEOUT_MS`. */
  readonly timeoutMs?: number | undefined;
  /** This function sends the request. The default is the global `fetch`. */
  readonly fetch?: FetchLike | undefined;
  /**
   * This value is the limit of the body of one answer, in bytes. The `maxBytes` of an exchange
   * replaces it. The default is `API_MAX_BYTES`.
   */
  readonly maxBytes?: number | undefined;
  /**
   * This clock waits before the second lookup of a host, after a first lookup that gave only
   * addresses with no route. The default is the real clock. A test gives a fake clock.
   */
  readonly clock?: Clock | undefined;
}

/** This function tells if a value is a limit of a body: a whole number of bytes, 1 or more. */
const isLimit = (value: number): boolean => Number.isSafeInteger(value) && value > 0;

/** An answer with one of these statuses has no body, so its `content-length` does not count. */
const NO_BODY: ReadonlySet<number> = new Set([204, 205, 304]);

/** This function gives the number of bytes of a text in UTF-8, with no copy of the text. */
const utf8Length = (text: string): number => {
  let length = 0;
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    if (code < 0x80) length += 1;
    else if (code < 0x800) length += 2;
    else if (code >= 0xd800 && code <= 0xdbff && (text.charCodeAt(at + 1) & 0xfc00) === 0xdc00) {
      length += 4;
      at += 1;
    } else length += 3;
  }
  return length;
};

/** This function tells if the UTF-8 form of a text has more bytes than the limit. */
const textOver = (text: string, limit: number): boolean => {
  // each unit of UTF-16 gives 1 to 3 bytes, so the length of the text often tells the result
  if (text.length > limit) return true;
  if (text.length * 3 <= limit) return false;
  return utf8Length(text) > limit;
};

/** The stream of a body that `fetchTransport` reads. */
type BodyStream = NonNullable<Awaited<ReturnType<FetchLike>>["body"]>;

/**
 * This function reads a stream of bytes up to the limit. Past the limit, it cancels the stream and
 * throws the error of `over`.
 */
const readLimited = async (
  body: BodyStream,
  limit: number,
  over: () => BodyLimitError,
): Promise<Uint8Array> => {
  const reader = body.getReader();
  const kept = cappedBytes(limit);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return kept.bytes();
    if (value !== undefined && !kept.add(value)) {
      const error = over();
      // the cancel stops the download and frees the socket. The error does not wait for it.
      reader.cancel(error).catch(() => undefined);
      throw error;
    }
  }
};

/** A User-Agent is printable ASCII, from 1 to 512 characters, with no space at an end. */
const USER_AGENT = /^[!-~](?:[ -~]{0,510}[!-~])?$/;

/**
 * This function makes a transport over `fetch`. The transport sends the User-Agent, does not
 * follow a redirect, and stops a request after the time limit. A request that the time limit
 * stopped throws an error, and `send` counts it as a failure of the host. A request that the
 * signal stopped throws the reason of the signal.
 *
 * The transport reads the body as a stream, up to the limit of the body (`maxBytes`). A body past
 * the limit stops the read and throws a `BodyLimitError`. `send` counts it as a failure of the host.
 * A `content-length` past the limit stops the request before the read, when the answer has no content
 * coding. The text of a body is its UTF-8 decode, as `text()` of `fetch` gives it, with no byte
 * order mark.
 *
 * A lookup of the host can give only addresses with no route from this computer. The transport then
 * waits for at most 1 second, and sends the exchange one more time. The first request did not
 * start, so this is safe for each method. The counter `http.host.lookups` counts these lookups.
 *
 * A `FetchLike` with no `body` gives the body with `text`, or with `arrayBuffer` for an exchange
 * that reads `bytes`. The transport then examines the size after the read.
 *
 * @throws ApiError when the User-Agent is not printable ASCII, or when the time limit or the limit of the body is not a positive number.
 * @beta
 */
export function fetchTransport(options: FetchTransportOptions): Transport {
  const { userAgent } = options;
  if (!USER_AGENT.test(userAgent)) {
    throw new ApiError(
      "The transport needs a User-Agent of 1 to 512 printable ASCII characters, with no space at an end.",
    );
  }
  const timeoutMs = options.timeoutMs ?? API_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new ApiError(
      `The time limit of the transport is not a positive number: ${String(timeoutMs)}.`,
    );
  }
  const maxBytes = options.maxBytes ?? API_MAX_BYTES;
  if (!isLimit(maxBytes)) {
    throw new ApiError(
      `The limit of the body of the transport is not a positive whole number: ${String(maxBytes)}.`,
    );
  }
  const fetchOf: FetchLike = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
  return async (exchange, signal) => {
    const limit = exchange.maxBytes ?? maxBytes;
    if (!isLimit(limit)) {
      throw new ApiError(
        `The limit of the body of the exchange is not a positive whole number: ${String(limit)}.`,
      );
    }
    const timeout = AbortSignal.timeout(timeoutMs);
    // this signal stops the download of a body past its limit, also for a FetchLike with no body
    const stop = new AbortController();
    const both = AbortSignal.any(
      signal === undefined ? [timeout, stop.signal] : [signal, timeout, stop.signal],
    );
    const headers: Record<string, string> = { "user-agent": userAgent, ...exchange.headers };
    try {
      const response = await connectAgain(
        exchange.url,
        () =>
          fetchOf(exchange.url, {
            method: exchange.method,
            headers,
            ...(exchange.body === null ? {} : { body: exchange.body }),
            redirect: "manual",
            signal: both,
          }),
        { clock: options.clock, signal: both, remainingMs: timeoutMs },
      );
      const replyHeaders: Record<string, string> = {};
      response.headers.forEach((value, name) => {
        replyHeaders[name.toLowerCase()] = value;
      });
      const head = {
        status: response.status,
        statusText: response.statusText,
        headers: replyHeaders,
      };
      const over = (declared?: number): BodyLimitError => {
        stop.abort();
        const what =
          declared === undefined
            ? "The body of the answer is larger"
            : `The answer has a content-length of ${String(declared)} bytes. That is larger`;
        return new BodyLimitError(`${what} than the limit of ${String(limit)} bytes.`, limit);
      };
      const length = replyHeaders["content-length"] ?? "";
      const declared = /^\d+$/.test(length) ? Number(length) : 0;
      const coding = (replyHeaders["content-encoding"] ?? "identity").trim().toLowerCase();
      // an exchange that reads no body cancels it, so its size does not count
      const bodied =
        exchange.read !== "none" &&
        exchange.method.toUpperCase() !== "HEAD" &&
        !NO_BODY.has(response.status);
      // fetch decodes a content coding, so only a body with no coding has its size in content-length
      if (bodied && coding === "identity" && declared > limit) {
        const error = over(declared);
        response.body
          ?.getReader()
          .cancel(error)
          .catch(() => undefined);
        throw error;
      }
      // the time limit also stops a body that does not end
      const stream = response.body;
      if (exchange.read === "none") {
        // the cancel frees the socket. A FetchLike with no stream gives its body to text, which the transport drops.
        if (stream !== undefined && stream !== null)
          await stream
            .getReader()
            .cancel()
            .catch(() => undefined);
        else await response.text().catch(() => "");
        return { ...head, body: "" };
      }
      if (stream !== undefined && stream !== null) {
        const bytes = await readLimited(stream, limit, over);
        if (exchange.read === "bytes") return { ...head, body: "", bytes };
        // the UTF-8 decode of fetch: a byte order mark goes, and each bad sequence gives U+FFFD
        return { ...head, body: new TextDecoder().decode(bytes) };
      }
      if (exchange.read !== "bytes") {
        const body = await response.text();
        if (textOver(body, limit)) throw over();
        return { ...head, body };
      }
      if (response.arrayBuffer === undefined) {
        // with undici, a body that nobody reads keeps its socket until garbage collection
        await response.text().catch(() => "");
        throw new ApiError(
          "The fetch function gives no arrayBuffer, so the transport cannot read bytes.",
        );
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length > limit) throw over();
      return { ...head, body: "", bytes };
    } catch (error) {
      if (timeout.aborted && signal?.aborted !== true) {
        throw new Error(`no answer in ${String(Math.ceil(timeoutMs / 1000))} s`, { cause: error });
      }
      throw error;
    }
  };
}

/**
 * This function makes a `fetch` with kept answers, for example for `fetchTransport`. A GET with no
 * body and no conditional or range header of its own (`hasValidator`) sends the validators of its
 * kept answer. The key of the answer is `keptKey`. A 304 then gives the kept answer, as
 * `keepAnswer` tells, and a full answer with a text body in UTF-8 goes into the store. The function does not read a body
 * of a different media type, so an exchange that reads `bytes` gets the bytes. Each other request
 * goes to `fetch` as it is. The key does not hold the `authorization` header: the server examines
 * the access of each request before it answers 304.
 *
 * @beta
 */
export function keptFetch(
  fetch: FetchLike,
  store: KeptStore,
  options: KeepOptions = {},
): FetchLike {
  return async (url, init) => {
    const plain = init.method.toUpperCase() === "GET" && init.body === undefined;
    if (!plain || hasValidator(init.headers)) return fetch(url, init);
    const key = keptKey(url, init.headers);
    const kept = store.get(key);
    const response = await fetch(url, { ...init, headers: keptRequestHeaders(kept, init.headers) });
    const headers: Record<string, string> = {};
    response.headers.forEach((value, name) => {
      headers[name.toLowerCase()] = value;
    });
    const unchanged = response.status === 304 && kept !== undefined;
    const full = KEPT_STATUSES.includes(response.status) && isTextType(headers["content-type"]);
    if (!unchanged && !full) return response;
    const body = response.status === 304 ? "" : await response.text();
    const answer = keepAnswer(store, key, { status: response.status, headers, body }, options);
    return {
      status: answer.status,
      statusText: answer.notModified ? "" : response.statusText,
      headers: {
        forEach(callback: (value: string, name: string) => void): void {
          for (const [name, value] of Object.entries(answer.headers)) callback(value, name);
        },
      },
      text: () => Promise.resolve(answer.body),
      arrayBuffer: () => Promise.resolve(new TextEncoder().encode(answer.body).slice().buffer),
    };
  };
}

/**
 * What a poll keeps of the last answer 2xx of one URL.
 *
 * @beta
 */
export interface Condition {
  /** This value is the `ETag` header of the answer, when it had one. */
  readonly etag?: string | undefined;
  /** This value is the `Last-Modified` header of the answer, when it had one. */
  readonly lastModified?: string | undefined;
  /** This value is the SHA-256 of the body, in hexadecimal. */
  readonly digest: string;
}

/**
 * A store of the conditions of a poll, one for each URL. A `Map` is a store in memory. One store
 * goes with one set of request headers: give a second store to a second `accept` header.
 *
 * @beta
 */
export interface Conditions {
  get(url: string): Condition | undefined;
  set(url: string, condition: Condition): void;
}

/**
 * An answer of a poll.
 *
 * @beta
 */
export interface Polled extends Answer {
  /**
   * This value is true for an answer 2xx with a body that is not the body of the last answer 2xx
   * of the URL. It is false for a 304, for the same body, and for each other status.
   */
  readonly changed: boolean;
}

const HEX = "0123456789abcdef";

/** This function gives the SHA-256 of a text or of bytes, in hexadecimal. */
const digestOf = async (body: string | Uint8Array): Promise<string> => {
  const data = typeof body === "string" ? new TextEncoder().encode(body) : body;
  const bytes = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", data));
  let hex = "";
  for (const byte of bytes) hex += (HEX[byte >> 4] ?? "") + (HEX[byte & 15] ?? "");
  return hex;
};

/**
 * This function sends one conditional GET at the pace of its host, as `send` does. It sends the
 * validators of the last answer 2xx of the URL: `If-None-Match` with its ETag and
 * `If-Modified-Since` with its date. The store of the scheduler can have a validator memo. Then
 * the function sends only the date to a host whose ETags do not match, as the crawler does.
 *
 * A 304 gives no body: the caller keeps the result of the last changed body. A server that does
 * not answer 304 can send the same body again. The function then gives `changed: false` too.
 *
 * @throws ApiError as `send` does, and when the method is not GET.
 * @throws the reason of the signal, when the signal stops the exchange.
 * @beta
 */
export async function poll<S extends Signal = AbortSignal>(
  pace: Pace<S>,
  transport: Transport<S>,
  conditions: Conditions,
  input: Send,
  signal?: S,
): Promise<Polled> {
  const { exchange, host } = input;
  if (exchange.method.toUpperCase() !== "GET") {
    throw new ApiError(`A poll sends only GET, not ${exchange.method}.`);
  }
  const { store } = pace.scheduler;
  const last = conditions.get(exchange.url);
  const which = validatorsToSend(
    store.validators?.(host),
    { etag: last?.etag !== undefined, lastModified: last?.lastModified !== undefined },
    pace.now(),
  );
  const headers: Record<string, string> = { ...exchange.headers };
  if (which.etag && last?.etag !== undefined) headers["if-none-match"] = last.etag;
  if (which.lastModified && last?.lastModified !== undefined)
    headers["if-modified-since"] = last.lastModified;
  const answer = await send(
    pace,
    transport,
    { ...input, exchange: { ...exchange, headers } },
    signal,
  );
  const { reply } = answer;
  let verdict: ValidatorAnswer | undefined;
  let changed = false;
  if (reply.status === 304) verdict = "not-modified";
  else if (reply.status >= 200 && reply.status <= 299) {
    const digest = await digestOf(reply.bytes ?? reply.body);
    changed = last?.digest !== digest;
    verdict = changed ? "changed" : "same";
    conditions.set(exchange.url, {
      etag: reply.headers["etag"],
      lastModified: reply.headers["last-modified"],
      digest,
    });
  }
  const report = {
    etag: headers["if-none-match"] !== undefined,
    lastModified: headers["if-modified-since"] !== undefined,
  };
  if (verdict !== undefined && (report.etag || report.lastModified))
    store.noteValidators?.(host, { ...report, answer: verdict }, pace.now());
  return { ...answer, changed };
}
