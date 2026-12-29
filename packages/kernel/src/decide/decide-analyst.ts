import type { RunUsage } from "../plan/run.ts";
import type { Forecast } from "../policy/forecast.ts";
import type { Policy } from "../policy/policy.ts";
import type { Held } from "../policy/request.ts";
import { analystRoutingOf, plannerOf } from "../policy/routing.ts";
import { describeStepFailure, parkWithNoRungLeft } from "../retry/ladder.ts";
import { type GoOnAtLadderEnd, judgeGoOnAtLadderEnd } from "../retry/ladder-end-go-on.ts";
import { accept } from "../shared/result.ts";
import type { AnalysisOutcome } from "../state/commands.ts";
import {
  type CommandOf,
  type Decision,
  dollarsAndCents,
  holdOfPostponedRoute,
  movedBy,
  reject,
  type StateIn,
} from "../state/decision.ts";
import type { StreamEvent } from "../state/events.ts";
import type { Start } from "../state/held.ts";
import { putOffOrParkInvalidRequest } from "../state/invalid-request.ts";
import {
  canGoOnPastForecast,
  forecastThatHoldsNextRun,
  groundsToGoOnPastForecast,
} from "../state/progress.ts";
import type { AnalyzingAtLadderEnd, AnalyzingPastForecast, StreamState } from "../state/state.ts";
import { saidWithoutNewPlan } from "./decide-ladder.ts";

const NOTHING_LEFT_TO_PLAN =
  "Every step of the work is done and committed, so nothing is left to plan again.";

const NOTHING_MOVED =
  "Nothing moved since the last answer of an analyst that was taken, or since the work was planned when there was none, so the work may not go on as it is planned.";

const LET_GO_ON_ALREADY =
  "The last answer at the end of the ladder was to go on after this same refusal of the same lines, so the step may not go on after it again.";

const WHY_GO_ON_AT_LADDER_END_IS_REFUSED: Readonly<
  Record<Exclude<GoOnAtLadderEnd, "may_be_answered">, string>
> = { nothing_moved: NOTHING_MOVED, let_go_on_already: LET_GO_ON_ALREADY };

const ANSWER_OF_PAST_FORECAST =
  "The answer is one to a stream that passed its forecast, and what was asked is about a step that used every rung of the ladder.";

const ANSWER_OF_LADDER_END =
  "The answer is one to a step that used every rung of the ladder, and what was asked is about a stream that passed its forecast.";

type OutcomeOf<Kind extends AnalysisOutcome["kind"]> = Extract<AnalysisOutcome, { readonly kind: Kind }>;
type WhyAndUsage = { readonly why: string; readonly usage: RunUsage };

export function askAnalystPastForecast(ready: StateIn<"ready">, start: Start, policy: Policy): StreamEvent[] {
  const forecast = forecastThatHoldsNextRun(ready, policy);
  if (forecast === undefined) return [];
  return [{ type: "AnalystAsked", spentMicroUsd: ready.spentMicroUsd, forecast, ...start }];
}

export function parkWithoutAnswer(state: StreamState, why: string, policy: Held): StreamEvent {
  if (state.status !== "analyzing" || state.question !== "ladder_end") {
    return { type: "StreamParked", reason: "effect_failed", detail: why };
  }
  const failure = describeStepFailure(state.failure);
  const detail = state.endedAt.status === "replanning" ? saidWithoutNewPlan(failure) : failure;
  return parkWithNoRungLeft(state, policy, state.failure, detail);
}

function askAnalystAgainOrPark(
  state: StateIn<"analyzing">,
  { why, usage }: WhyAndUsage,
  policy: Held,
): Decision {
  const failed: StreamEvent = { type: "AnalystFailed", why, usage };
  const tries = state.failures + 1;
  if (tries < policy.maxAttemptsPerStep) return accept([failed]);
  const detail = `The analyst ended ${tries} times without an answer that could be used.`;
  return accept([failed, parkWithoutAnswer(state, detail, policy)]);
}

