import { type ReviewVerdict, type RunEnding, RunEndingSchema } from "../agent/run-contract.ts";
import type { PlanAnswer } from "../planning/plan-answer.ts";
import type { DiagnosisAnswer } from "../recovery/diagnosis-answer.ts";

/**
 * How a run of a step ends, in the words of a test. A run that succeeded is an agent that answered
 * that the step is done. One that answered something else says what it answered.
 */
export type FakeEnding = { readonly kind: "succeeded"; readonly summary: string } | RunEnding;

export function endingOf(fake: FakeEnding): RunEnding {
  if (fake.kind !== "succeeded") return fake;
  return { kind: "answered", answer: { status: "done", summary: fake.summary } };
}

export function endingOfAnswer(answered: unknown): RunEnding {
  const ended = RunEndingSchema.safeParse(answered);
  return ended.success && ended.data.kind !== "answered"
    ? ended.data
    : { kind: "answered", answer: answered };
}

/** How a run of a step ends unless a test says otherwise: its agent says the step is done. */
export const DONE: FakeEnding = { kind: "succeeded", summary: "done" };

export const APPROVED: ReviewVerdict = { verdict: "approve", findings: [] };

export const ONE_STEP: PlanAnswer = {
  steps: [{ title: "Do the work", instructions: "Do what was asked." }],
  assumptions: [],
};

export const DIAGNOSED: DiagnosisAnswer = {
  cause: "The step asks for prices in cents and the model keeps them in dollars.",
  evidence: "src/model.ts:12 multiplies by 100, and the test at src/model.test.ts:30 expects 5.02.",
  advice: "Keep the price in cents from the first line, and convert only where it is shown.",
};
