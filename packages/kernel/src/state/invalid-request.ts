import { z } from "zod";
import { AttemptSchema, CommitIdSchema, StepIndexSchema, SummarySchema } from "../plan/plan.ts";
import { RunUsageSchema, SessionRefSchema } from "../plan/run.ts";
import type { StreamEvent } from "./events.ts";
import { type EventOf, inconsistent } from "./evolution.ts";
import {
  nameWorkOfStatus,
  progressWithoutStatusFields,
  readStepOfWork,
  WITH_NO_SESSION_BEFORE,
  WorkOfRequestSchema,
} from "./progress.ts";
import { type AtWork, isAtWork, type Steady, type StreamState } from "./state.ts";

export const InvalidRequestSchema = z.object({ kind: z.literal("invalid_request"), why: SummarySchema });

export const requestCalledInvalidSchema = z.object({
  type: z.literal("RequestCalledInvalid"),
  work: WorkOfRequestSchema,
  step: StepIndexSchema.optional(),
  attempt: AttemptSchema.optional(),
  usage: RunUsageSchema,
  session: SessionRefSchema.optional(),
  base: CommitIdSchema.optional(),
  why: SummarySchema,
});

type RequestCalledInvalid = EventOf<"RequestCalledInvalid">;

export function putOffOrParkInvalidRequest(
  state: AtWork,
  why: string,
  left: Pick<RequestCalledInvalid, "usage" | "session" | "base">,
): StreamEvent[] {
  const work = nameWorkOfStatus(state.status);
  const where = readStepOfWork(state);
  const calledInvalid: StreamEvent = { type: "RequestCalledInvalid", work, ...where, ...left, why };
  if (!state.wasRequestCalledInvalid) return [calledInvalid];
  return [calledInvalid, { type: "StreamParked", reason: "vendor_refused_request", detail: why }];
}

export function afterRequestCalledInvalid(state: StreamState, event: RequestCalledInvalid): StreamState {
  if (!isAtWork(state) || nameWorkOfStatus(state.status) !== event.work) return inconsistent(state, event);
  const spentMicroUsd = state.spentMicroUsd + event.usage.costMicroUsd;
  const counted = { spentMicroUsd, wasRequestCalledInvalid: true };
  switch (state.status) {
    case "planning": {
      const { intent, failures, ask, otherHolds } = state;
      const waiting = { hold: undefined, sessionLeft: undefined };
      return { status: "queued", intent, failures, ask, otherHolds, ...waiting, ...counted };
    }
    case "running": {
      const { hold, otherHolds } = state.waitBeforeStart;
      return {
        ...progressWithoutStatusFields(state),
        ...counted,
        hold,
        otherHolds,
        status: "ready",
        session: undefined,
        interrupted: true,
        refusedRound: undefined,
      };
    }
    case "diagnosing":
    case "replanning":
    case "analyzing":
    case "reviewing":
      return { ...state, ...counted, ...WITH_NO_SESSION_BEFORE };
  }
}

export function forgetInvalidRequest(whereStopped: Steady): Steady {
  return { ...whereStopped, wasRequestCalledInvalid: false };
}
