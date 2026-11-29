/**
 * The AWS Signature Version 4 (SigV4) of a request, for the S3 API and each store that is compatible
 * with it. The signer is pure: it does not send the request, and it has no clock. The caller gives
 * the time, the credentials and the SHA-256 of the body. The signer gives the headers to add.
 *
 * The canonical request follows the rules of S3. The signer encodes each segment of the path one
 * time (S3 does not encode it two times), and it does not remove a segment. It sorts the query
 * parameters and encodes them as RFC 3986 tells. It signs each header of the request, with the name
 * in lowercase and the value trimmed, except the headers that a proxy can change.
 *
 * The functions use only Web Crypto (`crypto.subtle`), so they operate in Node.js and in a browser.
 */
import { ApiError } from "./api-error.ts";
import type { FetchLike } from "./api.ts";

/**
 * The payload hash of a request that does not sign its body. S3 accepts it over HTTPS.
 *
 * @beta
 */
export const UNSIGNED_PAYLOAD = "UNSIGNED-PAYLOAD";

/**
 * The credentials of a signature: a key id and its secret, and a session token for temporary
 * credentials.
 *
 * @beta
 */
export interface SigV4Credentials {
  /** This value is the id of the access key, for example the key id of a bucket key. */
  readonly accessKeyId: string;
  /** This value is the secret of the access key. The signer does not put it in a header. */
  readonly secretAccessKey: string;
  /** This value is the session token of temporary credentials. The signer signs it as `x-amz-security-token`. */
  readonly sessionToken?: string | undefined;
}

/**
 * The input of `signSigV4`.
 *
 * @beta
 */
export interface SigV4Request {
  /** This value is the HTTP method, for example `GET` or `PUT`. */
  readonly method: string;
  /** This value is the full URL of the request, with its query. */
  readonly url: string;
  /** These values are the headers of the request. Two names that differ only in case give one header. */
  readonly headers: Readonly<Record<string, string>>;
  /** This value is the SHA-256 of the body in lowercase hex (`payloadHash`), or `UNSIGNED_PAYLOAD`. */
  readonly payloadHash: string;
  /** These values are the credentials of the signature. */
  readonly credentials: SigV4Credentials;
  /** This value is the region of the endpoint, for example `us-east-1` or `us-west-004`. */
  readonly region: string;
  /** This value is the name of the service. The default is `s3`. */
  readonly service?: string | undefined;
  /** This value is the time of the signature, as a `Date` or in milliseconds since 1970. */
  readonly time: Date | number;
  /**
   * When this value is true, the signer adds and signs `x-amz-content-sha256`. The default is true
   * for the service `s3` and false for each other service. S3 needs this header.
   */
  readonly contentSha256?: boolean | undefined;
}

/**
 * The result of `signSigV4`.
 *
 * @beta
 */
export interface SigV4Signed {
  /**
   * This value is the URL to send. Its path is the canonical path that the signer signed. Its query is
   * the query of the input.
   */
  readonly url: string;
  /**
   * These values are the headers to add to the request: `authorization`, `x-amz-date`, and
   * `x-amz-content-sha256` and `x-amz-security-token` when they apply. They replace each header of
   * the request with the same name. They do not hold `host`, because `fetch` sets it.
   */
  readonly headers: Record<string, string>;
  /** This value is the signed `host` header. Send it when the HTTP client does not set the host itself. */
  readonly host: string;
  /** This value is the list of the signed header names, with `;` between two names. */
  readonly signedHeaders: string;
  /** This value is the canonical request. A test or a debug session compares it with the server. */
  readonly canonicalRequest: string;
  /** This value is the string to sign. */
  readonly stringToSign: string;
  /** This value is the signature in lowercase hex. */
  readonly signature: string;
}

/**
 * The headers that the signer does not sign, because a proxy or the HTTP client can change them.
 * The list is the list of the AWS SDK for JavaScript.
 */
const UNSIGNABLE: ReadonlySet<string> = new Set([
  "authorization",
  "cache-control",
  "connection",
  "expect",
  "from",
  "keep-alive",
  "max-forwards",
  "pragma",
  "referer",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "user-agent",
  "x-amzn-trace-id",
]);

