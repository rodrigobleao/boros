import { afterPutOff, type EventOf, from, towardsTheTrunk } from "./evolution.ts";
import type { StreamState } from "./state.ts";

type ReviewEnded = EventOf<"ReviewPassed" | "ReviewRejected" | "ReviewFailed" | "ReviewPostponed">;

export function afterReview(state: StreamState, event: ReviewEnded): StreamState {
  return from(state, "reviewing", event, (reviewing) => {
    const spentMicroUsd = reviewing.spentMicroUsd + event.usage.costMicroUsd;
    const reviewedBy = [...reviewing.reviewedBy, reviewing.reviewer];
    if (event.type === "ReviewPassed") return towardsTheTrunk({ ...reviewing, spentMicroUsd, reviewedBy });
    if (event.type === "ReviewRejected") {
      const feedback = { kind: "review_rejected", findings: event.findings } as const;
      return { ...reviewing, spentMicroUsd, reviewedBy, feedback, letIn: undefined };
    }
    if (event.type === "ReviewFailed") {
      const failures = reviewing.failures + 1;
      return { ...reviewing, spentMicroUsd, reviewedBy, failures, hold: undefined };
    }
    const { asked = reviewing.reviewer, ...after } = afterPutOff(reviewing.otherHolds, event);
    return { ...reviewing, spentMicroUsd, reviewer: asked, ...after };
  });
}
