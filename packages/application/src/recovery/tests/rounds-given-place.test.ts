import { NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { historyOfBodies } from "../../testing/stored.ts";
import { listRoundsOfWork } from "../rounds.ts";

const run = { step: 0, attempt: 1 };
const usage = { ...NO_USAGE, turns: 3, costMicroUsd: 1_230_000 };

describe("a run that gave its place, as a round of the work", () => {
  it.each([
    [{ agentBegan: true, usage }, "At a cost of $1.23, it was ended to give its place to other work"],
    [
      { agentBegan: false, usage },
      "At a cost of $1.23, it was ended before its agent began, to give its place to other work",
    ],
    [
      { agentBegan: false },
      "At no cost, it was ended before its agent began, to give its place to other work",
    ],
  ])("says what it cost, and whether its agent had begun: %o", (left, told) => {
    const plan = [{ title: "Add the model", instructions: "Create it." }];
    const history = historyOfBodies("stream-1", [
      [1, { type: "StreamPlanned", intent: "Sell books", plan }],
      [2, { type: "RunStarted", ...run, route: { runtime: "fake" } }],
      [3, { type: "StreamGivingPlace", ...run }],
      [4, { type: "PlaceGiven", ...run, ...left }],
    ]);
    const rounds = listRoundsOfWork(history, { pathsOfLastSeals: "not_read", standing: new Set() });
    expect(rounds).toEqual([
      {
        title: "A run of step 1 (Add the model), attempt 1, by fake",
        lines: [`${told}, and is made again.`],
      },
    ]);
  });

  it("is not told of a session that only read, which made nothing", () => {
    const route = { runtime: "fake" };
    const history = historyOfBodies("stream-1", [
      [1, { type: "StreamPlanned", intent: "Sell books", plan: [{ title: "Add it.", instructions: "Do." }] }],
      [2, { type: "RunStarted", ...run, route }],
      [3, { type: "RunSucceeded", ...run, usage, summary: "Done." }],
      [4, { type: "PlaceGiven", work: "review", ...run, agentBegan: true, usage }],
      [5, { type: "PlaceTakenAgain", work: "review", ...run, route }],
    ]);
    const rounds = listRoundsOfWork(history, { pathsOfLastSeals: "not_read", standing: new Set() });
    expect(rounds.flatMap(({ lines }) => lines)).toEqual([
      "At a cost of $1.23, it ended its work and said: Done.",
    ]);
  });
});
