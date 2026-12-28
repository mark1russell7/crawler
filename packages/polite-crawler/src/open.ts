import { existsSync, lstatSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Dispatcher } from "undici";
import type { BlobStore } from "./blobs.ts";
import { checkedRenderer } from "./browser.ts";
import type { Duration } from "./duration.ts";
import { durationMs } from "./duration.ts";
import { FileBlobStore } from "./blobs.ts";
import type { CrawlEvent } from "./crawler.ts";
import { Crawler } from "./crawler.ts";
import type { DiffOptions, DiffResult } from "./diff.ts";
import { diffDocument } from "./diff.ts";
import type { DiscoverOptions, DiscoverResult } from "./discover.ts";
import { discoverSite } from "./discover.ts";
import type { DocVersion, Found, RankMode, ReadingIndex, SearchRank } from "./docs.ts";
import { DocIndex, NO_EMBEDDER } from "./docs.ts";
import type { Embedder } from "./embed.ts";
import type { EgressOptions } from "./egress.ts";
import type { ExtractOptions, ExtractResult, FieldClaim } from "./extract.ts";
import { extractDocument } from "./extract.ts";
import type { CrawlOptions, CrawlRun } from "./frontier.ts";
import { crawlSite } from "./frontier.ts";
import { SqliteHostStateStore } from "./hoststate.ts";
import type {
  EmbedOptions,
  EmbedResult,
  HybridFindOptions,
  HybridOptions,
  HybridSearch,
  Ranked,
} from "./hybrid.ts";
import { createHybridSearch } from "./hybrid.ts";
import { CaptureLog } from "./log.ts";
import type { Clock, HostStateStore, PolicyOptions } from "./politeness.ts";
import { MemoryHostStateStore, realClock } from "./politeness.ts";
import type { Renderer } from "./render.ts";
import { playwrightRenderer } from "./render.ts";
import type {
  CrawlRuntime,
  Extractor,
  PageResult,
  ReadOptions,
  ReadResult,
  ReindexResult,
  VerifyOptions,
  VerifyResult,
} from "./runtime.ts";
import {
  Extractors,
  catchUpIndex,
  fetchPage,
  captureBody,
  findDocuments,
  readDocument,
  reindex,
  verifyQuote,
} from "./runtime.ts";
import type { Recipe } from "./recipe.ts";
import { registerRecipe } from "./recipe.ts";
import { VectorStore } from "./vectors.ts";
import { BOT_PAGE, DEFAULT_TOKEN, VERSION } from "./version.ts";
import type { WatchList } from "./watch.ts";
import { WATCH_LIMITS, WatchStore, runWatch } from "./watch.ts";
import type { RequestSigner, WebBotAuthOptions } from "./webbotauth.ts";

export type { ReadOptions, ReadResult, VerifyOptions, VerifyResult } from "./runtime.ts";

export { BOT_PAGE, DEFAULT_TOKEN } from "./version.ts";

export type { Duration } from "./duration.ts";
export { durationMs } from "./duration.ts";

/**
 * This function gives the default `User-Agent` header. The header names the crawler, its version
 * and the page about it, so a site owner can find out what made each request.
 */
export const defaultUserAgent = (contact?: string): string =>
  `${DEFAULT_TOKEN}/${VERSION} (+${BOT_PAGE}${contact === undefined ? "" : `; ${contact}`})`;

/** A mailbox is `name@host`, or a name and `<name@host>`. A URL is not a mailbox, also when it holds an `@`. */
const MAILBOX = /^(?:[^\s<>@:/]+@[^\s<>@/]+|[^<>]*<[^\s<>@:/]+@[^\s<>@/]+>)$/;

/**
 * This function tells if a contact is a mailbox. The `From` header holds only a mailbox (RFC 9110,
 * section 10.1.2). Thus the crawler sends a mailbox in `From` and in the `User-Agent`, and a URL in
 * the `User-Agent` only.
 *
 * @beta
 */
