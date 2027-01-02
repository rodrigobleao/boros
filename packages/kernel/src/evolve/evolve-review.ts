import { partNamedByReportOrBefore } from "../plan/part-of-boros.ts";
import { afterPutOff, type EventOf, from, isJoiningBeingRead, towardsTheTrunk } from "../state/evolution.ts";
import { movementAfterReview } from "../state/movement.ts";
import { NOT_GIVING_PLACE, progressWithoutStatusFields, WITH_NO_SESSION_BEFORE } from "../state/progress.ts";
import type { StreamState } from "../state/state.ts";
import { afterReviewOfJoinedPlaces } from "./evolve-joined-clash.ts";

type ReviewEnded = EventOf<"ReviewPassed" | "ReviewRejected" | "ReviewFailed" | "ReviewPostponed">;

export function afterChangeAssessed(state: StreamState, event: EventOf<"ChangeAssessed">): StreamState {
  return from(state, "assessing", event, (before) => {
    const assessing = { ...before, assessed: { tier: event.tier, judges: event.judges } };
    if (!event.reviewer) return towardsTheTrunk(assessing);
    return {
      ...progressWithoutStatusFields(assessing),
      status: "reviewing",
      head: assessing.head,
      tier: event.tier,
      because: event.because,
      judges: event.judges,
      reviewer: event.reviewer,
      standsInFor: undefined,
      reviewRound: assessing.reviewRound + 1,
      failures: 0,
      hold: undefined,
      ...WITH_NO_SESSION_BEFORE,
    };
  });
}

export function afterReview(state: StreamState, event: ReviewEnded): StreamState {
  return from(state, "reviewing", event, (before) => {
    const isVerdict = event.type === "ReviewPassed" || event.type === "ReviewRejected";
    if (isVerdict && isJoiningBeingRead(before)) return afterReviewOfJoinedPlaces(before, event);
    const reviewing = { ...before, movement: movementAfterReview(before.movement, event) };
    const spentMicroUsd = reviewing.spentMicroUsd + event.usage.costMicroUsd;
    if (event.type === "ReviewPassed") {
      return towardsTheTrunk({ ...reviewing, spentMicroUsd, partOfBoros: undefined });
    }
    if (event.type === "ReviewRejected") {
      const feedback = { kind: "review_rejected", findings: event.findings } as const;
      const partOfBoros = partNamedByReportOrBefore(event.findings, reviewing.partOfBoros);
      const refused = { ...reviewing, ...WITH_NO_SESSION_BEFORE };
      return { ...refused, spentMicroUsd, feedback, partOfBoros, letIn: undefined };
    }
    if (event.type === "ReviewFailed") {
      const failures = reviewing.failures + 1;
      return { ...reviewing, spentMicroUsd, failures, hold: undefined, ...WITH_NO_SESSION_BEFORE };
    }
    const { asked = reviewing.reviewer, ...after } = afterPutOff(reviewing.otherHolds, event);
    return { ...reviewing, spentMicroUsd, reviewer: asked, ...after, ...NOT_GIVING_PLACE };
  });
}
