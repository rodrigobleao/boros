import { isWorkTouchedByTrunk, keepWhatMatters } from "../comparison/trunk-comparison.ts";
import { accept } from "../shared/result.ts";
import { type CommandOf, type Decision, reject } from "../state/decision.ts";
import { findPlannedWork, isWaitingWithNoSessionNext } from "../state/evolution.ts";
import type { StreamState } from "../state/state.ts";

export function onTrunkCompared(
  state: StreamState,
  { type: _type, ...entered }: CommandOf<"RecordTrunkCompared">,
): Decision {
  const work = findPlannedWork(state);
  if (work === undefined) return reject(state, "unexpected_command");
  if (state.comparedWithTrunk?.upTo.includes(entered.to)) return accept([]);
  return accept([{ type: "TrunkCompared", ...keepWhatMatters(entered, work) }]);
}

export function onTrunkTouchesWork(state: StreamState): Decision {
  const unanswered = state.comparedWithTrunk?.unanswered;
  const isTouched = unanswered !== undefined && isWorkTouchedByTrunk(unanswered);
  if (!isWaitingWithNoSessionNext(state) || !isTouched) return reject(state, "unexpected_command");
  return accept([{ type: "StepRunForTrunkGranted", step: state.step, attempt: state.attempt }]);
}
