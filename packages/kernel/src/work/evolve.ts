import type { StreamEvent } from "./events.ts";
import { type EventOf, from, inconsistent, isIn, type StateIn } from "./evolution.ts";
import {
  afterAuthorized,
  afterParked,
  afterResumed,
  afterStopping,
  afterWorkStopped,
} from "./evolve-steering.ts";
import { FIRST_ATTEMPT, FIRST_STEP, NOTHING_ASKED } from "./plan.ts";
import { isInFlight, type Progress, progressOf, type StreamState } from "./state.ts";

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

/** What is left of a stream once its change may enter the trunk: the trunk needs nothing else of it. */
function towardsTheTrunk(state: StateIn<"assessing" | "reviewing" | "reverifying">): StreamState {
  return { status: "integrating", plan: state.plan, head: state.head, ask: state.ask };
}

/**
 * The gates of a step that fail say what the next run has to answer. The gates of a stream that was
 * rebased say nothing to a run: that stream is not repaired here.
 */
function afterGatesFailed(state: StreamState, event: EventOf<"GatesFailed">): StreamState {
  if (event.purpose === "integration") return from(state, "reverifying", event, (reverifying) => reverifying);
  const feedback = { kind: "gate_failed", gate: event.gate, detail: event.detail } as const;
  return from(state, "verifying", event, (verifying) => ({ ...verifying, feedback }));
}

function afterGatesPassed(state: StreamState, event: EventOf<"GatesPassed">): StreamState {
  if (event.purpose === "step") {
    return from(state, "verifying", event, (verifying) => ({ ...verifying, status: "sealing" }));
  }
  return from(state, "reverifying", event, towardsTheTrunk);
}

/**
 * The next step starts clean: nothing of the runs of the step before is carried into it. After the
 * last step, what the stream changed is looked at before anything else.
 */
function afterStepSealed(state: StreamState, event: EventOf<"StepSealed">): StreamState {
  return from(state, "sealing", event, (sealing) => {
    const isLastStep = sealing.step === sealing.plan.length - 1;
    if (isLastStep) return { ...progressOf(sealing), status: "assessing", head: event.commit };
    return {
      ...progressOf(sealing),
      status: "ready",
      step: sealing.step + 1,
      attempt: FIRST_ATTEMPT,
      session: undefined,
      feedback: undefined,
      interrupted: false,
      hold: undefined,
    };
  });
}

/** A change that needs a review goes to its reviewer. Any other goes to the trunk. */
function afterChangeAssessed(state: StreamState, event: EventOf<"ChangeAssessed">): StreamState {
  return from(state, "assessing", event, (assessing) => {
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
 * event says whether there is one.
 */
function afterReview(state: StreamState, event: ReviewEnded): StreamState {
  return from(state, "reviewing", event, (reviewing) => {
    if (event.type === "ReviewPassed") return towardsTheTrunk(reviewing);
    const spentMicroUsd = reviewing.spentMicroUsd + event.usage.costMicroUsd;
    if (event.type === "ReviewRejected") {
      const feedback = { kind: "review_rejected", findings: event.findings } as const;
      return { ...reviewing, spentMicroUsd, feedback };
    }
    if (event.type === "ReviewFailed") {
      return { ...reviewing, spentMicroUsd, failures: reviewing.failures + 1, hold: undefined };
    }
    const hold = { runtime: event.runtime, until: event.until, why: event.why };
    return { ...reviewing, spentMicroUsd, hold };
  });
}

/** Another run of the step is granted: after a failed run, a failed gate or a review that found problems. */
function afterRetryGranted(state: StreamState, event: EventOf<"StepRetryGranted">): StreamState {
  if (!isIn(state, "running") && !isIn(state, "verifying") && !isIn(state, "reviewing")) {
    return inconsistent(state, event);
  }
  return {
    ...progressOf(state),
    status: "ready",
    step: event.step,
    attempt: event.attempt,
    feedback: event.feedback,
    interrupted: false,
    rescued: state.rescued || event.rescue,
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
    step: FIRST_STEP,
    attempt: FIRST_ATTEMPT,
    spentMicroUsd: planned.spentMicroUsd + (event.usage?.costMicroUsd ?? 0),
    session: undefined,
    feedback: undefined,
    interrupted: false,
    rescued: false,
    reviewRound: 0,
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
    case "StepRetryGranted":
      return afterRetryGranted(state, event);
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
      return from(state, "integrating", event, ({ plan, ask }) => ({
        status: "reverifying",
        plan,
        head: event.head,
        ask,
      }));
    case "StreamMerged":
      return from(state, "integrating", event, () => ({ status: "merged", commit: event.commit }));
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
  "StepSealed",
  "ChangeAssessed",
  "ReviewFailed",
  "ReviewPostponed",
  "ReviewPassed",
  "StreamRebased",
  "StreamResumed",
  "StreamAuthorized",
]);

/**
 * Applies one event to the state of a stream. The state of a stream is its events applied in order,
 * starting from `ABSENT`. The switch above has no default: a new kind of event does not compile
 * until it is handled there.
 */
export function evolve(state: StreamState, event: StreamEvent): StreamState {
  const next = applied(state, event);
  return ASKS.has(event.type) && isInFlight(next) && "ask" in next ? { ...next, ask: next.ask + 1 } : next;
}
