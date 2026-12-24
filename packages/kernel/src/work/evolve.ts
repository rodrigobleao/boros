import type { StreamEvent } from "./events.ts";
import { type EventOf, from, inconsistent, isIn, towardsTheTrunk } from "./evolution.ts";
import { afterGatesAskedAgain, afterGatesFailed, afterGatesPassed } from "./evolve-gates.ts";
import { afterRung } from "./evolve-ladder.ts";
import {
  afterAuthorizationHeld,
  afterAuthorized,
  afterParked,
  afterResumed,
  afterStopping,
  afterWorkStopped,
} from "./evolve-steering.ts";
import { FIRST_ATTEMPT, FIRST_STEP, NOTHING_ASKED } from "./plan.ts";
import { type Progress, progressOf } from "./progress.ts";
import type { Feedback } from "./run.ts";
import { isInFlight, type StreamState } from "./state.ts";
import { afterEntry, afterTrunkRead, isTrunkRead } from "./trunk.ts";

type RunEnded = EventOf<"RunSucceeded" | "RunFailed" | "RunPostponed">;
type ReviewEnded = EventOf<"ReviewPassed" | "ReviewRejected" | "ReviewFailed" | "ReviewPostponed">;

/** The progress after a run ended: what it cost is added, and its session replaces the one before. */
function afterRun(progress: Progress, event: RunEnded): Progress {
  return {
    ...progressOf(progress),
    spentMicroUsd: progress.spentMicroUsd + event.usage.costMicroUsd,
    session: event.session ?? progress.session,
  };
}

/**
 * The next step starts clean: nothing of the runs of the step before is carried into it. After the
 * last step, what the stream changed is looked at before anything else.
 */
function afterStepSealed(state: StreamState, event: EventOf<"StepSealed">): StreamState {
  return from(state, "sealing", event, (sealing) => {
    const isLastStep = sealing.step === sealing.plan.length - 1;
    if (isLastStep) {
      return { ...progressOf(sealing), status: "assessing", head: event.commit, allSealed: true };
    }
    return {
      ...progressOf(sealing),
      status: "ready",
      step: sealing.step + 1,
      attempt: FIRST_ATTEMPT,
      session: undefined,
      feedback: undefined,
      interrupted: false,
      diagnosis: undefined,
      startsClean: false,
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
      ...progressOf(assessing),
      status: "reviewing",
      head: assessing.head,
      tier: event.tier,
      because: event.because,
      judges: event.judges,
      reviewer: event.reviewer,
      reviewRound: assessing.reviewRound + 1,
      failures: 0,
      hold: undefined,
    };
  });
}

/**
 * A review costs like a run does. An approval moves the stream on. A review that was put off is
 * asked again, not before the instant its runtime gave, and one that ended without a verdict is
 * asked again at once. One that found problems leaves them for the next run to answer, and the next
 * event says whether there is one: the change will then be changed for more than a trunk that moved,
 * so what was let in no longer holds for it.
 */
function afterReview(state: StreamState, event: ReviewEnded): StreamState {
  return from(state, "reviewing", event, (reviewing) => {
    const spentMicroUsd = reviewing.spentMicroUsd + event.usage.costMicroUsd;
    if (event.type === "ReviewPassed") return towardsTheTrunk({ ...reviewing, spentMicroUsd });
    if (event.type === "ReviewRejected") {
      const feedback = { kind: "review_rejected", findings: event.findings } as const;
      return { ...reviewing, spentMicroUsd, feedback, letIn: undefined };
    }
    if (event.type === "ReviewFailed") {
      return { ...reviewing, spentMicroUsd, failures: reviewing.failures + 1, hold: undefined };
    }
    const hold = { runtime: event.runtime, until: event.until, why: event.why };
    return { ...reviewing, spentMicroUsd, hold };
  });
}

/** The failures that put a committed change on top of a trunk that moved: what comes of them, nobody read yet. */
const ON_A_MOVED_TRUNK: ReadonlySet<Feedback["kind"]> = new Set(["conflict", "broken_after_rebase"]);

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
  const offered = isIn(state, "integrating") || isIn(state, "reverifying");
  if (!judged && !offered) return inconsistent(state, event);
  return {
    ...progressOf(state),
    status: "ready",
    step: event.step,
    attempt: event.attempt,
    session: event.clean ? undefined : state.session,
    feedback: event.contender === undefined ? event.feedback : undefined,
    interrupted: false,
    rescued: state.rescued || event.rescue,
    contender: event.contender ?? state.contender,
    startsClean: event.clean,
    reviewRound: ON_A_MOVED_TRUNK.has(event.feedback.kind) ? 0 : state.reviewRound,
    hold: undefined,
  };
}

