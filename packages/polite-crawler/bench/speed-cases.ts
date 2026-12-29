/**
 * The cases of the speed gate of this package: the work of the host schedule for each request. Each case loads the source from a
 * checkout, so one script times the base commit and the head. The inputs have seeds, so each child gets the same values.
 *
 * The harness times functions with no promise. Thus the cases call the store of the schedule and the pure functions around it,
 * which `HostScheduler.run` calls for each request. They do not time the promises of `run`.
 */
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { SpeedArm, SpeedCase } from "@mark1russell7/rigor-bench/speed-gate";
import { canonicalJson, random, sha256Hex } from "@mark1russell7/rigor-generators";
import type { HostStateStore } from "../src/politeness.ts";
import type { OutcomeFacts } from "../src/reaction.ts";

type Politeness = typeof import("../src/politeness.ts");
type Reaction = typeof import("../src/reaction.ts");
type Robots = typeof import("../src/robots.ts");

/** The folder of the package in a checkout of the repository. */
const FOLDER = join("packages", "polite-crawler");

/** This function loads a module of the package from its folder in a checkout. */
const load = async <T>(folder: string, file: string): Promise<T> =>
  (await import(pathToFileURL(join(folder, "src", file)).href)) as T;

/** This function gives the arm of a call. The hash is the hash of the result, so two children of one arm must give the same result. */
const armOf = (run: () => unknown): SpeedArm => ({
  run,
  hash: sha256Hex(canonicalJson(run())),
});

/** One request of the schedule: its host, its time and what the host did with it. */
export interface Request {
  readonly host: string;
  readonly at: number;
  readonly elapsedMs: number;
  readonly facts: OutcomeFacts;
}

const START = Date.UTC(2026, 11, 29);

/** These are the outcomes by share: most requests succeed, and each fifth request has a fault. */
const OUTCOMES: readonly OutcomeFacts[] = [
  ...Array.from({ length: 16 }, (): OutcomeFacts => ({ outcome: "ok", status: 200 })),
  { outcome: "rate-limited", status: 429 },
  { outcome: "rate-limited", status: 429, retryAfterMs: 20_000 },
  { outcome: "error", status: 500 },
  { outcome: "blocked", status: 403 },
];

/** This function gives `count` seeded requests on `hosts` hosts. The time goes 100 milliseconds up at each request. */
export const requestsOf = (count: number, hosts: number): Request[] => {
  const r = random("polite-crawler/speed/requests");
  return Array.from({ length: count }, (_, i) => ({
    host: `h${String(r.int(0, hosts - 1))}.example.org`,
    at: START + i * 100,
    elapsedMs: r.int(20, 4000),
    facts: r.pick(OUTCOMES),
  }));
};

/** This function gives a seeded robots.txt with `rules` rules, half of them for the token `examplebot`. */
export const robotsOf = (rules: number): string => {
  const r = random("polite-crawler/speed/robots");
  const rule = (i: number): string =>
    `${r.int(0, 3) === 0 ? "Allow" : "Disallow"}: /${r.pick(["shop", "blog", "api", "search"])}/${String(i)}${r.pick(["", "/*", "*.pdf$", "/*/print"])}`;
  const group = (agent: string, from: number): string =>
    [
      `User-agent: ${agent}`,
      "Crawl-delay: 2",
      ...Array.from({ length: rules / 2 }, (_, i) => rule(from + i)),
    ].join("\n");
  return `${group("*", 0)}\n\n${group("ExampleBot", rules / 2)}\n`;
};

/** This function gives `count` seeded paths. Some of them match a rule of `robotsOf`. */
const pathsOf = (count: number, rules: number): string[] => {
  const r = random("polite-crawler/speed/paths");
  return Array.from(
    { length: count },
    () =>
      `/${r.pick(["shop", "blog", "api", "search", "news"])}/${String(r.int(0, rules))}${r.pick(["", "/a/print", "/item.pdf", "/caf\u00e9?q=1"])}`,
  );
};

/** This function gives the schedule of the requests: the pace, the counts and the stops, as the crawler calculates them. */
const schedule = (
  store: HostStateStore,
  politeness: Politeness,
  reaction: Reaction,
  requests: readonly Request[],
): Record<string, number> => {
  const policy = politeness.DEFAULT_POLICY;
  const sum = { sent: 0, waited: 0, refused: 0, restMs: 0 };
  for (const { host, at, elapsedMs, facts } of requests) {
    if (store.stopped(host, at) !== undefined) {
      sum.refused += 1;
      continue;
    }
    const wait = store.reserve(host, at, 300_000);
    if (wait > 0) {
      sum.waited += wait;
      continue;
    }
    const counts = store.record(host, reaction.outcomeResult(facts));
    const { ms: restMs } = politeness.restAfter(policy, { kind: "page", elapsedMs });
    const answer = reaction.reactToOutcome(facts, counts, {
      policy,
      now: at,
      restMs,
      random: () => 0.5,
    });
    if (answer.stop !== undefined) store.stop(host, answer.stop.until, answer.stop.reason);
    store.release(host, at + answer.restMs);
    sum.sent += 1;
    sum.restMs += answer.restMs;
  }
  return sum;
};

/** The cases by id, from the folder of the package. The tests use this form, because a mutation run copies only that folder. */
export const PACKAGE_CASES: Readonly<Record<string, SpeedCase>> = {
  "schedule 5000 requests on 1000 hosts": async (folder) => {
    const politeness = await load<Politeness>(folder, "politeness.ts");
    const reaction = await load<Reaction>(folder, "reaction.ts");
    const requests = requestsOf(5000, 1000);
    return armOf(() =>
      schedule(new politeness.MemoryHostStateStore(), politeness, reaction, requests),
    );
  },
  "schedule 5000 requests in a store that is full": async (folder) => {
    const politeness = await load<Politeness>(folder, "politeness.ts");
    const reaction = await load<Reaction>(folder, "reaction.ts");
    const requests = requestsOf(5000, 4000);
    return armOf(() =>
      schedule(new politeness.MemoryHostStateStore(200), politeness, reaction, requests),
    );
  },
  "find the policy of 2000 hosts": async (folder) => {
    const { policyFor } = await load<Politeness>(folder, "politeness.ts");
    const hosts = Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => [
        `${i % 2 === 0 ? "*." : ""}h${String(i)}.example.org`,
        { pageIntervalMs: 1000 * (i + 1) },
      ]),
    );
    const names = requestsOf(2000, 20).map(({ host }) => host);
    return armOf(() => names.map((host) => policyFor({ hosts }, host).pageIntervalMs));
  },
  "decide 300 paths against a robots.txt of 200 rules": async (folder) => {
    const { decide, parseRobots } = await load<Robots>(folder, "robots.ts");
    const text = robotsOf(200);
    const paths = pathsOf(300, 200);
    return armOf(() => {
      const robots = parseRobots(text);
      return paths.map((path) => decide(robots, ["ExampleBot"], path).allowed);
    });
  },
};

/** The cases by id. Each case takes the root of a checkout of the repository. */
export const CASES: Readonly<Record<string, SpeedCase>> = Object.fromEntries(
  Object.entries(PACKAGE_CASES).map(([id, make]): [string, SpeedCase] => [
    id,
    (root) => make(join(root, FOLDER)),
  ]),
);