export const isMailbox = (contact: string): boolean => MAILBOX.test(contact.trim());

/**
 * These options make a runtime. A store needs a log, a blob store and an index. Give `dir`, and
 * the runtime makes the three parts in it, or give the parts. A part that you give replaces the
 * part in `dir`.
 */
export interface RuntimeOptions {
  /** This folder keeps the capture log (`captures/`), the bodies (`blobs/`), the index (`index.sqlite`) and the state of each host (`hosts.sqlite`). */
  readonly dir?: string | undefined;
  /**
   * This log replaces `<dir>/captures`.
   *
   * @beta
   */
  readonly log?: CaptureLog | undefined;
  /**
   * This blob store replaces `<dir>/blobs`.
   *
   * @beta
   */
  readonly blobs?: BlobStore | undefined;
  /**
   * This index replaces `<dir>/index.sqlite`. A runtime takes any `ReadingIndex`.
   *
   * @beta
   */
  readonly index?: ReadingIndex | undefined;
  /**
   * This store keeps the pace and the stops of each host. The default with `dir` is a SQLite file
   * (`hosts.sqlite`), so the processes on one store share the pace. With no `dir`, it is in memory.
   */
  readonly hostState?: HostStateStore | undefined;
  /** This token is the name that robots.txt rules match. The default is `PoliteCrawler`. */
  readonly token?: string | undefined;
  /** This text is the full `User-Agent` header. The default names the crawler and its page. */
  readonly userAgent?: string | undefined;
  /**
   * This address goes into the `User-Agent` header. A mailbox (`ops@example.com`) also goes into the
   * `From` header, and a URL does not. The crawler sends no contact without it.
   */
  readonly contact?: string | undefined;
  /**
   * This browser renders the pages that need JavaScript. The value `false` turns rendering off. The
   * default checks one time that `playwright-core` and its browser are installed. With no browser,
   * each page that needs JavaScript gets a note at once, with no wait.
   *
   * @beta
   */
  readonly renderer?: Renderer | false | undefined;
  /** This value is the number of sites that the crawler fetches from at one time. The default is 16. */
  readonly maxActive?: number | undefined;
  /** This value is the number of pages that the browser renders at one time. The default is 2: each render holds a browser context. */
  readonly maxRenders?: number | undefined;
  /** This `undici` dispatcher sends the requests. Tests give a mock agent, and a proxy is possible. */
  readonly dispatcher?: Dispatcher | undefined;
  /** This policy controls the addresses that the crawler fetches. By default, it fetches only public addresses. */
  readonly egress?: EgressOptions | undefined;
  /** These values change the limits of the politeness policy, for each host or for some hosts. */
  readonly politeness?: PolicyOptions | undefined;
  /** This clock gives the time to the crawler and to the index. Tests give a clock that they control. */
  readonly clock?: Clock | undefined;
  /** This function gives the random numbers of the jitter. The default is `Math.random`. */
  readonly random?: (() => number) | undefined;
  /** This label goes into each capture record. */
  readonly scope?: string | undefined;
  /** With the value false, the crawler does not also obey the group of `PoliteCrawler` when its `User-Agent` links the bot page (`CrawlerOptions.obeyDefaultToken`). */
  readonly obeyDefaultToken?: boolean | undefined;
  /** This function ranks the scopes, the most private highest. A shared fetch of a robots.txt records the scope with the highest rank (`CrawlerOptions.scopeRank`). */
  readonly scopeRank?: ((scope: string) => number) | undefined;
  /** This function gets an event for each request, response, wait, stop and skip. */
  readonly onEvent?: ((event: CrawlEvent) => void) | undefined;
  /** These extractors read the captures of the recipes of an application. The recipes `page` and `archive-copy` are built in. */
  readonly extractors?: Readonly<Record<string, Extractor>> | undefined;
  /**
   * These recipes of `defineRecipe` get their extractors at open. Thus `reindex` reads their
   * captures before the first fetch. A recipe with the name of an entry of `extractors` throws an error.
   */
  readonly recipes?: ReadonlyArray<Recipe<never>> | undefined;
  /**
   * This signer signs each request with Web Bot Auth (`CrawlerOptions.signer`). Give the options of
   * `createWebBotAuthSigner`, or a `RequestSigner`. Without it, the crawler signs nothing.
   */
  readonly signer?: RequestSigner | WebBotAuthOptions | undefined;
  /** These hosts get the header `traceparent` of the span of each request (`CrawlerOptions.traceparentHosts`). The default is no host. */
  readonly traceparentHosts?: readonly string[] | undefined;
}

