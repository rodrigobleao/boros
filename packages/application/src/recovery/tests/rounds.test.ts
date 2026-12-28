import { NO_USAGE } from "@boros/kernel";
import { filled } from "@boros/kernel/testing";
import { describe, expect, it } from "vitest";
import type { StoredEvent } from "../../ports.ts";
import { historyOfBodies } from "../../testing/stored.ts";
import { listRoundsOfWork, MAX_PATH_TOLD_CHARS, MAX_PATHS_TOLD_OF_STEP } from "../rounds.ts";

const usage = { ...NO_USAGE, turns: 3, costMicroUsd: 1_230_000 };
const ran = { step: 1, attempt: 2, usage };
const COMMIT = "a".repeat(40);
const forecast = { costMicroUsd: 60_000_000, basis: "analyst", streams: 0 };
const refusal = { gate: "tests", detail: "expected 2, got 3" };
const held = { runtime: "fake", until: 50 };
const finding = { path: "src/a.ts", problem: "The price is lost.", evidence: "Line 3 drops it." };

const planned = {
  type: "StreamPlanned",
  intent: "Sell books",
  plan: [
    { title: "Add the model", instructions: "Create it." },
    { title: "Add the endpoint", instructions: "Expose it." },
  ],
};
const runStarted = { type: "RunStarted", step: 1, attempt: 2, route: { runtime: "fake", model: "coder" } };
const sealed = { type: "StepSealed", step: 1, commit: COMMIT };

const TITLE_OF_RUN = "A run of step 2 (Add the endpoint), attempt 2, by fake/coder";

const historyOf = (...bodies: unknown[]) =>
  historyOfBodies(
    "stream-1",
    [planned, ...bodies].map((body, index): [number, unknown] => [index + 1, body]),
  );

function roundsOf(
  history: readonly StoredEvent[],
  pathsOfLastSeals = new Map<StoredEvent, string[]>(),
  standing = new Set<StoredEvent>(),
) {
  return listRoundsOfWork(history, { pathsOfLastSeals, standing });
}

describe("a run, as a round of the work", () => {
  it.each([
    [{ type: "RunSucceeded", ...ran, summary: "Done." }, "it ended its work and said: Done."],
    [{ type: "RunFailed", ...ran, why: "It is hard." }, "it stopped and said: It is hard."],
    [
      { type: "RunOutOfReach", ...ran, why: "The merge." },
      "it said that the only work left is outside what a run may change: The merge.",
    ],
    [
      { type: "RunPastLimit", ...ran, why: "60 minutes.", timeWentTo: "model" },
      "it passed its time limit and was stopped, and most of its time went to the model, not to commands and waiting",
    ],
    [{ type: "RunWithoutTurn", ...ran, why: "No key." }, "it ended before its agent had a turn: No key."],
    [
      { type: "RunBlockedOutside", ...ran, why: "No disk." },
      "it said that what stopped it is outside this folder: No disk.",
    ],
    [
      { type: "RunPostponed", ...ran, ...held, why: "Out of quota." },
      "it was put off by its runtime: Out of quota.",
    ],
    [{ type: "WorkStopped", usage }, "it was stopped before it ended."],
  ])("says its step, its attempt, who made it, what it cost and how it ended: %o", (ended, how) => {
    expect(roundsOf(historyOf(runStarted, ended))).toEqual([
      { title: TITLE_OF_RUN, lines: [`At a cost of $1.23, ${how}`] },
    ]);
  });

  it.each([
    [
      { type: "SetupCouldNotRun", step: 1, attempt: 2, gate: "install", detail: "no such file" },
      "It did not start: the setup command install could not run. What was said of it:\nno such file",
    ],
    [
      { type: "StreamParked", reason: "effect_failed", detail: "The disk was full." },
      "The work stopped there: The disk was full.",
    ],
    [{ type: "GatesPassed", purpose: "step" }, "Every check passed."],
    [
      { type: "GatesPassed", purpose: "change" },
      "The checks at the project's remote passed the whole change.",
    ],
    [
      { type: "GatesFailed", purpose: "step", ...refusal },
      "The check tests refused the work. The end of what it printed:\nexpected 2, got 3",
    ],
    [
      { type: "GatesAskedAgain", purpose: "step", ...refusal },
      "The check tests refused the work, and was asked again on the same work before that counted.",
    ],
    [
      { type: "GatesCouldNotRun", purpose: "step", ...refusal },
      "The check tests could not run. What was said of it:\nexpected 2, got 3",
    ],
  ])("has what came of it after it: %o", (came, line) => {
    expect(roundsOf(historyOf(runStarted, came))).toEqual([{ title: TITLE_OF_RUN, lines: [line] }]);
  });

  it("keeps its lines in order, and a stream that stopped for its work adds none", () => {
    const parked = { type: "StreamParked", reason: "attempts_exhausted", detail: "The gate failed." };
    const passed = { type: "GatesPassed", purpose: "step" };
    const asked = { type: "GatesAskedAgain", purpose: "step", ...refusal };
    const [round, ...others] = roundsOf(historyOf(runStarted, asked, passed, parked));
    expect(others).toEqual([]);
    expect(round?.lines.map((line) => line.slice(0, 15))).toEqual(["The check tests", "Every check pas"]);
  });

  it("has nothing of a planning that stopped before it, when the stream had no round yet", () => {
    const planning = { type: "PlanningStarted", route: { runtime: "fake" } };
    const parked = { type: "StreamParked", reason: "effect_failed", detail: "The disk was full." };
    const bodies = [
      { type: "StreamOpened", intent: "Sell books" },
      planning,
      parked,
      { type: "StreamResumed" },
      planning,
      planned,
      runStarted,
      { type: "GatesPassed", purpose: "step" },
    ];
    const history = historyOfBodies(
      "stream-1",
      bodies.map((body, index): [number, unknown] => [index + 1, body]),
    );
    expect(roundsOf(history)).toEqual([{ title: TITLE_OF_RUN, lines: ["Every check passed."] }]);
  });

  it("says that a refusal which still stands is told below, and not what it printed", () => {
    const history = historyOf(runStarted, { type: "GatesFailed", purpose: "step", ...refusal });
    expect(roundsOf(history, new Map(), new Set(history))[0]?.lines).toEqual([
      "The check tests refused the work. What it printed is told below, with what is left.",
    ]);
  });
});

