import { z } from "zod";
import { copyPartWhenGiven, PartOfRequestSchema } from "../plan/part.ts";
import {
  AskSchema,
  AttemptSchema,
  InstructionsSchema,
  IntentSchema,
  PlanSchema,
  StepIndexSchema,
  TitleSchema,
} from "../plan/plan.ts";
import {
  type Diagnosis,
  DiagnosisSchema,
  FeedbackSchema,
  RouteSchema,
  SessionRefSchema,
  StepFailureSchema,
} from "../plan/run.ts";
import { InstantSchema } from "../shared/instant.ts";
import type { Progress } from "../state/progress.ts";
import type { StreamState } from "../state/state.ts";
import type { Wanted } from "./effects.ts";
import { copySessionWhenLeft } from "./effects-session.ts";

/** What the rungs of the ladder that only ask call for: a diagnosis of a step, and a new plan of what is left. */

type StateIn<Status extends StreamState["status"]> = Extract<StreamState, { status: Status }>;

const asked = { ask: AskSchema };

const failed = {
  step: StepIndexSchema,
  route: RouteSchema,
  intent: IntentSchema,
  feedback: StepFailureSchema,
  notBefore: InstantSchema.optional(),
  session: SessionRefSchema.optional(),
};

export const DiagnoseStepSchema = z.object({
  kind: z.literal("DiagnoseStep"),
  ...asked,
  ...failed,
  attempt: AttemptSchema,
  title: TitleSchema,
  instructions: InstructionsSchema,
  steps: z.number().int().min(1),
});

export const ReplanWorkSchema = z.object({
  kind: z.literal("ReplanWork"),
  ...asked,
  ...failed,
  feedback: FeedbackSchema,
  plan: PlanSchema,
  part: PartOfRequestSchema.optional(),
  diagnosis: DiagnosisSchema.optional(),
});

/** The diagnosis of the step, when one was asked and found, for whoever tries the step or plans it again. */
export function foundBy(progress: Progress): { readonly diagnosis?: Diagnosis } {
  if (progress.diagnosis?.kind !== "found") return {};
  const { cause, evidence, advice } = progress.diagnosis;
  return { diagnosis: { cause, evidence, advice } };
}

/**
 * The diagnosis that a stream waits for, of the step it is at. One that was put off waits for the
 * instant its runtime gave.
 */
export function diagnosisOf(after: StateIn<"diagnosing">): Wanted[] {
  const at = after.plan.slice(after.step, after.step + 1);
  return at.map((step) => ({
    kind: "DiagnoseStep",
    step: after.step,
    attempt: after.attempt,
    title: step.title,
    instructions: step.instructions,
    intent: after.intent,
    steps: after.plan.length,
    route: after.route,
    feedback: after.failure,
    ...(after.hold ? { notBefore: after.hold.until } : {}),
    ...copySessionWhenLeft(after),
  }));
}

/** The new plan that a stream waits for. One that was put off waits for the instant its runtime gave. */
export function replanningOf(after: StateIn<"replanning">): Wanted[] {
  return [
    {
      kind: "ReplanWork",
      step: after.step,
      route: after.route,
      intent: after.intent,
      plan: after.plan,
      ...copyPartWhenGiven(after),
      feedback: after.failure,
      ...foundBy(after),
      ...(after.hold ? { notBefore: after.hold.until } : {}),
      ...copySessionWhenLeft(after),
    },
  ];
}
