import { NO_USAGE } from "@boros/kernel";
import { expect, it } from "vitest";
import { historyOfBodies } from "../../testing/stored.ts";
import { listRoundsOfWork } from "../rounds.ts";

const usage = { ...NO_USAGE, turns: 3, costMicroUsd: 1_230_000 };
const planned = {
  type: "StreamPlanned",
  intent: "Sell",
  plan: [
    { title: "Add the model", instructions: "Create it." },
    { title: "Add the endpoint", instructions: "Expose it." },
  ],
};
const asked = {
  type: "AnalystAskedAtLadderEnd",
  step: 1,
  feedback: { kind: "run_failed", why: "It does not build." },
  route: { runtime: "fake" },
};

function roundsOf(...bodies: unknown[]) {
  const history = historyOfBodies(
    "stream-1",
    [planned, ...bodies].map((body, index): [number, unknown] => [index + 1, body]),
  );
  return listRoundsOfWork(history, { pathsOfLastSeals: new Map(), standing: new Set() });
}

it("the rounds of a work name each question asked at the end of the ladder, its answer, and a clash that no other event says", () => {
  const rounds = roundsOf(
    asked,
    { type: "AnalystSaidStopAtLadderEnd", why: "No price is kept.", usage },
    { type: "StreamParked", reason: "attempts_exhausted", detail: "No price is kept." },
    { type: "StreamResumed" },
    { ...asked, feedback: { kind: "conflict" } },
    { type: "AnalystSaidGoOnAtLadderEnd", why: "Only the clash is left.", usage },
    asked,
    { type: "AnalystSaidReplan", why: "It is two steps.", usage },
  );
  expect(rounds).toEqual([
    {
      title: "An analyst, asked when step 2 (Add the endpoint) had used every try",
      lines: [
        "At a cost of $1.23, it stopped the work for a person, and it was taken up again since: No price is kept.",
      ],
    },
    {
      title:
        "An analyst, asked when step 2 (Add the endpoint) had used every try, once the trunk had taken other work that changed the same lines",
      lines: ["At a cost of $1.23, it gave the step its attempts anew: Only the clash is left."],
    },
    {
      title: "An analyst, asked when step 2 (Add the endpoint) had used every try",
      lines: ["At a cost of $1.23, it had the rest planned again: It is two steps."],
    },
  ]);
});
