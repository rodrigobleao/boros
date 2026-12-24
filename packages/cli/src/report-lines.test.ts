import { reportOf, summaryOf } from "@boros/application";
import { InstantSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { reportLines } from "./commands.ts";
import { summaryLines } from "./summary.ts";
import { FIRST_MS, listed, looked, STEP_MS } from "./testing/stored-events.ts";

/** The instant of the event of a number, as `stored` gives it. */
const at = (sequence: number) => InstantSchema.parse(FIRST_MS + sequence * STEP_MS);

/** A stream whose planning consumed `USAGE`, at the second event, and gave no plan. */
const histories = [
  listed([
    { type: "StreamOpened", intent: "Sell books" },
    {
      type: "PlanningFailed",
      why: "no plan",
      usage: {
        inputTokens: 1_000,
        cacheWriteTokens: 0,
        cacheReadTokens: 500,
        outputTokens: 500,
        costMicroUsd: 120_000,
        durationMs: 65_000,
        turns: 3,
      },
    },
  ]),
];

/** A look that opened a stream, after the planning, and then one that asked for nothing. */
const looks = [looked("propose-1", 3, ["improve-tests"]), looked("propose-2", 4)];

const lineOf = (lines: readonly string[], start: string) => lines.find((line) => line.startsWith(start));

describe("the looks, as a person reads the report", () => {
  it("has a line for the looks, and spends what the streams and the looks consumed together", () => {
    const lines = reportLines(reportOf(histories, undefined, 0, looks));
    expect(lineOf(lines, "looks")).toBe(
      "looks     2 looks at the evidence, 1 of them asked for work: 4.0k tokens, $0.24, 2m 10s",
    );
    expect(lines.at(-1)).toBe("spent     6.0k tokens, $0.36");
  });

  it("counts only the looks of the days it reads, and one look as one", () => {
    const lines = reportLines(reportOf(histories, at(4), 0, looks));
    expect(lineOf(lines, "looks")).toBe(
      "looks     1 look at the evidence, 0 of them asked for work: 2.0k tokens, $0.12, 1m 5s",
    );
    expect(lines.at(-1)).toBe("spent     2.0k tokens, $0.12");
  });

  it("still has the line, at zero, when there was no look", () => {
    const lines = reportLines(reportOf(histories));
    expect(lineOf(lines, "looks")).toBe(
      "looks     0 looks at the evidence, 0 of them asked for work: 0 tokens, $0.00, 0s",
    );
    expect(lines.at(-1)).toBe("spent     2.0k tokens, $0.12");
  });
});

describe("the looks, as a person reads the summary", () => {
  it("has a line for the looks of the window, and consumed what its sessions and its looks did", () => {
    const lines = summaryLines(summaryOf(histories, at(2), at(3), looks));
    expect(lines.slice(-2)).toEqual([
      "looks: 1 look at the evidence, 1 of them asked for work: 2.0k tokens, $0.12, 1m 5s",
      "consumed: 4.0k tokens, $0.24, in 2 sessions",
    ]);
  });

  it("still has the line, at zero, when no look was in the window", () => {
    const lines = summaryLines(summaryOf(histories, at(1), at(2), looks));
    expect(lines.slice(-2)).toEqual([
      "looks: 0 looks at the evidence, 0 of them asked for work: 0 tokens, $0.00, 0s",
      "consumed: 2.0k tokens, $0.12, in 1 sessions",
    ]);
  });
});
