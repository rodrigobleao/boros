import { copyPartWhenGiven } from "../plan/part.ts";
import type { Place } from "../plan/place.ts";
import type { After } from "../plan/plan.ts";
import type { Tier } from "../plan/risk.ts";
import { forecastStreamCost } from "../policy/forecast.ts";
import type { Held } from "../policy/request.ts";
import { analystRoutingOf, planRoutingOf } from "../policy/routing.ts";
import type { StreamId } from "../shared/ids.ts";
import { accept } from "../shared/result.ts";
import { type EndingShortOfTrunk, isToldOfRemoteChecks, type StreamCommand } from "../state/commands.ts";
import { type CommandOf, type Decision, reject, roundAnsweredBy } from "../state/decision.ts";
import {
  type RoutingOfStart,
  routingOfNextRun,
  routingOfReadingGoingOn,
  type Start,
  startAmong,
} from "../state/held.ts";
import { onProcessesEnded, onWorkStartLost } from "../state/processes-ended.ts";
import { canWaitOnNamedStreams, hasReadingGivenPlace, type StreamState } from "../state/state.ts";
import { onTrunkReport } from "../state/trunk.ts";
import { askAnalystPastForecast, onAnalysisReport, parkWithoutAnswer } from "./decide-analyst.ts";
import {
  onChangeReport,
  onGatesOfCommittedChange,
  onIntegrationReport,
  onRecord,
  onReviewReport,
} from "./decide-change.ts";
import { onDiagnosisReport, onReplanReport } from "./decide-ladder.ts";
import { givePlaceAtLastWord, onGivePlace, takePlaceAgain } from "./decide-place.ts";
import { copyPlannedOnWhenGiven, dividePlanOverLimit, onPlanReport } from "./decide-planning.ts";
import {
  onAuthorize,
  onCancel,
  onLastWord,
  onReplaceAfter,
  onResume,
  onSayUrgency,
  sayUrgencyOfRequest,
} from "./decide-steering.ts";
import {
  onLocalGatesPassed,
  onRunReport,
  onSealReport,
  onStepGates,
  onToldOfRemoteChecks,
} from "./decide-step.ts";
import { onTrunkCompared, onTrunkTouchesWork } from "./decide-trunk-comparison.ts";

export type { Rejection } from "../state/decision.ts";

/** What a request rests on, when it says so: only a request that boros made for itself does. */
function copyEvidenceWhenGiven({ evidence }: CommandOf<"OpenStream" | "PlanStream">): {
  evidence?: string[];
} {
  return evidence === undefined ? {} : { evidence };
}

/** Up to which tier a request lets its change into the trunk by itself, when it says so. */
function autonomyOf({ autonomy }: CommandOf<"OpenStream" | "PlanStream">): { autonomy?: Tier } {
  return autonomy === undefined ? {} : { autonomy };
}

/** Where a request was asked, when it says so: only one that was asked in a place outside boros does. */
function askedInOf({ askedIn }: CommandOf<"OpenStream">): { askedIn?: Place } {
  return askedIn === undefined ? {} : { askedIn };
}

function copyAfterWhenGiven({ after }: CommandOf<"OpenStream" | "PlanStream">): { after?: After } {
  return after === undefined ? {} : { after };
}

function copyReplacesWhenGiven({ replaces }: CommandOf<"OpenStream" | "PlanStream">): {
  replaces?: StreamId;
} {
  return replaces === undefined ? {} : { replaces };
}

function copyAssumptionsWhenGiven({ assumptions }: CommandOf<"PlanStream">): { assumptions?: string[] } {
  return assumptions === undefined ? {} : { assumptions };
}

function onPlanBrought(state: StreamState, command: CommandOf<"PlanStream">, policy: Held): Decision {
  if (state.status !== "absent") return reject(state, "already_planned");
  const { intent, plan } = command;
  return accept([
    {
      type: "StreamPlanned",
      intent,
      plan,
      ...copyAssumptionsWhenGiven(command),
      ...copyEvidenceWhenGiven(command),
      ...autonomyOf(command),
      ...copyAfterWhenGiven(command),
      ...copyReplacesWhenGiven(command),
      ...copyPartWhenGiven(command),
      ...copyPlannedOnWhenGiven(command),
      forecast: forecastStreamCost(plan.length, policy),
    },
    ...sayUrgencyOfRequest(command),
    ...dividePlanOverLimit(state, command, policy),
  ]);
}

/**
 * The route that the scheduler's go starts work on, chosen as the scheduler chose it from the holds
 * it saw: the own route of the role when it takes work, or else the route that the role names to
 * use while that one is held. A go that says nothing of holds, or that came while both were held,
 * starts on the own route, as one always did.
 */
function startedOn(routing: RoutingOfStart, { held }: CommandOf<"StartWork">): Start {
  return startAmong(routing, held ?? []) ?? { route: routing.own };
}