/** The headers that the signer writes. A header of the request with one of these names goes away. */
const WRITTEN: ReadonlySet<string> = new Set([
  "authorization",
  "host",
  "x-amz-content-sha256",
  "x-amz-date",
  "x-amz-security-token",
]);

const HEX_HASH = /^[0-9a-f]{64}$/;
const SCOPE_PART = /^[A-Za-z0-9-]+$/;
const encoder = new TextEncoder();

/** This function gives the bytes in lowercase hex. */
const hex = (bytes: ArrayBuffer): string =>
  Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");

/** This function gives the HMAC-SHA256 of the data with the key. */
const hmac = async (
  key: Uint8Array<ArrayBuffer>,
  data: string,
): Promise<Uint8Array<ArrayBuffer>> => {
  const cryptoKey = await globalThis.crypto.subtle.importKey(
    "raw",
    key,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(
    await globalThis.crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(data)),
  );
};

/**
 * This function gives the SHA-256 of a body in lowercase hex, for the field `payloadHash` of
 * `signSigV4`. A string body is encoded as UTF-8.
 *
 * @beta
 */
export async function payloadHash(body: string | Uint8Array): Promise<string> {
  const bytes = typeof body === "string" ? encoder.encode(body) : new Uint8Array(body);
  return hex(await globalThis.crypto.subtle.digest("SHA-256", bytes));
}

/**
 * This function encodes a text as RFC 3986 tells, as SigV4 needs it. Only the unreserved
 * characters (`A-Z`, `a-z`, `0-9`, `-`, `.`, `_`, `~`) stay as they are. Each other byte of the
 * UTF-8 gives `%XX` in uppercase hex.
 *
 * @beta
 */