describe("a step that was committed, in its round", () => {
  const linesWithPaths = (paths: string[]) => {
    const history = historyOf(runStarted, sealed);
    return roundsOf(history, new Map(history.map((event) => [event, paths])))[0]?.lines;
  };

  it("says its commit and the files it changed", () => {
    expect(linesWithPaths(["src/a.ts", "src/a\nb.ts"])).toEqual([
      `The step was committed as ${COMMIT}, which changed 2 files:\n- src/a.ts\n- src/a b.ts`,
    ]);
  });

  it("says so when the branch shows no file of it, and when it was done again later", () => {
    expect(linesWithPaths([])).toEqual([
      `The step was committed as ${COMMIT}. The branch shows no file that this step alone changed.`,
    ]);
    expect(roundsOf(historyOf(runStarted, sealed))[0]?.lines).toEqual([
      `The step was committed as ${COMMIT}, and was repaired or planned again later.`,
    ]);
  });

  it("names as many files as there is room for, each cut to its length, and counts the rest", () => {
    const pathsUpTo = (count: number) =>
      Array.from({ length: count }, (_, index) => filled(`src/${index}-`, MAX_PATH_TOLD_CHARS));
    const whole = linesWithPaths(pathsUpTo(MAX_PATHS_TOLD_OF_STEP))?.join("").split("\n") ?? [];
    expect(whole).toHaveLength(31);
    expect(whole.at(-1)).toBe(`- ${filled("src/29-", 200)}`);
    const over =
      linesWithPaths(pathsUpTo(MAX_PATHS_TOLD_OF_STEP + 2))
        ?.join("")
        .split("\n") ?? [];
    expect(over.slice(-2)).toEqual([`- ${filled("src/29-", 200)}`, "2 more are not shown."]);
    const long = linesWithPaths([filled("src/", MAX_PATH_TOLD_CHARS + 1)])?.join("") ?? "";
    expect(long.split("\n")[1]).toBe(`- ${filled("src/", 194)} [cut]`);
  });
});

