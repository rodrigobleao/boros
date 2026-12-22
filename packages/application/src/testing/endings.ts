import type { PlanAnswer, ReviewVerdict, RunEnding } from "../run-contract.ts";

/**
 * How a run of a step ends, in the words of a test. A run that succeeded is an agent that answered
 * that the step is done.
 */
export type FakeEnding =
  { readonly kind: "succeeded"; readonly summary: string } | Exclude<RunEnding, { kind: "answered" }>;

export function endingOf(fake: FakeEnding): RunEnding {
  if (fake.kind !== "succeeded") return fake;
  return { kind: "answered", answer: { status: "done", summary: fake.summary } };
}

export const APPROVED: ReviewVerdict = { verdict: "approve", findings: [] };

export const ONE_STEP: PlanAnswer = {
  steps: [{ title: "Do the work", instructions: "Do what was asked." }],
  assumptions: [],
};
