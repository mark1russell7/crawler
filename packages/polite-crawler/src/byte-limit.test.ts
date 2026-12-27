import fc from "fast-check";
import { MockAgent } from "undici";
import { afterEach, describe, expect, it } from "vitest";
import type { OpenOptions } from "./open.ts";
import { openCrawler } from "./open.ts";
import { DEFAULT_POLICY } from "./politeness.ts";
import { fakeClock, removeDir, tempDir } from "./test-helpers.ts";

/**
 * The limit of bytes of one fetch (`maxBytes` of `fetch`), the field `truncated` of its result, and
 * a stored page that an earlier limit cut.
 */

const PAGE = "https://site.example/long";
const END = "The last sentence of the long page.";
const HTML = { "content-type": "text/html; charset=utf-8", etag: '"v1"' };

/** This function makes an HTML page of a number of bytes. Its last sentence is `END`. */
const longPage = (bytes: number): string => {
  const head = "<!doctype html><title>Long</title><body><h1>Long page</h1><p>";
  const tail = `</p><p>${END}</p>`;
  return `${head}${"word ".repeat(bytes).slice(0, bytes - head.length - tail.length)}${tail}`;
};

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const newStore = async (): Promise<string> => {
  const dir = await tempDir("byte-limit");
  cleanups.push(() => removeDir(dir));
  return dir;
};

interface Robots {
  readonly status: number;
  readonly body: string;
}

/** This function makes a mock site. It counts the requests of the pages, and records their `If-None-Match`. */
const site = (body: string, robots: Robots = { status: 200, body: "" }) => {
  const agent = new MockAgent();
  agent.disableNetConnect();
  const validators: unknown[] = [];
  const host = agent.get("https://site.example");
  host
    .intercept({ path: "/robots.txt" })
    .reply(robots.status, robots.body, { headers: { "content-type": "text/plain" } })
    .persist();
  host
    .intercept({ path: (path) => path !== "/robots.txt" })
    .reply((request) => {
      validators.push((request.headers as Record<string, string>)["if-none-match"]);
      return { statusCode: 200, data: body, responseOptions: { headers: HTML } };
    })
    .persist();
  return { agent, validators, pageHits: () => validators.length };
};

const open = (dir: string, agent: MockAgent, options: Partial<OpenOptions> = {}) => {
  const crawler = openCrawler({
    renderer: false,
    clock: fakeClock(),
    random: () => 0.5,
    dispatcher: agent,
    ...options,
    dir,
  });
  cleanups.push(() => crawler.close());
  return crawler;
};

describe("the limit of bytes of one fetch", () => {
  it("keeps 5 MiB with no option, and reads a longer page to its end with a larger limit", async () => {
    const size = DEFAULT_POLICY.maxBytes + 100_000;
    expect(DEFAULT_POLICY.maxBytes).toBe(5 * 1024 * 1024);
    const { agent } = site(longPage(size));
    const crawler = open(await newStore(), agent);

    const cut = await crawler.fetch(PAGE);
    expect(cut).toMatchObject({ outcome: "ok", truncated: true, from_cache: false });
    expect((await crawler.body(cut.capture!))?.length).toBe(DEFAULT_POLICY.maxBytes);

    const whole = await crawler.fetch(PAGE, { maxBytes: size });
    expect(whole).toMatchObject({ outcome: "ok", truncated: false, from_cache: false });
    expect((await crawler.body(whole.capture!))?.length).toBe(size);
  }, 30_000);

  it("cuts a page at a smaller limit, and the note tells the limit", async () => {
    const { agent } = site(longPage(5000));
    const crawler = open(await newStore(), agent);
    const cut = await crawler.fetch(PAGE, { maxBytes: 1000 });
    expect(cut).toMatchObject({ outcome: "ok", truncated: true });
    expect(cut.note).toContain("truncated at 1000 bytes");
    expect((await crawler.body(cut.capture!))?.length).toBe(1000);
    expect((await crawler.verify(cut.doc!, END)).found).toBe(false);
  });

  it("sends no request for a limit that is not valid", async () => {
    const { agent, pageHits } = site(longPage(5000));
    const crawler = open(await newStore(), agent);
    // a limit with no end takes away the guard against a decompression bomb
    for (const maxBytes of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const refused = await crawler.fetch(PAGE, { maxBytes });
      expect(refused).toMatchObject({ outcome: "skipped", truncated: false });
      expect(refused.note).toContain(`invalid option: maxBytes is ${String(maxBytes)}`);
    }
    expect(pageHits()).toBe(0);
  });
});

