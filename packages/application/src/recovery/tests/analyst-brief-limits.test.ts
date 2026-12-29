import {
  MAX_FINDING_CHARS,
  MAX_FINDING_PATH_CHARS,
  MAX_FINDINGS,
  MAX_GATE_NAME_CHARS,
  MAX_REMOTE_REFUSAL_DETAIL_CHARS,
  MAX_STEPS,
  MAX_SUMMARY_CHARS,
  PolicySchema,
} from "@boros/kernel";
import { filled, fullPlanOf } from "@boros/kernel/testing";
import { describe, expect, it } from "vitest";
import { RunRequestSchema } from "../../agent/run-contract.ts";
import { MAX_INTENT_CHARS } from "../../requests/interview-answer.ts";
import { runUntilIdle } from "../../service/run.ts";
import {
  ChecksWithTrunkReadApart,
  PROJECT_CHECKED_AFTER_EVERY_STEP,
} from "../../testing/checked-projects.ts";
import { testApplication } from "../../testing/fakes.ts";
import {
  costOfNextRun,
  mergeStreamThatGivesForecast,
  POLICY_WITH_ANALYST,
  requestsToAnalyst,
} from "../../testing/past-forecast.ts";
import { plan, stream, tell } from "../../testing/requests.ts";

const RUNS_OF_EACH_STEP = 3;
const RUNS_OF_ALL_STEPS = MAX_STEPS * RUNS_OF_EACH_STEP;
const COST_OF_A_RUN_MICRO_USD = 10;
const INTENT = filled("Sell books. ", MAX_INTENT_CHARS);
const SUMMARY = filled("It is done.", MAX_SUMMARY_CHARS);
const WHY_NO_ANSWER = filled("The analyst crashed.", MAX_SUMMARY_CHARS);
const DETAIL = filled("FAIL store.test.ts", MAX_REMOTE_REFUSAL_DETAIL_CHARS);

const policy = PolicySchema.parse({
  ...POLICY_WITH_ANALYST,
  maxAttemptsPerStep: RUNS_OF_EACH_STEP,
  gates: { ...POLICY_WITH_ANALYST.gates, rerunsOnFailure: 0 },
  routes: { ...POLICY_WITH_ANALYST.routes, review: { runtime: "other-family", model: "reader" } },
  review: { ...POLICY_WITH_ANALYST.review, fromTier: "T0", maxRounds: 3 },
});

const findingsOf = (review: number) =>
  Array.from({ length: MAX_FINDINGS }, (_, index) => ({
    path: filled(`src/review-${review}-model-${index}-`, MAX_FINDING_PATH_CHARS),
    line: 12,
    problem: filled(`Problem ${index} of the review ${review}.`, MAX_FINDING_CHARS),
    evidence: filled(`Evidence ${index} of the review ${review}.`, MAX_FINDING_CHARS),
  }));
const gateOf = (round: number) => filled(`gate-${round}-`, MAX_GATE_NAME_CHARS);

