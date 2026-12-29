import type { StreamEvent } from "./events.ts";
import { type EventOf, from, holdOf, inconsistent, isIn, keptAtStart, towardsTheTrunk } from "./evolution.ts";
import { afterAnalyst, EVENTS_THAT_ASK_AN_ANALYST, isAnalystEvent } from "./evolve-analyst.ts";
import { afterGates } from "./evolve-gates.ts";
import { afterRung } from "./evolve-ladder.ts";
import {
  afterDivided,
  afterNoPlanBackInQueue,
  afterOpened,
  afterPlanned,
  afterPlanningStarted,
} from "./evolve-planning.ts";
import { afterReview } from "./evolve-review.ts";
import {
  afterAuthorizationHeld,
  afterAuthorized,
  afterNameReplaced,
  afterParked,
  afterResumed,
  afterStopping,
  afterWorkStopped,
} from "./evolve-steering.ts";
import {
  afterRunBlockedOutside,
  afterRunWithoutTurn,
  afterSetupCouldNotRun,
  progressOnceStepSealed,
  rememberClashWithTrunk,
  rememberRefusalOfRun,
} from "./evolve-step.ts";
import { afterRequestCalledInvalid } from "./invalid-request.ts";
import { forgetRefusalsOfStep } from "./movement.ts";
import { copyPartWhenGiven } from "./part.ts";
import { type MayNamePartOfBoros, partNamedByReportOrBefore } from "./part-of-boros.ts";
import { FIRST_ATTEMPT } from "./plan.ts";
import { afterProcessesEnded } from "./processes-ended.ts";
import { type Progress, progressWithoutStatusFields } from "./progress.ts";
import type { StepFailure } from "./run.ts";
import { isInFlight, type StreamState } from "./state.ts";
import { afterEntry, afterTrunkRead, isTrunkRead } from "./trunk.ts";

type RunEnded = EventOf<"RunSucceeded" | "RunFailed" | "RunOutOfReach" | "RunPastLimit" | "RunPostponed">;

/** The progress after a run ended: what it cost is added, and its session replaces the one before. */
function afterRun(progress: Progress, event: RunEnded & MayNamePartOfBoros): Progress {
  return {
    ...progressWithoutStatusFields(progress),
    spentMicroUsd: progress.spentMicroUsd + event.usage.costMicroUsd,
    session: event.session ?? progress.session,
    runsWithoutTurnInARow: event.type === "RunPostponed" ? progress.runsWithoutTurnInARow : 0,
    faultOutside: event.type === "RunPostponed" ? progress.faultOutside : undefined,
    partOfBoros: partNamedByReportOrBefore([event], progress.partOfBoros),
  };
}

/**
 * The next step starts clean: nothing of the runs of the step before is carried into it, and nothing
 * that was let in, since its change is another. After the last step, what the stream changed is
 * looked at before anything else.
 */
function afterStepSealed(state: StreamState, event: EventOf<"StepSealed">): StreamState {
  return from(state, "sealing", event, (before) => {
    const sealing = progressOnceStepSealed(before, event);
    const isLastStep = sealing.step === sealing.plan.length - 1;
    if (isLastStep) {
      return {
        ...progressWithoutStatusFields(sealing),
        status: "assessing",
        head: event.commit,
        allSealed: true,
      };
    }
    return {
      ...progressWithoutStatusFields(sealing),
      status: "ready",
      step: sealing.step + 1,
      attempt: FIRST_ATTEMPT,
      movement: forgetRefusalsOfStep(sealing.movement),
      session: undefined,
      feedback: undefined,
      interrupted: false,
      diagnosis: undefined,
      startsClean: false,
      wasRequestCalledInvalid: false,
      letIn: undefined,
      hold: undefined,
    };
  });
}

/**
 * A change that needs a review goes to its reviewer. Any other goes to the trunk. Either way the
 * stream keeps what the change was found to be, for whoever lets it in afterwards.
 */