describe("a stored page that a limit cut", () => {
  it("answers the same limit from the store, also after a new open and a reindex", async () => {
    const dir = await newStore();
    const { agent, pageHits } = site(longPage(5000));
    const first = open(dir, agent);
    await first.fetch(PAGE, { maxBytes: 1000 });
    await first.close();

    const second = open(dir, agent);
    const stored = { from_cache: true, truncated: true, unchanged: true };
    expect(await second.fetch(PAGE, { maxBytes: 1000 })).toMatchObject(stored);
    expect(await second.fetch(PAGE, { maxBytes: 400 })).toMatchObject(stored);
    await second.reindex();
    expect(await second.fetch(PAGE, { maxBytes: 1000 })).toMatchObject(stored);
    expect(pageHits()).toBe(1);
  });

  it("is read again for a larger limit, with no validator, and the new text replaces the cut text", async () => {
    const dir = await newStore();
    const { agent, pageHits, validators } = site(longPage(5000));
    const first = open(dir, agent);
    await first.fetch(PAGE, { maxBytes: 1000 });
    await first.close();

    const second = open(dir, agent);
    // the default limit is larger than the copy
    const whole = await second.fetch(PAGE);
    expect(whole).toMatchObject({ from_cache: false, truncated: false, unchanged: false });
    expect((await second.verify(whole.doc!, END)).found).toBe(true);
    // a request with the validator of the cut copy could get a 304, and never the rest of the page
    expect(validators).toEqual([undefined, undefined]);
    // the complete copy answers each limit
    for (const maxBytes of [1000, 10_000, undefined]) {
      expect(await second.fetch(PAGE, { maxBytes })).toMatchObject({
        from_cache: true,
        truncated: false,
        capture: whole.capture,
      });
    }
    expect(pageHits()).toBe(2);
  });

  it("sends a request only when the limit is larger than a cut copy, for any sequence of limits", async () => {
    const size = 3000;
    const body = longPage(size);
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ min: 200, max: 4000 }), { minLength: 1, maxLength: 6 }),
        async (limits) => {
          const dir = await tempDir("byte-limit-property");
          const { agent, pageHits } = site(body);
          const crawler = openCrawler({
            dir,
            renderer: false,
            clock: fakeClock(),
            random: () => 0.5,
            dispatcher: agent,
          });
          try {
            let kept = 0;
            let requests = 0;
            for (const maxBytes of limits) {
              const asks = kept < size && maxBytes > kept;
              if (asks) {
                requests += 1;
                kept = Math.min(size, maxBytes);
              }
              const page = await crawler.fetch(PAGE, { maxBytes });
              expect(page.from_cache).toBe(!asks);
              expect(page.truncated).toBe(kept < size);
              expect((await crawler.body(page.capture!))?.length).toBe(kept);
              expect(pageHits()).toBe(requests);
            }
          } finally {
            await crawler.close();
            await removeDir(dir);
          }
        },
      ),
      { numRuns: 25, seed: 20_261_227 },
    );
  }, 30_000);

  it("gives no rules of a robots.txt that a small limit cut", async () => {
    const dir = await newStore();
    const rules = `User-agent: *\nAllow: /open\n# ${"x".repeat(500)}\nDisallow: /long\n`;
    const first = open(dir, site("", { status: 200, body: rules }).agent);
    const cut = await first.fetch("https://site.example/robots.txt", { maxBytes: 60, maxAge: 0 });
    expect(cut).toMatchObject({ outcome: "ok", truncated: true });
    await first.close();

    // robots.txt is down now, so the crawler looks for a stored copy of the rules
    const { agent, pageHits } = site(longPage(5000), { status: 503, body: "" });
    const page = await open(dir, agent).fetch(PAGE);
    // the cut copy does not have the rule that disallows the page
    expect(page.outcome).toBe("skipped");
    expect(pageHits()).toBe(0);
  });
});
