import {
  MAX_DIAGNOSIS_ADVICE_CHARS,
  MAX_DIAGNOSIS_CAUSE_CHARS,
  MAX_DIAGNOSIS_EVIDENCE_CHARS,
  MAX_FINDING_CHARS,
  MAX_INSTRUCTIONS_CHARS,
  MAX_SUMMARY_CHARS,
  PolicySchema,
} from "@boros/kernel";
import { expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import { DIAGNOSED, ONE_STEP } from "../testing/endings.ts";
import { type FakeEnding, FakeWorld, TEST_POLICY, testApplication } from "../testing/fakes.ts";
import { POLICY_OF_SHORT_LADDER } from "../testing/ladder-end.ts";
import {
  mergeStreamThatGivesForecast,
  POLICY_WITH_ANALYST,
  sealStepsPastForecast,
} from "../testing/past-forecast.ts";
import {
  describePlacesWithoutKeys,
  holdsPartOfPrintedKey,
  MARK_OF_PRINTED_KEY,
  type PlaceOfWords,
  TEXT_WITH_KEY,
} from "../testing/printed-keys.ts";
import { historyOf, oneStep, open, plan, stream, twoSteps } from "../testing/requests.ts";

const reader = { runtime: "fake", model: "reader" };
const ONE_ATTEMPT_THEN_DIAGNOSIS = PolicySchema.parse({
  ...TEST_POLICY,
  maxAttemptsPerStep: 1,
  gates: { rerunsOnFailure: 0 },
  replan: { times: 0 },
  routes: { ...TEST_POLICY.routes, diagnose: reader, rescue: reader },
});
const ONE_ATTEMPT_THEN_PLAN = PolicySchema.parse({
  ...TEST_POLICY,
  maxAttemptsPerStep: 1,
  routes: { ...TEST_POLICY.routes, plan: reader },
});
const READ_BY_REVIEWER = PolicySchema.parse({ ...TEST_POLICY, review: { fromTier: "T0" } });
const GAVE_UP: FakeEnding = { kind: "failed", why: "it does not build" };

async function workOnOneStep(world: FakeWorld, policy = TEST_POLICY) {
  const app = testApplication({ world, policy });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  return historyOf(app, stream);
}

function workWithRun(ending: FakeEnding) {
  const world = new FakeWorld();
  world.onRun = () => ending;
  return workOnOneStep(world, PolicySchema.parse({ ...TEST_POLICY, replan: { times: 0 } }));
}

function workWithVerdict(status: "blocked" | "out_of_reach" | "outside", summary: string) {
  return workWithRun({ kind: "answered", answer: { status, summary } });
}

function workWithReview(answer: ReturnType<FakeWorld["onReview"]>) {
  const world = new FakeWorld();
  world.onReview = () => answer;
  return workOnOneStep(world, READ_BY_REVIEWER);
}

function workWithFinding(words: Readonly<{ problem?: string; evidence?: string }>) {
  const finding = { path: "src/model.ts", problem: "It rounds.", evidence: "It gives 5.03.", ...words };
  return workWithReview({ verdict: "reject", findings: [finding] });
}

function workWithDiagnosis(answer: unknown) {
  const world = new FakeWorld();
  world.onRun = () => GAVE_UP;
  world.onDiagnose = () => answer;
  return workOnOneStep(world, ONE_ATTEMPT_THEN_DIAGNOSIS);
}

async function workWithPlan(answer: unknown) {
  const app = testApplication({ policy: ONE_ATTEMPT_THEN_PLAN });
  app.world.onPlan = () => answer;
  await open(app, stream);
  await runUntilIdle(app);
  return historyOf(app, stream);
}

function workWithNewPlan(answer: unknown) {
  const world = new FakeWorld();
  world.onRun = ({ instructions }) =>
    instructions === oneStep[0]?.instructions ? GAVE_UP : { kind: "succeeded", summary: "done" };
  world.onReplan = () => answer;
  return workOnOneStep(world, ONE_ATTEMPT_THEN_PLAN);
}

async function workWithAnalyst(answer: unknown) {
  const app = testApplication({ policy: POLICY_WITH_ANALYST });
  await mergeStreamThatGivesForecast(app);
  app.world.onAnalyze = () => answer;
  sealStepsPastForecast(app.world);
  await plan(app, stream, twoSteps);
  await runUntilIdle(app);
  return historyOf(app, stream);
}

function workWithAnalystAtLadderEnd(why: string) {
  const world = new FakeWorld();
  let rounds = 0;
  world.onGates = () => {
    rounds += 1;
    return { kind: "failed", gate: "tests", detail: `src/a.ts:${rounds} is wrong` };
  };
  world.onAnalyze = () => ({ answer: "stop", why });
  return workOnOneStep(world, POLICY_OF_SHORT_LADDER);
}

const placeOfWhy = (
  place: string,
  recordedIn: PlaceOfWords["recordedIn"],
  record: PlaceOfWords["record"],
  maxChars = MAX_SUMMARY_CHARS,
): PlaceOfWords => ({ place, recordedIn, maxChars, record });

const failed = (why: string) => ({ kind: "failed", why }) as const;
const postponed = (why: string) => ({ kind: "postponed", why }) as const;
const invalid = (why: string) => ({ kind: "invalid_request", why }) as const;

describePlacesWithoutKeys("what an agent that works said", [
  placeOfWhy("its summary", "RunSucceeded", (summary) => workWithRun({ kind: "succeeded", summary })),
  placeOfWhy("why it is blocked", "RunFailed", (why) => workWithVerdict("blocked", why)),
  placeOfWhy("what is out of its reach", "RunOutOfReach", (why) => workWithVerdict("out_of_reach", why)),
  placeOfWhy("the fault outside its work", "RunBlockedOutside", (why) => workWithVerdict("outside", why)),
  placeOfWhy("why it failed", "RunFailed", (why) => workWithRun(failed(why))),
  placeOfWhy("how it went past its limit", "RunPastLimit", (why) =>
    workWithRun({ ...failed(why), cause: "time_limit" }),
  ),
  placeOfWhy("why it was put off", "RunPostponed", (why) => workWithRun(postponed(why))),
]);

describePlacesWithoutKeys("what the vendor said of a request that it called invalid", [
  placeOfWhy("of a run", "RequestCalledInvalid", (why) => workWithRun(invalid(why))),
  placeOfWhy("of a review", "RequestCalledInvalid", (why) => workWithReview(invalid(why))),
  placeOfWhy("of a diagnosis", "RequestCalledInvalid", (why) => workWithDiagnosis(invalid(why))),
  placeOfWhy("of a planning", "RequestCalledInvalid", (why) => workWithPlan(invalid(why))),
  placeOfWhy("of a new plan", "RequestCalledInvalid", (why) => workWithNewPlan(invalid(why))),
  placeOfWhy("of an analyst", "RequestCalledInvalid", (why) => workWithAnalyst(invalid(why))),
  placeOfWhy("in the reason of the stop", "StreamParked", (why) => workWithRun(invalid(why))),
]);

describePlacesWithoutKeys("what an agent that reads said", [
  placeOfWhy("a problem", "ReviewRejected", (problem) => workWithFinding({ problem }), MAX_FINDING_CHARS),
  placeOfWhy(
    "the evidence of a problem",
    "ReviewRejected",
    (evidence) => workWithFinding({ evidence }),
    MAX_FINDING_CHARS,
  ),
  placeOfWhy("why a review failed", "ReviewFailed", (why) => workWithReview(failed(why))),
  placeOfWhy("why a review was put off", "ReviewPostponed", (why) => workWithReview(postponed(why))),
  placeOfWhy(
    "a cause",
    "StepDiagnosed",
    (cause) => workWithDiagnosis({ ...DIAGNOSED, cause }),
    MAX_DIAGNOSIS_CAUSE_CHARS,
  ),
  placeOfWhy(
    "the evidence of a cause",
    "StepDiagnosed",
    (evidence) => workWithDiagnosis({ ...DIAGNOSED, evidence }),
    MAX_DIAGNOSIS_EVIDENCE_CHARS,
  ),
  placeOfWhy(
    "an advice",
    "StepDiagnosed",
    (advice) => workWithDiagnosis({ ...DIAGNOSED, advice }),
    MAX_DIAGNOSIS_ADVICE_CHARS,
  ),
  placeOfWhy("why a diagnosis failed", "DiagnosisFailed", (why) => workWithDiagnosis(failed(why))),
]);

describePlacesWithoutKeys("what an analyst said", [
  placeOfWhy("why to go on", "AnalystSaidGoOn", (why) =>
    workWithAnalyst({ answer: "go_on", forecastUsd: 5, why }),
  ),
  placeOfWhy("why to plan again", "AnalystSaidReplan", (why) => workWithAnalyst({ answer: "replan", why })),
  placeOfWhy("why to end", "AnalystSaidEnd", (why) => workWithAnalyst({ answer: "end", why })),
  placeOfWhy("why it failed", "AnalystFailed", (why) => workWithAnalyst(failed(why))),
  placeOfWhy(
    "why to stop at the end of the ladder",
    "AnalystSaidStopAtLadderEnd",
    workWithAnalystAtLadderEnd,
  ),
]);

describePlacesWithoutKeys("what a planner said", [
  placeOfWhy(
    "the instructions of a step",
    "StreamPlanned",
    (instructions) => workWithPlan({ ...ONE_STEP, steps: [{ title: "Do the work", instructions }] }),
    MAX_INSTRUCTIONS_CHARS,
  ),
  placeOfWhy("an assumption", "StreamPlanned", (assumed) =>
    workWithPlan({ ...ONE_STEP, assumptions: [assumed] }),
  ),
  placeOfWhy("why it failed", "PlanningFailed", (why) => workWithPlan(failed(why))),
  placeOfWhy("an assumption of a new plan", "StreamReplanned", (assumed) =>
    workWithNewPlan({ ...ONE_STEP, assumptions: [assumed] }),
  ),
]);

it("records the mark alone as the title of a step that holds a key", async () => {
  const history = await workWithPlan({ steps: [{ title: TEXT_WITH_KEY, instructions: "Do it." }] });
  expect(history.map(({ body }) => body)).toContainEqual(
    expect.objectContaining({
      type: "StreamPlanned",
      plan: [expect.objectContaining({ title: MARK_OF_PRINTED_KEY })],
    }),
  );
  expect(holdsPartOfPrintedKey(JSON.stringify(history))).toBe(false);
});

it("records every word of a step that is as long as its instructions may be", async () => {
  const instructions = "i".repeat(MAX_INSTRUCTIONS_CHARS);
  const history = await workWithPlan({ steps: [{ title: "Do the work", instructions }] });
  expect(history.map(({ body }) => body)).toContainEqual(
    expect.objectContaining({ type: "StreamPlanned", plan: [expect.objectContaining({ instructions })] }),
  );
});
