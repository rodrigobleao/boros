import { type Plan, PlanSchema, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { stopStrays } from "../agent/work.ts";
import { runUntilIdle } from "../service/run.ts";
import { CALLS_FROM_THE_TRUNK_ON, CALLS_OF_A_STEP, CALLS_OF_LOOKING_FOR_A_GUIDE } from "../testing/calls.ts";
import { sequentialIds } from "../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../testing/deaths.ts";
import { FakeWorld, type TestApplication, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import {
  COST_OF_MERGED_MICRO_USD,
  costOfNextRun,
  mergeStreamThatGivesForecast,
  POLICY_WITH_ANALYST,
  requestsToAnalyst,
} from "../testing/past-forecast.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell, twoSteps } from "../testing/requests.ts";

const POLICY = PolicySchema.parse({
  ...POLICY_WITH_ANALYST,
  routes: { ...POLICY_WITH_ANALYST.routes, review: { runtime: "fake", model: "the-reviewer" } },
});
const THREE_STEPS = PlanSchema.parse([
  ...twoSteps,
  { title: "Add the page", instructions: "Show the books." },
]);
const COST_PAST_FORECAST_OF_THREE_STEPS_MICRO_USD = 4 * COST_OF_MERGED_MICRO_USD;
const FINDING = {
  path: "src/model.ts",
  line: 12,
  problem: "One test is missing.",
  evidence: "No test reads the price of a book with a discount.",
};

const PATHS_OF_SEALED_STEPS_ASKED = 2;
const ANALYST_RUN = 1;
const PARK_TOLD = 1;
const WORKSPACE_CLEARED = 1;
const REVIEWER_RUN = 1;
const CALLS_OF_A_REVIEW = WORKSPACE_CLEARED + CALLS_OF_LOOKING_FOR_A_GUIDE + REVIEWER_RUN;

const ENDED_BY_ANALYST = [
  {
    left: "a step left",
    steps: THREE_STEPS,
    calls: CALLS_OF_A_STEP + PATHS_OF_SEALED_STEPS_ASKED + ANALYST_RUN + PARK_TOLD,
    fromOrderOn: [
      "StreamResumed",
      "RunStarted",
      "RunSucceeded",
      "GatesPassed",
      "StepSealed",
      "AnalystAsked",
      "AnalystSaidEnd",
      "StreamParked",
    ],
  },
  {
    left: "every step sealed",
    steps: oneStep,
    calls: CALLS_OF_A_STEP + CALLS_OF_A_REVIEW + CALLS_FROM_THE_TRUNK_ON,
    fromOrderOn: [
      "StreamResumed",
      "RunStarted",
      "RunSucceeded",
      "GatesPassed",
      "StepSealed",
      "ChangeAssessed",
      "ReviewPassed",
      "StreamMerged",
    ],
  },
];

async function projectWithStreamEndedByAnalyst(steps: Plan) {
  const parts = { store: new MemoryStore(), world: new FakeWorld(), policy: POLICY };
  const { world } = parts;
  const earlier = testApplication({ ...parts, ids: sequentialIds("earlier") });
  await mergeStreamThatGivesForecast(earlier);
  world.onAnalyze = () => ({ answer: "end", why: "One test is missing, and it costs too much." });
  world.onChange = () => ({ paths: ["src/model.ts", "package.json"], lines: 12 });
  world.onReview = () => ({ verdict: "reject", findings: [FINDING] });
  world.onRun = () => {
    costOfNextRun(world, COST_PAST_FORECAST_OF_THREE_STEPS_MICRO_USD);
    return { kind: "succeeded", summary: "done" };
  };
  await plan(earlier, stream, steps);
  await runUntilIdle(earlier);
  expect(await statusOf(earlier, stream)).toMatchObject({ status: "parked", reason: "ended_by_analyst" });
  world.onReview = () => ({ verdict: "approve", findings: [] });
  world.requests.length = 0;
  return parts;
}

async function orderToGoOn(app: TestApplication): Promise<void> {
  await tell(app, stream, { type: "ResumeStream" });
  await runUntilIdle(app);
}

async function eventsFromOrderOn(app: TestApplication): Promise<string[]> {
  const types = (await historyOf(app, stream)).map(({ body }) => body.type);
  return types.slice(types.indexOf("StreamResumed"));
}

function runsAskedOf({ requests }: FakeWorld): number {
  return requests.filter(({ purpose }) => purpose === "implement").length;
}

describe.each(ENDED_BY_ANALYST)(
  "the process dying at any call, once the owner had a stream go on that its analyst ended with $left",
  ({ steps, calls, fromOrderOn }) => {
    it("dies at every call that the work makes: none is left out", async () => {
      const parts = await projectWithStreamEndedByAnalyst(steps);
      const app = testApplication(parts);
      expect(await callsIn(app, orderToGoOn)).toBe(calls);
      expect(await eventsFromOrderOn(app)).toEqual(fromOrderOn);
    });

    it.each(everyDeath(calls))(
      "at call $atCall, $moment it took effect: the order gives one run, and no question to the analyst before it",
      async (death) => {
        const parts = await projectWithStreamEndedByAnalyst(steps);
        const dying = mortal(testApplication({ ...parts, ids: sequentialIds("first") }), death);
        await Promise.race([orderToGoOn(dying.app), dying.died]);
        await dying.atRest();

        const survivor = testApplication({ ...parts, ids: sequentialIds("second") });
        await stopStrays(survivor);
        await runUntilIdle(survivor);

        expect(await eventsFromOrderOn(survivor)).toEqual(fromOrderOn);
        expect(runsAskedOf(parts.world)).toBe(1);
        const questions = fromOrderOn.filter((type) => type === "AnalystAsked").length;
        expect(requestsToAnalyst(parts.world)).toHaveLength(questions);
      },
    );
  },
);