describe("the rounds that are no run", () => {
  const assessed = { type: "ChangeAssessed", head: COMMIT, tier: "T1", because: "small", files: 1, lines: 2 };
  const reviewed = { ...assessed, reviewer: { runtime: "fake" } };
  const rejected = {
    type: "ReviewRejected",
    round: 1,
    findings: [finding, { ...finding, path: "src/b.ts" }],
    usage,
  };

  it.each([
    [{ type: "ReviewPassed", round: 1, usage }, "it found no problem."],
    [rejected, "it found 2 problems:\n- src/a.ts: The price is lost.\n- src/b.ts: The price is lost."],
    [
      { type: "ReviewFailed", round: 1, why: "No verdict.", usage },
      "it ended without a verdict: No verdict.",
    ],
  ])("are a review, with what it answered: %o", (ended, how) => {
    expect(roundsOf(historyOf(reviewed, ended))).toEqual([
      { title: "A review of the whole change", lines: [`At a cost of $1.23, ${how}`] },
    ]);
  });

  it("are a review whose findings stand, told below, and no change that nobody reviews", () => {
    const history = historyOf(reviewed, rejected);
    expect(roundsOf(history, new Map(), new Set(history))[0]?.lines).toEqual([
      "At a cost of $1.23, it found 2 problems, told below, with what is left.",
    ]);
    expect(roundsOf(historyOf(assessed))).toEqual([]);
  });

  it("are a trunk that took the same lines, and work put on top of a trunk that moved, with what the checks said there", () => {
    const granted = { type: "StepRetryGranted", step: 1, attempt: 2 };
    const conflict = { ...granted, feedback: { kind: "conflict" } };
    const failed = { ...granted, feedback: { kind: "run_failed", why: "It is hard." } };
    const rebased = { type: "StreamRebased", head: COMMIT };
    const passed = { type: "GatesPassed", purpose: "integration" };
    expect(roundsOf(historyOf(failed, conflict, rebased, passed))).toEqual([
      {
        title:
          "The trunk took other work that changed the same lines, so the committed change went back to be repaired on top of it",
        lines: [],
      },
      {
        title:
          "The committed change was put on top of the trunk, which had taken other work, so its commits have other names since",
        lines: ["Every check passed."],
      },
    ]);
  });

  it("are a diagnosis, a new plan and an answer of the analyst, in the order they came, and a later run bears the title of its new step", () => {
    const failure = { kind: "run_failed", why: "It is hard." };
    const route = { runtime: "fake" };
    const steps = [
      { title: "Add half of it", instructions: "Half." },
      { title: "Add the rest", instructions: "The rest." },
    ];
    const rounds = roundsOf(
      historyOf(
        { type: "DiagnosisStarted", step: 1, feedback: failure, route },
        { type: "DiagnosisFailed", step: 1, why: "It crashed.", usage },
        { type: "StepDiagnosed", step: 1, cause: "Cents.", evidence: "Line 3.", advice: "Convert.", usage },
        { type: "ReplanningStarted", step: 1, feedback: failure, route },
        { type: "ReplanningFailed", why: "It crashed.", usage },
        { type: "StreamReplanned", step: 1, steps, assumptions: [], usage, forecast },
        { type: "AnalystAsked", spentMicroUsd: 61_000_000, forecast, route },
        { type: "AnalystPostponed", ...held, why: "Out of quota.", usage },
        { type: "AnalystFailed", why: "No answer.", usage },
        {
          type: "AnalystSaidGoOn",
          forecast: { ...forecast, costMicroUsd: 90_000_000 },
          why: "Tests.",
          usage,
        },
        { ...runStarted, step: 2, attempt: 1 },
      ),
    );
    expect(rounds).toEqual([
      {
        title: "A diagnosis of why step 2 (Add the endpoint) does not pass",
        lines: [
          "At a cost of $1.23, it ended without a cause: It crashed.",
          "At a cost of $1.23, it answered.\nThe cause: Cents.\nWhat shows it: Line 3.\nThe advice: Convert.",
        ],
      },
      {
        title: "A new plan of step 2 (Add the endpoint) and of every step after it",
        lines: [
          "At a cost of $1.23, it ended without a plan: It crashed.",
          "At a cost of $1.23, it put these steps in their place:\n- Add half of it\n- Add the rest\nThe whole work was then forecast to cost $60.00.",
        ],
      },
      {
        title: "An analyst, asked when the work had spent $61.00 and its forecast was $60.00",
        lines: [
          "At a cost of $1.23, it gave no answer that could be used: No answer.",
          "At a cost of $1.23, it had the work go on, with a new forecast of $90.00: Tests.",
        ],
      },
      { title: "A run of step 3 (Add the rest), attempt 1, by fake/coder", lines: [] },
    ]);
  });

  it("are an analyst that had the rest planned again, or ended the work, and a new plan of a log with no forecast", () => {
    const asked = { type: "AnalystAsked", spentMicroUsd: 61_000_000, forecast, route: { runtime: "fake" } };
    const steps = [{ title: "Add both", instructions: "Both." }];
    const [first, second, ...others] = roundsOf(
      historyOf(
        asked,
        { type: "AnalystSaidReplan", why: "One change.", usage },
        { type: "StreamReplanned", step: 1, steps, assumptions: [], usage },
        asked,
        { type: "AnalystSaidEnd", why: "No price.", usage },
      ),
    );
    expect(others).toEqual([]);
    expect(first?.lines).toEqual([
      "At a cost of $1.23, it had the rest planned again: One change.",
      "At a cost of $1.23, it put these steps in their place:\n- Add both",
    ]);
    expect(second?.lines).toEqual([
      "At a cost of $1.23, it ended the work, which was taken up again since: No price.",
    ]);
  });
});
