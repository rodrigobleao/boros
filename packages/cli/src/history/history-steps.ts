import type { StoredEvent } from "@boros/application";
import { shortCommitShown } from "./history-words.ts";

export const FIRST_STEP_NUMBER_OFFSET = 1;

export function stepShown(step: number, attempt: number): string {
  return `step ${step + FIRST_STEP_NUMBER_OFFSET}, attempt ${attempt}`;
}

export type EndedRun = Pick<Extract<StoredEvent["body"], { type: "RunFailed" }>, "step" | "attempt" | "base">;

export function endedRunShown({ step, attempt, base }: EndedRun): string {
  return `${stepShown(step, attempt)}${base === undefined ? "" : `, base ${shortCommitShown(base)}`}`;
}

export function stepNamed(step: number): string {
  return `step ${step + FIRST_STEP_NUMBER_OFFSET}`;
}
