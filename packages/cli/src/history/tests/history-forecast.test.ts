import { describe, expect, it } from "vitest";
import { CONSUMED, listed, USAGE } from "../../testing/stored-events.ts";
import { historyLines } from "../history.ts";

const STEPS = [
  { title: "Add the model", instructions: "do it" },
  { title: "Add the page", instructions: "do it" },
];
const planned = { type: "StreamPlanned", intent: "Add books", plan: STEPS };
const replanned = { type: "StreamReplanned", step: 1, steps: STEPS, assumptions: [], usage: USAGE };

const LIKE = { costMicroUsd: 12_345_678, basis: "like_streams", streams: 7 };
const ALL = { costMicroUsd: 27_350_000, basis: "all_streams", streams: 3 };
const ALL_OF_ONE = { ...ALL, streams: 1 };
const POLICY = { costMicroUsd: 80_000_000, basis: "policy", streams: 0 };

describe("the forecast of a stream in its history, in dollars and with what it rests on", () => {
  it.each([
    [
      "a plan that rests on like streams",
      { ...planned, forecast: LIKE },
      "stream planned in 2 steps by ana, forecast $12.35 for the whole stream from 7 merged streams of as many steps: Add books",
    ],
    [
      "a plan that rests on all merged streams, with the tier that its request names",
      { ...planned, autonomy: "T3", forecast: ALL },
      "stream planned in 2 steps by ana, autonomy T3, forecast $27.35 for the whole stream from 3 merged streams, scaled by steps: Add books",
    ],
    [
      "a plan that boros made, which rests on the policy",
      { ...planned, usage: USAGE, forecast: POLICY },
      `stream planned in 2 steps, forecast $80.00 for the whole stream from the budget of the policy: Add books${CONSUMED}`,
    ],
    [
      "a new plan of what is left",
      { ...replanned, forecast: ALL_OF_ONE },
      `stream planned again from step 2 in 2 steps, forecast $27.35 for the whole stream from 1 merged stream, scaled by steps: Add the model; Add the page${CONSUMED}`,
    ],
    ["a plan written before plans had a forecast", planned, "stream planned in 2 steps by ana: Add books"],
  ])("is on the line of %s", (_what, body, line) => {
    expect(historyLines(listed([body]))).toEqual([`2023-11-14T22:14:20.000Z  ${line}`]);
  });
});
