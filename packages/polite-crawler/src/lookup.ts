/**
 * The next lookups of a host whose first answer was wrong. A name lookup of an operating system can give a wrong answer
 * for a short time. The next lookup of the same name gives the correct addresses. Two answers are wrong here:
 *
 * - `unreachable`: each address is one that this computer has no route to. An example is an answer with only IPv6
 *   addresses on a network with only IPv4.
 * - `loopback`: a public name has only loopback addresses, for example `127.0.0.2`.
 *
 * `lookUpAgain` is the loop: it asks the same resolver again after a wait, and it takes no address from another source.
 * `connectAgain` uses it around a client that does its own lookup, for example `fetch`.
 *
 * Each of these lookups gives an event on a span and a point of the counter `http.host.lookups`. A wrong answer also
 * gives a WARN log record. With no SDK, the API of OpenTelemetry does nothing.
 *
 * This module is the one home of the loop. It imports no Node.js module, and a different HTTP client can import it from
 * `polite-crawler/lookup`. Each export is beta: a minor version can change it.
 */
import type { Backoff } from "@mark1russell7/service/backoff";
import { backoffDelay } from "@mark1russell7/service/backoff";
import type { Attributes, Span } from "@opentelemetry/api";
import { context, logs, metrics, SeverityNumber, trace } from "@opentelemetry/api";
import type { Clock } from "./politeness.ts";
import { realClock } from "./politeness.ts";

export type { Clock } from "./politeness.ts";

/**
 * The default scope name of the counter and the log records.
 *
 * @beta
 */
export const HOST_LOOKUP_SCOPE = "polite-crawler";

/**
 * The counter of the lookups of a host whose first answer was wrong, by outcome.
 *
 * @beta
 */
export const HOST_LOOKUP_METRIC = "http.host.lookups";

/**
 * The name of the span event of each of these lookups.
 *
 * @beta
 */
export const HOST_LOOKUP_EVENT = "http.host.lookup";

/**
 * The attributes of the event, the counter and the log record. The counter has only the outcome.
 *
 * @beta
 */
export const HOST_LOOKUP_ATTRIBUTES = {
  /** The host name (event and record). */
  host: "server.address",
  /** The outcome of the lookup: `HostLookupOutcome` (event, counter and record). */
  outcome: "http.host.lookup.outcome",
  /** The number of the lookup: 1 for the first answer (event and record). */
  number: "http.host.lookup.number",
  /** The addresses of the answer. The list is empty when the client does not know them (event and record). */
  addresses: "http.host.lookup.addresses",
  /** The time from the first answer, in seconds (event and record). */
  elapsed: "http.host.lookup.elapsed",
  /** The fault of the first answer: `WrongLookup` (event and record). */
  fault: "http.host.lookup.fault",
} as const;

/**
 * The outcome of a lookup.
 *
 * - `again`: a wrong answer, and one more lookup follows.
 * - `refused`: a wrong answer, and no lookup follows.
 * - `recovered`: a usable answer after a wrong one.
 * - `failed`: an error, no answer before the limit, or an answer that is not usable for a different reason.
 *
 * @beta
 */
export type HostLookupOutcome = "again" | "refused" | "recovered" | "failed";

/**
 * The fault of a wrong answer.
 *
 * @beta
 */
export type WrongLookup = "loopback" | "unreachable";

/**
 * The parts of an answer that the loop reads.
 *
 * @beta
 */
export interface LookupAnswer {
  /** These are the addresses of the answer, as text. */
  readonly addresses: readonly string[];
  /** This value is true when the client can use one address or more. */
  readonly usable: boolean;
  /** This value is the fault of a wrong answer. With no value, the loop ends. */
  readonly wrong?: WrongLookup | undefined;
}

/**
 * The limits and the ports of the loop.
 *
 * @beta
 */
export interface LookupLimits {
  /**
   * This value is the longest time from the first answer, in milliseconds. At its end, the loop does not wait for a
   * lookup in progress. With no value, only the signal stops such a lookup.
   */
  readonly limitMs?: number | undefined;
  /** This value is the time that the call has left, in milliseconds. The lookups end one second before it. */
  readonly remainingMs?: number | undefined;
  /** This value is the most lookups, with the first one. The default is 12. */
  readonly most?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  /** This clock waits between the lookups. The default is the real clock. A test gives a fake clock. */
  readonly clock?: Clock | undefined;
  /** This function gives a number in [0, 1) for the random part of a wait. The default is `Math.random`. */
  readonly random?: (() => number) | undefined;
  /** This value is the scope name of the counter and the log records. The default is `HOST_LOOKUP_SCOPE`. */
  readonly scope?: string | undefined;
  /** This span gets the events. The default is the active span. */
  readonly span?: Span | undefined;
}

