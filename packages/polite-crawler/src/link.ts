/**
 * The polite check of a link: does a cited URL still answer?
 *
 * `checkLink` sends a HEAD at the pace of the host, with `send`. Some servers refuse a HEAD or give a
 * wrong status for it, so a HEAD that fails gets one GET. The check reads no body: the transport
 * cancels it (`read: "none"`). The check follows each redirect itself, so each host of the chain
 * keeps its own pace, and it stops after `LINK_MAX_HOPS` redirects.
 *
 * The verdict has three values. A link is live when the last answer is 2xx, and broken when it is 404
 * or 410, or when the URL cannot be followed. Each other result is unknown: a bot wall, a rate limit
 * or an error of the server is not proof that the link is broken.
 *
 * The check reads no robots.txt: it asks for one URL that a person cited, and it keeps no page.
 */
import { ApiError } from "./api-error.ts";
import type { Outcome } from "./classify.ts";
import { send, statusLine } from "./api.ts";
import type { Answer, Pace, Redact, Resend, Signal, Transport } from "./api.ts";

/**
 * The most redirects that `checkLink` follows. The next redirect makes the link broken.
 *
 * @beta
 */
export const LINK_MAX_HOPS: number = 5;

/**
 * The verdict of a link: `live` (2xx), `broken` (404, 410, a redirect loop or a URL that cannot be
 * followed), or `unknown` (no proof either way).
 *
 * @beta
 */
export type LinkVerdict = "live" | "broken" | "unknown";

/**
 * One link to check.
 *
 * @beta
 */
export interface LinkCheck {
  /** This value is the URL. Only `http:` and `https:` URLs can be followed. */
  readonly url: string;
  /** This value is the name of the check in a message. The default is `the link check`. */
  readonly source?: string | undefined;
  /** These headers go with each request, for example `accept`. Each name is in lowercase. */
  readonly headers?: Readonly<Record<string, string>> | undefined;
  /** This value is the most redirects to follow. The default is `LINK_MAX_HOPS`. */
  readonly maxHops?: number | undefined;
  /** These are the secrets of the URL and of the headers. The check gives them to `redact`, and no span has them. */
  readonly secrets?: readonly string[] | undefined;
  /** This function removes the secrets from the text of each error and from the URL of each span. The default changes no error. */
  readonly redact?: Redact | undefined;
}

/**
 * The result of `checkLink`.
 *
 * @beta
 */
export interface LinkResult {
  /** This value is the URL of the check. */
  readonly url: string;
  /** This value is the verdict of the check. */
  readonly verdict: LinkVerdict;
  /** This value is the status of the last answer, or null when no answer came. */
  readonly status: number | null;
  /** This value is the URL of the last request. It is `url` when no redirect came. */
  readonly finalUrl: string;
  /** These are the URLs that gave a redirect, in order. */
  readonly hops: readonly string[];
  /** This value tells the cause of the verdict in plain words. */
  readonly reason: string;
}

/** A HEAD with one of these outcomes gets one GET: some servers refuse a HEAD or give a wrong status for it. */
const RETRY_WITH_GET: ReadonlySet<Outcome> = new Set(["not-found", "error"]);

/** These statuses are redirects with a `location`. */
const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** This function gives the URL as an http or https URL, or null. */
const webUrl = (text: string, base?: string): URL | null => {
  let url: URL;
  try {
    url = base === undefined ? new URL(text) : new URL(text, base);
  } catch {
    return null;
  }
  return url.protocol === "http:" || url.protocol === "https:" ? url : null;
};

/**
 * This function checks one link at the pace of its hosts. It gives a verdict, also when no answer
 * comes: a request with no answer, or a stopped host, gives `unknown`.
 *
 * @throws the reason of the signal, when the signal stops the check.
 * @throws ApiError when `maxHops` is not a whole number of 0 or more.
 * @throws QuotaError of the transport, as it is.
 * @beta
 */
export async function checkLink<S extends Signal = AbortSignal>(
  pace: Pace<S>,
  transport: Transport<S>,
  check: LinkCheck,
  signal?: S,
): Promise<LinkResult> {
  const maxHops = check.maxHops ?? LINK_MAX_HOPS;
  if (!Number.isSafeInteger(maxHops) || maxHops < 0) {
    throw new ApiError(
      `The most redirects of a link check is not a whole number of 0 or more: ${String(maxHops)}.`,
    );
  }
  const source = check.source ?? "the link check";
  const hops: string[] = [];
  const result = (
    verdict: LinkVerdict,
    status: number | null,
    at: string,
    reason: string,
  ): LinkResult => ({
    url: check.url,
    verdict,
    status,
    finalUrl: at,
    hops,
    reason,
  });
  let url = webUrl(check.url);
  if (url === null) return result("broken", null, check.url, "the URL is not an http or https URL");
  for (;;) {
    const at = url.href;
    const ask = (method: "HEAD" | "GET", resend?: Resend): Promise<Answer> =>
      send(
        pace,
        transport,
        {
          source,
          host: url!.host,
          what: `the link ${at}`,
          exchange: { method, url: at, headers: { ...check.headers }, body: null, read: "none" },
          secrets: check.secrets,
          redact: check.redact,
          ...(resend === undefined ? {} : { resend }),
        },
        signal,
      );
    let answer: Answer;
    try {
      answer = await ask("HEAD");
      if (RETRY_WITH_GET.has(answer.classified.outcome))
        answer = await ask("GET", { count: 1, reason: `HEAD ${answer.classified.outcome}` });
    } catch (error) {
      if (signal?.aborted === true || !(error instanceof ApiError)) throw error;
      return result("unknown", null, at, error.message);
    }
    const { reply, classified } = answer;
    const line = statusLine(reply);
    if (classified.outcome === "ok")
      return result("live", reply.status, at, `the link answers ${line}`);
    if (classified.outcome === "not-found")
      return result("broken", reply.status, at, `the link answers ${line}`);
    const location = reply.headers["location"];
    if (
      classified.outcome !== "redirect" ||
      !REDIRECTS.has(reply.status) ||
      location === undefined
    ) {
      return result("unknown", reply.status, at, `the link answers ${line}`);
    }
    const next = webUrl(location, at);
    if (next === null)
      return result(
        "broken",
        reply.status,
        at,
        `the redirect goes to a URL that is not http or https`,
      );
    hops.push(at);
    if (hops.length > maxHops)
      return result(
        "broken",
        reply.status,
        at,
        `the link gives more than ${String(maxHops)} redirects`,
      );
    url = next;
  }
}
