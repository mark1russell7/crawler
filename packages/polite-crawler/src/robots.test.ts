import { describe, expect, it } from "vitest";
import {
  ALLOW_ALL,
  DISALLOW_ALL,
  ROBOTS_MAX_BYTES,
  decide,
  matchesPattern,
  normalizePath,
  parseRobots,
  robotsFromStatus,
  signalsFor,
} from "./robots.ts";

const allowed = (text: string, token: string, path: string): boolean =>
  decide(parseRobots(text), [token], path).allowed;

// RFC 9309 §5.1, verbatim
const RFC_EXAMPLE = `User-Agent: *
Disallow: *.gif$
Disallow: /example/
Allow: /publications/

User-Agent: foobot
Disallow:/
Allow:/example/page.html
Allow:/example/allowed.gif

User-Agent: barbot
User-Agent: bazbot
Disallow: /example/page.html

User-Agent: quxbot

EOF
`;

describe("robots.txt per RFC 9309", () => {
  it("reads the RFC's own example the way its appendix says", () => {
    // foobot may fetch two pages and nothing else
    expect(allowed(RFC_EXAMPLE, "foobot", "/example/page.html")).toBe(true);
    expect(allowed(RFC_EXAMPLE, "foobot", "/example/allowed.gif")).toBe(true);
    expect(allowed(RFC_EXAMPLE, "foobot", "/publications/")).toBe(false);
    // barbot and bazbot share a group
    expect(allowed(RFC_EXAMPLE, "barbot", "/example/page.html")).toBe(false);
    expect(allowed(RFC_EXAMPLE, "bazbot", "/example/page.html")).toBe(false);
    expect(allowed(RFC_EXAMPLE, "bazbot", "/example/other.html")).toBe(true);
    // quxbot's group is empty: everything, and no fall back to *
    expect(allowed(RFC_EXAMPLE, "quxbot", "/example/page.gif")).toBe(true);
    // anyone else gets *
    expect(allowed(RFC_EXAMPLE, "otherbot", "/example/x.html")).toBe(false);
    expect(allowed(RFC_EXAMPLE, "otherbot", "/image.gif")).toBe(false);
    expect(allowed(RFC_EXAMPLE, "otherbot", "/image.gif?v=2")).toBe(true);
    expect(allowed(RFC_EXAMPLE, "otherbot", "/publications/a")).toBe(true);
  });

  it("lets the longest match win, and allow win a tie", () => {
    const text =
      "User-Agent: foobot\nAllow: /example/page/\nDisallow: /example/page/disallowed.gif\n";
    expect(allowed(text, "foobot", "/example/page/")).toBe(true);
    expect(allowed(text, "foobot", "/example/page/disallowed.gif")).toBe(false);
    expect(allowed("User-agent: *\nDisallow: /page\nAllow: /page\n", "x", "/page")).toBe(true);
  });

  it("treats * as any sequence and a trailing $ as the end", () => {
    const text = "User-agent: *\nDisallow: /*.php$\nDisallow: /fish*\n";
    expect(allowed(text, "x", "/index.php")).toBe(false);
    expect(allowed(text, "x", "/index.php?x=1")).toBe(true);
    expect(allowed(text, "x", "/index.phps")).toBe(true);
    expect(allowed(text, "x", "/fishheads/yummy.html")).toBe(false);
    expect(allowed(text, "x", "/Fish.asp")).toBe(true);
  });

  it("compares percent-encoded and plain forms as the same path", () => {
    expect(normalizePath("/%7ejoe/%2fdir")).toBe("/~joe/%2Fdir");
    expect(normalizePath("/foo/ä")).toBe("/foo/%C3%A4");
    expect(allowed("User-agent: *\nDisallow: /~joe/\n", "x", "/%7Ejoe/index.html")).toBe(false);
    expect(allowed("User-agent: *\nDisallow: /foo/ä\n", "x", "/foo/%C3%A4")).toBe(false);
  });

  it("matches the product token case-insensitively, ignoring a version", () => {
    const text =
      "User-agent: PoliteCrawler/1.0\nDisallow: /private\n\nUser-agent: *\nDisallow: /\n";
    expect(allowed(text, "politecrawler", "/public")).toBe(true);
    expect(allowed(text, "POLITECRAWLER", "/private/x")).toBe(false);
  });

  it("merges groups that name the same crawler", () => {
    const text =
      "User-agent: a\nDisallow: /one\n\nUser-agent: b\nDisallow: /two\n\nUser-agent: a\nDisallow: /three\n";
    expect(allowed(text, "a", "/one")).toBe(false);
    expect(allowed(text, "a", "/three")).toBe(false);
    expect(allowed(text, "a", "/two")).toBe(true);
  });

  it("ignores rules before any user-agent line, and an empty disallow", () => {
    expect(allowed("Disallow: /\nUser-agent: *\nAllow: /x\n", "bot", "/anything")).toBe(true);
    expect(allowed("User-agent: *\nDisallow:\n", "bot", "/anything")).toBe(true);
  });

  it("always allows /robots.txt itself", () => {
    expect(decide(DISALLOW_ALL, ["bot"], "/robots.txt").allowed).toBe(true);
    expect(decide(DISALLOW_ALL, ["bot"], "/").allowed).toBe(false);
  });

  it("applies Claude-User's rules only where a site wrote them", () => {
    const text = "User-agent: Claude-User\nDisallow: /private\n\nUser-agent: *\nAllow: /\n";
    const robots = parseRobots(text);
    expect(decide(robots, ["PoliteCrawler"], "/private/a").allowed).toBe(true);
    expect(decide(robots, ["PoliteCrawler", "Claude-User"], "/private/a")).toMatchObject({
      allowed: false,
      by: "Claude-User",
    });
    expect(
      decide(parseRobots("User-agent: *\nAllow: /\n"), ["PoliteCrawler", "Claude-User"], "/x")
        .allowed,
    ).toBe(true);
  });

  it("reads crawl-delay, sitemaps and usage preferences", () => {
    const text = [
      "User-agent: *",
      "Content-Signal: search=yes, ai-train=no",
      "Crawl-delay: 4",
      "Allow: /",
      "Sitemap: https://example.com/sitemap.xml",
    ].join("\n");
    const robots = parseRobots(text);
    expect(decide(robots, ["bot"], "/").crawlDelaySeconds).toBe(4);
    expect(robots.sitemaps).toEqual(["https://example.com/sitemap.xml"]);
    expect(robots.signals).toEqual(["content-signal: search=yes, ai-train=no"]);
  });

  it("parses the first 500 KiB and no further", () => {
    const filler = `# ${"x".repeat(ROBOTS_MAX_BYTES)}\n`;
    const robots = parseRobots(`User-agent: *\nDisallow: /early\n${filler}Disallow: /late\n`);
    expect(decide(robots, ["bot"], "/early").allowed).toBe(false);
    expect(decide(robots, ["bot"], "/late").allowed).toBe(true);
  });

  it("reads the fetch status: 4xx allows all; 5xx, 425, 429 and silence allow nothing", () => {
    expect(robotsFromStatus(404, "")).toBe(ALLOW_ALL);
    expect(robotsFromStatus(403, "")).toBe(ALLOW_ALL);
    expect(robotsFromStatus(425, "")).toMatchObject({ unreachable: "status 425, too early" });
    expect(robotsFromStatus(429, "")).toMatchObject({ unreachable: "status 429, rate-limited" });
    expect(robotsFromStatus(503, "")).toMatchObject({ unreachable: "status 503" });
    expect(robotsFromStatus(0, undefined)).toMatchObject({ unreachable: "no response" });
    expect(decide(robotsFromStatus(503, ""), ["bot"], "/").allowed).toBe(false);
    expect(
      decide(robotsFromStatus(200, "User-agent: *\nDisallow: /a\n"), ["b"], "/a").allowed,
    ).toBe(false);
  });
});

