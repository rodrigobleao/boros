import { describe, expect, it } from "vitest";
import { BOARD_SAMPLE_MS, boardSamples } from "./board-samples";

const MIN = BOARD_SAMPLE_MS;
const from = Date.parse("2026-12-13T00:00:00.000Z");
const to = from + 10 * MIN;

describe("boardSamples", () => {
  it("samples each minute of the window with the last listing at that minute", () => {
    const samples = boardSamples(
      { projects: ["p"], listings: new Map([["p", [from - MIN, from + 3 * MIN + 1]]]), basked: new Map() },
      { from, to: from + 4 * MIN },
    );
    expect(samples).toEqual([
      { project: "p", at: from, listedAt: from - MIN },
      { project: "p", at: from + MIN, listedAt: from - MIN },
      { project: "p", at: from + 2 * MIN, listedAt: from - MIN },
      { project: "p", at: from + 3 * MIN, listedAt: from - MIN },
      { project: "p", at: from + 4 * MIN, listedAt: from + 3 * MIN + 1 },
    ]);
  });

  it("takes no sample before a project's first recorded listing", () => {
    const samples = boardSamples(
      { projects: ["p", "q"], listings: new Map([["p", [from + 8 * MIN]]]), basked: new Map() },
      { from, to },
    );
    expect(samples.map((s) => [s.project, s.at])).toEqual([
      ["p", from + 8 * MIN],
      ["p", from + 9 * MIN],
      ["p", from + 10 * MIN],
    ]);
  });

  it("takes no sample while the project is basked", () => {
    const samples = boardSamples(
      {
        projects: ["p"],
        listings: new Map([["p", [from - MIN]]]),
        basked: new Map([["p", [{ from: from + MIN, to: from + 9 * MIN }]]]),
      },
      { from, to },
    );
    expect(samples.map((s) => s.at)).toEqual([from, from + 9 * MIN, from + 10 * MIN]);
  });
});
