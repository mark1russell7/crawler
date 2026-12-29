import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { FetchLike } from "./api.ts";
import {
  payloadHash,
  sigV4Encode,
  signedFetch,
  signSigV4,
  UNSIGNED_PAYLOAD,
  type SigV4Request,
} from "./sigv4.ts";

/**
 * The test vectors of the AWS Signature Version 4 test suite (copyright Amazon.com, Inc. or its
 * affiliates, Apache License 2.0), as botocore keeps them in tests/unit/auth/aws4_testsuite. Each
 * case gives the request, the canonical request and the signature. The suite signs for the service
 * "service" in us-east-1 at 20150830T123600Z. The cases with a path that S3 does not normalize
 * (normalize-path), a header value on two lines and a token that is not signed are not here.
 */
interface SuiteCase {
  readonly name: string;
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string;
  readonly signature: string;
  readonly canonicalRequest: string;
  readonly sessionToken?: string;
}

const SUITE_CREDENTIALS = {
  accessKeyId: "AKIDEXAMPLE",
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
};
const SUITE_TIME = Date.UTC(2015, 7, 30, 12, 36, 0);

const SUITE: readonly SuiteCase[] = [
  {
    name: "get-header-key-duplicate",
    method: "GET",
    url: "https://example.amazonaws.com/",
    headers: {
      "My-Header1": "value2,value2,value1",
    },
    body: "",
    signature: "c9d5ea9f3f72853aea855b47ea873832890dbdd183b4468f858259531a5138ea",
    canonicalRequest:
      "GET\n/\n\nhost:example.amazonaws.com\nmy-header1:value2,value2,value1\nx-amz-date:20150830T123600Z\n\nhost;my-header1;x-amz-date\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  {
    name: "get-header-value-order",
    method: "GET",
    url: "https://example.amazonaws.com/",
    headers: {
      "My-Header1": "value4,value1,value3,value2",
    },
    body: "",
    signature: "08c7e5a9acfcfeb3ab6b2185e75ce8b1deb5e634ec47601a50643f830c755c01",
    canonicalRequest:
      "GET\n/\n\nhost:example.amazonaws.com\nmy-header1:value4,value1,value3,value2\nx-amz-date:20150830T123600Z\n\nhost;my-header1;x-amz-date\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  {
    name: "get-header-value-trim",
    method: "GET",
    url: "https://example.amazonaws.com/",
    headers: {
      "My-Header1": " value1",
      "My-Header2": ' "a   b   c"',
    },
    body: "",
    signature: "acc3ed3afb60bb290fc8d2dd0098b9911fcaa05412b367055dee359757a9c736",
    canonicalRequest:
      'GET\n/\n\nhost:example.amazonaws.com\nmy-header1:value1\nmy-header2:"a b c"\nx-amz-date:20150830T123600Z\n\nhost;my-header1;my-header2;x-amz-date\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  },
  {
    name: "get-unreserved",
    method: "GET",
    url: "https://example.amazonaws.com/-._~0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz",
    headers: {},
    body: "",
    signature: "07ef7494c76fa4850883e2b006601f940f8a34d404d0cfa977f52a65bbf5f24f",
    canonicalRequest:
      "GET\n/-._~0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz\n\nhost:example.amazonaws.com\nx-amz-date:20150830T123600Z\n\nhost;x-amz-date\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  {
    name: "get-utf8",
    method: "GET",
    url: "https://example.amazonaws.com/ሴ",
    headers: {},
    body: "",
    signature: "8318018e0b0f223aa2bbf98705b62bb787dc9c0e678f255a891fd03141be5d85",
    canonicalRequest:
      "GET\n/%E1%88%B4\n\nhost:example.amazonaws.com\nx-amz-date:20150830T123600Z\n\nhost;x-amz-date\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  {
    name: "get-vanilla",
    method: "GET",
    url: "https://example.amazonaws.com/",
    headers: {},
    body: "",
    signature: "5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31",
    canonicalRequest:
      "GET\n/\n\nhost:example.amazonaws.com\nx-amz-date:20150830T123600Z\n\nhost;x-amz-date\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  {
    name: "get-vanilla-empty-query-key",
    method: "GET",
    url: "https://example.amazonaws.com/?Param1=value1",
    headers: {},
    body: "",
    signature: "a67d582fa61cc504c4bae71f336f98b97f1ea3c7a6bfe1b6e45aec72011b9aeb",
    canonicalRequest:
      "GET\n/\nParam1=value1\nhost:example.amazonaws.com\nx-amz-date:20150830T123600Z\n\nhost;x-amz-date\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  {
    name: "get-vanilla-query",
    method: "GET",
    url: "https://example.amazonaws.com/",
    headers: {},
    body: "",
    signature: "5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31",
    canonicalRequest:
      "GET\n/\n\nhost:example.amazonaws.com\nx-amz-date:20150830T123600Z\n\nhost;x-amz-date\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  {
    name: "get-vanilla-query-order-encoded",
    method: "GET",
    url: "https://example.amazonaws.com/?Param-3=Value3&Param=Value2&%E1%88%B4=Value1",
    headers: {},
    body: "",
    signature: "371d3713e185cc334048618a97f809c9ffe339c62934c032af5a0e595648fcac",
    canonicalRequest:
      "GET\n/\n%E1%88%B4=Value1&Param=Value2&Param-3=Value3\nhost:example.amazonaws.com\nx-amz-date:20150830T123600Z\n\nhost;x-amz-date\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  {
    name: "get-vanilla-query-order-key",
    method: "GET",
    url: "https://example.amazonaws.com/?Param1=value2&Param1=Value1",
    headers: {},
    body: "",
    signature: "eedbc4e291e521cf13422ffca22be7d2eb8146eecf653089df300a15b2382bd1",
    canonicalRequest:
      "GET\n/\nParam1=Value1&Param1=value2\nhost:example.amazonaws.com\nx-amz-date:20150830T123600Z\n\nhost;x-amz-date\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  {
    name: "get-vanilla-query-order-key-case",
    method: "GET",
    url: "https://example.amazonaws.com/?Param2=value2&Param1=value1",
    headers: {},
    body: "",
    signature: "b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500",
    canonicalRequest:
      "GET\n/\nParam1=value1&Param2=value2\nhost:example.amazonaws.com\nx-amz-date:20150830T123600Z\n\nhost;x-amz-date\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  {
    name: "get-vanilla-query-order-value",
    method: "GET",
    url: "https://example.amazonaws.com/?Param1=value2&Param1=value1",
    headers: {},
    body: "",
    signature: "5772eed61e12b33fae39ee5e7012498b51d56abc0abb7c60486157bd471c4694",
    canonicalRequest:
      "GET\n/\nParam1=value1&Param1=value2\nhost:example.amazonaws.com\nx-amz-date:20150830T123600Z\n\nhost;x-amz-date\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  {
    name: "get-vanilla-query-unreserved",
    method: "GET",
    url: "https://example.amazonaws.com/?-._~0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz=-._~0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz",
    headers: {},
    body: "",
    signature: "9c3e54bfcdf0b19771a7f523ee5669cdf59bc7cc0884027167c21bb143a40197",
    canonicalRequest:
      "GET\n/\n-._~0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz=-._~0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz\nhost:example.amazonaws.com\nx-amz-date:20150830T123600Z\n\nhost;x-amz-date\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  {
    name: "get-vanilla-utf8-query",
    method: "GET",
    url: "https://example.amazonaws.com/?ሴ=bar",
    headers: {},
    body: "",
    signature: "2cdec8eed098649ff3a119c94853b13c643bcf08f8b0a1d91e12c9027818dd04",
    canonicalRequest:
      "GET\n/\n%E1%88%B4=bar\nhost:example.amazonaws.com\nx-amz-date:20150830T123600Z\n\nhost;x-amz-date\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  {
    name: "get-vanilla-with-session-token",
    method: "GET",
    url: "https://example.amazonaws.com/",
    headers: {},
    body: "",
    signature: "07ec1639c89043aa0e3e2de82b96708f198cceab042d4a97044c66dd9f74e7f8",
    canonicalRequest:
      "GET\n/\n\nhost:example.amazonaws.com\nx-amz-date:20150830T123600Z\nx-amz-security-token:6e86291e8372ff2a2260956d9b8aae1d763fbf315fa00fa31553b73ebf194267\n\nhost;x-amz-date;x-amz-security-token\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    sessionToken: "6e86291e8372ff2a2260956d9b8aae1d763fbf315fa00fa31553b73ebf194267",
  },
  {
    name: "post-header-key-case",
    method: "POST",
    url: "https://example.amazonaws.com/",
    headers: {},
    body: "",
    signature: "5da7c1a2acd57cee7505fc6676e4e544621c30862966e37dddb68e92efbe5d6b",
    canonicalRequest:
      "POST\n/\n\nhost:example.amazonaws.com\nx-amz-date:20150830T123600Z\n\nhost;x-amz-date\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  {
    name: "post-header-key-sort",
    method: "POST",
    url: "https://example.amazonaws.com/",
    headers: {
      "My-Header1": "value1",
    },
    body: "",
    signature: "c5410059b04c1ee005303aed430f6e6645f61f4dc9e1461ec8f8916fdf18852c",
    canonicalRequest:
      "POST\n/\n\nhost:example.amazonaws.com\nmy-header1:value1\nx-amz-date:20150830T123600Z\n\nhost;my-header1;x-amz-date\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  {
    name: "post-header-value-case",
    method: "POST",
    url: "https://example.amazonaws.com/",
    headers: {
      "My-Header1": "VALUE1",
    },
    body: "",
    signature: "cdbc9802e29d2942e5e10b5bccfdd67c5f22c7c4e8ae67b53629efa58b974b7d",
    canonicalRequest:
      "POST\n/\n\nhost:example.amazonaws.com\nmy-header1:VALUE1\nx-amz-date:20150830T123600Z\n\nhost;my-header1;x-amz-date\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  {
    name: "post-sts-header-before",
    method: "POST",
    url: "https://example.amazonaws.com/",
    headers: {
      "X-Amz-Security-Token":
        "AQoDYXdzEPT//////////wEXAMPLEtc764bNrC9SAPBSM22wDOk4x4HIZ8j4FZTwdQWLWsKWHGBuFqwAeMicRXmxfpSPfIeoIYRqTflfKD8YUuwthAx7mSEI/qkPpKPi/kMcGdQrmGdeehM4IC1NtBmUpp2wUE8phUZampKsburEDy0KPkyQDYwT7WZ0wq5VSXDvp75YU9HFvlRd8Tx6q6fE8YQcHNVXAkiY9q6d+xo0rKwT38xVqr7ZD0u0iPPkUL64lIZbqBAz+scqKmlzm8FDrypNC9Yjc8fPOLn9FX9KSYvKTr4rvx3iSIlTJabIQwj2ICCR/oLxBA==",
    },
    body: "",
    signature: "85d96828115b5dc0cfc3bd16ad9e210dd772bbebba041836c64533a82be05ead",
    canonicalRequest:
      "POST\n/\n\nhost:example.amazonaws.com\nx-amz-date:20150830T123600Z\nx-amz-security-token:AQoDYXdzEPT//////////wEXAMPLEtc764bNrC9SAPBSM22wDOk4x4HIZ8j4FZTwdQWLWsKWHGBuFqwAeMicRXmxfpSPfIeoIYRqTflfKD8YUuwthAx7mSEI/qkPpKPi/kMcGdQrmGdeehM4IC1NtBmUpp2wUE8phUZampKsburEDy0KPkyQDYwT7WZ0wq5VSXDvp75YU9HFvlRd8Tx6q6fE8YQcHNVXAkiY9q6d+xo0rKwT38xVqr7ZD0u0iPPkUL64lIZbqBAz+scqKmlzm8FDrypNC9Yjc8fPOLn9FX9KSYvKTr4rvx3iSIlTJabIQwj2ICCR/oLxBA==\n\nhost;x-amz-date;x-amz-security-token\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    sessionToken:
      "AQoDYXdzEPT//////////wEXAMPLEtc764bNrC9SAPBSM22wDOk4x4HIZ8j4FZTwdQWLWsKWHGBuFqwAeMicRXmxfpSPfIeoIYRqTflfKD8YUuwthAx7mSEI/qkPpKPi/kMcGdQrmGdeehM4IC1NtBmUpp2wUE8phUZampKsburEDy0KPkyQDYwT7WZ0wq5VSXDvp75YU9HFvlRd8Tx6q6fE8YQcHNVXAkiY9q6d+xo0rKwT38xVqr7ZD0u0iPPkUL64lIZbqBAz+scqKmlzm8FDrypNC9Yjc8fPOLn9FX9KSYvKTr4rvx3iSIlTJabIQwj2ICCR/oLxBA==",
  },
  {
    name: "post-vanilla",
    method: "POST",
    url: "https://example.amazonaws.com/",
    headers: {},
    body: "",
    signature: "5da7c1a2acd57cee7505fc6676e4e544621c30862966e37dddb68e92efbe5d6b",
    canonicalRequest:
      "POST\n/\n\nhost:example.amazonaws.com\nx-amz-date:20150830T123600Z\n\nhost;x-amz-date\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  {
    name: "post-vanilla-empty-query-value",
    method: "POST",
    url: "https://example.amazonaws.com/?Param1=value1",
    headers: {},
    body: "",
    signature: "28038455d6de14eafc1f9222cf5aa6f1a96197d7deb8263271d420d138af7f11",
    canonicalRequest:
      "POST\n/\nParam1=value1\nhost:example.amazonaws.com\nx-amz-date:20150830T123600Z\n\nhost;x-amz-date\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  {
    name: "post-vanilla-query",
    method: "POST",
    url: "https://example.amazonaws.com/?Param1=value1",
    headers: {},
    body: "",
    signature: "28038455d6de14eafc1f9222cf5aa6f1a96197d7deb8263271d420d138af7f11",
    canonicalRequest:
      "POST\n/\nParam1=value1\nhost:example.amazonaws.com\nx-amz-date:20150830T123600Z\n\nhost;x-amz-date\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  },
  {
    name: "post-x-www-form-urlencoded",
    method: "POST",
    url: "https://example.amazonaws.com/",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "Param1=value1",
    signature: "ff11897932ad3f4e8b18135d722051e5ac45fc38421b1da7b9d196a0fe09473a",
    canonicalRequest:
      "POST\n/\n\ncontent-type:application/x-www-form-urlencoded\nhost:example.amazonaws.com\nx-amz-date:20150830T123600Z\n\ncontent-type;host;x-amz-date\n9095672bbd1f56dfc5b65f3e153adc8731a4a654192329106275f4c7b24d0b6e",
  },
  {
    name: "post-x-www-form-urlencoded-parameters",
    method: "POST",
    url: "https://example.amazonaws.com/",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded; charset=utf8",
    },
    body: "Param1=value1",
    signature: "1a72ec8f64bd914b0e42e42607c7fbce7fb2c7465f63e3092b3b0d39fa77a6fe",
    canonicalRequest:
      "POST\n/\n\ncontent-type:application/x-www-form-urlencoded; charset=utf8\nhost:example.amazonaws.com\nx-amz-date:20150830T123600Z\n\ncontent-type;host;x-amz-date\n9095672bbd1f56dfc5b65f3e153adc8731a4a654192329106275f4c7b24d0b6e",
  },
];

/**
 * The S3 examples of the AWS documentation, "Examples: Signature Calculations in AWS Signature
 * Version 4" (Amazon S3 API reference, sig-v4-header-based-auth). They sign for the bucket
 * examplebucket in us-east-1 at 20130524T000000Z.
 */
const S3_CREDENTIALS = {
  accessKeyId: "AKIAIOSFODNN7EXAMPLE",
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
};
const S3_TIME = new Date(Date.UTC(2013, 4, 24, 0, 0, 0));
const EMPTY_HASH = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const BUCKET = "https://examplebucket.s3.amazonaws.com";

const s3 = (
  overrides: Partial<SigV4Request> & Pick<SigV4Request, "method" | "url">,
): SigV4Request => ({
  headers: {},
  payloadHash: EMPTY_HASH,
  credentials: S3_CREDENTIALS,
  region: "us-east-1",
  time: S3_TIME,
  ...overrides,
});

describe("signSigV4 and the AWS SigV4 test suite", () => {
  for (const vector of SUITE) {
    it(`signs the case ${vector.name}`, async () => {
      const signed = await signSigV4({
        method: vector.method,
        url: vector.url,
        headers: vector.headers,
        payloadHash: await payloadHash(vector.body),
        credentials: { ...SUITE_CREDENTIALS, sessionToken: vector.sessionToken },
        region: "us-east-1",
        service: "service",
        time: SUITE_TIME,
      });
      expect(signed.canonicalRequest).toBe(vector.canonicalRequest);
      expect(signed.signature).toBe(vector.signature);
      expect(signed.headers["authorization"]).toBe(
        `AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=${signed.signedHeaders}, Signature=${vector.signature}`,
      );
      expect(signed.headers["x-amz-date"]).toBe("20150830T123600Z");
      expect(signed.headers["x-amz-content-sha256"]).toBeUndefined();
    });
  }
});

describe("signSigV4 and the S3 examples of the AWS documentation", () => {
  it("GET object with a range", async () => {
    const signed = await signSigV4(
      s3({ method: "GET", url: `${BUCKET}/test.txt`, headers: { Range: "bytes=0-9" } }),
    );
    expect(signed.canonicalRequest).toBe(
      [
        "GET",
        "/test.txt",
        "",
        "host:examplebucket.s3.amazonaws.com",
        "range:bytes=0-9",
        `x-amz-content-sha256:${EMPTY_HASH}`,
        "x-amz-date:20130524T000000Z",
        "",
        "host;range;x-amz-content-sha256;x-amz-date",
        EMPTY_HASH,
      ].join("\n"),
    );
    expect(signed.stringToSign).toBe(
      [
        "AWS4-HMAC-SHA256",
        "20130524T000000Z",
        "20130524/us-east-1/s3/aws4_request",
        "7344ae5b7ee6c3e7e6b0fe0640412a37625d1fbfff95c48bbb2dc43964946972",
      ].join("\n"),
    );
    expect(signed.signature).toBe(
      "f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );
    expect(signed.headers).toEqual({
      authorization:
        "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
      "x-amz-content-sha256": EMPTY_HASH,
      "x-amz-date": "20130524T000000Z",
    });
    expect(signed.host).toBe("examplebucket.s3.amazonaws.com");
  });

  it("PUT object", async () => {
    const body = "Welcome to Amazon S3.";
    const hash = await payloadHash(body);
    expect(hash).toBe("44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072");
    const signed = await signSigV4(
      s3({
        method: "PUT",
        url: `${BUCKET}/test$file.text`,
        headers: {
          Date: "Fri, 24 May 2013 00:00:00 GMT",
          "x-amz-storage-class": "REDUCED_REDUNDANCY",
        },
        payloadHash: hash,
      }),
    );
    expect(signed.canonicalRequest.split("\n").slice(0, 2)).toEqual(["PUT", "/test%24file.text"]);
    expect(signed.signedHeaders).toBe(
      "date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class",
    );
    expect(signed.signature).toBe(
      "98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd",
    );
    expect(signed.url).toBe(`${BUCKET}/test%24file.text`);
  });

  it("GET bucket lifecycle", async () => {
    const signed = await signSigV4(s3({ method: "GET", url: `${BUCKET}/?lifecycle` }));
    expect(signed.canonicalRequest.split("\n").slice(0, 3)).toEqual(["GET", "/", "lifecycle="]);
    expect(signed.signature).toBe(
      "fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543",
    );
  });

  it("GET bucket (list objects)", async () => {
    const signed = await signSigV4(s3({ method: "GET", url: `${BUCKET}/?max-keys=2&prefix=J` }));
    expect(signed.canonicalRequest.split("\n").slice(0, 3)).toEqual([
      "GET",
      "/",
      "max-keys=2&prefix=J",
    ]);
    expect(signed.signature).toBe(
      "34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7",
    );
  });
});

describe("signSigV4 rules", () => {
  it("signs the session token and an unsigned payload for S3", async () => {
    const signed = await signSigV4(
      s3({
        method: "GET",
        url: `${BUCKET}/test.txt`,
        payloadHash: UNSIGNED_PAYLOAD,
        credentials: { ...S3_CREDENTIALS, sessionToken: "example-token" },
      }),
    );
    expect(signed.signedHeaders).toBe("host;x-amz-content-sha256;x-amz-date;x-amz-security-token");
    expect(signed.headers["x-amz-security-token"]).toBe("example-token");
    expect(signed.headers["x-amz-content-sha256"]).toBe(UNSIGNED_PAYLOAD);
    expect(signed.canonicalRequest.endsWith(`\n${UNSIGNED_PAYLOAD}`)).toBe(true);
  });

  it("does not sign the headers that a proxy can change, and replaces the headers it writes", async () => {
    const signed = await signSigV4(
      s3({
        method: "get",
        url: `${BUCKET}/a`,
        headers: {
          "User-Agent": "example-app/1.0",
          Authorization: "Bearer old",
          "X-Amz-Date": "19990101T000000Z",
          Host: "other.example.com",
          "Content-Type": "text/plain",
        },
      }),
    );
    expect(signed.signedHeaders).toBe("content-type;host;x-amz-content-sha256;x-amz-date");
    expect(signed.canonicalRequest).toContain("host:examplebucket.s3.amazonaws.com\n");
    expect(signed.canonicalRequest).toContain("x-amz-date:20130524T000000Z\n");
    expect(signed.canonicalRequest.startsWith("GET\n")).toBe(true);
  });

  it("encodes each path segment one time and keeps an encoded slash in a key", async () => {
    const signed = await signSigV4(
      s3({ method: "GET", url: `${BUCKET}/photos/2024 trip/a%2Fb+c(1)*.jpg` }),
    );
    const path = "/photos/2024%20trip/a%2Fb%2Bc%281%29%2A.jpg";
    expect(signed.canonicalRequest.split("\n")[1]).toBe(path);
    expect(signed.url).toBe(`${BUCKET}${path}`);
  });

  it("keeps the port of the host and the query of the input in the URL", async () => {
    const signed = await signSigV4(
      s3({ method: "GET", url: "http://127.0.0.1:9000/bucket/key?list-type=2&prefix=a%20b" }),
    );
    expect(signed.host).toBe("127.0.0.1:9000");
    expect(signed.url).toBe("http://127.0.0.1:9000/bucket/key?list-type=2&prefix=a%20b");
    expect(signed.canonicalRequest.split("\n")[2]).toBe("list-type=2&prefix=a%20b");
  });

  it("refuses an input that is not valid", async () => {
    const good = s3({ method: "GET", url: `${BUCKET}/a` });
    await expect(signSigV4({ ...good, payloadHash: "abc" })).rejects.toThrow(/payload hash/);
    await expect(signSigV4({ ...good, payloadHash: EMPTY_HASH.toUpperCase() })).rejects.toThrow(
      /payload hash/,
    );
    await expect(signSigV4({ ...good, region: "us east" })).rejects.toThrow(/region/);
    await expect(signSigV4({ ...good, service: "s3/x" })).rejects.toThrow(/region/);
    await expect(signSigV4({ ...good, time: Number.NaN })).rejects.toThrow(/time/);
    await expect(signSigV4({ ...good, url: "not a url" })).rejects.toThrow(/URL/);
    await expect(signSigV4({ ...good, url: `${BUCKET}/%E1` })).rejects.toThrow(/path/);
    await expect(signSigV4({ ...good, url: `${BUCKET}/?a=%E1` })).rejects.toThrow(/query/);
    await expect(
      signSigV4({ ...good, credentials: { accessKeyId: "", secretAccessKey: "x" } }),
    ).rejects.toThrow(/credentials/);
  });

  it("gives the SHA-256 of bytes and of text", async () => {
    expect(await payloadHash(new Uint8Array())).toBe(EMPTY_HASH);
    expect(await payloadHash(new TextEncoder().encode("Welcome to Amazon S3."))).toBe(
      "44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072",
    );
  });
});

describe("signSigV4 properties", () => {
  const ENCODED = /^(?:[A-Za-z0-9\-._~]|%[0-9A-F]{2})*$/;

  it("encodes to unreserved characters and %XX, and the decode gives the text back", async () => {
    await fc.assert(
      fc.property(fc.string({ unit: "grapheme", maxLength: 40 }), (text) => {
        const encoded = sigV4Encode(text);
        expect(encoded).toMatch(ENCODED);
        expect(decodeURIComponent(encoded)).toBe(text);
      }),
    );
  });

  const name = fc.stringMatching(/^[a-z][a-z0-9-]{0,11}$/).filter((n) => !n.startsWith("x-amz"));
  const value = fc.string({ unit: "grapheme-ascii", minLength: 1, maxLength: 12 });

  it("gives one signature for each order of the query and each case of the header names", async () => {
    await fc.assert(
      fc.property(
        fc.uniqueArray(fc.tuple(name, value), { selector: ([n]) => n, maxLength: 5 }),
        fc.dictionary(
          name,
          value.map((v) => v.trim() || "v"),
          { maxKeys: 4 },
        ),
        async (query, headers) => {
          const search = (pairs: readonly (readonly [string, string])[]): string =>
            pairs.map(([n, v]) => `${n}=${encodeURIComponent(v)}`).join("&");
          const upper = Object.fromEntries(
            Object.entries(headers).map(([n, v]) => [n.toUpperCase(), v]),
          );
          const a = await signSigV4(
            s3({ method: "GET", url: `${BUCKET}/k?${search(query)}`, headers }),
          );
          const b = await signSigV4(
            s3({
              method: "GET",
              url: `${BUCKET}/k?${search([...query].reverse())}`,
              headers: upper,
            }),
          );
          expect(b.signature).toBe(a.signature);
          const names = a.signedHeaders.split(";");
          expect(names).toEqual([...names].sort());
          expect(names).toContain("host");
          expect(names).toContain("x-amz-date");
        },
      ),
      { numRuns: 50 },
    );
  });

  it("gives a new signature for a new body hash", async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 20 }), fc.string({ maxLength: 20 }), async (x, y) => {
        fc.pre(x !== y);
        const sign = async (body: string): Promise<string> => {
          const hash = await payloadHash(body);
          return (await signSigV4(s3({ method: "PUT", url: `${BUCKET}/k`, payloadHash: hash })))
            .signature;
        };
        expect(await sign(x)).not.toBe(await sign(y));
      }),
      { numRuns: 30 },
    );
  });
});

