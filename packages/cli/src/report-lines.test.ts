import { reportOf, summaryOf } from "@boros/application";
import { InstantSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { reportLines } from "./commands.ts";
import { summaryLines } from "./summary.ts";
import { COMMIT, FIRST_MS, listed, looked, STEP_MS, USAGE } from "./testing/stored-events.ts";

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

const NEW_POLICY = "0123456789abcdef";
const ROUTE = { runtime: "claude", model: "model-a" };

function reviewedRound(verdict: string, index: number, costMicroUsd: number, conditions: object) {
  const run = { step: 0, attempt: index + 1 };
  const reading = { ...USAGE, costMicroUsd: 0 };
  const findings = [{ path: "src/books.ts", problem: "It is wrong.", evidence: "The test fails." }];
  return [
    { type: "RunStarted", ...run, route: ROUTE, ...conditions },
    { type: "RunSucceeded", ...run, usage: { ...USAGE, costMicroUsd }, summary: "It is there." },
    { type: "GatesPassed", purpose: "step" },
    { type: "StepSealed", step: 0, commit: COMMIT },
    {
      type: "ChangeAssessed",
      head: COMMIT,
      tier: "T1",
      because: "src/books.ts is T1.",
      files: 1,
      lines: 4,
      reviewer: ROUTE,
      ...conditions,
    },
    ...(verdict === "ReviewRejected"
      ? [
          { type: verdict, round: index + 1, usage: reading, findings },
          {
            type: "StepRetryGranted",
            step: 0,
            attempt: index + 2,
            feedback: { kind: "review_rejected", findings },
          },
        ]
      : [{ type: verdict, round: index + 1, usage: reading }]),
  ];
}

function mergedAfterReview(costMicroUsdPerRound: number, verdicts: readonly string[], conditions: object) {
  return listed([
    { type: "StreamPlanned", intent: "Sell books", plan: [{ title: "Add it", instructions: "Write it." }] },
    ...verdicts.flatMap((verdict, index) => reviewedRound(verdict, index, costMicroUsdPerRound, conditions)),
    { type: "StreamMerged", commit: COMMIT },
  ]);
}

describe("the numbers of each policy and each commit of boros, as a person reads the report", () => {
  const conditions = { policyHash: NEW_POLICY, borosCommit: COMMIT };
  const report = reportOf([
    ...histories,
    mergedAfterReview(60_000, ["ReviewRejected", "ReviewPassed"], conditions),
    mergedAfterReview(360_000, ["ReviewPassed"], conditions),
  ]);

  it("has one line for each, with its streams, its approval at the first reading and its median cost", () => {
    const lines = reportLines(report);
    const split = lines.filter((line) => line.startsWith("policy ") || line.startsWith("boros "));
    expect(split).toEqual([
      "policy    not recorded: 1 stream, 0 merged, 0 of 0 changes approved at the first reading, median cost per merged stream none yet",
      "policy    0123456789abcdef: 2 streams, 2 merged, 1 of 2 changes approved at the first reading, median cost per merged stream $0.24",
      "boros     not recorded: 1 stream, 0 merged, 0 of 0 changes approved at the first reading, median cost per merged stream none yet",
      "boros     0123456789: 2 streams, 2 merged, 1 of 2 changes approved at the first reading, median cost per merged stream $0.24",
    ]);
  });

  it("has no such line when there was no work", () => {
    const lines = reportLines(reportOf([]));
    expect(lineOf(lines, "policy ")).toBeUndefined();
    expect(lineOf(lines, "boros ")).toBeUndefined();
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
