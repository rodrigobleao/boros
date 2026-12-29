import { NO_USAGE } from "@boros/kernel";
import { expect, it } from "vitest";
import { historyOfBodies } from "../../testing/stored.ts";
import { listRoundsOfWork } from "../rounds.ts";

const ran = { step: 0, attempt: 1, usage: NO_USAGE };
const HISTORY_OF_RUN = [
  { type: "StreamPlanned", intent: "Sell books", plan: [{ title: "Add the model", instructions: "Do it." }] },
  { type: "RunStarted", step: 0, attempt: 1, route: { runtime: "fake", model: "coder" } },
];

function readLinesOfRound(work: string): readonly string[] {
  const calledInvalid = { type: "RequestCalledInvalid", work, ...ran, why: "A message has no text." };
  const bodies = [...HISTORY_OF_RUN, calledInvalid];
  const history = historyOfBodies(
    "stream-1",
    bodies.map((body, index): [number, unknown] => [index + 1, body]),
  );
  return listRoundsOfWork(history, { pathsOfLastSeals: new Map(), standing: new Set() }).flatMap(
    ({ lines }) => lines,
  );
}

it("tells whoever reads the work that a run was put off because its request was called invalid", () => {
  expect(readLinesOfRound("run").join("\n")).toContain(
    "it was put off because its request was called invalid: A message has no text.",
  );
});

it.each(["review", "diagnosis", "replanning", "analysis"])("tells nothing of a run for a %s", (work) => {
  expect(readLinesOfRound(work)).toEqual([]);
});
