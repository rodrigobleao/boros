import { NO_USAGE } from "@boros/kernel";
import { expect, it } from "vitest";
import { historyOfBodies } from "../../testing/stored.ts";
import { readWholeChangeRefusedOnceSealed } from "../refused-whole.ts";

const plan = [{ title: "One", instructions: "Do it." }];
const written = [
  { type: "StreamPlanned", intent: "Sell", plan },
  { type: "RunStarted", step: 0, attempt: 1, route: { runtime: "fake" } },
  {
    type: "RunSucceeded",
    step: 0,
    attempt: 1,
    summary: "Done.",
    usage: NO_USAGE,
  },
];
const refusedFor = (purpose: string) => ({ type: "GatesFailed", purpose, gate: "tests", detail: "1 failed" });
const integrated = [
  { type: "GatesPassed", purpose: "step" },
  { type: "StepSealed", step: 0, commit: "a".repeat(40) },
  {
    type: "ChangeAssessed",
    head: "a".repeat(40),
    tier: "T0",
    files: 1,
    lines: 1,
    because: "Only text.",
  },
];

function readAfter(...bodies: unknown[]) {
  const history = historyOfBodies(
    "stream-1",
    bodies.map((body, index): [number, unknown] => [index + 1, body]),
  );
  return readWholeChangeRefusedOnceSealed({ trunk: "main" }, history);
}

it("a run is told the steps of a whole change that its last gates before the trunk refused", () => {
  const refusedAtEntry = [...written, ...integrated, { type: "EntryGatesAwaited" }, refusedFor("entry")];
  expect(readAfter(...refusedAtEntry)).toEqual({ trunk: "main", plan });
});

it("a run is told no steps of a whole change when the gates of its step refused the work", () => {
  expect(readAfter(...written, refusedFor("step"))).toBeUndefined();
});
