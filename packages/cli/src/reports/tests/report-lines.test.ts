import { reportOf, summaryOf } from "@boros/application";
import { InstantSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { reportLines } from "../../commands/commands.ts";
import { COMMIT, FIRST_MS, listed, looked, STEP_MS, USAGE } from "../../testing/stored-events.ts";
import { summaryLines } from "../summary.ts";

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

  it("has one line for each, with its streams, its approval at the first reading, its median cost and its rework", () => {
    const lines = reportLines(report);
    const split = lines.filter((line) => line.startsWith("policy ") || line.startsWith("boros "));
    expect(split).toEqual([
      "policy    not recorded: 1 stream, 0 merged, 0 of 0 changes approved at the first reading, median cost per merged stream none yet, 0 of 0 merged with no retry and no new plan, 0 of 1 stream retried for a clash with the trunk, which took 0 of 0 retries granted, 0 of 1 stream refused by a gate, 0 of 1 stream cancelled",
      "policy    0123456789abcdef: 2 streams, 2 merged, 1 of 2 changes approved at the first reading, median cost per merged stream $0.24, 1 of 2 merged with no retry and no new plan, 0 of 2 streams retried for a clash with the trunk, which took 0 of 1 retry granted, 0 of 2 streams refused by a gate, 0 of 2 streams cancelled",
      "boros     not recorded: 1 stream, 0 merged, 0 of 0 changes approved at the first reading, median cost per merged stream none yet, 0 of 0 merged with no retry and no new plan, 0 of 1 stream retried for a clash with the trunk, which took 0 of 0 retries granted, 0 of 1 stream refused by a gate, 0 of 1 stream cancelled",
      "boros     0123456789: 2 streams, 2 merged, 1 of 2 changes approved at the first reading, median cost per merged stream $0.24, 1 of 2 merged with no retry and no new plan, 0 of 2 streams retried for a clash with the trunk, which took 0 of 1 retry granted, 0 of 2 streams refused by a gate, 0 of 2 streams cancelled",
    ]);
  });

  it("has no such line when there was no work", () => {
    const lines = reportLines(reportOf([]));
    expect(lineOf(lines, "policy ")).toBeUndefined();
    expect(lineOf(lines, "boros ")).toBeUndefined();
  });
});

describe("the numbers of each size of the first plan, as a person reads the report", () => {
  const plannedIn = (steps: number) => ({
    type: "StreamPlanned",
    intent: "Sell books",
    plan: Array.from({ length: steps }, () => ({ title: "Add it", instructions: "Write it." })),
  });
  const cancelled = { type: "StreamParked", reason: "cancelled", detail: "It stopped." };
  const sizeLines = (streams: Parameters<typeof reportOf>[0]) =>
    reportLines(reportOf(streams)).filter((line) => line.startsWith("size "));

  it("has a line for each, with its share of the streams that have a plan, and not of those that have none", () => {
    const streams = [
      ...histories,
      mergedAfterReview(60_000, ["ReviewRejected", "ReviewPassed"], {}),
      mergedAfterReview(360_000, ["ReviewPassed"], {}),
      listed([plannedIn(2)]),
      listed([plannedIn(3), cancelled]),
      listed([plannedIn(4)]),
    ];
    expect(sizeLines(streams)).toEqual([
      "size      first plan of one step, 2 of 5 streams with a plan: 2 streams, 2 merged, 1 of 2 changes approved at the first reading, median cost per merged stream $0.24, 1 of 2 merged with no retry and no new plan, 0 of 2 streams retried for a clash with the trunk, which took 0 of 1 retry granted, 0 of 2 streams refused by a gate, 0 of 2 streams cancelled",
      "size      first plan of two steps, 1 of 5 streams with a plan: 1 stream, 0 merged, 0 of 0 changes approved at the first reading, median cost per merged stream none yet, 0 of 0 merged with no retry and no new plan, 0 of 1 stream retried for a clash with the trunk, which took 0 of 0 retries granted, 0 of 1 stream refused by a gate, 0 of 1 stream cancelled",
      "size      first plan of three or more steps, 2 of 5 streams with a plan: 2 streams, 0 merged, 0 of 0 changes approved at the first reading, median cost per merged stream none yet, 0 of 0 merged with no retry and no new plan, 0 of 2 streams retried for a clash with the trunk, which took 0 of 0 retries granted, 0 of 2 streams refused by a gate, 1 of 2 streams cancelled",
    ]);
  });

  it("says one stream with a plan as one, and still has the line of a size that no stream has", () => {
    expect(sizeLines([listed([plannedIn(2)])])).toEqual([
      "size      first plan of one step, 0 of 1 stream with a plan: 0 streams, 0 merged, 0 of 0 changes approved at the first reading, median cost per merged stream none yet, 0 of 0 merged with no retry and no new plan, 0 of 0 streams retried for a clash with the trunk, which took 0 of 0 retries granted, 0 of 0 streams refused by a gate, 0 of 0 streams cancelled",
      "size      first plan of two steps, 1 of 1 stream with a plan: 1 stream, 0 merged, 0 of 0 changes approved at the first reading, median cost per merged stream none yet, 0 of 0 merged with no retry and no new plan, 0 of 1 stream retried for a clash with the trunk, which took 0 of 0 retries granted, 0 of 1 stream refused by a gate, 0 of 1 stream cancelled",
      "size      first plan of three or more steps, 0 of 1 stream with a plan: 0 streams, 0 merged, 0 of 0 changes approved at the first reading, median cost per merged stream none yet, 0 of 0 merged with no retry and no new plan, 0 of 0 streams retried for a clash with the trunk, which took 0 of 0 retries granted, 0 of 0 streams refused by a gate, 0 of 0 streams cancelled",
    ]);
  });
});

