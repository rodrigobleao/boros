import { describe, expect, it } from "vitest";
import { findCulprit } from "./bisect";

/** A test that is red whenever the cards include one of `bad`, recording each run. */
function tester(bad: string[]) {
  const runs: string[][] = [];
  const test = async (cards: string[]) => {
    runs.push(cards);
    return !cards.some((c) => bad.includes(c));
  };
  return { runs, test };
}

describe("finding the culprit of a red batch", () => {
  it("blames a batch of one without testing it again", async () => {
    const t = tester(["A"]);
    expect(await findCulprit(["A"], t.test)).toEqual({ culprit: "A", green: [], after: [] });
    expect(t.runs).toEqual([]);
  });

  it("finds the culprit by halving, keeping the green cards ahead of it", async () => {
    const t = tester(["F"]);
    const found = await findCulprit(["A", "B", "C", "D", "E", "F", "G", "H"], t.test);
    expect(found).toEqual({ culprit: "F", green: ["A", "B", "C", "D", "E"], after: ["G", "H"] });
    expect(t.runs.length).toBeLessThanOrEqual(3);
  });

  it("blames the first culprit when two cards are red", async () => {
    const t = tester(["B", "D"]);
    const found = await findCulprit(["A", "B", "C", "D"], t.test);
    expect(found?.culprit).toBe("B");
    expect(found?.green).toEqual(["A"]);
    expect(found?.after).toEqual(["C", "D"]);
  });

  it("blames the last card when only the whole batch is red", async () => {
    const t = tester([]);
    expect((await findCulprit(["A", "B", "C"], t.test))?.culprit).toBe("C");
  });

  it("finds nothing in an empty batch", async () => {
    expect(await findCulprit([], tester([]).test)).toBeNull();
  });
});
