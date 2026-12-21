import type { StreamEvent } from "./events.ts";
import { FIRST_ATTEMPT, FIRST_STEP } from "./plan.ts";
import { isInFlight, type Progress, progressOf, type StreamState, type StreamStatus } from "./state.ts";

type StateIn<Status extends StreamStatus> = Extract<StreamState, { status: Status }>;
type EventOf<Type extends StreamEvent["type"]> = Extract<StreamEvent, { type: Type }>;
type RunEnded = EventOf<"RunSucceeded" | "RunFailed" | "RunPostponed">;

function isIn<Status extends StreamStatus>(state: StreamState, status: Status): state is StateIn<Status> {
  return state.status === status;
}

/** The log holds an event that cannot follow the state. The stream stops and says which one. */
function inconsistent(state: StreamState, event: StreamEvent): StreamState {
  return { status: "inconsistent", event: event.type, previous: state.status };
}

/** Applies `next` when the stream is in the status the event expects. Otherwise the log is inconsistent. */
function from<Status extends StreamStatus>(
  state: StreamState,
  status: Status,
  event: StreamEvent,
  next: (state: StateIn<Status>) => StreamState,
): StreamState {
  return isIn(state, status) ? next(state) : inconsistent(state, event);
}

/** The progress after a run ended: what it cost is added, and its session replaces the one before. */
function afterRun(progress: Progress, event: RunEnded): Progress {
  return {
    ...progressOf(progress),
    spentMicroUsd: progress.spentMicroUsd + event.usage.costMicroUsd,
    session: event.session ?? progress.session,
  };
}

function afterGatesPassed(state: StreamState, event: EventOf<"GatesPassed">): StreamState {
  if (event.purpose === "step") {
    return from(state, "verifying", event, (verifying) => ({ ...verifying, status: "sealing" }));
  }
  return from(state, "reverifying", event, ({ plan, head }) => ({ status: "integrating", plan, head }));
}

/** The next step starts clean: nothing of the runs of the step before is carried into it. */
function afterStepSealed(state: StreamState, event: EventOf<"StepSealed">): StreamState {
  return from(state, "sealing", event, ({ intent, plan, step, spentMicroUsd }) => {
    const isLastStep = step === plan.length - 1;
    if (isLastStep) return { status: "integrating", plan, head: event.commit };
    return {
      status: "ready",
      intent,
      plan,
      step: step + 1,
      attempt: FIRST_ATTEMPT,
      spentMicroUsd,
      session: undefined,
      feedback: undefined,
      interrupted: false,
      hold: undefined,
    };
  });
}

function afterRetryGranted(state: StreamState, event: EventOf<"StepRetryGranted">): StreamState {
  if (!isIn(state, "running") && !isIn(state, "verifying")) return inconsistent(state, event);
  return {
    ...progressOf(state),
    status: "ready",
    step: event.step,
    attempt: event.attempt,
    feedback: event.feedback,
    interrupted: false,
    hold: undefined,
  };
}

/** A failure alone changes nothing. The next event says what follows: a retry or a parked stream. */
function unchangedWhile(
  state: StreamState,
  event: StreamEvent,
  allowed: readonly StreamStatus[],
): StreamState {
  return allowed.includes(state.status) ? state : inconsistent(state, event);
}

/** A stream may be parked while work is under way, or when it would need a run it cannot pay for. */
function afterParked(state: StreamState, event: EventOf<"StreamParked">): StreamState {
  return isInFlight(state) || isIn(state, "ready")
    ? { status: "parked", reason: event.reason, detail: event.detail }
    : inconsistent(state, event);
}

/**
 * Applies one event to the state of a stream. The state of a stream is its events applied in order,
 * starting from `ABSENT`. The switch has no default: a new kind of event does not compile until it
 * is handled here.
 */
export function evolve(state: StreamState, event: StreamEvent): StreamState {
  switch (event.type) {
    case "StreamPlanned":
      return from(state, "absent", event, () => ({
        status: "ready",
        intent: event.intent,
        plan: event.plan,
        step: FIRST_STEP,
        attempt: FIRST_ATTEMPT,
        spentMicroUsd: 0,
        session: undefined,
        feedback: undefined,
        interrupted: false,
        hold: undefined,
      }));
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
      return from(state, "running", event, (running) => ({ ...running, ...afterRun(running, event) }));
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
      return unchangedWhile(state, event, ["verifying", "reverifying"]);
    case "StepRetryGranted":
      return afterRetryGranted(state, event);
    case "StepSealed":
      return afterStepSealed(state, event);
    case "StreamRebased":
      return from(state, "integrating", event, ({ plan }) => ({
        status: "reverifying",
        plan,
        head: event.head,
      }));
    case "StreamMerged":
      return from(state, "integrating", event, () => ({ status: "merged", commit: event.commit }));
    case "StreamParked":
      return afterParked(state, event);
  }
}
