import { expect, it } from "vitest";
import { historyOfBodies } from "../../testing/stored.ts";
import { listRoundsOfWork } from "../rounds.ts";

const planned = { type: "StreamPlanned", intent: "Sell", plan: [{ title: "One", instructions: "Do it." }] };
const awaited = { type: "EntryGatesAwaited" };
const wordsOfPassed = (purpose: string, ...before: unknown[]) => {
  const history = historyOfBodies(
    "stream-1",
    [planned, ...before, { type: "GatesPassed", purpose }].map((body, index): [number, unknown] => [
      index + 1,
      body,
    ]),
  );
  return listRoundsOfWork(history, { pathsOfLastSeals: new Map(), standing: new Set() }).at(-1);
};

it("the rounds of a work name its last gates before the trunk, and say that they passed the whole change", () => {
  expect(wordsOfPassed("entry", awaited)).toEqual({
    title: "The last gates before the trunk, asked of the whole change",
    lines: ["The last gates before the trunk passed the whole change."],
  });
});

it("the rounds of a work say of the gates on top of a trunk that moved that every check passed", () => {
  const rebased = { type: "StreamRebased", head: "b".repeat(40) };
  expect(wordsOfPassed("integration", rebased)?.lines).toEqual(["Every check passed."]);
});
