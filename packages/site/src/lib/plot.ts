/**
 * The places of the marks of each figure on this site. The scale is the axis of
 * `@mark1russell7/visuals`, so a figure has no scale of its own. The figures draw their marks as HTML
 * and SVG, with the styles of this site. Each place is a share of the figure in percent.
 */
import { axisPart, tightAxis, type ChartAxis } from "@mark1russell7/visuals/charts/core";

export type { ChartAxis };

/**
 * This function gives a linear axis from `min` to `max`. The axis has `count` ticks or nearly that
 * count, and each step is 1, 2 or 5 times a power of ten.
 */
export const linearAxis = (min: number, max: number, count?: number): ChartAxis =>
  tightAxis(min, max, count);

/**
 * This function gives a log axis from `min` to `max`. The two limits are more than 0. The axis has no
 * ticks: `logTicks` of `lib/eval-a.ts` gives the ticks of a log chart.
 */
export const logAxis = (min: number, max: number): ChartAxis => ({
  ...tightAxis(min, max),
  ticks: [],
  log: 0,
});

/** This function gives the place of a value on an axis as a share, from 0 to 1. A value outside the axis has a place outside it. */
export const shareOn = (axis: ChartAxis, value: number): number => axisPart(axis, value);

/** This function gives the place of a value on an axis in percent. A value outside the axis has a place outside it. */
export const placeOn = (axis: ChartAxis, value: number): number => shareOn(axis, value) * 100;

/** This function gives the place of a value on an axis. A value outside the axis gets the place of the near end. */
export const heldPlace = (axis: ChartAxis, value: number): number =>
  placeOn(axis, Math.max(axis.min, Math.min(axis.max, value)));

/** This function gives the held place of a value with two decimals or fewer. */
export const shortPlace = (axis: ChartAxis, value: number): number =>
  Math.round(heldPlace(axis, value) * 100) / 100;

/** This function writes a place as a CSS length: `12.5%`. */
export const cssPlace = (place: number): string => `${String(place)}%`;

/**
 * This function gives the CSS place of a time on a strip from `start` to `end`, with three decimals.
 * For the width of a bar, the strip starts at 0 and the input is the duration.
 */
export const timeStrip = (start: number, end: number): ((ms: number) => string) => {
  const axis = linearAxis(start, end);
  return (ms) => `${heldPlace(axis, ms).toFixed(3)}%`;
};
