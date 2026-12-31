import { describe, expect, it } from "vitest";
import { fittedInterviewAnswerFrom, givenInterviewAnswer } from "../../testing/interviews.ts";
import { guessCostOfUnits, MIN_MERGED_STREAMS_TO_GUESS_COST } from "../interview-cost.ts";

const { units: ONE_UNIT } = fittedInterviewAnswerFrom(givenInterviewAnswer());
const THREE_UNITS = [...ONE_UNIT, ...ONE_UNIT, ...ONE_UNIT];

const mergedAtCosts = (...costs: number[]) => costs.map((costMicroUsd) => ({ costMicroUsd }));

describe("what the units of an answer are expected to cost", () => {
  it("is the median cost of a merged stream for each unit, once five have merged", () => {
    expect(MIN_MERGED_STREAMS_TO_GUESS_COST).toBe(5);
    expect(guessCostOfUnits(THREE_UNITS, mergedAtCosts(900, 100, 300, 200, 50))).toEqual({
      costMicroUsd: 600,
      mergedStreams: 5,
    });
  });

  it("is not said with four merged streams, or with none", () => {
    expect(guessCostOfUnits(THREE_UNITS, mergedAtCosts(900, 100, 300, 200))).toBeUndefined();
    expect(guessCostOfUnits(THREE_UNITS, [])).toBeUndefined();
  });

  it("stands between the two in the middle of an even count, as a whole number", () => {
    const six = mergedAtCosts(1, 2, 100, 103, 900, 901);
    expect(guessCostOfUnits(ONE_UNIT, six)).toEqual({ costMicroUsd: 102, mergedStreams: 6 });
    expect(guessCostOfUnits(THREE_UNITS, six)).toEqual({ costMicroUsd: 305, mergedStreams: 6 });
  });

  it("is not said of an answer with no unit", () => {
    expect(guessCostOfUnits([], mergedAtCosts(1, 2, 3, 4, 5))).toBeUndefined();
  });
});