function afterChangeAssessed(state: StreamState, event: EventOf<"ChangeAssessed">): StreamState {
  return from(state, "assessing", event, (before) => {
    const assessing = { ...before, assessed: { tier: event.tier, judges: event.judges } };
    if (!event.reviewer) return towardsTheTrunk(assessing);
    return {
      ...progressWithoutStatusFields(assessing),
      status: "reviewing",
      head: assessing.head,
      tier: event.tier,
      because: event.because,
      judges: event.judges,
      reviewer: event.reviewer,
      standsInFor: undefined,
      reviewRound: assessing.reviewRound + 1,
      failures: 0,
      hold: undefined,
    };
  });
}

/** The failures that put a committed change on top of a trunk that moved: what comes of them, nobody read yet. */
const ON_A_MOVED_TRUNK: ReadonlySet<StepFailure["kind"]> = new Set(["conflict", "broken_after_rebase"]);

/**
 * Another run of the step is granted: after a failed run, a failed gate, a review that found
 * problems, a trunk that took the same lines first, or a trunk that moved under the work and whose
 * gates refused it there. What comes of those last two is a change that nobody read yet, so it is
 * read with all the rounds of the policy. A run that starts clean picks up no session, and a
 * contender is not even told what was wrong: its attempt is its own.
 */
function afterRetryGranted(state: StreamState, event: EventOf<"StepRetryGranted">): StreamState {
  const worked = isIn(state, "running") || isIn(state, "verifying") || isIn(state, "reviewing");
  const judged = worked || isIn(state, "diagnosing");
  const onTheWayIn = isIn(state, "integrating") || isIn(state, "reverifying") || isIn(state, "proving");
  if (!judged && !isIn(state, "checking") && !onTheWayIn) return inconsistent(state, event);
  return {
    ...progressWithoutStatusFields(state),
    status: "ready",
    step: event.step,
    attempt: event.attempt,
    session: event.clean || event.newSession ? undefined : state.session,
    feedback: event.contender === undefined ? event.feedback : undefined,
    movement: rememberClashWithTrunk(state, event),
    interrupted: false,
    rescued: state.rescued || event.rescue,
    contender: event.contender ?? state.contender,
    startsClean: event.clean,
    reviewRound: ON_A_MOVED_TRUNK.has(event.feedback.kind) ? 0 : state.reviewRound,
    hold: undefined,
  };
}

