# 0108. One reviewer when only one model family is usable

- Status: accepted
- Date: 2026-12-20
- Refines: [0105](0105-first-review-finds-everything.md) (the dual first review with one usable family, and a reviewer
  that leaves without a review)

## Context

ADR 0105 gives a medium or high risk pull request's first review two reviewers, the second avoiding the first one's
family. With one usable family it ran two independent sessions of that family. Two sessions of one family share the
same blind spots, so the second one costs a whole review for little of what the dual review is for: a second family's
view. ADR 0105 also left two cases open: the other family becoming unusable between choosing the reviewers and
starting the second one, and one reviewer refused for quota in the middle of the review, which waited for the reset or
stopped the card for a quota loop while the other reviewer's review was ready.

## Decision

The dual first review has two reviewers only when they are of two families.

- The second reviewer starts when, once the first reviewer's session has its AI, the review row resolves another
  family than the first one's (`secondReviewerFamily`: usable, and not every AI of that family resting). Otherwise the
  first reviewer reviews alone and no second session starts; when it shares the author's family, the same-family note
  goes on the pull request as for any review.
- A second session that lands on the first reviewer's family anyway (the other family became unusable meanwhile)
  leaves before its first turn, and the first reviewer completes the round alone.
- A reviewer refused for quota while the other one may still give the round its review leaves at once, without
  waiting for the reset or moving to another AI; the round completes with the other reviewer and its findings. The
  last reviewer left handles quota as a single review does (fail-over, wait, quota loop). When neither gives a review,
  one reviewer reviews again as a single review.
- Low risk first reviews and every later round keep one reviewer; a confirmed blocking finding blocks the merge in any
  round, as before.

## Consequences

A first review with one usable family costs one review instead of two, and the round's review on the pull request no
longer names a pair of one family. A quota refusal of one reviewer no longer holds or stops a card whose other reviewer
reviewed. The runner cannot see which runtimes are installed when it decides, so a second reviewer whose only other
family is not installed here starts and leaves before its first turn, like one whose family became unusable.