async function askAnalystAtEveryLimit() {
  const checks = new ChecksWithTrunkReadApart();
  const app = testApplication({ policy, checks, project: PROJECT_CHECKED_AFTER_EVERY_STEP });
  const { world } = app;
  await mergeStreamThatGivesForecast(app);
  world.requests.length = 0;
  world.rounds.length = 0;
  let reviews = 0;
  const countRuns = () => world.requests.filter(({ purpose }) => purpose === "implement").length;
  world.pathsChangedBySeal = async (_, _stream, ask) =>
    Array.from({ length: 100 }, (_path, index) => filled(`src/seal-${ask}-${index}-`, 1_000));
  world.onRun = ({ workspace: { path } }) => {
    world.memory.write(path, "prices.txt", `written by the run ${countRuns()}`);
    const isSecondRepair = reviews === 2;
    costOfNextRun(world, isSecondRepair ? 1_000_000 : COST_OF_A_RUN_MICRO_USD);
    return { kind: "succeeded", summary: SUMMARY };
  };
  checks.onChecks = () => {
    const isLastTry = countRuns() % RUNS_OF_EACH_STEP === 0 || countRuns() === RUNS_OF_ALL_STEPS + 1;
    return isLastTry ? { kind: "passed" } : { kind: "failed", gate: gateOf(countRuns()), detail: DETAIL };
  };
  world.onReview = () => {
    reviews += 1;
    costOfNextRun(world, COST_OF_A_RUN_MICRO_USD);
    return { verdict: "reject", findings: findingsOf(reviews) };
  };
  let asked = 0;
  world.onAnalyze = () => {
    asked += 1;
    costOfNextRun(world, 0);
    const isLastTryBeforeEnd = asked === 2 || asked === 4;
    return isLastTryBeforeEnd
      ? { answer: "end", why: "It is too much." }
      : { kind: "failed", why: WHY_NO_ANSWER };
  };
  await plan(app, stream, fullPlanOf(MAX_STEPS), "plan-full", INTENT);
  await runUntilIdle(app);
  expect(asked).toBe(2);

  world.onRun = () => {
    costOfNextRun(world, COST_OF_A_RUN_MICRO_USD);
    return { kind: "failed", why: SUMMARY };
  };
  await tell(app, stream, { type: "ResumeStream" });
  await runUntilIdle(app);
  expect(asked).toBe(4);
  const [, longest, , afterOrderedRun] = requestsToAnalyst(world);
  if (longest === undefined || afterOrderedRun === undefined) throw new Error("No analyst was asked.");
  return { longest, afterOrderedRun };
}

const askedAtEveryLimit = await askAnalystAtEveryLimit();

describe("the largest brief of an analyst", () => {
  it("parses as a run request with the longest plan and the longest history there can be", () => {
    const { longest: request } = askedAtEveryLimit;
    const { opening } = request.brief;
    const newestRound = RUNS_OF_ALL_STEPS + 4;
    const parts = [
      INTENT,
      ...fullPlanOf(MAX_STEPS).map(
        ({ title }, index) => `\n\n${index + 1}. ${title} (done and committed)\nDo part ${index}.x`,
      ),
      " left out, for the newest to fit.\n\n",
      `\n\n${newestRound}. A run of step ${MAX_STEPS} (`,
      `At a cost of $1.00, it ended its work and said: ${SUMMARY}\nThe check ${gateOf(62)} refused the work. What it printed is told below`,
      ...findingsOf(2).flatMap(({ path, problem, evidence }) => [`${path}:12: ${problem}`, evidence]),
      `The check ${gateOf(62)} refused the work. The end of what it printed:\n${DETAIL}`,
      "The work has spent $1.00. Its forecast was $0.40.",
      ...fullPlanOf(MAX_STEPS).map(({ title }, index) => `\n- Step ${index + 1}: ${title}\n`),
      ...findingsOf(1).map(({ path, problem }) => `\n- ${path}: ${problem}\n`),
      `gave no answer that could be used: ${WHY_NO_ANSWER}`,
      "`go_on`: the work goes on",
      "only its owner takes it up again.",
    ];
    expect(parts.filter((part) => !opening.includes(part))).toEqual([]);
    expect(opening.length).toBeGreaterThan(100_000);
    expect(RunRequestSchema.safeParse(request).error).toBeUndefined();
    expect(RunRequestSchema.safeParse(request).data).toEqual(request);
  });

  it("parses too with the words that tell of a run that its owner ordered", () => {
    const { longest, afterOrderedRun } = askedAtEveryLimit;
    const told =
      "\n\nAn analyst ended this work before, and its owner had it go on since.\n\nNothing moved since";
    const { opening } = afterOrderedRun.brief;
    expect(opening).toContain(told);
    expect(opening).toContain(`gave no answer that could be used: ${WHY_NO_ANSWER}`);
    expect(opening).toContain(" left out, for the newest to fit.\n\n");
    expect(RunRequestSchema.safeParse(afterOrderedRun).data).toEqual(afterOrderedRun);
    const longestWithWords = { ...longest, brief: { opening: `${longest.brief.opening}${told}` } };
    expect(RunRequestSchema.safeParse(longestWithWords).data).toEqual(longestWithWords);
  });
});