/** The stream has its steps: the ones its author wrote, or the ones that boros planned from the intent. */
function afterPlanned(state: StreamState, event: EventOf<"StreamPlanned">): StreamState {
  if (!isIn(state, "absent") && !isIn(state, "planning")) return inconsistent(state, event);
  const planned = isIn(state, "planning") ? state : { spentMicroUsd: 0, ask: NOTHING_ASKED };
  return {
    status: "ready",
    intent: event.intent,
    plan: event.plan,
    assumptions: event.assumptions ?? [],
    step: FIRST_STEP,
    attempt: FIRST_ATTEMPT,
    spentMicroUsd: planned.spentMicroUsd + (event.usage?.costMicroUsd ?? 0),
    session: undefined,
    feedback: undefined,
    interrupted: false,
    rescued: false,
    reviewRound: 0,
    flaked: undefined,
    diagnosis: undefined,
    contender: undefined,
    startsClean: false,
    replans: 0,
    allSealed: false,
    assessed: undefined,
    letIn: undefined,
    ask: planned.ask,
    hold: undefined,
  };
}

/** A planning that gave no plan, or that its runtime could not take, puts the stream back in the queue. */
function afterNoPlan(
  state: StreamState,
  event: EventOf<"PlanningFailed" | "PlanningPostponed">,
): StreamState {
  return from(state, "planning", event, ({ intent, spentMicroUsd, failures, ask }) => ({
    status: "queued",
    intent,
    spentMicroUsd: spentMicroUsd + event.usage.costMicroUsd,
    failures: event.type === "PlanningFailed" ? failures + 1 : failures,
    ask,
    hold:
      event.type === "PlanningPostponed"
        ? { runtime: event.runtime, until: event.until, why: event.why }
        : undefined,
  }));
}

/** What an event makes of the state, before the ask is numbered. */
function applied(state: StreamState, event: StreamEvent): StreamState {
  if (isTrunkRead(event)) return afterTrunkRead(state, event);
  switch (event.type) {
    case "StreamOpened":
      return from(state, "absent", event, () => ({
        status: "queued",
        intent: event.intent,
        spentMicroUsd: 0,
        failures: 0,
        ask: NOTHING_ASKED,
        hold: undefined,
      }));
    case "PlanningStarted":
      return from(state, "queued", event, ({ intent, spentMicroUsd, failures, ask }) => ({
        status: "planning",
        intent,
        spentMicroUsd,
        failures,
        ask,
        route: event.route,
      }));
    case "PlanningFailed":
    case "PlanningPostponed":
      return afterNoPlan(state, event);
    case "StreamPlanned":
      return afterPlanned(state, event);
    case "RunStarted":
      return from(state, "ready", event, (ready) => ({
        ...progressOf(ready),
        status: "running",
        route: event.route,
      }));
    case "RunSucceeded":
      return from(state, "running", event, (running) => ({
        ...afterRun(running, event),
        status: "verifying",
        doubts: [],
      }));
    case "RunFailed":
      return from(state, "running", event, (running) => ({
        ...running,
        ...afterRun(running, event),
        feedback: { kind: "run_failed", why: event.why },
      }));
    case "RunPostponed":
      return from(state, "running", event, (running) => ({
        ...afterRun(running, event),
        status: "ready",
        interrupted: true,
        hold: { runtime: event.runtime, until: event.until, why: event.why },
      }));
    case "GatesPassed":
      return afterGatesPassed(state, event);
    case "GatesFailed":
      return afterGatesFailed(state, event);
    case "GatesAskedAgain":
      return afterGatesAskedAgain(state, event);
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
    case "ChangeAssessed":
      return afterChangeAssessed(state, event);
    case "ReviewPassed":
    case "ReviewRejected":
    case "ReviewFailed":
    case "ReviewPostponed":
      return afterReview(state, event);
    case "StreamRebased":
      return from(state, "integrating", event, (integrating) => ({
        ...progressOf(integrating),
        status: "reverifying",
        head: event.head,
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
  "GatesPassed",
  "GatesAskedAgain",
  "DiagnosisStarted",
  "DiagnosisPostponed",
  "ReplanningStarted",
  "ReplanningPostponed",
  "StepSealed",
  "ChangeAssessed",
  "ReviewFailed",
  "ReviewPostponed",
  "ReviewPassed",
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
  const { record, ...doing } = state;
  const next = moved(doing, event);
  return record === undefined ? next : { record, ...next };
}
