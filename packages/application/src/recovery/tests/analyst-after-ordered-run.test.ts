import { PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { testApplication } from "../../testing/fakes.ts";
import {
  COST_OF_ANALYST_MICRO_USD,
  COST_OF_RUN_PAST_FORECAST_MICRO_USD,
  costOfNextRun,
  mergeStreamThatGivesForecast,
  POLICY_WITH_ANALYST,
  requestsToAnalyst,
} from "../../testing/past-forecast.ts";
import { historyOf, oneStep, plan, statusOf, stream, tell } from "../../testing/requests.ts";
import { ANALYST_JSON_SCHEMA, ANALYST_JSON_SCHEMA_WHEN_NOTHING_MOVED } from "../analyst-answer.ts";

const POLICY = PolicySchema.parse({
  ...POLICY_WITH_ANALYST,
  maxAttemptsPerStep: 5,
  routes: { ...POLICY_WITH_ANALYST.routes, review: { runtime: "fake", model: "the-reviewer" } },
});
const FINDING = {
  path: "src/model.ts",
  line: 12,
  problem: "One test is missing.",
  evidence: "No test reads the price of a book with a discount.",
};
const FORECAST_PASSED_BY_ONE_MORE_RUN_USD = 0.07;

const END = { answer: "end", why: "One test is missing, and it costs too much." };
const GO_ON = {
  answer: "go_on",
  forecastUsd: FORECAST_PASSED_BY_ONE_MORE_RUN_USD,
  why: "The last run wrote most of the test.",
};
const GO_ON_WITHOUT_REASON = { answer: "go_on", forecastUsd: FORECAST_PASSED_BY_ONE_MORE_RUN_USD };

const ENDED_AND_HAD_GO_ON = "An analyst ended this work before, and its owner had it go on since.";
const NOTHING_MOVED =
  "Nothing moved since the last answer of an analyst that was taken, or since the work was planned when there was none: no step was done, no finding of a review was closed, and no check that refused the work passes now.";
const MAY_NOT_GO_ON = "So the work may not go on as it is planned.";

async function streamOrderedToGoOn(sealsItsStep: boolean, answers: unknown[]) {
  const app = testApplication({ policy: POLICY });
  const { world } = app;
  await mergeStreamThatGivesForecast(app);
  const left = [...answers];
  world.onAnalyze = () => {
    costOfNextRun(world, COST_OF_ANALYST_MICRO_USD);
    return left.shift();
  };
  world.onChange = () => ({ paths: ["src/model.ts", "package.json"], lines: 12 });
  world.onReview = () => {
    costOfNextRun(world, 0);
    return { verdict: "reject", findings: [FINDING] };
  };
  world.onRun = () => {
    costOfNextRun(world, COST_OF_RUN_PAST_FORECAST_MICRO_USD);
    return sealsItsStep && requestsToAnalyst(world).length === 0
      ? { kind: "succeeded", summary: "done" }
      : { kind: "failed", why: "it does not build" };
  };
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  expect(await statusOf(app, stream)).toMatchObject({
    status: "parked",
    reason: "ended_by_analyst",
    at: { allSealed: sealsItsStep },
  });

  await tell(app, stream, { type: "ResumeStream" });
  await runUntilIdle(app);
  const types = (await historyOf(app, stream)).map(({ body }) => body.type);
  const [, ...sinceOrder] = requestsToAnalyst(world);
  return {
    eventsFromOrderOn: types.slice(types.indexOf("StreamResumed")),
    questionsSinceOrder: sinceOrder.map(({ answer, brief }) => ({ answer, brief: brief.opening })),
  };
}

describe.each([
  { left: "a step left", sealsItsStep: false },
  { left: "every step sealed", sealsItsStep: true },
])(
  "a stream that its analyst ended with $left, once its owner had it go on and its run moved nothing",
  ({ sealsItsStep }) => {
    it("has its analyst told of the order and offered to go on, goes on when it says so, and is asked by the rule of today after that", async () => {
      const { eventsFromOrderOn, questionsSinceOrder } = await streamOrderedToGoOn(sealsItsStep, [
        END,
        GO_ON,
        END,
      ]);
      expect(eventsFromOrderOn.filter((type) => type !== "StepRetryGranted")).toEqual([
        "StreamResumed",
        "RunStarted",
        "RunFailed",
        "AnalystAsked",
        "AnalystSaidGoOn",
        "RunStarted",
        "RunFailed",
        "AnalystAsked",
        "AnalystSaidEnd",
        "StreamParked",
      ]);
      const [first, second] = questionsSinceOrder;
      expect(questionsSinceOrder).toHaveLength(2);
      expect(first?.answer).toEqual(ANALYST_JSON_SCHEMA);
      expect(first?.brief).toContain(
        `\n\n${ENDED_AND_HAD_GO_ON}\n\n${NOTHING_MOVED}\n\nAnswer \`go_on\`, \`replan\` or \`end\`.`,
      );
      expect(first?.brief).not.toContain(MAY_NOT_GO_ON);

      expect(second?.answer).toEqual(ANALYST_JSON_SCHEMA_WHEN_NOTHING_MOVED);
      expect(second?.brief).toContain(
        `\n\n${NOTHING_MOVED} ${MAY_NOT_GO_ON}\n\nAnswer \`replan\` or \`end\`.`,
      );
      expect(second?.brief).not.toContain(ENDED_AND_HAD_GO_ON);
    });

    it("has the same offer and the same words after an answer that could not be used", async () => {
      const { questionsSinceOrder } = await streamOrderedToGoOn(sealsItsStep, [
        END,
        GO_ON_WITHOUT_REASON,
        END,
      ]);
      expect(questionsSinceOrder).toHaveLength(2);
      for (const { answer, brief } of questionsSinceOrder) {
        expect(answer).toEqual(ANALYST_JSON_SCHEMA);
        expect(brief).toContain(`\n\n${ENDED_AND_HAD_GO_ON}\n\n${NOTHING_MOVED}\n\n`);
        expect(brief).not.toContain(MAY_NOT_GO_ON);
      }
      expect(questionsSinceOrder[1]?.brief).toContain("You were asked before, and gave no answer");
    });
  },
);
