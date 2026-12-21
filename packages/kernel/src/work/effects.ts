import { z } from "zod";
import type { StreamEvent } from "./events.ts";
import {
  AttemptSchema,
  CommitIdSchema,
  type GatePurpose,
  GatePurposeSchema,
  InstructionsSchema,
  StepIndexSchema,
  TitleSchema,
} from "./plan.ts";
import type { StreamState } from "./state.ts";

/**
 * A request for something outside the kernel. The kernel never runs an agent or touches git: it
 * says what is needed, as data, and whoever carries it out answers with a report.
 */
export const EffectSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("ExecuteRun"),
    step: StepIndexSchema,
    attempt: AttemptSchema,
    title: TitleSchema,
    instructions: InstructionsSchema,
  }),
  z.object({ kind: z.literal("RunGates"), purpose: GatePurposeSchema }),
  z.object({
    kind: z.literal("SealStep"),
    step: StepIndexSchema,
    attempt: AttemptSchema,
    title: TitleSchema,
  }),
  z.object({ kind: z.literal("Integrate"), head: CommitIdSchema }),
]);
export type Effect = z.infer<typeof EffectSchema>;

function runOf(after: StreamState): Effect[] {
  if (after.status !== "running") return [];
  const step = after.plan[after.step];
  if (!step) return [];
  const { title, instructions } = step;
  return [{ kind: "ExecuteRun", step: after.step, attempt: after.attempt, title, instructions }];
}

function afterGates(after: StreamState, purpose: GatePurpose): Effect[] {
  if (purpose === "integration") {
    return after.status === "integrating" ? [{ kind: "Integrate", head: after.head }] : [];
  }
  if (after.status !== "sealing") return [];
  const step = after.plan[after.step];
  if (!step) return [];
  return [{ kind: "SealStep", step: after.step, attempt: after.attempt, title: step.title }];
}

/**
 * What an event calls for, given the state it led to. Most events call for nothing.
 * The effects are stored together with the events, so none is lost and none is invented on replay.
 */
export function effectsOf(after: StreamState, event: StreamEvent): Effect[] {
  switch (event.type) {
    case "RunStarted":
      return runOf(after);
    case "RunSucceeded":
      return [{ kind: "RunGates", purpose: "step" }];
    case "GatesPassed":
      return afterGates(after, event.purpose);
    case "StepSealed":
      return after.status === "integrating" ? [{ kind: "Integrate", head: after.head }] : [];
    case "StreamRebased":
      return [{ kind: "RunGates", purpose: "integration" }];
    default:
      return [];
  }
}