/**
 * A runtime that a store made. It owns the parts that it made, and it closes them.
 *
 * @beta
 */
export interface StoreRuntime extends CrawlRuntime {
  readonly hostState: HostStateStore;
  /** This method closes the crawler, the browser, the log, the index and the host state store that the runtime made. A second close does nothing. */
  close(): Promise<void>;
}

/** The parts of a store that can be a symbolic link to a different place only by mistake or by attack. */
const STORE_PARTS = [
  "captures",
  "blobs",
  "index.sqlite",
  "hosts.sqlite",
  "watch.sqlite",
  "vectors.sqlite",
];

/**
 * This function makes the folder of a store for the owner only, where the system has modes. It
 * refuses a store folder of a different user, and a part of the store that is a symbolic link.
 * The store folder itself can be a link, for example to a larger disk.
 */
const guardStore = (dir: string): void => {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const real = lstatSync(dir).isSymbolicLink() ? realpathSync(dir) : dir;
  const info = statSync(real);
  if (!info.isDirectory()) throw new Error(`the store ${dir} is not a folder`);
  if (
    process.platform !== "win32" &&
    typeof process.getuid === "function" &&
    info.uid !== process.getuid()
  ) {
    throw new Error(`the store ${dir} belongs to a different user: use a folder of your own`);
  }
  for (const part of STORE_PARTS) {
    let link = false;
    try {
      link = lstatSync(join(dir, part)).isSymbolicLink();
    } catch {
      // a part that is not there yet
    }
    if (link)
      throw new Error(
        `${part} in the store ${dir} is a symbolic link: the crawler does not follow it`,
      );
  }
};

/**
 * This function makes a runtime. It is the one place that puts the log, the blob store, the index,
 * the host state, the crawler and the extractors together. The function `openCrawler` uses it.
 * An application that needs the parts uses it too. The runtime and the crawler share one clock.
 *
 * @beta
 */
