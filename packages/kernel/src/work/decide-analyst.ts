import type { Forecast } from "../policy/forecast.ts";
import type { Policy } from "../policy/policy.ts";
import { analystRoutingOf, plannerOf } from "../policy/routing.ts";
import { accept } from "../shared/result.ts";
import type { AnalysisOutcome } from "./commands.ts";
import {
  type CommandOf,
  type Decision,
  dollarsAndCents,
  holdOfPostponedRoute,
  movedBy,
  reject,
  type StateIn,
} from "./decision.ts";
import type { StreamEvent } from "./events.ts";
import { rememberLatestHold, type Start } from "./held.ts";
import { hasAnythingMoved } from "./movement.ts";
import { forecastPassedBy } from "./progress.ts";
import type { RunUsage } from "./run.ts";
import type { StreamState } from "./state.ts";

const NOTHING_LEFT_TO_PLAN =
  "Every step of the work is done and committed, so nothing is left to plan again.";

const NOTHING_MOVED =
  "Nothing moved since the last answer of an analyst that was taken, or since the work was planned when there was none, so the work may not go on as it is planned.";

export function askAnalystPastForecast(ready: StateIn<"ready">, start: Start, policy: Policy): StreamEvent[] {
  const forecast = forecastPassedBy(ready, policy);
  if (forecast === undefined) return [];
  return [{ type: "AnalystAsked", spentMicroUsd: ready.spentMicroUsd, forecast, ...start }];
}

function askAnalystAgainOrPark(
  state: StateIn<"analyzing">,
  { why, usage }: { readonly why: string; readonly usage: RunUsage },
  policy: Policy,
): Decision {
  const failed: StreamEvent = { type: "AnalystFailed", why, usage };
  const tries = state.failures + 1;
  if (tries < policy.maxAttemptsPerStep) return accept([failed]);
  const detail = `The analyst ended ${tries} times without an answer that could be used.`;
  return accept([failed, { type: "StreamParked", reason: "effect_failed", detail }]);
}

function goOnOrRefuse(
  state: StateIn<"analyzing">,
  { forecastMicroUsd, why }: Extract<AnalysisOutcome, { readonly kind: "go_on" }>,
  usage: RunUsage,
  policy: Policy,
): Decision {
  if (!hasAnythingMoved(state.movement.moved)) {
    return askAnalystAgainOrPark(state, { why: NOTHING_MOVED, usage }, policy);
  }
  const spent = state.spentMicroUsd + usage.costMicroUsd;
  if (forecastMicroUsd <= spent) {
    const refused = `The new forecast of ${dollarsAndCents(forecastMicroUsd)} is not above the ${dollarsAndCents(spent)} that the stream spent, this session included.`;
    return askAnalystAgainOrPark(state, { why: refused, usage }, policy);
  }
  const forecast: Forecast = { costMicroUsd: forecastMicroUsd, basis: "analyst", streams: 0 };
  return accept([{ type: "AnalystSaidGoOn", forecast, why, usage }]);
}

function planRestAgainOrRefuse(
  state: StateIn<"analyzing">,
  { why, usage }: { readonly why: string; readonly usage: RunUsage },
  policy: Policy,
): Decision {
  const { allSealed, step } = state;
  if (allSealed) return askAnalystAgainOrPark(state, { why: NOTHING_LEFT_TO_PLAN, usage }, policy);
  const said: StreamEvent = { type: "AnalystSaidReplan", why, usage };
  const feedback = { kind: "asked_by_analyst", why } as const;
  return accept([said, { type: "ReplanningStarted", step, feedback, route: plannerOf(policy) }]);
}

export function onAnalysisReport(
  state: StreamState,
  command: CommandOf<"ReportAnalysis">,
  policy: Policy,
): Decision {
  if (state.status !== "analyzing") return reject(state, "stale_report");
  const { outcome, usage } = command;
  switch (outcome.kind) {
    case "go_on":
      return goOnOrRefuse(state, outcome, usage, policy);
    case "replan":
      return planRestAgainOrRefuse(state, { why: outcome.why, usage }, policy);
    case "end":
      return accept([
        { type: "AnalystSaidEnd", why: outcome.why, usage },
        { type: "StreamParked", reason: "ended_by_analyst", detail: outcome.why },
      ]);
    case "failed":
      return askAnalystAgainOrPark(state, { why: outcome.why, usage }, policy);
    case "postponed": {
      const { route: asked, standsInFor, otherHolds, holdOfRun } = state;
      const held = holdOfPostponedRoute(asked, outcome);
      const asking = { asked, standsInFor, otherHolds: rememberLatestHold(otherHolds, holdOfRun) };
      const moved = movedBy(asking, analystRoutingOf(policy).whileHeld, held);
      return accept([{ type: "AnalystPostponed", ...held, ...moved, usage }]);
    }
  }
}
