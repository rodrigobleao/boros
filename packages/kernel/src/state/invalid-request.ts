import { z } from "zod";
import { AttemptSchema, CommitIdSchema, StepIndexSchema, SummarySchema } from "../plan/plan.ts";
import { RunUsageSchema, SessionRefSchema } from "../plan/run.ts";
import type { StreamEvent } from "./events.ts";
import { type EventOf, inconsistent } from "./evolution.ts";
import { progressWithoutStatusFields } from "./progress.ts";
import { type AtWork, isAtWork, type Steady, type StreamState } from "./state.ts";

export const InvalidRequestSchema = z.object({ kind: z.literal("invalid_request"), why: SummarySchema });

const WorkOfRequestSchema = z.enum(["planning", "run", "diagnosis", "replanning", "analysis", "review"]);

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

const WORK_OF_STATUS: Readonly<Record<AtWork["status"], RequestCalledInvalid["work"]>> = {
  planning: "planning",
  running: "run",
  diagnosing: "diagnosis",
  replanning: "replanning",
  analyzing: "analysis",
  reviewing: "review",
};

export function putOffOrParkInvalidRequest(
  state: AtWork,
  why: string,
  left: Pick<RequestCalledInvalid, "usage" | "session" | "base">,
): StreamEvent[] {
  const place = state.status === "planning" ? {} : { step: state.step, attempt: state.attempt };
  const work = WORK_OF_STATUS[state.status];
  const calledInvalid: StreamEvent = { type: "RequestCalledInvalid", work, ...place, ...left, why };
  if (!state.wasRequestCalledInvalid) return [calledInvalid];
  return [calledInvalid, { type: "StreamParked", reason: "vendor_refused_request", detail: why }];
}

export function afterRequestCalledInvalid(state: StreamState, event: RequestCalledInvalid): StreamState {
  if (!isAtWork(state) || WORK_OF_STATUS[state.status] !== event.work) return inconsistent(state, event);
  const spentMicroUsd = state.spentMicroUsd + event.usage.costMicroUsd;
  const counted = { spentMicroUsd, wasRequestCalledInvalid: true };
  switch (state.status) {
    case "planning": {
      const { intent, failures, ask, otherHolds } = state;
      return { status: "queued", intent, failures, ask, otherHolds, hold: undefined, ...counted };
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
      return { ...state, ...counted };
  }
}

export function forgetInvalidRequest(whereStopped: Steady): Steady {
  return { ...whereStopped, wasRequestCalledInvalid: false };
}