export const createRuntime = (options: RuntimeOptions): StoreRuntime => {
  const dir = options.dir;
  if (
    dir === undefined &&
    (options.log === undefined || options.blobs === undefined || options.index === undefined)
  ) {
    throw new Error("a runtime needs dir, or a log, a blob store and an index");
  }
  const contact = options.contact;
  if (contact !== undefined && !/^[\t -~]*$/.test(contact)) {
    throw new Error(
      `contact "${contact}" has a character that an HTTP header cannot hold: use printable ASCII`,
    );
  }
  // the extractors first: a recipe that is not valid throws before a file of the store opens
  const extractors = new Extractors();
  for (const [recipe, extractor] of Object.entries(options.extractors ?? {})) {
    extractors.register(recipe, extractor);
  }
  for (const recipe of options.recipes ?? []) registerRecipe(extractors, recipe);
  if (dir !== undefined) guardStore(dir);
  const owned: Array<() => Promise<void> | void> = [];
  const log = options.log ?? new CaptureLog(join(dir!, "captures"));
  const blobs = options.blobs ?? new FileBlobStore(join(dir!, "blobs"));
  let index = options.index;
  if (index === undefined) {
    const made = new DocIndex(join(dir!, "index.sqlite"));
    owned.push(() => made.close());
    index = made;
  }
  let hostState = options.hostState;
  if (hostState === undefined) {
    if (dir === undefined) hostState = new MemoryHostStateStore();
    else {
      const made = new SqliteHostStateStore(join(dir, "hosts.sqlite"));
      owned.push(() => made.close());
      hostState = made;
    }
  }
  const clock = options.clock ?? realClock;
  // the default browser is checked one time: with none, each page gets its note at once
  const renderer =
    options.renderer === false
      ? undefined
      : (options.renderer ?? checkedRenderer(playwrightRenderer()));
  const crawler = new Crawler({
    token: options.token ?? DEFAULT_TOKEN,
    userAgent: options.userAgent ?? defaultUserAgent(contact),
    from: contact !== undefined && isMailbox(contact) ? contact.trim() : undefined,
    log,
    blobs,
    index,
    renderer,
    maxActive: options.maxActive,
    maxRenders: options.maxRenders,
    dispatcher: options.dispatcher,
    egress: options.egress,
    politeness: options.politeness,
    hostState,
    clock,
    random: options.random,
    scope: options.scope,
    scopeRank: options.scopeRank,
    obeyDefaultToken: options.obeyDefaultToken,
    onEvent: options.onEvent,
    signer: options.signer,
    traceparentHosts: options.traceparentHosts,
  });
  let closing: Promise<void> | undefined;
  return {
    crawler,
    index,
    blobs,
    captures: log,
    log,
    extractors,
    hostState,
    now: () => new Date(clock.now()).toISOString(),
    close() {
      closing ??= (async () => {
        // the crawler closes the browser and the log
        await crawler.close();
        for (const close of owned) await close();
      })();
      return closing;
    },
  };
};

/** These options open a crawler on a folder. Only `dir` is necessary. */
export interface OpenOptions extends Omit<RuntimeOptions, "dir" | "log" | "blobs" | "index"> {
  /** This folder keeps the capture log, the response bodies, the search index and the state of each host. */
  readonly dir: string;
  /** These agents get their robots.txt rules applied to each fetch, for example `Claude-User`. */
  readonly onBehalfOf?: readonly string[] | undefined;
  /** This value is the shortest `every` of a watch. The default is `1h`, so a watch cannot hammer a site. */
  readonly watchFloor?: Duration | undefined;
  /**
   * This embedder makes the vectors of hybrid search (`rank: "hybrid"`): `transformersEmbedder`,
   * `ollamaEmbedder` or an embedder of your own. The vectors go into `vectors.sqlite` in the store.
   * Without it, `rank: "hybrid"` throws an error. `close` also closes the embedder.
   */
  readonly embedder?: Embedder | undefined;
}

/** These options control one fetch. */
export interface FetchOptions {
  /** The value `auto` renders a page only when it shows almost nothing without JavaScript. */
  readonly render?: "auto" | "never" | "always" | undefined;
  /**
   * A stored copy younger than this age answers, and the crawler sends no request. The default is
   * `24h`. The value `auto` uses the freshness that the server gave. The value `0s` asks again.
   */
  readonly maxAge?: Duration | undefined;
  /**
   * The crawler keeps this number of bytes of the page at most, after decompression. The default is
   * `maxBytes` of the politeness policy, 5 MiB. A longer page keeps its first part, and the result
   * has `truncated`. The crawler asks again for a stored page that a smaller limit cut. A complete
   * stored page answers with all its bytes.
   *
   * The limit does not apply to a render. The value must be a finite number of 0 or more. A body
   * can use this quantity of memory.
   */
  readonly maxBytes?: number | undefined;
  /** These agents get their robots.txt rules applied to this fetch, in addition to the defaults. */
  readonly onBehalfOf?: readonly string[] | undefined;
  /** When this signal aborts, the crawler stops the fetch and the render. */
  readonly signal?: AbortSignal | undefined;
  /** This label goes into the capture records of this fetch. */
  readonly scope?: string | undefined;
  /** These labels go into the capture records of this fetch. They are not part of the capture ids. */
  readonly labels?: Readonly<Record<string, string>> | undefined;
  /**
   * The value `archive` gives a copy from a public web archive (the Wayback Machine, then Common
   * Crawl) when the site refuses the page or is down. The result then has `archived`. The default is `none`.
   */
  readonly fallback?: "archive" | "none" | undefined;
  /**
   * The value true also gives an archived copy of a page that the current robots.txt of its site
   * disallows for this agent. The default is false: only a stop, an error or a dead host gets a copy.
   */
  readonly archiveDespiteRobots?: boolean | undefined;
}

