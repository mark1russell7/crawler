import { readFileSync, readdirSync } from "node:fs";
import { mulberry32 } from "@mark1russell7/rigor-generators";
import { describe, expect, it } from "vitest";
import {
  cssPlace,
  heldPlace,
  linearAxis,
  logAxis,
  placeOn,
  shareOn,
  shortPlace,
  timeStrip,
} from "./plot.ts";

/** The formulas that the figures had before the axis of `@mark1russell7/visuals`. */
const held = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));
const two = (place: number): number => Math.round(place * 100) / 100;
const linearFormula = (value: number, max: number): number =>
  two((held(value, 0, max) / max) * 100);
const logFormula = (value: number, min: number, max: number): number => {
  const low = Math.log10(min);
  const span = Math.log10(max) - low;
  return two(((Math.log10(held(value, min, max)) - low) / span) * 100);
};
const stripFormula = (ms: number, span: number): string =>
  `${((held(ms, 0, span) / span) * 100).toFixed(3)}%`;

describe("the places on an axis", () => {
  it("places a value on a linear axis and holds a value outside it", () => {
    const axis = linearAxis(0, 0.125, 7);
    expect([0, 0.0625, 0.2, -1].map((value) => shortPlace(axis, value))).toEqual([0, 50, 100, 0]);
    expect(axis.ticks).toEqual([0, 0.02, 0.04, 0.06, 0.08, 0.1, 0.12]);
    expect(placeOn(axis, 0.25)).toBe(200);
    expect(heldPlace(axis, 0.25)).toBe(100);
    expect(shareOn(axis, 0.0625)).toBe(0.5);
  });

  it("places a value on a log axis and holds a value outside it", () => {
    const axis = logAxis(100, 100_000);
    expect([100, 10_000, 100_000, 10, 0].map((value) => shortPlace(axis, value))).toEqual([
      0, 66.67, 100, 0, 0,
    ]);
    expect(axis.ticks).toEqual([]);
  });

  it("puts the one value of an axis with no length in the middle", () => {
    expect(placeOn(linearAxis(7, 7), 7)).toBe(50);
  });

  it("writes a place for CSS", () => {
    expect(cssPlace(12.5)).toBe("12.5%");
    const strip = timeStrip(1000, 5000);
    expect([0, 1000, 2500, 5000, 9000].map(strip)).toEqual([
      "0.000%",
      "0.000%",
      "37.500%",
      "100.000%",
      "100.000%",
    ]);
  });

  it("gives the text of the earlier formulas for 5,000 seeded values of each axis", () => {
    const random = mulberry32(20_261_229);
    const usd = linearAxis(0, 0.125, 7);
    const claims = logAxis(400, 200_000);
    const totals = logAxis(500, 1_000_000);
    const strip = timeStrip(0, 12_600_000);
    for (let round = 0; round < 5000; round++) {
      const cost = random() * 0.15 - 0.01;
      const count = Math.round(10 ** (2 + 4.5 * random()));
      const ms = Math.round(random() * 14_000_000) - 100_000;
      expect(shortPlace(usd, cost)).toBe(linearFormula(cost, 0.125));
      expect(shortPlace(claims, count)).toBe(logFormula(count, 400, 200_000));
      expect(shortPlace(totals, count)).toBe(logFormula(count, 500, 1_000_000));
      expect(strip(ms)).toBe(stripFormula(ms, 12_600_000));
    }
  });
});

/** The arithmetic of a scale: a share in percent, in each order and spacing, or a logarithm. */
const OWN_SCALE = /\*\s*100\b|\b100\s*\*|Math\.log/;

describe("the figures of this site", () => {
  it("have no scale of their own: each place comes from lib/plot.ts", () => {
    const folder = new URL("../components/", import.meta.url);
    const files = readdirSync(folder).filter(
      (name) => /\.(tsx|astro)$/.test(name) && !name.includes(".test."),
    );
    expect(files.length).toBeGreaterThan(20);
    for (const line of ["(v / max) * 100", "(100 * v) / max", "v/max*100", "Math.log10(v)"])
      expect(line).toMatch(OWN_SCALE);
    const found = files.flatMap((name) =>
      readFileSync(new URL(name, folder), "utf8")
        .split("\n")
        .flatMap((line, at) =>
          OWN_SCALE.test(line) ? [`${name}:${String(at + 1)} ${line.trim()}`] : [],
        ),
    );
    expect(found).toEqual([]);
  });
});
