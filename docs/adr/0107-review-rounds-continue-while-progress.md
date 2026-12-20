# 0107. Review rounds continue while they make progress

- Status: accepted
- Date: 2026-12-20

## Context

ADR 0053 gave a card whose review was still requesting changes after `quality.maxReviewRounds` rounds exactly one
rescue round by a stronger AI, and then stopped it for `review_exhausted`: never a fourth round, never a second
rescue. ADR 0092 made later rounds converge by deferring new findings that are not essential. A fixed number of rounds
still stopped cards that were converging (each round closed findings, a few were left), sent them to triage's retry
from a weaker fang, and left the user a digest entry for work that only needed one more round. The opposite failure,
rounds that never converge, needs a better answer than a retry of the same card: a card whose findings do not fall is
usually too wide for one run.

## Decision

Review rounds continue while they make progress; a card that stops making progress is split, and hard bounds always
end the loop. This refines ADR 0053 (the rescue round is no longer once per card, and its round count no longer ends
the review) and ADR 0092 (`quality.maxReviewRounds` no longer bounds the rounds); their other rules stand.

- **Progress** is a fall in the open blocking findings counted by identity: the review ledger's open findings by
  their number (a finding keeps it across rounds and rewordings, ADR 0092), plus each other text a round sends (a
  failing quick check, an unreadable verdict). Replacing old findings with as many new ones is not progress. The
  first round of a run always counts as progress.
- **Who fixes:** the fang fixes the first `quality.maxReviewRounds` reviews (2 by default); every later fix is a
  rescue round, a clean session in the rescue role briefed as ADR 0053 describes. The card's rescue level is recorded
  (kv `rescue-round:<project>/<card>`) before the session starts, so a retry after `review_exhausted`, and a restart,
  start at the level already reached, never back at the fang. A rescue round parked for a quota reset more than a
  day away did no work and gives the level back (boros#1298). There is no limit of one rescue per card.
- **No progress:** two consecutive rounds without progress stop the card for `review_exhausted` with a reason that
  asks for smaller cards. Blocked-card triage (ADR 0093) reads it as a scope too wide for one run and splits the
  card with the replan routine (HEART-114); each piece is a card of its own and goes through the full pipeline,
  review rounds included. A card that cannot be split (the replan fails, or it is already a piece of a split) is
  escalated by triage and listed in the digest with the reason.
- **Hard bounds:** the tokens of the run's fixing sessions (the fang and every rescue session) reaching the card's
  `tokenBudget` (with its one extension) stop the card for `budget_exhausted`; `quality.reviewRoundCap` rounds (8 by
  default, 1 to 50) stop it for `review_exhausted`, whatever the progress.
- **No known defect merges:** before a card is approved, the review ledger of its pull request is read, and a
  confirmed finding still open whose class is essential (correctness, security, acceptance, docs, or none given) goes
  back to the fixer instead of merging. ADR 0092's deferrable classes (tests, refactor, style) are unchanged: they
  are still deferred to the sweep ledger on later rounds.

## Consequences

Converging cards finish in the run that started them instead of waiting for triage, at the cost of more rescue
sessions on the strongest model; the card's token budget and the round cap bound that cost. Cards that do not
converge are split instead of retried at the same width. `review_exhausted` in the digest now means the cap was
reached or the rounds stalled; its stop reason says which, with the open findings after each round. Tests and docs
that pinned "no fourth round" describe the new loop. The principle that boros never merges a known defect to fix it
later is in `docs/principles.md`.