describe("the whole report, as a person reads it", () => {
  const conditions = { policyHash: NEW_POLICY, borosCommit: COMMIT };
  const planned = {
    type: "StreamPlanned",
    intent: "Sell books",
    plan: [{ title: "Add it", instructions: "Write it." }],
  };
  const ran = [
    { type: "RunStarted", step: 0, attempt: 1, route: ROUTE, ...conditions },
    { type: "RunSucceeded", step: 0, attempt: 1, usage: USAGE, summary: "It is there." },
  ];
  const committed = [
    { type: "GatesPassed", purpose: "step" },
    { type: "StepSealed", step: 0, commit: COMMIT },
    { type: "ChangeAssessed", head: COMMIT, tier: "T1", because: "It is T1.", files: 1, lines: 4 },
  ];
  const refusedBy = (gate: string) => ({ type: "GatesFailed", purpose: "step", gate, detail: "no" });
  const retryAfter = (feedback: object) => ({ type: "StepRetryGranted", step: 0, attempt: 2, feedback });
  const parkedAs = (reason: string) => ({ type: "StreamParked", reason, detail: "It stopped." });

  it("says each count of the rework with the number it is a share of, for the period and for each entry", () => {
    const report = reportOf([
      listed([planned, ...ran, ...committed, { type: "StreamMerged", commit: COMMIT }]),
      listed([
        planned,
        ...ran,
        refusedBy("tests"),
        retryAfter({ kind: "gate_failed", gate: "tests", detail: "no" }),
        ...ran,
        ...committed,
        retryAfter({ kind: "conflict" }),
        ...ran,
        refusedBy("\u001b[31mlint\u001b[0m\nall"),
        parkedAs("cancelled"),
      ]),
      listed([planned, ...ran, refusedBy("tests"), parkedAs("attempts_exhausted")]),
    ]);
    const entry =
      "3 streams, 1 merged, 0 of 0 changes approved at the first reading, median cost per merged stream $0.12, 1 of 1 merged with no retry and no new plan, 1 of 3 streams retried for a clash with the trunk, which took 1 of 2 retries granted, 2 of 3 streams refused by tests, 1 of 3 streams refused by lint all, 1 of 3 streams cancelled";
    expect(reportLines(report)).toEqual([
      "streams   3: 1 merged, 0 under way, parked: 1 cancelled, 1 attempts_exhausted",
      "median    1 session, 2.0k tokens, $0.12, 6m 0s to the trunk",
      "reviews   0 changes read, 0 approved at the first reading",
      "steps     2 committed, 1 at their first run",
      "attempts  3 steps tried, 2 finished by the hands that started them",
      "diagnoses 0 asked, 0 answered, 0 steps finished after one, 0 went on to a new plan",
      "rescues   0 steps handed to the rescue, 0 finished by it",
      "replans   0 new plans of what was left, 0 carried out to the last step",
      "plans     0 streams planned by boros, 0 plannings that gave no plan",
      "gates     0 refusals asked again, 0 of them did not repeat",
      "routes    0 sessions on another route while their own was held",
      "owner     stepped in 1 time in 1 stream: 0 resumed, 0 let in afterwards, 1 cancelled or stopped; 1 stream reached the trunk without it",
      "rework    1 of 1 merged with no retry and no new plan",
      "clashes   1 of 3 streams retried for a clash with the trunk, which took 1 of 2 retries granted",
      "refusals  2 of 3 streams refused by tests, 1 of 3 streams refused by lint all",
      "cancels   1 of 3 streams cancelled",
      "readings  0 reviews of the whole change: 0 approved, 0 rejected, 0 with no verdict",
      "readings  0 reviews of what changed since an approval: 0 approved, 0 rejected, 0 with no verdict",
      `policy    0123456789abcdef: ${entry}`,
      `boros     0123456789: ${entry}`,
      `size      first plan of one step, 3 of 3 streams with a plan: ${entry}`,
      "size      first plan of two steps, 0 of 3 streams with a plan: 0 streams, 0 merged, 0 of 0 changes approved at the first reading, median cost per merged stream none yet, 0 of 0 merged with no retry and no new plan, 0 of 0 streams retried for a clash with the trunk, which took 0 of 0 retries granted, 0 of 0 streams refused by a gate, 0 of 0 streams cancelled",
      "size      first plan of three or more steps, 0 of 3 streams with a plan: 0 streams, 0 merged, 0 of 0 changes approved at the first reading, median cost per merged stream none yet, 0 of 0 merged with no retry and no new plan, 0 of 0 streams retried for a clash with the trunk, which took 0 of 0 retries granted, 0 of 0 streams refused by a gate, 0 of 0 streams cancelled",
      "looks     0 looks at the evidence, 0 of them asked for work: 0 tokens, $0.00, 0s",
      "spent     10.0k tokens, $0.60",
    ]);
  });

  it("says each count of the rework at zero, the gates too, when there was no work", () => {
    expect(reportLines(reportOf([]))).toEqual([
      "streams   0: 0 merged, 0 under way, 0 parked",
      "median    no stream reached the trunk yet",
      "reviews   0 changes read, 0 approved at the first reading",
      "steps     0 committed, 0 at their first run",
      "attempts  0 steps tried, 0 finished by the hands that started them",
      "diagnoses 0 asked, 0 answered, 0 steps finished after one, 0 went on to a new plan",
      "rescues   0 steps handed to the rescue, 0 finished by it",
      "replans   0 new plans of what was left, 0 carried out to the last step",
      "plans     0 streams planned by boros, 0 plannings that gave no plan",
      "gates     0 refusals asked again, 0 of them did not repeat",
      "routes    0 sessions on another route while their own was held",
      "owner     stepped in 0 times in 0 streams: 0 resumed, 0 let in afterwards, 0 cancelled or stopped; 0 streams reached the trunk without it",
      "rework    0 of 0 merged with no retry and no new plan",
      "clashes   0 of 0 streams retried for a clash with the trunk, which took 0 of 0 retries granted",
      "refusals  0 of 0 streams refused by a gate",
      "cancels   0 of 0 streams cancelled",
      "readings  0 reviews of the whole change: 0 approved, 0 rejected, 0 with no verdict",
      "readings  0 reviews of what changed since an approval: 0 approved, 0 rejected, 0 with no verdict",
      "size      first plan of one step, 0 of 0 streams with a plan: 0 streams, 0 merged, 0 of 0 changes approved at the first reading, median cost per merged stream none yet, 0 of 0 merged with no retry and no new plan, 0 of 0 streams retried for a clash with the trunk, which took 0 of 0 retries granted, 0 of 0 streams refused by a gate, 0 of 0 streams cancelled",
      "size      first plan of two steps, 0 of 0 streams with a plan: 0 streams, 0 merged, 0 of 0 changes approved at the first reading, median cost per merged stream none yet, 0 of 0 merged with no retry and no new plan, 0 of 0 streams retried for a clash with the trunk, which took 0 of 0 retries granted, 0 of 0 streams refused by a gate, 0 of 0 streams cancelled",
      "size      first plan of three or more steps, 0 of 0 streams with a plan: 0 streams, 0 merged, 0 of 0 changes approved at the first reading, median cost per merged stream none yet, 0 of 0 merged with no retry and no new plan, 0 of 0 streams retried for a clash with the trunk, which took 0 of 0 retries granted, 0 of 0 streams refused by a gate, 0 of 0 streams cancelled",
      "looks     0 looks at the evidence, 0 of them asked for work: 0 tokens, $0.00, 0s",
      "spent     0 tokens, $0.00",
    ]);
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
