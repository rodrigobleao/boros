import type { Policy } from "../policy/policy.ts";
import { secondReaderOf } from "../policy/routing.ts";
import { accept } from "../shared/result.ts";
import { type CommandOf, type Decision, holdOfPostponedRoute, reject, type StateIn } from "./decision.ts";
import type { StreamEvent } from "./events.ts";
import { isWaitingForDefectsReport, isWaitingForSecondReading, type StreamState } from "./state.ts";

export function askSecondReadingAtMerge(state: StateIn<"integrating">, policy: Policy): StreamEvent[] {
  const { head, assessed, assessedChangeWasLetIn, reviewedBy } = state;
  if (assessed === undefined || assessedChangeWasLetIn) return [];
  const { tier } = assessed;
  if (!policy.secondReading.tiers.includes(tier)) return [];
  const route = secondReaderOf(policy, reviewedBy);
  return route === undefined
    ? [{ type: "SecondReadingRecorded", verdict: { kind: "no_other_route" } }]
    : [{ type: "SecondReadingAsked", head, tier, route }];
}

export function onSecondReadingReport(
  state: StreamState,
  command: CommandOf<"ReportSecondReading">,
): Decision {
  if (!isWaitingForSecondReading(state)) return reject(state, "stale_report");
  const { outcome, usage } = command;
  if (outcome.kind === "postponed") {
    const held = holdOfPostponedRoute(state.secondReading.route, outcome);
    return accept([{ type: "SecondReadingPostponed", ...held, usage }]);
  }
  return accept([{ type: "SecondReadingRecorded", verdict: outcome, usage }]);
}

export function onDefectsTakenReport(
  state: StreamState,
  { outcome }: CommandOf<"ReportDefectsTaken">,
): Decision {
  if (!isWaitingForDefectsReport(state)) return reject(state, "stale_report");
  return accept([{ type: "DefectsReported", report: outcome }]);
}

export function onEffectFailureReport(
  state: StreamState,
  { why }: CommandOf<"ReportEffectFailure">,
): Decision {
  if (isWaitingForSecondReading(state)) {
    return accept([{ type: "SecondReadingRecorded", verdict: { kind: "no_verdict", why } }]);
  }
  if (isWaitingForDefectsReport(state)) {
    return accept([{ type: "DefectsReported", report: { kind: "failed", why } }]);
  }
  return accept([{ type: "StreamParked", reason: "effect_failed", detail: why }]);
}