/** These options control a search. */
export interface FindOptions {
  /** This value is the maximum number of results. The default is 10. */
  readonly limit?: number | undefined;
  /** This value keeps only the documents of one kind, for example `page` or `pdf`. */
  readonly kind?: string | null | undefined;
  /**
   * This value chooses the ranking. The default `exact` ranks each match with BM25. `fast` leaves
   * the common words out of the second part of the search, so a long question is faster (`RankMode`).
   */
  readonly rank?: RankMode | undefined;
}

/**
 * These options control a search of `openCrawler`: the options of `find`, and `rank: "hybrid"`
 * with the options of a hybrid search. The mode `hybrid` needs `OpenOptions.embedder`.
 */
export interface SearchOptions extends Omit<FindOptions, "rank">, HybridFindOptions {
  /** This value chooses the ranking. `hybrid` fuses BM25 with the ranking of the vectors (`SearchRank`). */
  readonly rank?: SearchRank | undefined;
}

/** These options control `rankWithin` of a crawler. */
export interface RankOptions extends HybridOptions {
  /** This value chooses the ranking. The default is `exact`. */
  readonly rank?: SearchRank | undefined;
}

/** A polite crawler fetches each source one time, keeps it, and answers the next questions from the disk. */
export interface PoliteCrawler {
  /**
   * The runtime gives the parts to an application that needs more control.
   *
   * @beta
   */
  readonly runtime: StoreRuntime;
  /** This method fetches a page, reads it and adds it to the index. */
  fetch(url: string, options?: FetchOptions): Promise<PageResult>;
  /**
   * This method searches the stored documents. It sends no request. A held-back document is not
   * in the results. The syntax of the query is the syntax of `parseQuery`.
   */
  find(q: string, options?: FindOptions): Promise<Found[]>;
  /** This method reads a range of characters of one stored document, the current version or the version of one capture. */
  read(doc: string, options?: ReadOptions): Promise<ReadResult>;
  /**
   * This method finds a quote in a stored document. It ignores case, spaces, typographic
   * punctuation and Unicode forms. It tells which capture holds the quote.
   */
  verify(doc: string, quote: string, options?: VerifyOptions): Promise<VerifyResult>;
  /** This method gives the versions of a stored document, the newest first. A held-back version shows no title. */
  versions(doc: string, options?: { readonly limit?: number }): Promise<DocVersion[]>;
  /**
   * This method builds the index again from the capture log and the stored bodies, with no request.
   * When the crawler rebuilt a stale index at open, the first reindex gives the counts of that
   * rebuild, unless a fetch came before it.
   */
  reindex(): Promise<ReindexResult>;
  /** This method closes the browser, the log files and the index. A second close does nothing. */
  close(): Promise<void>;
  // The members after 0.1.1 are optional, so an object of your own that implements 0.1.1 stays correct.
  /**
   * This optional method finds the pages of a site from its sitemaps and its feeds. Each file is a
   * polite fetch with its capture. It keeps the URLs on the site that robots.txt permits, to its
   * limits. `openCrawler` gives it. Over a runtime of your own, use `discoverSite`.
   */
  discover?(site: string, options?: DiscoverOptions): Promise<DiscoverResult>;
  /**
   * This optional method crawls a site from its seeds. It follows the links of each page to a
   * maximum of pages, a maximum depth and a maximum time. A `for await` loop gets each page.
   * `summary` tells why the crawl stopped. `openCrawler` gives it. Over a runtime of your own, use
   * `crawlSite`.
   */
  crawl?(seeds: string | readonly string[], options?: CrawlOptions): CrawlRun;
  /**
   * This optional method compares two versions of a stored document: the lines and the words of
   * the text, and the metadata at its paths. It sends no request. `openCrawler` gives it.
   */
  diff?(doc: string, options?: DiffOptions): Promise<DiffResult>;
  /** This optional list keeps the pages that the crawler checks again on a schedule. `openCrawler` gives it. */
  readonly watch?: WatchList;
  /**
   * This optional method gives the bytes of the body of a capture (the field `capture` of a page),
   * or undefined. It gives undefined for an unknown capture, a capture with no body, and a page that
   * asked not to be AI input. It sends no request. `openCrawler` gives it. Over a runtime of your
   * own, use `captureBody`.
   */
  body?(capture: string): Promise<Uint8Array | undefined>;
  // ── extract ──
  /**
   * This optional method checks the proposed values of fields against a stored document, and it
   * locates each value. It does not make values. It sends no request. `openCrawler` gives it.
   */
  extract?(
    doc: string,
    fields: Readonly<Record<string, FieldClaim>>,
    options?: ExtractOptions,
  ): Promise<ExtractResult>;
  // ── end of extract ──
  // ── hybrid search ──
  /** This optional search ranks with the vectors of an embedder. `openCrawler` gives it when it has an embedder. */
  readonly hybrid?: HybridSearch | undefined;
  /** This optional method gives vectors to the stored documents that have none, within a budget. */
  embed?(options?: EmbedOptions): Promise<EmbedResult>;
  /** This optional method ranks a set of stored documents against a query, the best first. */
  rankWithin?(q: string, docs: readonly string[], options?: RankOptions): Promise<Ranked[]>;
  // ── end of hybrid search ──
}

