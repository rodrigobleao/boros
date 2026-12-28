import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { testApplication } from "../../testing/fakes.ts";
import {
  COST_OF_RUN_PAST_FORECAST_MICRO_USD,
  costOfNextRun,
  mergeStreamThatGivesForecast,
  POLICY_WITH_ANALYST,
} from "../../testing/past-forecast.ts";
import { historyOf, plan, statusOf, stream, twoSteps } from "../../testing/requests.ts";
import { reportOf } from "../report.ts";

const OF_ANALYST = { title: "Add the endpoint and its page", instructions: "Expose and show the books." };
const OF_LADDER = { title: "Add the route", instructions: "Only the route." };
const NO_RUNG = { reached: 0, solved: 0 };

async function reportStreamPlannedAgain(instructionsThatFail: readonly string[]) {
  const app = testApplication({ policy: POLICY_WITH_ANALYST });
  await mergeStreamThatGivesForecast(app);
  const { world } = app;
  const plans = [OF_ANALYST, OF_LADDER];
  world.onRun = ({ instructions }) => {
    const isFirstPlan = instructions === "Expose the books.";
    costOfNextRun(world, isFirstPlan ? COST_OF_RUN_PAST_FORECAST_MICRO_USD : 1);
    return instructionsThatFail.includes(instructions)
      ? { kind: "failed", why: "it does not build" }
      : { kind: "succeeded", summary: "done" };
  };
  world.onAnalyze = () => ({ answer: "replan", why: "The endpoint and its page are one change." });
  world.onReplan = () => {
    costOfNextRun(world, 1);
    return { steps: plans.splice(0, 1), assumptions: [] };
  };
  await plan(app, stream, twoSteps);
  await runUntilIdle(app);
  expect((await statusOf(app, stream)).status).toBe("merged");
  return reportOf([await historyOf(app, stream)]).ladder;
}

describe("the report of the ladder, for a stream whose analyst asked for a new plan", () => {
  it("counts no new plan and no rung, and counts the step that was left and the one in its place", async () => {
    expect(await reportStreamPlannedAgain(["Expose the books."])).toMatchObject({
      attempts: { reached: 3, solved: 2 },
      rescue: NO_RUNG,
      replan: NO_RUNG,
      diagnosis: { asked: 0, replanned: 0 },
    });
  });

  it("counts the new plan that the ladder asked for later, once", async () => {
    expect(await reportStreamPlannedAgain(["Expose the books.", OF_ANALYST.instructions])).toMatchObject({
      attempts: { reached: 4, solved: 2 },
      replan: { reached: 1, solved: 1 },
      diagnosis: { asked: 1, replanned: 1 },
    });
  });
});
