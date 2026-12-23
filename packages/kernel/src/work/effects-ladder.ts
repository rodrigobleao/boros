import type { Wanted } from "./effects.ts";
import type { Diagnosis } from "./run.ts";
import type { Progress, StreamState } from "./state.ts";

/** What the rungs of the ladder that only ask call for: a diagnosis of a step, and a new plan of what is left. */

/** The diagnosis of the step, when one was asked and found, for whoever tries the step or plans it again. */
export function foundBy(progress: Progress): { readonly diagnosis?: Diagnosis } {
  if (progress.diagnosis?.kind !== "found") return {};
  const { cause, evidence, advice } = progress.diagnosis;
  return { diagnosis: { cause, evidence, advice } };
}

/** A diagnosis that was put off waits for the instant its runtime gave. */
export function diagnosisOf(after: StreamState): Wanted[] {
  if (after.status !== "diagnosing") return [];
  const step = after.plan[after.step];
  if (!step) return [];
  return [
    {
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
    },
  ];
}

/** A new plan that was put off waits for the instant its runtime gave. */
export function replanningOf(after: StreamState): Wanted[] {
  if (after.status !== "replanning") return [];
  return [
    {
      kind: "ReplanWork",
      step: after.step,
      route: after.route,
      intent: after.intent,
      plan: after.plan,
      feedback: after.failure,
      ...foundBy(after),
      ...(after.hold ? { notBefore: after.hold.until } : {}),
    },
  ];
}
