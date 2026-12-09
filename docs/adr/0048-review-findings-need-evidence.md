# 0048. Review findings need evidence

- Status: accepted
- Date: 2026-12-08

## Context

Every finding in a chew verdict of `changes` sent the card back to its fang for another round, whatever it weighed.
Matters of taste, problems the change did not add and findings the code did not support each cost a full fang round
and, after `quality.maxReviewRounds`, a blocked card. A round is the most expensive step after the first
implementation, and principle "never stop" asks that the review never blocks a card on an unproven claim.

## Decision

A review finding sends a card back only with evidence. Findings carry a `severity`:

- `blocking` findings go to the fang only when they cite `evidence` (the code the reviewer saw) or a `rule` (a
  project rule, an ADR, the Constitution, an acceptance criterion), and a separate **verifier** session
  (`brain/protocols/verify.md`), which never sees the reviewer's transcript, confirms them against the code. If the
  verifier fails or its answer cannot be read, every finding that passed the evidence filter goes on: the review
  never stalls on the verifier.
- `nit` findings are posted as one comment on the card's pull request, with the blocking findings the heart set
  aside and why. They never start a round.
- `pre_existing` findings become follow-up cards through the fang findings path, deduplicated against open cards.
  They never start a round.

Plain string findings (the old format) are read as nits. A verdict the heart cannot read still goes to the fang as
text, so no change merges unreviewed. Rescues, adoptions and lessons cards keep reading every finding as a request
for changes.

## Consequences

- Fewer review rounds and fewer cards blocked by `review_exhausted`; each blocking finding costs one extra
  investigator turn.
- A reviewer that forgets evidence lets a real problem through: the pull request comment keeps it visible for the
  user's audit, and CI still gates the merge.
- The verifier is a chew-role session: it uses the chew role's runtime and model.
