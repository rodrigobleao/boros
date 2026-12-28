import { expect, it } from "vitest";
import { COMMIT, listed } from "../../testing/stored-events.ts";
import { historyLines } from "../history.ts";

it("tells in the history that the last gates before the trunk are next, and what each round of them said", () => {
  const said = { purpose: "entry", gate: "sandbox", detail: "1 test failed" } as const;
  const lines = historyLines(
    listed([
      { type: "EntryGatesAwaited" },
      { type: "GatesAskedAgain", ...said },
      { type: "GatesFailed", ...said },
      { type: "GatesCouldNotRun", ...said },
      { type: "GatesPassed", purpose: "entry", commit: COMMIT, gates: ["sandbox"] },
    ]),
  );
  expect(lines.map((line) => line.split("Z  ").at(-1))).toEqual([
    "the last gates before the trunk are next",
    "gates failed (entry), gate sandbox, asked again",
    "  1 test failed",
    "gates failed (entry), gate sandbox",
    "  1 test failed",
    "gates could not run (entry), gate sandbox",
    "  1 test failed",
    "gates passed (entry) at 0123456789: sandbox",
  ]);
});
