import { describe, expect, it } from "vitest";
import { listed } from "../../testing/stored-events.ts";
import { historyLines } from "../history.ts";

const WHEN = /^\S+ {2}/;

describe("a round of gates that could not run, in the history of a stream", () => {
  it.each(["step", "integration"])(
    "is told in words of its own, with all that was said of it (%s)",
    (purpose) => {
      const detail = "The program of the gate ended before it said anything.\n\nThe disk is full.";
      const [first, ...output] = historyLines(
        listed([{ type: "GatesCouldNotRun", purpose, gate: "rules", detail }]),
      );
      expect(first?.replace(WHEN, "")).toBe(`gates could not run (${purpose}), gate rules`);
      expect(output).toEqual([
        "  The program of the gate ended before it said anything.",
        "  The disk is full.",
      ]);
    },
  );
});

describe("a setup that could not run before a run, in the history of a stream", () => {
  it("is told in words of its own, counting the step from 1, with all that was said of it and no session", () => {
    const detail = "ended by a signal, with exit code 134\nIt printed nothing.";
    const [first, ...output] = historyLines(
      listed([{ type: "SetupCouldNotRun", step: 1, attempt: 2, gate: "install", detail }]),
    );
    expect(first?.replace(WHEN, "")).toBe("setup could not run, step 2, attempt 2, command install");
    expect(output).toEqual(["  ended by a signal, with exit code 134", "  It printed nothing."]);
  });
});
