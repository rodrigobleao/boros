import { z } from "zod";
import type { StoredEvent } from "../ports.ts";

const count = z.number().int().nonnegative();

const EndingsOfReviewsSchema = z.object({
  reviews: count,
  approved: count,
  rejected: count,
  noVerdict: count,
});
type EndingsOfReviews = z.infer<typeof EndingsOfReviewsSchema>;

export const ReviewsByChangeReadSchema = z.object({
  whole: EndingsOfReviewsSchema,
  sinceApproval: EndingsOfReviewsSchema,
  notRecorded: count,
});
type ReviewsByChangeRead = z.infer<typeof ReviewsByChangeReadSchema>;

type EndedReview = Extract<StoredEvent["body"], { type: "ReviewPassed" | "ReviewRejected" | "ReviewFailed" }>;

function endedReviewIn({ body }: StoredEvent): EndedReview[] {
  switch (body.type) {
    case "ReviewPassed":
    case "ReviewRejected":
    case "ReviewFailed":
      return [body];
    default:
      return [];
  }
}

function countEndingsOfReviews(
  reviews: readonly EndedReview[],
  kind: NonNullable<EndedReview["changeRead"]>["kind"],
): EndingsOfReviews {
  const ofKind = reviews.filter(({ changeRead }) => changeRead?.kind === kind);
  const endedAs = (type: EndedReview["type"]) => ofKind.filter((review) => review.type === type).length;
  return {
    reviews: ofKind.length,
    approved: endedAs("ReviewPassed"),
    rejected: endedAs("ReviewRejected"),
    noVerdict: endedAs("ReviewFailed"),
  };
}

export function countReviewsByChangeRead(
  histories: readonly (readonly StoredEvent[])[],
): ReviewsByChangeRead {
  const reviews = histories.flat().flatMap(endedReviewIn);
  return {
    whole: countEndingsOfReviews(reviews, "whole"),
    sinceApproval: countEndingsOfReviews(reviews, "since_approval"),
    notRecorded: reviews.filter(({ changeRead }) => changeRead === undefined).length,
  };
}
