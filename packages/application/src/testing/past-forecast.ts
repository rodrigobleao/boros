import { NO_USAGE, PolicySchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import type { RunRequest } from "../agent/run-contract.ts";
import { runUntilIdle } from "../service/run.ts";
import { TEST_POLICY, type TestApplication } from "./fakes.ts";
import { oneStep, plan } from "./requests.ts";
import type { FakeWorld } from "./world.ts";

export const MERGED_BEFORE: StreamId = StreamIdSchema.parse("merged-before");
export const COST_OF_MERGED_MICRO_USD = 10_000;
export const COST_OF_RUN_PAST_FORECAST_MICRO_USD = 30_000;
export const COST_OF_ANALYST_MICRO_USD = 500;

export const ANALYST_ROUTE = { runtime: "fake", model: "the-analyst" };

export const POLICY_WITH_ANALYST = PolicySchema.parse({
  ...TEST_POLICY,
  maxAttemptsPerStep: 2,
  routes: { ...TEST_POLICY.routes, diagnose: ANALYST_ROUTE },
});

export async function mergeStreamThatGivesForecast(app: TestApplication): Promise<void> {
  app.world.usage = { ...NO_USAGE, turns: 1, costMicroUsd: COST_OF_MERGED_MICRO_USD };
  await plan(app, MERGED_BEFORE, oneStep);
  await runUntilIdle(app);
}

export function costOfNextRun(world: FakeWorld, costMicroUsd: number): void {
  world.usage = { ...NO_USAGE, turns: 1, costMicroUsd };
}

function countCostOfAnalyst(world: FakeWorld): void {
  const answerOfAnalyst = world.onAnalyze;
  world.onAnalyze = (request) => {
    costOfNextRun(world, COST_OF_ANALYST_MICRO_USD);
    return answerOfAnalyst(request);
  };
}

export function sealStepsPastForecast(world: FakeWorld): void {
  world.onRun = () => {
    costOfNextRun(world, COST_OF_RUN_PAST_FORECAST_MICRO_USD);
    return { kind: "succeeded", summary: "done" };
  };
  countCostOfAnalyst(world);
}

export function failFirstRunPastForecast(world: FakeWorld): void {
  world.onRun = ({ attempt }) => {
    costOfNextRun(world, COST_OF_RUN_PAST_FORECAST_MICRO_USD);
    return attempt === 1
      ? { kind: "failed", why: "it does not build" }
      : { kind: "succeeded", summary: "done" };
  };
  countCostOfAnalyst(world);
}

export function requestsToAnalyst(world: FakeWorld): RunRequest[] {
  return world.requests.filter(({ purpose }) => purpose === "analyze");
}
