import { z } from "zod";
import type { StreamEvent } from "./events.ts";
import {
  AttemptSchema,
  CommitIdSchema,
  type GatePurpose,
  GatePurposeSchema,
  InstructionsSchema,
  IntentSchema,
  StepIndexSchema,
  TitleSchema,
} from "./plan.ts";
import { type Continuation, ContinuationSchema, RouteSchema } from "./run.ts";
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
    /** What the whole stream is for, and how many steps it has, so the step can be read in its place. */
    intent: IntentSchema,
    steps: z.number().int().min(1),
    route: RouteSchema,
    /** Present when the step already had a run: this one goes on from its work instead of starting clean. */
    continues: ContinuationSchema.optional(),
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

function continuationOf(state: Extract<StreamState, { status: "running" }>): Continuation | undefined {
  const { feedback, interrupted, session } = state;
  if (!feedback && !interrupted) return undefined;
  return {
    interrupted,
    ...(feedback ? { feedback } : {}),
    ...(session === undefined ? {} : { session }),
  };
}

function runOf(after: StreamState): Effect[] {
  if (after.status !== "running") return [];
  const step = after.plan[after.step];
  if (!step) return [];
  const continues = continuationOf(after);
  return [
    {
      kind: "ExecuteRun",
      step: after.step,
      attempt: after.attempt,
      title: step.title,
      instructions: step.instructions,
      intent: after.intent,
      steps: after.plan.length,
      route: after.route,
      ...(continues ? { continues } : {}),
    },
  ];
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
