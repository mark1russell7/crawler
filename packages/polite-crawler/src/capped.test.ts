import { describe, expect, it } from "vitest";
import { cappedBytes } from "./capped.ts";

describe("cappedBytes", () => {
  it("keeps each chunk up to the maximum, and gives them as one new array", () => {
    const kept = cappedBytes(5);
    const first = new Uint8Array([1, 2]);
    expect([kept.add(first), kept.add(new Uint8Array([3, 4, 5]))]).toEqual([true, true]);
    expect(kept.size).toBe(5);
    const bytes = kept.bytes();
    expect(bytes).toEqual(new Uint8Array([1, 2, 3, 4, 5]));
    first[0] = 9;
    expect(bytes[0]).toBe(1);
  });

  it("keeps the first part of the chunk that crosses the maximum, and gives false", () => {
    const kept = cappedBytes(3);
    expect(kept.add(new Uint8Array([1, 2]))).toBe(true);
    expect(kept.add(new Uint8Array([3, 4]))).toBe(false);
    expect(kept.size).toBe(3);
    expect(kept.add(new Uint8Array([5]))).toBe(false);
    expect(kept.bytes()).toEqual(new Uint8Array([1, 2, 3]));
    expect(cappedBytes(2).bytes()).toEqual(new Uint8Array(0));
  });
});