export function sigV4Encode(text: string): string {
  return encodeURIComponent(text).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** This function decodes a part of a URL, or throws an `ApiError` when the part is not valid. */
const decode = (part: string, what: string): string => {
  try {
    return decodeURIComponent(part);
  } catch (error) {
    throw new ApiError(`The ${what} of the URL is not valid percent-encoded UTF-8: ${part}.`, {
      cause: error,
    });
  }
};

/** This function gives the canonical path: each segment decoded, then encoded one time. */
const canonicalPath = (pathname: string): string => {
  if (pathname === "") return "/";
  return pathname
    .split("/")
    .map((segment) => sigV4Encode(decode(segment, "path")))
    .join("/");
};

/** This function gives the canonical query: each name and value encoded, sorted by name and value. */
const canonicalQuery = (search: string): string => {
  const raw = search.startsWith("?") ? search.slice(1) : search;
  const pairs: [string, string][] = [];
  for (const piece of raw.split("&")) {
    if (piece === "") continue;
    const equals = piece.indexOf("=");
    const name = equals === -1 ? piece : piece.slice(0, equals);
    const value = equals === -1 ? "" : piece.slice(equals + 1);
    pairs.push([sigV4Encode(decode(name, "query")), sigV4Encode(decode(value, "query"))]);
  }
  pairs.sort(([nameA, valueA], [nameB, valueB]) =>
    nameA === nameB ? compare(valueA, valueB) : compare(nameA, nameB),
  );
  return pairs.map(([name, value]) => `${name}=${value}`).join("&");
};

/** This function compares two ASCII texts by their code points. */
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** This function gives the time as `YYYYMMDDTHHMMSSZ`, or throws when the time is not valid. */
const amzDateOf = (time: Date | number): string => {
  const ms = typeof time === "number" ? time : time.getTime();
  if (!Number.isFinite(ms)) {
    throw new ApiError(`The time of the signature is not a valid time: ${String(time)}.`);
  }
  return new Date(ms)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
};

/**
 * This function signs a request with AWS Signature Version 4, as the S3 API needs it. It does not
 * send the request. It gives the headers to add and the URL to send. The function has no clock:
 * the caller gives the time. A server refuses a signature that is more than 15 minutes old.
 *
 * @throws ApiError when the payload hash, the region, the service, the time or the URL is not valid.
 * @beta
 */
export async function signSigV4(request: SigV4Request): Promise<SigV4Signed> {
  const service = request.service ?? "s3";
  const { credentials, region } = request;
  if (request.payloadHash !== UNSIGNED_PAYLOAD && !HEX_HASH.test(request.payloadHash)) {
    throw new ApiError(
      "The payload hash is not 64 lowercase hex characters, and it is not UNSIGNED-PAYLOAD.",
    );
  }
  if (!SCOPE_PART.test(region) || !SCOPE_PART.test(service)) {
    throw new ApiError(
      `The region and the service need letters, digits and hyphens only: ${region}, ${service}.`,
    );
  }
  if (credentials.accessKeyId === "" || credentials.secretAccessKey === "") {
    throw new ApiError("The credentials need an access key id and a secret access key.");
  }
  let url: URL;
  try {
    url = new URL(request.url);
  } catch (error) {
    throw new ApiError("The URL of the request is not a valid URL.", { cause: error });
  }
  const amzDate = amzDateOf(request.time);
  const day = amzDate.slice(0, 8);
  const scope = `${day}/${region}/${service}/aws4_request`;

  const written: Record<string, string> = { "x-amz-date": amzDate };
  if (request.contentSha256 ?? service === "s3") {
    written["x-amz-content-sha256"] = request.payloadHash;
  }
  const token = credentials.sessionToken;
  if (token !== undefined && token !== "") written["x-amz-security-token"] = token;

  const signed = new Map<string, string>([["host", url.host]]);
  for (const [name, value] of Object.entries(request.headers)) {
    const lower = name.toLowerCase();
    if (UNSIGNABLE.has(lower) || WRITTEN.has(lower)) continue;
    const trimmed = value.trim().replace(/\s+/g, " ");
    const before = signed.get(lower);
    signed.set(lower, before === undefined ? trimmed : `${before},${trimmed}`);
  }
  for (const [name, value] of Object.entries(written)) signed.set(name, value);
  const names = [...signed.keys()].sort(compare);
  const signedHeaders = names.join(";");

  const path = canonicalPath(url.pathname);
  const canonicalRequest = [
    request.method.toUpperCase(),
    path,
    canonicalQuery(url.search),
    ...names.map((name) => `${name}:${signed.get(name) ?? ""}`),
    "",
    signedHeaders,
    request.payloadHash,
  ].join("\n");
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    hex(await globalThis.crypto.subtle.digest("SHA-256", encoder.encode(canonicalRequest))),
  ].join("\n");

  let key = encoder.encode(`AWS4${credentials.secretAccessKey}`);
  for (const part of [day, region, service, "aws4_request"]) key = await hmac(key, part);
  const signature = hex((await hmac(key, stringToSign)).buffer);

  return {
    url: `${url.origin}${path}${url.search}`,
    headers: {
      ...written,
      authorization: `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
    host: url.host,
    signedHeaders,
    canonicalRequest,
    stringToSign,
    signature,
  };
}

/**
 * The options of `signedFetch`.
 *
 * @beta
 */
export interface SignedFetchOptions {
  /** These values are the credentials of each signature. */
  readonly credentials: SigV4Credentials;
  /** This value is the region of the endpoint. */
  readonly region: string;
  /** This value is the name of the service. The default is `s3`. */
  readonly service?: string | undefined;
  /** This function gives the time of each signature in milliseconds, for example `realClock.now`. */
  readonly now: () => number;
  /**
   * When this value is `"unsigned"`, the signature does not cover the body (`UNSIGNED_PAYLOAD`). The
   * default is `"signed"`: the signature covers the SHA-256 of the body.
   */
  readonly payload?: "signed" | "unsigned" | undefined;
}

/**
 * This function makes a `fetch` that signs each request with AWS Signature Version 4, for example
 * for `fetchTransport`. The body of a `FetchLike` is text. For a body of bytes, use `signSigV4`.
 *
 * @beta
 */
export function signedFetch(fetch: FetchLike, options: SignedFetchOptions): FetchLike {
  return async (url, init) => {
    const hash =
      options.payload === "unsigned" ? UNSIGNED_PAYLOAD : await payloadHash(init.body ?? "");
    const signed = await signSigV4({
      method: init.method,
      url,
      headers: init.headers,
      payloadHash: hash,
      credentials: options.credentials,
      region: options.region,
      service: options.service,
      time: options.now(),
    });
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(init.headers)) {
      if (!WRITTEN.has(name.toLowerCase())) headers[name] = value;
    }
    return fetch(signed.url, { ...init, headers: { ...headers, ...signed.headers } });
  };
}