/** The scheduler says go: a stream with no plan starts its planning, and one with a plan its next step. */
function onStart(state: StreamState, command: CommandOf<"StartWork">, policy: Held): Decision {
  if (state.status === "queued") {
    const start = startedOn(planRoutingOf(policy), command);
    return accept([{ type: "PlanningStarted", ...start, ...policy.startConditions }]);
  }
  if (hasReadingGivenPlace(state)) {
    const start = startedOn(routingOfReadingGoingOn(policy, state), command);
    return accept([takePlaceAgain(state, start, policy)]);
  }
  if (state.status !== "ready") return reject(state, "unexpected_command");
  const asked = askAnalystPastForecast(state, startedOn(analystRoutingOf(policy), command), policy);
  if (asked.length > 0) return accept(asked);
  const { step, attempt } = state;
  const start = startedOn(routingOfNextRun(policy, state), command);
  return accept([{ type: "RunStarted", step, attempt, ...start, ...policy.startConditions }]);
}

const HOW_THE_OTHER_ENDED: Readonly<Record<EndingShortOfTrunk, string>> = {
  parked: "is parked",
  cancelled: "was cancelled",
  above_tier: "ended above the tier that its request lets into the trunk",
  unreadable: "has a log that cannot be read",
};

function onAfterEnded(state: StreamState, command: CommandOf<"AfterEnded">): Decision {
  if (!canWaitOnNamedStreams(state)) return reject(state, "unexpected_command");
  const { cameAfter, how, chainRoot } = command;
  const next = `The stream ${cameAfter}, which this one was to come after, ${HOW_THE_OTHER_ENDED[how]}.`;
  if (chainRoot === undefined || chainRoot.id === cameAfter) {
    return accept([{ type: "StreamParked", reason: "after_ended", detail: next, cameAfter }]);
  }
  const { id: root, how: howRootEnded } = chainRoot;
  const detail = `${next} The first of its chain, the stream ${root}, ${HOW_THE_OTHER_ENDED[howRootEnded]}.`;
  return accept([{ type: "StreamParked", reason: "after_ended", detail, cameAfter, chainRoot: root }]);
}

/**
 * The rules of a stream: given its state and what is asked of it, the events that happen.
 * A pure function. It reads no clock and calls nothing, so the same input always decides the same.
 */
export function decide(state: StreamState, command: StreamCommand, policy: Held): Decision {
  if (isToldOfRemoteChecks(command)) return onToldOfRemoteChecks(state, command);
  const round = "ask" in command ? roundAnsweredBy(state, command.ask) : state;
  if (round === undefined) return reject(state, "stale_report");
  if ("ask" in command && state.status === "stopping") return onLastWord(state, command);
  const placeGiven = givePlaceAtLastWord(state, command);
  if (placeGiven !== undefined) return accept([placeGiven]);
  switch (command.type) {
    case "OpenStream":
      if (state.status !== "absent") return reject(state, "already_planned");
      return accept([
        {
          type: "StreamOpened",
          intent: command.intent,
          ...copyEvidenceWhenGiven(command),
          ...autonomyOf(command),
          ...askedInOf(command),
          ...copyAfterWhenGiven(command),
          ...copyReplacesWhenGiven(command),
        },
        ...sayUrgencyOfRequest(command),
      ]);
    case "PlanStream":
      return onPlanBrought(state, command, policy);
    case "StartWork":
      return onStart(state, command, policy);
    case "AfterEnded":
      return onAfterEnded(state, command);
    case "ReplaceAfter":
      return onReplaceAfter(state, command);
    case "ReportPlan":
      return state.status === "replanning"
        ? onReplanReport(state, command, policy)
        : onPlanReport(state, command, policy);
    case "ReportDiagnosis":
      return onDiagnosisReport(state, command, policy);
    case "ReportAnalysis":
      return onAnalysisReport(state, command, policy);
    case "ReportRun":
      return onRunReport(state, command, policy);
    case "ReportGates":
      return round.status === "checking" || round.status === "reverifying" || round.status === "proving"
        ? onGatesOfCommittedChange(round, command, policy)
        : onStepGates(state, command, policy);
    case "ReportLocalGatesPassed":
      return onLocalGatesPassed(state, command);
    case "ReportSeal":
      return onSealReport(state, command);
    case "ReportChange":
      return onChangeReport(state, command, policy);
    case "ReportReview":
      return onReviewReport(state, command, policy);
    case "ReportIntegration":
      return onIntegrationReport(round, command, policy);
    case "ReportEffectFailure":
      return accept([parkWithoutAnswer(state, command.why, policy)]);
    case "CancelStream":
      return onCancel(state, command);
    case "ResumeStream":
      return onResume(state, command, policy);
    case "AuthorizeStream":
      return onAuthorize(state, command);
    case "SayUrgency":
      return onSayUrgency(state, command);
    case "GivePlace":
      return onGivePlace(state, command);
    case "RecordChange":
      return onRecord(state, command);
    case "RecordProcessesEnded":
      return onProcessesEnded(state, command);
    case "RecordWorkStartLost":
      return onWorkStartLost(state, command);
    case "RecordTrunkCompared":
      return onTrunkCompared(state, command);
    case "ReportTrunkTouchesWork":
      return onTrunkTouchesWork(state);
    case "ReportTrunk":
      return onTrunkReport(state, command);
  }
}
