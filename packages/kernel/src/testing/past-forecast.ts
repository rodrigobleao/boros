import { evolve } from "../evolve/evolve.ts";
import type { Plan } from "../plan/plan.ts";
import type { Forecast, PolicyAndMergedStreams } from "../policy/forecast.ts";
import { PolicySchema } from "../policy/policy.ts";
import { StreamEventSchema } from "../state/events.ts";
import { ABSENT, type StreamState } from "../state/state.ts";
import { TEST_POLICY } from "./arbitraries.ts";
import {
  gaveUp,
  ONE_STEP,
  passed,
  planned,
  ran,
  rejected,
  reviewing,
  saidEnd,
  saidReplan,
  sealed,
  start,
  TWO_STEPS,
  told,
} from "./telling.ts";

export const ANALYST_ROUTE = { runtime: "claude", model: "the-strongest" };

export const FORECAST_OF_ONE_STEP: Forecast = { costMicroUsd: 1_000_000, basis: "all_streams", streams: 1 };

export function policyWithForecastOfOneDollar(
  rest: object = {},
  routes: object = {},
): PolicyAndMergedStreams {
  const limits = PolicySchema.parse({
    ...TEST_POLICY,
    ...rest,
    routes: { ...TEST_POLICY.routes, diagnose: ANALYST_ROUTE, ...routes },
  });
  return { ...limits, mergedStreams: [{ steps: 1, costMicroUsd: FORECAST_OF_ONE_STEP.costMicroUsd }] };
}

export function costingMicroUsd<Report extends { readonly usage: object }>(
  report: Report,
  costMicroUsd: number,
) {
  return { ...report, usage: { ...report.usage, costMicroUsd } };
}

export function readyAfterSpending(limits: PolicyAndMergedStreams, costMicroUsd: number): StreamState {
  return told(limits, planned(limits, ONE_STEP), start, costingMicroUsd(gaveUp, costMicroUsd)).after;
}

export function plannedBeforeForecasts(plan: Plan): StreamState {
  return evolve(ABSENT, StreamEventSchema.parse({ type: "StreamPlanned", intent: "a request", plan }));
}

export const SPENT_PAST_FORECAST_MICRO_USD = FORECAST_OF_ONE_STEP.costMicroUsd + 1;

export function analyzing(limits: PolicyAndMergedStreams): StreamState {
  return told(limits, readyAfterSpending(limits, SPENT_PAST_FORECAST_MICRO_USD), start).after;
}

export const NOTHING_MOVED = { steps: [], findings: [], checks: [] };

export const PLANNER_ROUTE = { runtime: "claude", model: "the-planner" };

export const SPENT_PAST_FORECAST_OF_TWO_STEPS_MICRO_USD = 2 * FORECAST_OF_ONE_STEP.costMicroUsd + 1;

export function atSecondStepAfter(limits: PolicyAndMergedStreams, ...ending: object[]): StreamState {
  return told(limits, planned(limits, TWO_STEPS), start, ran, passed, sealed, start, ...ending).after;
}

export function analyzingAtSecondStep(limits: PolicyAndMergedStreams): StreamState {
  const failedPastForecast = costingMicroUsd(gaveUp, SPENT_PAST_FORECAST_OF_TWO_STEPS_MICRO_USD);
  return told(limits, atSecondStepAfter(limits, failedPastForecast), start).after;
}

export function replanningForAnalyst(limits: PolicyAndMergedStreams): StreamState {
  return told(limits, analyzingAtSecondStep(limits), saidReplan).after;
}

function endedWithStepLeft(limits: PolicyAndMergedStreams): StreamState {
  return told(limits, analyzingAtSecondStep(limits), saidEnd).after;
}

function endedWithEveryStepSealed(limits: PolicyAndMergedStreams): StreamState {
  const failedPastForecast = costingMicroUsd(gaveUp, SPENT_PAST_FORECAST_MICRO_USD);
  return told(limits, reviewing(limits), rejected, start, failedPastForecast, start, saidEnd).after;
}

export const STREAMS_ENDED_BY_ANALYST = [
  { left: "a step left", ended: endedWithStepLeft, allSealed: false, place: { step: 1, attempt: 2 } },
  {
    left: "every step sealed",
    ended: endedWithEveryStepSealed,
    allSealed: true,
    place: { step: 0, attempt: 2 },
  },
] as const;