/** This crawler is the result of `openCrawler` in version 0.1.2: a `PoliteCrawler` with `discover`, `crawl`, `diff`, `watch` and `extract`. */
export interface OpenedCrawler extends PoliteCrawler {
  /** This method finds the pages of a site from its sitemaps and its feeds. */
  discover(site: string, options?: DiscoverOptions): Promise<DiscoverResult>;
  /** This method crawls a site from its seeds, within its limits. A `for await` loop gets each page. */
  crawl(seeds: string | readonly string[], options?: CrawlOptions): CrawlRun;
  /** This method compares two versions of a stored document. It sends no request. */
  diff(doc: string, options?: DiffOptions): Promise<DiffResult>;
  /** This list keeps the pages that the crawler checks again on a schedule, in `watch.sqlite`. */
  readonly watch: WatchList;
  /**
   * This method checks the proposed values of fields against a stored document. Each field gets
   * `verified`, `normalized`, `ambiguous`, `not-found`, `held-back` or `invalid`.
   */
  extract(
    doc: string,
    fields: Readonly<Record<string, FieldClaim>>,
    options?: ExtractOptions,
  ): Promise<ExtractResult>;
}

/**
 * This crawler is the result of `openCrawler`: an `OpenedCrawler` with hybrid search. Its `find`
 * takes `rank: "hybrid"`, and it has `hybrid`, `embed`, `rankWithin` and `body`. `OpenedCrawler` does not
 * change, so an object of your own that implements the `OpenedCrawler` of 0.1.2 stays correct.
 */
