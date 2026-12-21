# 0105. The first review finds everything

- Status: accepted
- Date: 2026-12-20
- Refined by: [0108](0108-one-reviewer-when-one-family.md)

## Context

A card's review sends its fang the findings the reviewer confirmed (ADR 0048), and later rounds defer new findings
that are not essential (ADR 0092). Cards still go through several rounds because the first review misses problems
that later rounds find in code no fix touched, and because a finding names one place while the same error sits in
others: the fang fixes the line it was shown, and the next round finds the sibling. Each extra round costs a fang turn,
a review and a verification, and the cards that get there are the medium and high risk ones.

## Decision

The first review of a pull request must find everything, and a finding must name its whole class.

- A medium or high risk pull request's first review (`quality.dualReviewRisks`, default `[medium, high]`) has two
  reviewers. The first is the routing matrix's review pick, as before; the second starts with it and avoids the first
  one's family, so the pair spans two model families whenever the review row has two usable. Each reviews the whole
  diff, criterion by criterion. Their verdicts are merged into one: changes when either asks, a finding of one
  reviewer joining the other's that makes the same claim (the same claim at another place becomes a sibling; two
  claims about one line stay two findings, and a reviewer's own findings are never merged), an approving reviewer's
  findings kept as nits. The merged findings are verified as before (ADR 0048) and reach the fang as one
  list. With one family usable, two independent sessions review and the round's review says they share it. Low risk
  cards and later rounds keep one reviewer.
- A finding lists its `siblings`: the other places or variants with the same error. The fang protocol requires fixing
  the whole class with a test that covers the set; the chew protocol requires the next review to check the class
  before it calls the finding resolved; the verifier checks the siblings of a finding it confirms.
- Every finding a round opens is recorded (kv `review-opened:`) with where it was found: on the first review, in code
  a fix changed since the earlier review, or in code no fix touched. The digest and the usage metrics report the share
  opened after the first review, split that way, so the effect of this decision is measured.

## Consequences

A medium or high risk card's first review costs about two reviews, paid once instead of in extra rounds. The second
reviewer never resumes after a restart (the first one does) and opens no review phase of its own. A failure of the
second reviewer leaves the first one's review, with a note to the fang; a failure of the first fails the round as
before. The share of findings opened in unchanged code after the first review is what to watch: it should fall; if it
does not, the dual review is not paying for itself and `quality.dualReviewRisks` can be narrowed.