describe("the deciding rule", () => {
  it("names the rule and its line, so a reader can see why", () => {
    const robots = parseRobots(
      "# comment\nUser-agent: *\nDisallow: /private\nAllow: /private/open\n\nUser-agent: GPTBot\nDisallow: /\n",
    );
    const refused = decide(robots, ["PoliteCrawler"], "/private/a");
    expect(refused).toMatchObject({
      allowed: false,
      rule: { allow: false, pattern: "/private", line: 3 },
    });
    expect(refused.groups?.[0]).toMatchObject({ agents: ["*"], line: 2 });
    const opened = decide(robots, ["PoliteCrawler"], "/private/open/x");
    expect(opened).toMatchObject({ allowed: true, rule: { allow: true, line: 4 } });
    expect(decide(robots, ["PoliteCrawler"], "/elsewhere").rule).toBeUndefined();
    expect(decide(robots, ["GPTBot"], "/a")).toMatchObject({ allowed: false, rule: { line: 7 } });
  });
});

describe("the matcher", () => {
  it("agrees with the RFC on stars and the end anchor", () => {
    const cases: Array<[string, string, boolean]> = [
      ["/fish", "/fish.html", true],
      ["/fish", "/Fish.asp", false],
      ["/fish*", "/fishheads", true],
      ["/*.php", "/folder/filename.php?parameters", true],
      ["/*.php$", "/filename.php", true],
      ["/*.php$", "/filename.php?x", false],
      ["/fish*.php", "/fishheads/catfish.php?parameters", true],
      ["/fish*.php", "/Fish.PHP", false],
      ["/a**b", "/axxb", true],
      ["/a*b*c$", "/abxc", true],
      ["/a*b*c$", "/acb", false],
      ["/a*b*c$", "/abxbc", true],
      ["/x$y", "/x$y/z", true],
      ["*", "/anything", true],
      ["/$", "/", true],
      ["/$", "/a", false],
    ];
    for (const [pattern, path, expected] of cases) {
      expect(
        matchesPattern(normalizePath(pattern), normalizePath(path)),
        `${pattern} ${path}`,
      ).toBe(expected);
    }
  });

  it("stays fast for patterns that freeze a backtracking regex", () => {
    const started = performance.now();
    const hostile = [
      "/" + "*a".repeat(30) + "*b",
      "/" + "a*".repeat(60) + "b$",
      "*".repeat(500) + "x$",
      "/*" + "a*".repeat(12) + "b",
    ];
    const text =
      "User-agent: *\n" + hostile.map((pattern) => "Disallow: " + pattern).join("\n") + "\n";
    const robots = parseRobots(text);
    for (const length of [40, 120, 2000, 20_000]) {
      expect(decide(robots, ["bot"], "/" + "a".repeat(length)).allowed).toBe(true);
    }
    // a site with many hostile rules and a long path
    const rules = Array.from(
      { length: 2000 },
      (_, index) => "Disallow: /*a*a*a*a*a*a*" + String(index) + "b",
    );
    const many = parseRobots("User-agent: *\n" + rules.join("\n") + "\n");
    expect(decide(many, ["bot"], "/" + "a".repeat(2000)).allowed).toBe(true);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe("the fixes of the review", () => {
  it("matches a rule with characters that the URL parser encodes", () => {
    expect(allowed("User-agent: *\nDisallow: /a b\n", "x", "/a%20b")).toBe(false);
    expect(allowed("User-agent: *\nDisallow: /{x}\n", "x", "/%7Bx%7D")).toBe(false);
    expect(allowed("User-agent: *\nDisallow: /*it's\n", "x", "/q?it%27s")).toBe(false);
    expect(normalizePath('/a b"<>`{}^|')).toBe("/a%20b%22%3C%3E%60%7B%7D%5E%7C");
  });

  it("takes the longest crawl delay of the groups that apply, an agent's group included", () => {
    const robots = parseRobots(
      "User-agent: Claude-User\nCrawl-delay: 30\nAllow: /\n\nUser-agent: *\nCrawl-delay: 2\n",
    );
    expect(decide(robots, ["PoliteCrawler", "Claude-User"], "/").crawlDelaySeconds).toBe(30);
    expect(decide(robots, ["PoliteCrawler"], "/").crawlDelaySeconds).toBe(2);
  });

  it("keeps one group when a crawl delay stands between two user-agent lines", () => {
    const robots = parseRobots(
      "User-agent: PoliteCrawler\nCrawl-delay: 5\nUser-agent: OtherBot\nDisallow: /\n",
    );
    expect(robots.groups).toHaveLength(1);
    expect(decide(robots, ["PoliteCrawler"], "/x")).toMatchObject({
      allowed: false,
      crawlDelaySeconds: 5,
    });
  });

  it("applies a usage line in the group that it is in, and on its path", () => {
    const robots = parseRobots(
      [
        "Content-Signal: search=yes",
        "User-agent: GPTBot",
        "Content-Signal: ai-input=no",
        "Disallow: /",
        "",
        "User-agent: *",
        "Content-Usage: train-ai=n",
        "Content-Usage: /news/ ai-use=n",
        "Allow: /",
      ].join("\n"),
    );
    expect(signalsFor(robots, ["PoliteCrawler"], "/about")).toEqual([
      "content-signal: search=yes",
      "content-usage: train-ai=n",
    ]);
    expect(signalsFor(robots, ["PoliteCrawler"], "/news/today")).toEqual([
      "content-signal: search=yes",
      "content-usage: ai-use=n",
    ]);
    expect(signalsFor(robots, ["GPTBot"], "/about")).toEqual([
      "content-signal: search=yes",
      "content-signal: ai-input=no",
    ]);
    // the file-wide list stays as written, for an audit
    expect(robots.signals).toHaveLength(4);
  });

  it("reduces a wanted token to its product token, as the parser reduces a user-agent line", () => {
    // RFC 9309 permits only letters, "_" and "-": "Crawler9" is the product token "crawler" (W-7b)
    expect(allowed("User-agent: Crawler9\nDisallow: /\n", "Crawler9", "/")).toBe(false);
    expect(allowed("User-agent: MyBot\nDisallow: /\n", "MyBot/1.0", "/")).toBe(false);
    expect(
      allowed(
        "User-agent: MyBot\nDisallow: /\n",
        "Mozilla/5.0 (compatible; MyBot/1.0; +https://example.com/bot)",
        "/",
      ),
    ).toBe(false);
    expect(
      allowed(
        "User-agent: MyBot\nDisallow: /\n",
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) MyBot/2.0 Safari/537.36",
        "/",
      ),
    ).toBe(false);
    expect(allowed("User-agent: MyBot\nDisallow: /\n", "OtherBot/1.0", "/")).toBe(true);
  });
});

describe("comments and usage lines", () => {
  it("cuts a comment at the first #, to the end of the line", () => {
    const robots = parseRobots(
      [
        "# a comment line",
        "User-agent: bot # the crawler",
        "Disallow: /a # a note",
        "Disallow: /b#c",
        "Allow: # all of it is a comment",
        "Disallow: /d # one # two",
      ].join("\n"),
    );
    expect(robots.groups).toHaveLength(1);
    expect(robots.groups[0]!.agents).toEqual(["bot"]);
    expect(robots.groups[0]!.rules.map((rule) => rule.pattern)).toEqual(["/a", "/b", "/d"]);
    // RFC 9309 ends a line only at CR or LF, so a U+2028 character is a part of the comment
    const separator = parseRobots("User-agent: *\nDisallow: /e # note more\n");
    expect(separator.groups[0]!.rules.map((rule) => rule.pattern)).toEqual(["/e"]);
  });

  it("reads the optional path of a usage line", () => {
    const robots = parseRobots(
      [
        "Content-Signal: search=yes",
        "Content-Signal: /only",
        "User-agent: *",
        "Content-Usage: /images/ train-ai=n",
        "Content-Usage: /news/\t \tai-use=n  , search=y",
        "Content-Usage: news/ train-ai=y",
        "Content-Usage: /caf%c3%a9/ train-ai=n # a comment",
      ].join("\n"),
    );
    expect(robots.fileSignals).toEqual([
      { key: "content-signal", value: "search=yes", path: undefined, line: 1 },
      { key: "content-signal", value: "/only", path: undefined, line: 2 },
    ]);
    expect(robots.groups[0]!.signals).toEqual([
      { key: "content-usage", value: "train-ai=n", path: "/images/", line: 4 },
      { key: "content-usage", value: "ai-use=n  , search=y", path: "/news/", line: 5 },
      { key: "content-usage", value: "news/ train-ai=y", path: undefined, line: 6 },
      { key: "content-usage", value: "train-ai=n", path: "/caf%C3%A9/", line: 7 },
    ]);
  });

  // CodeQL found these inputs (alerts 20 and 21). A regular expression took 6 and 10 seconds for them.
  it("reads a line of 100,000 # characters in linear time", () => {
    const started = performance.now();
    const robots = parseRobots(`${"#".repeat(100_000)} \nUser-agent: *\nDisallow: /x\n`);
    expect(performance.now() - started).toBeLessThan(200);
    expect(robots.groups[0]!.rules.map((rule) => rule.pattern)).toEqual(["/x"]);
  });

  it("reads a usage line with 100,000 spaces after its path in linear time", () => {
    const started = performance.now();
    const robots = parseRobots(`User-agent: *\nContent-Signal: /${" ".repeat(100_000)}a a\n`);
    expect(performance.now() - started).toBeLessThan(200);
    expect(robots.groups[0]!.signals).toEqual([
      { key: "content-signal", value: "a a", path: "/", line: 2 },
    ]);
  });
});
