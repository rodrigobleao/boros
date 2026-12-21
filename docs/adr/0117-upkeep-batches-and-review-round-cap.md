# 0117. Upkeep batches and the review round cap

- Status: accepted
- Date: 2026-12-21

## Context

Quota went to work that merges little. Each lessons file above its cap got a consolidation card of its own, and
each sweep area got a sweep card of its own, so upkeep could start several cards a day. Late review rounds were
costly too. ADR 0107 sent every fix after `quality.maxReviewRounds` to the rescue role's model, even on a low-risk card
whose rounds kept closing findings. Its cap of 8 rounds let a card run long before it was split, and a card that
could not be split (one file, a piece of a split, a replan of one piece) was escalated to the user as an error.

## Decision

This supersedes parts of ADR 0107: who fixes a low-risk card's rounds, the cap's default and what the cap does, and
the cards that cannot be split. ADR 0107's other rules stand (progress by identity, the budget, no known defect
merges), and so does ADR 0085's layout of lesson files.

- **Upkeep batches:** `lessons.cardsPerDay` and `sweep.cardsPerDay` (default 1) bound the upkeep cards a project
  gets in a rolling day. One consolidation card covers every lesson file due, and the lessons pull requests are
  bounded the same way. One sweep card covers every sweep area due of a repository, with items taken from each area
  in turn. A file or area left out waits for the next day. Upkeep cards are ordinary Ready cards: no card depends on
  them or waits for a lessons file.
- **Who fixes:** a low-risk card's fang fixes every round that made progress. From ADR 0107's rescue level on (round
  `quality.maxReviewRounds`, or a card that reached it before), the rescue role fixes only a round that made none.
  Medium and high risk keep ADR 0107's rule.
- **Cap:** `quality.reviewRoundCap` defaults to 5. A card that reaches it is stopped and split exactly like a card
  with two rounds in a row without progress, and the stall rule still splits earlier.
- **Cannot split:** a card that writes one file (no glob), is already a piece of a split, or whose replan gives one
  piece gets one final clean round by the strongest AI (the rescue role) with only the open findings, instead of a
  split. If the review after it still asks for changes, the card is blocked for `review_exhausted` with a reason that
  triage leaves to the digest. Triage, the operator's diagnosis and the autopilot's ladder neither retry, split nor
  cancel it. A replan of one piece is never an error and is never escalated: before a start above
  `scheduler.scopeCap` the card starts as it is, and is not replanned again for that write scope.
- **Spend:** the digest's last line shows the week's cost per merged card grouped by review rounds, and the share of
  tokens spent on upkeep (lessons and sweep cards) and on rescue sessions.

### State rules of the final round

The kv `final-round:<project>/<card>` state is one of: absent, `due`, `spent`.

| State | Event | Next state and outcome |
| --- | --- | --- |
| absent | a round reaches the cap or a second stall, and the card cannot split | `spent` before the session starts; the final round runs in this run |
| absent | triage's or the autopilot ladder's replan gives one piece | `due`; the card goes back to Ready on its branch, with no escalation and no cancel |
| `due` | the next review that asks for changes | `spent`; the final round runs |
| `spent` | the review after the final round approves | the card merges |
| `spent` | the review after the final round asks for changes | the card is blocked and goes to the digest; triage defers |
| `spent` | a later run reaches the cap or a stall (duplicate) | the card is blocked and goes to the digest; there is no second final round |
| any | the final round is parked for a quota reset more than a day away (failed) | the state goes back to what it was, as the rescue level does |
| any | the budget is reached | `budget_exhausted` first, whatever the state |
| `spent` | a restart during the round (late) | the round is not repeated; the next cap or stall sends the card to the digest |

## Consequences

Upkeep costs at most one card of each kind a day per project. Low-risk cards that converge no longer pay for rescue
sessions, and cards that do not converge are split three rounds sooner. A card that cannot be split costs one final
session at most, then waits in the digest for the user, never as an error. `review_exhausted` retries by triage now
cover only stops that neither split nor ended a final round, such as a rescue round that could not start. The spend
line shows whether these rules pay off. See [ADR 0107](0107-review-rounds-continue-while-progress.md).