function goOnOrRefuse(
  state: AnalyzingPastForecast,
  { forecastMicroUsd, why }: OutcomeOf<"go_on">,
  usage: RunUsage,
  policy: Held,
): Decision {
  if (!canGoOnPastForecast(groundsToGoOnPastForecast(state))) {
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

function decideAnswerPastForecast(
  state: AnalyzingPastForecast,
  outcome: OutcomeOf<"go_on" | "end">,
  usage: RunUsage,
  policy: Held,
): Decision {
  if (outcome.kind === "go_on") return goOnOrRefuse(state, outcome, usage, policy);
  return accept([
    { type: "AnalystSaidEnd", why: outcome.why, usage },
    { type: "StreamParked", reason: "ended_by_analyst", detail: outcome.why },
  ]);
}

function goOnAnewOrRefuse(state: AnalyzingAtLadderEnd, { why, usage }: WhyAndUsage, policy: Held): Decision {
  const goOn = judgeGoOnAtLadderEnd(state);
  if (goOn === "may_be_answered") return accept([{ type: "AnalystSaidGoOnAtLadderEnd", why, usage }]);
  return askAnalystAgainOrPark(state, { why: WHY_GO_ON_AT_LADDER_END_IS_REFUSED[goOn], usage }, policy);
}

function decideAnswerAtLadderEnd(
  state: AnalyzingAtLadderEnd,
  { kind, why }: OutcomeOf<"go_on_anew" | "stop">,
  usage: RunUsage,
  policy: Held,
): Decision {
  if (kind === "go_on_anew") return goOnAnewOrRefuse(state, { why, usage }, policy);
  return accept([
    { type: "AnalystSaidStopAtLadderEnd", why, usage },
    parkWithNoRungLeft(state, policy, state.failure, why),
  ]);
}

function planRestAgainOrRefuse(
  state: StateIn<"analyzing">,
  { why, usage }: WhyAndUsage,
  policy: Held,
): Decision {
  const { allSealed, step } = state;
  if (allSealed) return askAnalystAgainOrPark(state, { why: NOTHING_LEFT_TO_PLAN, usage }, policy);
  const said: StreamEvent = { type: "AnalystSaidReplan", why, usage };
  const ladderEnd = state.question === "ladder_end" ? { ladderEndedOn: state.failure } : {};
  const feedback = { kind: "asked_by_analyst", why, ...ladderEnd } as const;
  return accept([said, { type: "ReplanningStarted", step, feedback, route: plannerOf(policy) }]);
}

export function onAnalysisReport(
  state: StreamState,
  command: CommandOf<"ReportAnalysis">,
  policy: Held,
): Decision {
  if (state.status !== "analyzing") return reject(state, "stale_report");
  const { outcome, usage } = command;
  switch (outcome.kind) {
    case "go_on":
    case "end":
      return state.question === "past_forecast"
        ? decideAnswerPastForecast(state, outcome, usage, policy)
        : askAnalystAgainOrPark(state, { why: ANSWER_OF_PAST_FORECAST, usage }, policy);
    case "go_on_anew":
    case "stop":
      return state.question === "ladder_end"
        ? decideAnswerAtLadderEnd(state, outcome, usage, policy)
        : askAnalystAgainOrPark(state, { why: ANSWER_OF_LADDER_END, usage }, policy);
    case "replan":
      return planRestAgainOrRefuse(state, { why: outcome.why, usage }, policy);
    case "failed":
      return askAnalystAgainOrPark(state, { why: outcome.why, usage }, policy);
    case "postponed": {
      const held = holdOfPostponedRoute(state.route, outcome);
      const moved = movedBy({ asked: state.route, ...state }, analystRoutingOf(policy).whileHeld, held);
      return accept([{ type: "AnalystPostponed", ...held, ...moved, usage }]);
    }
    case "invalid_request":
      return accept(putOffOrParkInvalidRequest(state, outcome.why, { usage }));
  }
}
