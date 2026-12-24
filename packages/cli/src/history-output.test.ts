import { describe, expect, it } from "vitest";
import { historyLines } from "./history.ts";
import { listed } from "./testing/stored-events.ts";

const WHEN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z {2}/;
const ESCAPE = "\u001b";

/** The lines that follow the line of a gate event, which are what the gate printed. */
function outputShown(type: string, detail: string): string[] {
  return historyLines(listed([{ type, purpose: "step", gate: "test", detail }])).slice(1);
}

describe("what a failed gate printed", () => {
  it("is on lines under the event, in order, and not on the line of the event", () => {
    const lines = historyLines(
      listed([{ type: "GatesFailed", purpose: "step", gate: "test", detail: "FAIL a.test.ts\nexpected 1" }]),
    );
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(WHEN);
    expect(lines[0]?.replace(WHEN, "")).toBe("gates failed (step), gate test");
    expect(lines.slice(1)).toEqual(["  FAIL a.test.ts", "  expected 1"]);
  });

  it("is everything, first line included, when it is long", () => {
    const printed = Array.from({ length: 100 }, (_, index) => `line-${String(index).padStart(3, "0")}`);
    expect(printed.join("\n").length).toBeGreaterThan(300);
    const shown = outputShown("GatesFailed", printed.join("\n"));
    expect(shown).toEqual(printed.map((line) => `  ${line}`));
    expect(shown.join("")).not.toContain("...");
  });

  it("shows the finding and then the advice", () => {
    expect(outputShown("GatesFailed", "src/a.ts:3 survived\nwrite a test that fails")).toEqual([
      "  src/a.ts:3 survived",
      "  write a test that fails",
    ]);
  });

  it("leaves out the blank lines and collapses white space", () => {
    expect(outputShown("GatesFailed", "\nFAIL   a.test.ts\r\n   \n\texpected 1\n")).toEqual([
      "  FAIL a.test.ts",
      "  expected 1",
    ]);
  });

  it("turns a tab, form feed or vertical tab between words into a space", () => {
    expect(outputShown("GatesFailed", "FAIL\ta.test.ts\nfile\fname\vx")).toEqual([
      "  FAIL a.test.ts",
      "  file name x",
    ]);
  });

  it("is shown without colours", () => {
    const coloured = `${ESCAPE}[31mFAIL${ESCAPE}[39m a.test.ts\n${ESCAPE}[1mexpected 1${ESCAPE}[22m`;
    expect(outputShown("GatesFailed", coloured)).toEqual(["  FAIL a.test.ts", "  expected 1"]);
  });

  it("gives only the line of the event when nothing of it can be seen", () => {
    expect(outputShown("GatesFailed", "")).toEqual([]);
    expect(outputShown("GatesFailed", `\n  \n${ESCAPE}[31m\u0007\n`)).toEqual([]);
  });

  it("is shown the same when the gate is asked again", () => {
    const lines = historyLines(
      listed([
        { type: "GatesAskedAgain", purpose: "step", gate: "test", detail: "FAIL a.test.ts\n\nexit code 1" },
      ]),
    );
    expect(lines).toHaveLength(3);
    expect(lines[0]?.replace(WHEN, "")).toBe("gates failed (step), gate test, asked again");
    expect(lines.slice(1)).toEqual(["  FAIL a.test.ts", "  exit code 1"]);
    expect(outputShown("GatesAskedAgain", " \n")).toEqual([]);
  });
});
