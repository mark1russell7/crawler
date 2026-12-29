/**
 * The places that the figures draw, for fixed data. The components of commit `1aeaba73`, with their own
 * scales, wrote the first snapshot. So a change of the scale that moves a mark fails here. The fixed
 * data keep a new run of the study or of an eval out of this test.
 */
import { renderToString } from "preact-render-to-string";
import { describe, expect, it, vi } from "vitest";
import type { StudyRun } from "../lib/runs.ts";
import { TREND_AGENTS, trendOf } from "../lib/runs.ts";
import type { AgentRow } from "../lib/study.ts";
import { ClaimCosts, SessionCosts } from "./EvalCharts.tsx";
import DaemonTicks from "./DaemonTicks.tsx";
import LiveCrawl from "./LiveCrawl.tsx";
import PaceTimeline from "./PaceTimeline.tsx";
import { CompanyChart, RefusalChart } from "./RobotsStudy.tsx";
import SiteVisit from "./SiteVisit.tsx";
import { TrendChart } from "./StudyTrend.tsx";
import { BuildersChart, ProgressChart } from "./SurveyCharts.tsx";
import { WeekChart } from "./WeekChart.tsx";

vi.mock("../data/eval-a.json", () => {
  const claim = (id: string, polite: number, markdown: number, text: number): object => ({
    id,
    source: "rfc",
    url: `https://site.example/${id}`,
    page: id,
    question: `What does ${id} state?`,
    rank: 1,
    window: "quote",
    fetch: 260,
    find: polite - 1300,
    read: 740,
    verify: 300,
    polite,
    paged: 2 * polite,
    markdown,
    text,
  });
  const total = { median: 1, total: 1 };
  return {
    default: {
      run: 1,
      started: "2026-12-02T02:50:41Z",
      date: "2026-12-02",
      commit: "2a2007d",
      package: "polite-crawler 0.8.1",
      tokenizer: "cl100k_base",
      window: 2000,
      toolDefinitions: 5993,
      claims: [
        claim("short", 3622, 431, 380),
        claim("middle", 3566, 7935, 5679),
        claim("long", 4710, 161_837, 90_211),
        claim("huge", 3901, 250_000, 199_999),
        ...Array.from({ length: 20 }, (_, at) =>
          claim(`more-${String(at)}`, 3500 + 60 * at, 900 + 2500 * at, 700 + 1700 * at),
        ),
      ],
      summary: { polite: total, paged: total, markdown: total, text: total, ratio: {} },
    },
  };
});

/** This function gives each drawn element with its place: a style, the points of a line or a path. */
const drawn = (html: string): string =>
  [...html.matchAll(/<(\w+)([^>]*)>/g)]
    .flatMap(([, tag = "", rest = ""]) => {
      const part = (name: string): string | undefined =>
        new RegExp(` ${name}="([^"]*)"`).exec(rest)?.[1];
      const place = [part("style"), part("points"), part("d")].filter((one) => one !== undefined);
      return place.length === 0 ? [] : [`${tag}.${part("class") ?? ""} | ${place.join(" | ")}`];
    })
    .join("\n");

const SHARES = [18.6, 13.4, 7.1, 21.9, 6.8, 13.1];
const runOn = (day: string, factor: number): StudyRun => ({
  version: day,
  doi: null,
  fetched: { from: `${day}T06:00:00.000Z`, to: `${day}T07:00:00.000Z` },
  list: { id: "X", date: day, size: 1000 },
  answered: 553,
  states: { file: 500, none: 53, blocked: 300, unreachable: 147 },
  agents: TREND_AGENTS.map((token, index) => ({
    token,
    refused: 1,
    byName: 1,
    byStar: 0,
    welcomed: 0,
    share: Math.round((SHARES[index] ?? 0) * factor * 10) / 10,
  })),
});
const row = (token: string, role: AgentRow["role"], byName: number, byStar: number): AgentRow => ({
  token,
  owner: "A company",
  role,
  byName,
  byStar,
  welcomed: 3,
  refused: byName + byStar,
  share: Math.round(((byName + byStar) / 553) * 1000) / 10,
  fileShare: 1,
});
const ROWS = [
  row("GPTBot", "training", 81, 22),
  row("CCBot", "training", 99, 22),
  row("OAI-SearchBot", "search", 17, 22),
  row("ChatGPT-User", "user", 16, 23),
];

describe("the places that the figures draw", () => {
  it("are the same for the trend of one run and of four runs", () => {
    const one = trendOf({ runs: [runOn("2026-10-12", 1)] });
    const four = trendOf({
      runs: [
        runOn("2026-09-02", 0.8),
        runOn("2026-10-12", 1),
        runOn("2026-11-02", 1.4),
        runOn("2026-12-02", 1.13),
      ],
    });
    expect(drawn(renderToString(<TrendChart trend={one} />))).toMatchSnapshot("one run");
    expect(drawn(renderToString(<TrendChart trend={four} />))).toMatchSnapshot("four runs");
  });

  it("are the same for the bars and the dots of the study", () => {
    const refusal = <RefusalChart rows={ROWS} answered={553} files={500} />;
    const companies = [{ owner: "A company", agents: ROWS }];
    expect(drawn(renderToString(refusal))).toMatchSnapshot("bars");
    expect(drawn(renderToString(<CompanyChart companies={companies} />))).toMatchSnapshot("dots");
  });

  it("are the same for the week of a venue", () => {
    const week = {
      mon: [["09:00", "17:30"]],
      tue: [],
      wed: [
        ["04:20", "11:00"],
        ["17:00", "02:10"],
      ],
      sun: [["12:15", "23:59"]],
    } as const;
    expect(drawn(renderToString(<WeekChart week={week} />))).toMatchSnapshot();
  });

  it("are the same for the two charts of token counts, on a log axis", () => {
    expect(drawn(renderToString(<ClaimCosts />))).toMatchSnapshot("claims");
    expect(drawn(renderToString(<SessionCosts />))).toMatchSnapshot("session");
  });

  it("are the same for the survey", () => {
    expect(drawn(renderToString(<BuildersChart />))).toMatchSnapshot("builders");
    expect(drawn(renderToString(<ProgressChart />))).toMatchSnapshot("progress");
  });

  it("are the same for the first picture of each simulation", () => {
    expect(drawn(renderToString(<PaceTimeline />))).toMatchSnapshot("pace");
    expect(drawn(renderToString(<DaemonTicks />))).toMatchSnapshot("daemon");
    expect(drawn(renderToString(<LiveCrawl />))).toMatchSnapshot("live");
    expect(drawn(renderToString(<SiteVisit />))).toMatchSnapshot("visit");
  });
});