export interface HybridCrawler extends OpenedCrawler {
  /** This method searches the stored documents. It also takes `rank: "hybrid"`, when the crawler has an embedder. */
  find(q: string, options?: SearchOptions): Promise<Found[]>;
  /** This method gives the bytes of the body of a capture, or undefined. It sends no request. */
  body(capture: string): Promise<Uint8Array | undefined>;
  /** This list is the watch list of `OpenedCrawler`, with each optional method, for example `reschedule`. */
  readonly watch: Required<WatchList>;
  /** This search ranks with the vectors of the embedder, or it is undefined when the crawler has no embedder. */
  readonly hybrid: HybridSearch | undefined;
  /** This method gives vectors to the stored documents that have none, within a budget. It rejects when the crawler has no embedder. */
  embed(options?: EmbedOptions): Promise<EmbedResult>;
  /**
   * This method ranks a set of stored documents against a query, the best first. The modes
   * `exact` and `fast` are `DocIndex.rankWithin`. The mode `hybrid` needs an embedder.
   */
  rankWithin(q: string, docs: readonly string[], options?: RankOptions): Promise<Ranked[]>;
}

/**
 * This function opens a crawler on a folder. The folder keeps the capture log (`captures/`), the
 * response bodies (`blobs/`), the search index (`index.sqlite`) and the state of each host
 * (`hosts.sqlite`). The index is a projection: `reindex` makes it again from the log and the bodies.
 * At open, `catchUpIndex` rebuilds an index of an earlier version, and gives an index that is
 * behind the log the captures that it missed.
 *
 * Each method gives a promise, and none throws before its promise. After `close`, each method
 * rejects.
 */
