import { partNamedByReportOrBefore } from "../plan/part-of-boros.ts";
import { afterPutOff, type EventOf, from, towardsTheTrunk } from "../state/evolution.ts";
import { movementAfterReview } from "../state/movement.ts";
import type { StreamState } from "../state/state.ts";

type ReviewEnded = EventOf<"ReviewPassed" | "ReviewRejected" | "ReviewFailed" | "ReviewPostponed">;

export function afterReview(state: StreamState, event: ReviewEnded): StreamState {
  return from(state, "reviewing", event, (before) => {
    const reviewing = { ...before, movement: movementAfterReview(before.movement, event) };
    const spentMicroUsd = reviewing.spentMicroUsd + event.usage.costMicroUsd;
    if (event.type === "ReviewPassed") {
      return towardsTheTrunk({ ...reviewing, spentMicroUsd, partOfBoros: undefined });
    }
    if (event.type === "ReviewRejected") {
      const feedback = { kind: "review_rejected", findings: event.findings } as const;
      const partOfBoros = partNamedByReportOrBefore(event.findings, reviewing.partOfBoros);
      return { ...reviewing, spentMicroUsd, feedback, partOfBoros, letIn: undefined };
    }
    if (event.type === "ReviewFailed") {
      return { ...reviewing, spentMicroUsd, failures: reviewing.failures + 1, hold: undefined };
    }
    const { asked = reviewing.reviewer, ...after } = afterPutOff(reviewing.otherHolds, event);
    return { ...reviewing, spentMicroUsd, reviewer: asked, ...after };
  });
}
