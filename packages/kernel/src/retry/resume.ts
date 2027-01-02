import { FIRST_ATTEMPT, type ParkReason } from "../plan/plan.ts";
import { copyWhyJoiningWasRefused } from "../state/evolution.ts";
import { type Progress, progressWithoutStatusFields } from "../state/progress.ts";
import { hasReadingGivenPlace, type Steady, type StreamState, stoppedFor } from "../state/state.ts";

type Parked = Extract<StreamState, { status: "parked" }>;
type WhereAndWhyParked = Pick<Parked, "at" | "reason" | "cancelledFrom">;

/**
 * The reasons a stream stops because its work was judged and was not enough: a run that gave up, or
 * a gate or a review that refused it, also on top of a trunk that moved, with nothing left to try
 * again with. Such work is done again.
 */
const REFUSED: ReadonlySet<ParkReason> = new Set([
  "attempts_exhausted",
  "out_of_reach",
  "budget_exhausted",
  "review_not_converging",
  "broken_after_rebase",
]);

/**
 * The reasons a stream stops because it used up something the policy gives it. Whoever takes such a
 * stream up again gives it all of that anew. A stream that stopped for any other reason goes on
 * with what it had left.
 */
const OUT_OF_TRIES: ReadonlySet<ParkReason> = new Set([...REFUSED, "planning_failed", "review_failed"]);

/**
 * Whether a parked stream is work that its gates refused on top of the trunk, which a run repairs
 * when the stream is taken up again. Said by the event that takes it up, so that a log written
 * before, which took such a stream back to its gates, is still read as it was written.
 */
export function repairedOnTop(parked: Parked): boolean {
  return parked.at.status === "reverifying" && REFUSED.has(stoppedFor(parked));
}

/**
 * Whether the work of a parked stream was judged and was not enough, and is done again. Work that
 * its gates refused on top of the trunk is, only when the event that takes it up says so.
 */
function isRefused(parked: WhereAndWhyParked, repair: boolean): boolean {
  return REFUSED.has(stoppedFor(parked)) && (parked.at.status !== "reverifying" || repair);
}

/**
 * The step done again with everything the policy allows: its attempts, its rounds of review and
 * every rung of the ladder, from the diagnosis to a new plan. What the last run left stays: its
 * work, its session and what was found wrong.
 */
function anew(progress: Progress, interrupted: boolean): Steady {
  return {
    ...progressWithoutStatusFields(progress),
    status: "ready",
    attempt: FIRST_ATTEMPT,
    rescued: false,
    reviewRound: 0,
    diagnosis: undefined,
    contender: undefined,
    startsClean: false,
    replans: 0,
    passedTimeLimit: false,
    interrupted,
    hold: undefined,
  };
}

function goOnFromAnalyst(
  stopped: Extract<Steady, { status: "analyzing" }>,
  reason: ParkReason,
  refused: boolean,
): Steady {
  if (refused) return anew(stopped, stopped.interrupted);
  return reason === "effect_failed" ? { ...stopped, failures: 0 } : stopped;
}

export function isRefusalThereClashWithTrunk(stopped: Steady): boolean {
  if (stopped.status === "integrating") return true;
  // why: the last gates that refuse leave the round they refused, and a trunk that takes the same lines leaves none; held by "is told of the clash, and not of an older refusal, once it is taken up again"
  return stopped.status === "proving" && stopped.refusedRound === undefined;
}

function repairOnWayIntoTrunk(stopped: Extract<Steady, { status: "integrating" | "proving" }>): Steady {
  if (!isRefusalThereClashWithTrunk(stopped)) return anew(stopped, false);
  const feedback = { kind: "conflict", ...copyWhyJoiningWasRefused(stopped) } as const;
  return anew({ ...stopped, feedback }, false);
}

/** A stream with no plan waits to be planned, with the tries it had left or with all of them. */
function toBePlanned(at: Extract<Steady, { status: "queued" | "planning" }>, afresh: boolean): Steady {
  if (hasReadingGivenPlace(at) || (at.status === "queued" && !afresh)) return at;
  const { intent, spentMicroUsd, ask, otherHolds } = at;
  return {
    status: "queued",
    intent,
    spentMicroUsd,
    failures: afresh ? 0 : at.failures,
    wasRequestCalledInvalid: at.wasRequestCalledInvalid,
    ask,
    otherHolds,
    hold: undefined,
    sessionLeft: at.sessionLeft,
  };
}

/**
 * Where a parked stream goes on from when it is taken up again. Work that was refused is done
 * again, with what was found: by a run, by its gates or by its review, by the trunk that took the
 * same lines, or by its gates once it was put on top of a trunk that moved, when `repair` says so.
 * A run that was stopped midway goes on from what it left. Anything else is asked for again as it
 * was: the stream stopped for a reason that was not in its work. What the stream spent stays spent.
 * A stream that was cancelled once it was parked goes on as it would have without the cancel.
 */
export function resumeParkedStream(parked: WhereAndWhyParked, repair?: boolean): Steady {
  const { at } = parked;
  const reason = stoppedFor(parked);
  const refused = isRefused(parked, repair === true);
  const afresh = OUT_OF_TRIES.has(reason);
  switch (at.status) {
    case "queued":
    case "planning":
      return toBePlanned(at, afresh);
    case "ready":
      if (reason === "runs_without_turn") return { ...at, runsWithoutTurnInARow: 0 };
      return afresh ? anew(at, at.interrupted) : at;
    case "running":
      // A run that reported was not cut short: it gave up, and said why. Any other was stopped midway.
      return refused
        ? anew(at, false)
        : { ...progressWithoutStatusFields(at), status: "ready", interrupted: true, hold: undefined };
    case "verifying":
    case "checking":
    case "reverifying":
    case "diagnosing":
    case "replanning":
      // Refused by its gates, also on top of the trunk, or stopped on a rung that only asks: with
      // nothing left to try the work is done again, and not asked about the same commit, and
      // otherwise the same is asked again.
      return refused ? anew(at, false) : at;
    case "analyzing":
      return goOnFromAnalyst(at, reason, refused);
    case "reviewing":
      if (refused) return anew(at, false);
      return afresh ? { ...at, failures: 0, hold: undefined } : at;
    case "integrating":
    case "proving":
      return refused ? repairOnWayIntoTrunk(at) : at;
    case "sealing":
    case "assessing":
      return at;
  }
}
