# 0053. A rescue round by a stronger AI when the review is exhausted

- Status: accepted
- Date: 2026-12-09

## Context

A card whose review still requests changes after `quality.maxReviewRounds` rounds stopped for `review_exhausted`
and went to the digest with no automatic retry (ADR 0040). Most of these are not judgement calls the user must
make: the fang's model could not satisfy the reviewer, and a stronger model often can. Principle "recover by itself"
(ADR 0028) asks boros to try that before it waits for the user.

## Decision

A new routing role, `rescue` (an executor: tool use, sandbox, isolation), defaults to `[claude-fable, claude-opus]`
in the routing matrix (ADR 0056). When the last review round still requests changes, the runner gives the card
exactly **one** third round: a fresh session in the rescue role, on the card's branch, briefed with every review's
findings and their evidence. A normal review follows. Approved, the card goes on to approval and merge; still
requesting changes, it stops for `review_exhausted`, goes to the digest with the three rounds summed up, and gets no
fourth round.

- The round is spent (kv `rescue-round:<project>/<card>`) before its session starts, so a restart, a later
  `review_exhausted` or a user's retry never runs a second one.
- The rescue session may widen the write scope with the usual rules (granted at once inside the repository, judged
  otherwise); files it changes outside the scope stop the card for `out_of_scope`, whose recovery applies.
- Cards blocked for `review_exhausted` before this decision, with no rescue round spent, are retried once
  automatically (counted as that cause's attempt): the retried run's first review that requests changes goes to the
  rescue round at once.
- Settings files that predate the role keep loading: they take the defaults' rescue row, and an AI list of their own
  gets the AIs that row names.

## Consequences

Fewer cards wait for the user after an exhausted review, at the cost of one session of the strongest model per such
card. `review_exhausted` in the digest now means three rounds failed, the last by the rescue AI. Users who want the
old behaviour can point the rescue row at the fang's AI; there is no switch to skip the round.