export const openCrawler = (options: OpenOptions): HybridCrawler => {
  const floorMs =
    options.watchFloor === undefined ? WATCH_LIMITS.floorMs : durationMs(options.watchFloor);
  const runtime = createRuntime(options);
  let closed = false;
  // the rebuild at open, which the first reindex() gives when no fetch came before it
  let rebuilt: ReindexResult | undefined;
  const ready: Promise<unknown> = existsSync(join(options.dir, "captures"))
    ? catchUpIndex(runtime).then(
        (done) => {
          if (done?.mode === "rebuild") {
            const { mode, ...counts } = done;
            rebuilt = mode === "rebuild" ? counts : undefined;
          }
        },
        () => undefined,
      )
    : Promise.resolve();
  const live = async (): Promise<void> => {
    if (closed) throw new Error("the crawler is closed");
    await ready;
    if (closed) throw new Error("the crawler is closed");
  };
  // the watch list opens at its first use, so a store with no watch has no watch.sqlite
  let watches: WatchStore | undefined;
  const watchStore = async (): Promise<WatchStore> => {
    await live();
    watches ??= new WatchStore(join(options.dir, "watch.sqlite"), { floorMs });
    return watches;
  };
  const clockNow = (): number => Date.parse(runtime.now());
  // ── hybrid search: vectors.sqlite opens at the first hybrid search, as watch.sqlite does ──
  const embedder = options.embedder;
  let vectors: VectorStore | undefined;
  let search: HybridSearch | undefined;
  const hybridSearch = async (): Promise<HybridSearch> => {
    await live();
    if (embedder === undefined) throw new Error(NO_EMBEDDER);
    vectors ??= new VectorStore(join(options.dir, "vectors.sqlite"));
    search ??= createHybridSearch(runtime, { embedder, store: vectors });
    return search;
  };
  const hybrid: HybridSearch | undefined =
    embedder === undefined
      ? undefined
      : {
          embedder,
          find: async (q, findOptions) => (await hybridSearch()).find(q, findOptions),
          rankWithin: async (q, docs, rankOptions) =>
            (await hybridSearch()).rankWithin(q, docs, rankOptions),
          embed: async (embedOptions) => (await hybridSearch()).embed(embedOptions),
        };
  // ── end of hybrid search ──
  let closing: Promise<void> | undefined;
  const watch: Required<WatchList> = {
    async add(url, watchOptions = {}) {
      return (await watchStore()).add(url, watchOptions, clockNow());
    },
    async remove(url) {
      return (await watchStore()).remove(url);
    },
    async list() {
      return (await watchStore()).list(clockNow());
    },
    async reschedule(url, rescheduleOptions) {
      return (await watchStore()).reschedule(url, rescheduleOptions, clockNow());
    },
    run(runOptions = {}) {
      return runWatch(runtime, watchStore, {
        ...runOptions,
        onBehalfOf: options.onBehalfOf,
        ready: () => {
          rebuilt = undefined;
          return Promise.resolve();
        },
      });
    },
  };
  return {
    runtime,
    async fetch(url, fetchOptions = {}) {
      await live();
      rebuilt = undefined;
      const maxAge = fetchOptions.maxAge ?? "24h";
      return fetchPage(runtime, url, {
        render: fetchOptions.render ?? "auto",
        maxAgeMs: maxAge === "auto" ? "auto" : durationMs(maxAge),
        maxBytes: fetchOptions.maxBytes,
        onBehalfOf: [...(options.onBehalfOf ?? []), ...(fetchOptions.onBehalfOf ?? [])],
        signal: fetchOptions.signal,
        scope: fetchOptions.scope,
        labels: fetchOptions.labels,
        fallback: fetchOptions.fallback,
        archiveDespiteRobots: fetchOptions.archiveDespiteRobots,
      });
    },
    async body(capture) {
      await live();
      return captureBody(runtime, capture);
    },
    async find(q, findOptions = {}) {
      await live();
      const { rank, ...rest } = findOptions;
      if (rank === "hybrid") return (await hybridSearch()).find(q, rest);
      return findDocuments(runtime, q, { ...rest, ...(rank === undefined ? {} : { rank }) });
    },
    hybrid,
    async embed(embedOptions = {}) {
      return (await hybridSearch()).embed(embedOptions);
    },
    async rankWithin(q, docs, rankOptions = {}) {
      await live();
      const { rank, ...rest } = rankOptions;
      if (rank === "hybrid") return (await hybridSearch()).rankWithin(q, docs, rest);
      return runtime.index.rankWithin(q, docs, rank === undefined ? {} : { rank });
    },
    async read(id, readOptions = {}) {
      await live();
      return readDocument(runtime, id, readOptions);
    },
    async verify(id, quote, verifyOptions = {}) {
      await live();
      return verifyQuote(runtime, id, quote, verifyOptions);
    },
    // ── extract ──
    async extract(id, fields, extractOptions = {}) {
      await live();
      return extractDocument(runtime, id, fields, extractOptions);
    },
    // ── end of extract ──
    async versions(id, versionOptions = {}) {
      await live();
      // a held-back version shows no title, as a read of its capture does
      const held = runtime.index.get(id)?.ai_input === "no";
      return runtime.index
        .versions(id, versionOptions)
        .map((version) =>
          held || version.ai_input === "no" ? { ...version, title: "" } : version,
        );
    },
    async discover(site, discoverOptions = {}) {
      await live();
      rebuilt = undefined;
      return discoverSite(runtime, site, {
        ...discoverOptions,
        onBehalfOf: [...(options.onBehalfOf ?? []), ...(discoverOptions.onBehalfOf ?? [])],
      });
    },
    crawl(seeds, crawlOptions = {}) {
      return crawlSite(runtime, seeds, {
        ...crawlOptions,
        onBehalfOf: [...(options.onBehalfOf ?? []), ...(crawlOptions.onBehalfOf ?? [])],
        ready: async () => {
          await live();
          rebuilt = undefined;
        },
      });
    },
    async reindex() {
      await live();
      // the index that the open rebuilt is the index that a second replay of the log makes
      const done = rebuilt;
      rebuilt = undefined;
      return done ?? reindex(runtime);
    },
    async diff(id, diffOptions = {}) {
      await live();
      return diffDocument(runtime, id, diffOptions);
    },
    watch,
    close() {
      closed = true;
      // a second close gives the first one: the embedder closes one time
      closing ??= (async () => {
        await ready;
        await runtime.close();
        watches?.close();
        vectors?.close();
        await embedder?.close?.();
      })();
      return closing;
    },
  };
};
