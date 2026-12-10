import { describe, expect, it } from "vitest";
import { DEFAULT_RUN_MINUTES, endsBy, estimateMinutes, p80, type RunSample } from "./estimate";

const runs = (type: string, risk: string, ...minutes: number[]): RunSample[] =>
  minutes.map((m) => ({ type, risk, minutes: m }));

describe("run estimates (FIX-75)", () => {
  it("takes the 80th percentile by nearest rank", () => {
    expect(p80([10, 20, 30, 40, 50])).toBe(40);
    expect(p80([7])).toBe(7);
  });

  it("uses past runs of the same type and risk first", () => {
    const history = [...runs("fix", "low", 5, 6, 8), ...runs("fix", "high", 90, 90, 90)];
    expect(estimateMinutes({ type: "fix", risk: "low" }, history)).toBe(8);
  });

  it("falls back to the same type, then the whole project, when a group has too few runs", () => {
    const history = [...runs("fix", "high", 10, 12, 14), ...runs("feat", "low", 40, 50)];
    expect(estimateMinutes({ type: "fix", risk: "low" }, history)).toBe(14);
    expect(estimateMinutes({ type: "chore", risk: "low" }, history)).toBe(40);
  });

  it("assumes the conservative default without history", () => {
    expect(estimateMinutes({ type: "fix", risk: "low" }, runs("fix", "low", 1, 2))).toBe(DEFAULT_RUN_MINUTES);
  });

  it("expects a run to end by the deadline only when its estimated end lies between now and then", () => {
    const min = 60_000;
    expect(endsBy(0, 10, 5 * min, 30 * min)).toBe(true);
    expect(endsBy(0, 40, 5 * min, 30 * min)).toBe(false);
    // Already past its estimate: nothing says when it ends.
    expect(endsBy(0, 10, 15 * min, 30 * min)).toBe(false);
  });
});
