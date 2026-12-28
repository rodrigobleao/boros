import { describe, expect, it } from "vitest";
import { historyOfBodies } from "../../testing/stored.ts";
import { madeBy } from "../who-ran.ts";

const runOf = (step: number, route: { readonly runtime: string; readonly model?: string }) => ({
  type: "RunStarted",
  step,
  attempt: 1,
  route,
});

describe("who carried out the last run of a step", () => {
  it("is found among the runs of that step alone, and is a runtime alone when its route names no model", () => {
    const history = historyOfBodies("stream-1", [
      [1, runOf(0, { runtime: "fake", model: "the-first" })],
      [2, runOf(0, { runtime: "fake" })],
      [3, runOf(1, { runtime: "fake", model: "the-next" })],
    ]);
    expect(madeBy(history, 0)).toBe("fake");
    expect(madeBy(history, 1)).toBe("fake/the-next");
  });

  it("is nobody for a step that no run was started for", () => {
    expect(madeBy(historyOfBodies("stream-1", [[1, runOf(0, { runtime: "fake" })]]), 1)).toBeUndefined();
  });
});