describe("signedFetch", () => {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fake: FetchLike = (url, init) => {
    calls.push({ url, headers: init.headers });
    return Promise.resolve({
      status: 200,
      statusText: "OK",
      headers: { forEach: () => undefined },
      text: () => Promise.resolve(""),
    });
  };
  const init = (headers: Record<string, string>, body?: string) => ({
    method: "PUT",
    headers,
    redirect: "manual" as const,
    signal: new AbortController().signal,
    ...(body === undefined ? {} : { body }),
  });

  it("signs each request with the time of the clock and the hash of the body", async () => {
    calls.length = 0;
    const fetch = signedFetch(fake, {
      credentials: S3_CREDENTIALS,
      region: "us-east-1",
      now: () => S3_TIME.getTime(),
    });
    await fetch(
      `${BUCKET}/test$file.text`,
      init(
        {
          Date: "Fri, 24 May 2013 00:00:00 GMT",
          "x-amz-storage-class": "REDUCED_REDUNDANCY",
          Authorization: "Bearer old",
        },
        "Welcome to Amazon S3.",
      ),
    );
    const [call] = calls;
    expect(call?.url).toBe(`${BUCKET}/test%24file.text`);
    expect(call?.headers["Authorization"]).toBeUndefined();
    expect(call?.headers["Date"]).toBe("Fri, 24 May 2013 00:00:00 GMT");
    expect(call?.headers["authorization"]).toMatch(
      /Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd$/,
    );
  });

  it("sends UNSIGNED-PAYLOAD when the options ask for it", async () => {
    calls.length = 0;
    const fetch = signedFetch(fake, {
      credentials: S3_CREDENTIALS,
      region: "us-west-004",
      payload: "unsigned",
      now: () => S3_TIME.getTime(),
    });
    await fetch(`${BUCKET}/k`, init({}, "body"));
    expect(calls[0]?.headers["x-amz-content-sha256"]).toBe(UNSIGNED_PAYLOAD);
    expect(calls[0]?.headers["authorization"]).toContain("/20130524/us-west-004/s3/aws4_request,");
  });
});