/**
 * The input of `lookUpAgain`.
 *
 * @beta
 */
export interface LookupAgainOptions<Answer extends LookupAnswer> extends LookupLimits {
  readonly hostname: string;
  /** This value is the first answer. */
  readonly first: Answer;
  /** This function asks the resolver one time, and examines the answer. */
  readonly lookUp: () => Promise<Answer>;
}

/**
 * The last answer, with the count of the lookups and their time.
 *
 * @beta
 */
export interface LookupEnd<Answer extends LookupAnswer> {
  readonly answer: Answer;
  readonly lookups: number;
  readonly elapsedMs: number;
}

/** The time that the last lookup keeps before the end, in milliseconds. */
const LAST_LOOKUP_MS = 1_000;

/** The waits: 1, 2, 4 and then 8 seconds. A random part takes up to a quarter of each wait. */
const BACKOFF: Backoff = {
  base: 1_000,
  factor: 2,
  cap: 8_000,
  jitter: { kind: "subtract", fraction: 0.25 },
};

/** The most lookups. The shortest waits fill 30 seconds with 9 lookups, so such a limit of time comes first. */
const MOST_LOOKUPS = 12;

const FAULT_TEXT: Readonly<Record<WrongLookup, string>> = {
  loopback: "A public host has only loopback addresses",
  unreachable: "A host has only addresses with no route from this computer",
};

/**
 * This function looks a host up again until an answer has no fault, or until the limits end the loop. It gives the last
 * answer. The caller refuses a wrong answer.
 *
 * @throws The reason of the signal after its abort, or the error of a lookup.
 * @beta
 */
export async function lookUpAgain<Answer extends LookupAnswer>(
  options: LookupAgainOptions<Answer>,
): Promise<LookupEnd<Answer>> {
  const { hostname, first, lookUp, signal, random } = options;
  const { limitMs = Infinity, remainingMs = Infinity, most = MOST_LOOKUPS } = options;
  const { clock = realClock, scope = HOST_LOOKUP_SCOPE, span = trace.getActiveSpan() } = options;
  signal?.throwIfAborted();
  if (first.wrong === undefined) return { answer: first, lookups: 1, elapsedMs: 0 };
  const fault = first.wrong;
  const started = clock.now();
  const elapsed = (): number => clock.now() - started;
  const budgetMs = Math.min(limitMs, remainingMs - LAST_LOOKUP_MS);
  /** The longest wait that still leaves the last lookup its time. */
  const room = (): number => Math.ceil(budgetMs - LAST_LOOKUP_MS - elapsed());

  const record = (
    outcome: HostLookupOutcome,
    number: number,
    addresses: readonly string[],
  ): void => {
    const keys = HOST_LOOKUP_ATTRIBUTES;
    const attributes: Attributes = {
      [keys.host]: hostname,
      [keys.outcome]: outcome,
      [keys.number]: number,
      [keys.addresses]: [...addresses],
      [keys.elapsed]: elapsed() / 1000,
      [keys.fault]: fault,
    };
    span?.addEvent(HOST_LOOKUP_EVENT, attributes);
    metrics
      .getMeter(scope)
      .createCounter(HOST_LOOKUP_METRIC, {
        unit: "{lookup}",
        description: "The lookups of a host whose first answer was wrong, by outcome.",
      })
      .add(1, { [keys.outcome]: outcome });
    if (outcome !== "again" && outcome !== "refused") return;
    const next = outcome === "again" ? "the client looks it up again" : "the client refuses it";
    logs.getLogger(scope).emit({
      severityNumber: SeverityNumber.WARN,
      severityText: "WARN",
      body: `${FAULT_TEXT[fault]}, and ${next}`,
      attributes,
      context: span === undefined ? context.active() : trace.setSpan(context.active(), span),
    });
  };

  const ended = new AbortController();
  const stop = (): void => ended.abort();
  signal?.addEventListener("abort", stop, { once: true });
  let answer = first;
  let lookups = 1;

  const loop = async (): Promise<void> => {
    for (;;) {
      if (answer.wrong === undefined) {
        record(answer.usable ? "recovered" : "failed", lookups, answer.addresses);
        return;
      }
      const again = lookups < most && room() > 0;
      record(again ? "again" : "refused", lookups, answer.addresses);
      if (!again) return;
      // the last wait is shorter, so the last lookup comes near the end of the time
      const waitMs = Math.max(0, Math.min(backoffDelay(BACKOFF, lookups, random), room()));
      await clock.sleep(waitMs, ended.signal);
      if (ended.signal.aborted) return;
      lookups += 1;
      let next: Answer;
      try {
        next = await lookUp();
      } catch (error) {
        if (!ended.signal.aborted) record("failed", lookups, []);
        throw error;
      }
      // the limit or the caller ended the loop during this lookup
      if (ended.signal.aborted) return;
      answer = next;
    }
  };

  try {
    if (limitMs === Infinity) await loop();
    else {
      // a lookup of the operating system has no signal: the limit ends the wait for it
      const work = loop().then(() => false);
      const late = clock.sleep(Math.max(0, budgetMs), ended.signal).then(
        () => true,
        () => false,
      );
      if ((await Promise.race([work, late])) && signal?.aborted !== true)
        record("failed", lookups, []);
    }
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  } finally {
    ended.abort();
    signal?.removeEventListener("abort", stop);
  }
  signal?.throwIfAborted();
  return { answer, lookups, elapsedMs: elapsed() };
}

