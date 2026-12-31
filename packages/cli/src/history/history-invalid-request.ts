import { oneLine, type StoredEvent } from "@boros/application";
import { endedRunShown } from "./history-steps.ts";

type RequestCalledInvalid = Extract<StoredEvent["body"], { type: "RequestCalledInvalid" }>;

export const SESSION_OF_REQUEST: Readonly<Record<RequestCalledInvalid["work"], string>> = {
  planning: "a planning",
  run: "a run",
  diagnosis: "a diagnosis",
  replanning: "a new plan",
  analysis: "an analyst",
  review: "a review",
};

export function describeRequestCalledInvalid({
  work,
  step,
  attempt,
  base,
  why,
}: RequestCalledInvalid): string {
  const isOfAStep = step !== undefined && attempt !== undefined;
  const where = isOfAStep ? `, ${endedRunShown({ step, attempt, base })}` : "";
  return `request of ${SESSION_OF_REQUEST[work]} called invalid by the vendor${where}: ${oneLine(why)}`;
}
