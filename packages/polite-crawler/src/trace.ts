/**
 * The spans of the requests. Each request of the page path and of `polite-crawler/api` is a span of
 * kind CLIENT with the HTTP semantic conventions of OpenTelemetry. The module uses only the API of
 * OpenTelemetry (`@opentelemetry/api`). Thus the spans go to the tracer provider of the host, and
 * with no SDK each span is a no-op.
 *
 * No attribute holds a secret:
 *
 * - The URL of a span has no query, no fragment and no user information, because a query can hold a key.
 * - The path of a URL can hold a key too. `send` removes its `secrets` from the URL before the span starts. When the
 *   key is in the host name, the masked text is not a URL, so the span has no URL and no server address.
 * - The page path (`Crawler.fetch`) has no input for a secret. Send a URL with a key in its path through `send`.
 * - A span holds no header and no body.
 * - The type of an error is its name or its code, not its message.
 *
 * The header `traceparent` goes only to a host of the allow-list of the caller. The default list is
 * empty, so the trace context does not go to the servers of others.
 */
import type { Attributes, Span } from "@opentelemetry/api";
import { context, propagation, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { VERSION } from "./version.ts";

/** This value is the name of the tracer of the package. */
export const TRACER_NAME = "polite-crawler";

/** The name of the event of the wait of the host schedule. */
export const WAIT_EVENT = "polite_crawler.host_wait";

/** The name of the event of a new try of an earlier request. */
export const RETRY_EVENT = "polite_crawler.retry";

/** The methods of the HTTP semantic conventions. A different method is `_OTHER`. */
const KNOWN_METHODS: ReadonlySet<string> = new Set([
  "CONNECT",
  "DELETE",
  "GET",
  "HEAD",
  "OPTIONS",
  "PATCH",
  "POST",
  "PUT",
  "QUERY",
  "TRACE",
]);

/** The default port of each scheme of the web. */
const DEFAULT_PORTS: Readonly<Record<string, number>> = { "http:": 80, "https:": 443 };

/** This function gives the URL with no query, no fragment and no user information. */
export const spanUrl = (url: URL): string => `${url.origin}${url.pathname}`;

/** This function reads a URL, or gives undefined for a text that is not a URL. */
const urlOf = (raw: string | URL): URL | undefined => {
  if (typeof raw !== "string") return raw;
  try {
    return new URL(raw);
  } catch {
    return undefined;
  }
};

/**
 * This function starts the span of one request. It is a child of the active span. The span name is
 * the method, as the HTTP semantic conventions tell.
 */
export const startRequestSpan = (method: string, raw: string | URL): Span => {
  const upper = method.toUpperCase();
  const known = KNOWN_METHODS.has(upper);
  const attributes: Attributes = known
    ? { "http.request.method": upper }
    : { "http.request.method": "_OTHER", "http.request.method_original": method };
  const url = urlOf(raw);
  if (url !== undefined) {
    attributes["url.full"] = spanUrl(url);
    attributes["server.address"] = url.hostname.replace(/^\[(.*)\]$/, "$1");
    const port = url.port === "" ? DEFAULT_PORTS[url.protocol] : Number(url.port);
    if (port !== undefined) attributes["server.port"] = port;
  }
  return trace
    .getTracer(TRACER_NAME, VERSION)
    .startSpan(known ? upper : "HTTP", { kind: SpanKind.CLIENT, attributes });
};

/** This function adds the event of the wait of the host schedule, with the wait in milliseconds. */
export const noteWait = (span: Span, waitedMs: number): void => {
  span.addEvent(WAIT_EVENT, { "polite_crawler.wait_ms": Math.max(0, waitedMs) });
};

/**
 * This function marks a request as a new try of an earlier request. The span gets the event of the
 * retry and the attribute `http.request.resend_count`.
 */
export const noteRetry = (span: Span, count: number, reason: string): void => {
  span.setAttribute("http.request.resend_count", count);
  span.addEvent(RETRY_EVENT, {
    "http.request.resend_count": count,
    "polite_crawler.retry.reason": reason,
  });
};

/** This function gives the type of an error: its code, its name, or `_OTHER`. It does not give the message. */
export const errorType = (error: unknown): string => {
  if (typeof error === "object" && error !== null) {
    const { code, name } = error as { code?: unknown; name?: unknown };
    if (typeof code === "string" && /^[\w.-]{1,64}$/.test(code)) return code;
    if (typeof name === "string" && /^[\w.-]{1,64}$/.test(name)) return name;
  }
  return "_OTHER";
};

/**
 * This function ends the span of a request with an answer. A status of 400 or more is an error, as
 * the HTTP semantic conventions tell for a client.
 */
export const endWithStatus = (span: Span, status: number, outcome?: string): void => {
  span.setAttribute("http.response.status_code", status);
  if (outcome !== undefined) span.setAttribute("polite_crawler.outcome", outcome);
  if (status >= 400) {
    span.setAttribute("error.type", String(status));
    span.setStatus({ code: SpanStatusCode.ERROR });
  }
  span.end();
};

/** This function ends the span of a request with no answer. The span has the type of the error, and not its message. */
export const endWithError = (span: Span, error: unknown, outcome?: string): void => {
  if (outcome !== undefined) span.setAttribute("polite_crawler.outcome", outcome);
  span.setAttribute("error.type", errorType(error));
  span.setStatus({ code: SpanStatusCode.ERROR });
  span.end();
};

/** The part of the result of a fetch that its span reads. */
export interface FetchFacts {
  readonly status: number;
  readonly outcome: string;
  readonly fromCache: boolean;
  /** This value is true when the crawler kept only the first part of the body. */
  readonly truncated?: boolean | undefined;
}

/**
 * This function ends the span of a fetch of the page path. A stored copy has no status code, because
 * no request went to the server. A request with no answer has the type of its error. A body that
 * the crawler cut has `polite_crawler.truncated`.
 */
export const endFetchSpan = (span: Span, fetched: FetchFacts, failure: unknown): void => {
  if (fetched.truncated === true) span.setAttribute("polite_crawler.truncated", true);
  if (fetched.fromCache) {
    span.setAttribute("polite_crawler.from_cache", true);
    span.setAttribute("polite_crawler.outcome", fetched.outcome);
    span.end();
  } else if (fetched.status > 0) endWithStatus(span, fetched.status, fetched.outcome);
  else if (failure !== undefined) endWithError(span, failure, fetched.outcome);
  else {
    span.setAttribute("polite_crawler.outcome", fetched.outcome);
    span.end();
  }
};

/**
 * This function tells if a URL goes to a host of the allow-list. An entry with a port matches the
 * host and the port. An entry with no port matches the host name with any port.
 */
export const traceAllowed = (url: URL, hosts: readonly string[] | undefined): boolean => {
  if (hosts === undefined || hosts.length === 0) return false;
  const host = url.host.toLowerCase();
  const name = url.hostname.toLowerCase();
  return hosts.some((entry) => {
    const each = entry.trim().toLowerCase();
    return each !== "" && (each === host || each === name);
  });
};

/**
 * This function adds the trace context of the span to the headers, only for a host of the
 * allow-list. The propagator of the host writes the headers, for example `traceparent`. It gives
 * the headers, and does not change the headers that it got.
 */
export const traceHeaders = (
  span: Span,
  raw: string | URL,
  hosts: readonly string[] | undefined,
  headers: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> => {
  const url = urlOf(raw);
  if (url === undefined || !traceAllowed(url, hosts)) return headers;
  const carrier: Record<string, string> = { ...headers };
  propagation.inject(trace.setSpan(context.active(), span), carrier);
  return carrier;
};

/** This function starts a task with the span as the active span, so an event of the task goes to it. */
export const withSpan = <T>(span: Span, task: () => T): T =>
  context.with(trace.setSpan(context.active(), span), task);

/**
 * This function starts a task in a span of kind INTERNAL. The span is active during the task, so the
 * requests of the task are its children. An error of the task gives the type of the error, and not
 * its message.
 */
export const inSpan = async <T>(
  name: string,
  attributes: Attributes,
  task: (span: Span) => Promise<T>,
): Promise<T> => {
  const span = trace.getTracer(TRACER_NAME, VERSION).startSpan(name, {
    kind: SpanKind.INTERNAL,
    attributes,
  });
  try {
    return await withSpan(span, () => task(span));
  } catch (error) {
    span.setAttribute("error.type", errorType(error));
    span.setStatus({ code: SpanStatusCode.ERROR });
    throw error;
  } finally {
    span.end();
  }
};