/** The codes of a connection that did not start, because the computer has no route to the address. */
const NO_ROUTE: ReadonlySet<unknown> = new Set(["ENETUNREACH", "EHOSTUNREACH", "EADDRNOTAVAIL"]);

/** The depth of the causes that `unreachableAddresses` reads. `fetch` puts the error of the socket in `cause`. */
const DEPTH = 5;

/**
 * This function gives the addresses of a connection that failed because this computer has no route to any of them. A
 * different error gives no value: for example, a refusal of one address shows that the computer reached it. The
 * request of such an error did not start, so a second request is safe for each method.
 *
 * @beta
 */
export function unreachableAddresses(error: unknown): readonly string[] | undefined {
  let current = error;
  for (
    let depth = 0;
    depth < DEPTH && typeof current === "object" && current !== null;
    depth += 1
  ) {
    const { code, syscall, address, errors, cause } = current as Record<string, unknown>;
    // Node.js tries each address of an answer, and gives one error for each
    if (Array.isArray(errors) && errors.length > 0) {
      const each = errors.map((one) => unreachableAddresses(one));
      return each.every((one) => one !== undefined) ? each.flat() : undefined;
    }
    if (NO_ROUTE.has(code) && syscall === "connect")
      return typeof address === "string" ? [address] : [];
    current = cause;
  }
  return undefined;
}

/** This function tells if the host of a URL is an IP address. Such a host has no lookup. */
const isAddress = (hostname: string): boolean =>
  hostname.startsWith("[") || /^\d+(?:\.\d+){3}$/.test(hostname);

/**
 * This function starts a request, and starts it one more time when the lookup of its host gave only addresses with no
 * route. The client of the request does the lookup, for example `fetch`. A second request makes a new connection, so
 * the client looks the name up again. The function changes no other error.
 *
 * The second request starts only when the call has more than two seconds left (`remainingMs`).
 *
 * @throws The error of the last request, or the reason of the signal after its abort.
 * @beta
 */
export async function connectAgain<T>(
  url: string | URL,
  request: () => Promise<T>,
  limits: LookupLimits = {},
): Promise<T> {
  type Try = LookupAnswer & ({ readonly value: T } | { readonly error: unknown });
  const attempt = async (): Promise<Try> => {
    try {
      return { addresses: [], usable: true, value: await request() };
    } catch (error) {
      const addresses = unreachableAddresses(error);
      if (addresses === undefined) throw error;
      return { addresses, usable: false, wrong: "unreachable", error };
    }
  };
  const { clock = realClock, remainingMs = Infinity } = limits;
  const started = clock.now();
  const first = await attempt();
  if ("value" in first) return first.value;
  const { hostname } = new URL(url);
  if (isAddress(hostname)) throw first.error;
  const { answer } = await lookUpAgain<Try>({
    most: 2,
    ...limits,
    // the first request used a part of the time
    remainingMs: remainingMs - (clock.now() - started),
    hostname,
    first,
    lookUp: attempt,
  });
  if ("value" in answer) return answer.value;
  throw answer.error;
}