/** What an event makes of the state, before the ask is numbered. */
function applied(state: StreamState, event: StreamEvent): StreamState {
  if (isTrunkRead(event)) return afterTrunkRead(state, event);
  if (isAnalystEvent(event)) return afterAnalyst(state, event);
  switch (event.type) {
    case "StreamOpened":
      return afterOpened(state, event);
    case "PlanningStarted":
      return afterPlanningStarted(state, event);
    case "PlanningFailed":
    case "PlanningPostponed":
      return afterNoPlanBackInQueue(state, event);
    case "StreamPlanned":
      return afterPlanned(state, event);
    case "StreamDivided":
      return afterDivided(state, event);
    case "RunStarted":
      return from(state, "ready", event, (ready) => ({
        ...progressWithoutStatusFields(ready),
        status: "running",
        route: event.route,
        otherHolds: keptAtStart(ready, event.standsInFor),
        holdsBeforeStart: { hold: ready.hold, otherHolds: ready.otherHolds },
      }));
    case "RunSucceeded":
      return from(state, "running", event, (running) => ({
        ...afterRun(running, event),
        status: "verifying",
        awaits: "gates",
        doubts: [],
      }));
    case "RunFailed":
      return from(state, "running", event, (running) => ({
        ...running,
        ...afterRun(running, event),
        ...rememberRefusalOfRun(running, { kind: "run_failed", why: event.why }),
      }));
    case "RunOutOfReach":
      return from(state, "running", event, (running) => ({
        ...running,
        ...afterRun(running, event),
        feedback: { kind: "out_of_reach", why: event.why },
      }));
    case "RunPastLimit":
      return from(state, "running", event, (running) => ({
        ...running,
        ...afterRun(running, event),
        ...rememberRefusalOfRun(running, {
          kind: "past_limit",
          why: event.why,
          timeWentTo: event.timeWentTo,
        }),
        passedTimeLimit: true,
      }));
    case "RunWithoutTurn":
      return afterRunWithoutTurn(state, event);
    case "RunBlockedOutside":
      return afterRunBlockedOutside(state, event);
    case "SetupCouldNotRun":
      return afterSetupCouldNotRun(state, event);
    case "RunPostponed":
      return from(state, "running", event, (running) => ({
        ...afterRun(running, event),
        status: "ready",
        interrupted: true,
        hold: holdOf(event),
      }));
    case "RequestCalledInvalid":
      return afterRequestCalledInvalid(state, event);
    case "ChecksAwaited":
    case "GatesPassed":
    case "GatesFailed":
    case "GatesAskedAgain":
    case "GatesCouldNotRun":
    case "EntryGatesAwaited":
      return afterGates(state, event);
    case "StepRetryGranted":
      return afterRetryGranted(state, event);
    case "DiagnosisStarted":
    case "StepDiagnosed":
    case "DiagnosisFailed":
    case "DiagnosisPostponed":
    case "ReplanningStarted":
    case "StreamReplanned":
    case "ReplanningFailed":
    case "ReplanningPostponed":
      return afterRung(state, event);
    case "StepSealed":
      return afterStepSealed(state, event);
    case "ProcessesEnded":
      return afterProcessesEnded(state, event);
    case "ChangeAssessed":
      return afterChangeAssessed(state, event);
    case "ReviewPassed":
    case "ReviewRejected":
    case "ReviewFailed":
    case "ReviewPostponed":
      return afterReview(state, event);
    case "StreamRebased":
      return from(state, "integrating", event, (integrating) => ({
        ...progressWithoutStatusFields(integrating),
        status: "reverifying",
        head: event.head,
        awaits: "gates",
        doubts: [],
      }));
    case "StreamMerged":
      return afterEntry(state, event);
    case "StreamStopping":
      return afterStopping(state, event);
    case "WorkStopped":
      return afterWorkStopped(state, event);
    case "StreamParked":
      return afterParked(state, event);
    case "StreamResumed":
      return afterResumed(state, event);
    case "StreamAuthorized":
      return afterAuthorized(state, event);
    case "AuthorizationHeld":
      return afterAuthorizationHeld(state, event);
    case "AfterReplaced":
      return afterNameReplaced(state, event);
    case "ChangeRecorded":
      return from(state, "integrating", event, (integrating) => ({ ...integrating, record: event.record }));
  }
}

/**
 * The events after which the stream waits for something new from the outside world. Each one gives
 * the ask its next number, so the report of an earlier ask no longer counts.
 */
const ASKS: ReadonlySet<StreamEvent["type"]> = new Set([
  "PlanningStarted",
  "RunStarted",
  "RunSucceeded",
  "RequestCalledInvalid",
  "ChecksAwaited",
  "GatesPassed",
  "GatesAskedAgain",
  "DiagnosisStarted",
  "DiagnosisPostponed",
  "ReplanningStarted",
  "ReplanningPostponed",
  ...EVENTS_THAT_ASK_AN_ANALYST,
  "StepSealed",
  "ChangeAssessed",
  "ReviewFailed",
  "ReviewPostponed",
  "ReviewPassed",
  "EntryGatesAwaited",
  "StreamRebased",
  "StreamResumed",
  "StreamAuthorized",
  "AuthorizationHeld",
]);

/**
 * What an event makes of what a stream is doing. The switch above has no default: a new kind of
 * event does not compile until it is handled there.
 */
function moved(state: StreamState, event: StreamEvent): StreamState {
  const next = applied(state, event);
  return ASKS.has(event.type) && isInFlight(next) && "ask" in next ? { ...next, ask: next.ask + 1 } : next;
}

/**
 * Applies one event to the state of a stream. The state of a stream is its events applied in order,
 * starting from `ABSENT`.
 *
 * Where the record of the change is seen is no part of what the stream is doing, so no rule above
 * reads it or carries it on: it is put aside here, and put back unless the event names another.
 */
export function evolve(state: StreamState, event: StreamEvent): StreamState {
  const { record, part, ...doing } = state;
  const next = { ...copyPartWhenGiven({ part }), ...moved(doing, event) };
  return record === undefined ? next : { record, ...next };
}
