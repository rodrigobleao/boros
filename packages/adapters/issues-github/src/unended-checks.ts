import type { GateOutcome } from "@boros/kernel";
import type { Run } from "./check-runs.ts";

export function addUnendedChecksToRefusal(
  refusal: Extract<GateOutcome, { kind: "failed" }>,
  unended: readonly Run[],
  minutes: number,
): Extract<GateOutcome, { kind: "failed" }> {
  if (unended.length === 0) return refusal;
  const names = unended.map((run) => run.name).join(", ");
  return {
    ...refusal,
    detail: `${refusal.detail}\nThese checks did not end in ${minutes} minutes: ${names}.`,
  };
}
