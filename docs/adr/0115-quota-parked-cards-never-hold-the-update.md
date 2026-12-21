# 0115. A card paused for quota never holds the self-update

- Status: accepted
- Date: 2026-12-21
- Refines: [0084](0084-update-wait-limit-checkpoints-reviews-between-rounds.md) (which cards in review a restart
  checkpoints) and [0060](0060-batched-self-updates-and-drain-backfill.md) (a card in review holds the restart)

## Context

Under ADR 0084 a card in review holds the restart unless it waits at the turn gate between rounds. A review or
rescue round refused for quota waits for its window's reset inside its round (`RunnerParking.holdForQuota`), not at
the gate. The card stays in review, so the drain counted it as a restart blocker. The update gave way, then held every
new card once `scheduler.updateMaxWaitMinutes` passed, and it still waited for the card. Until the quota reset, often
hours away, boros neither updated nor started a card (boros#1704).

## Decision

A card waiting in this process for a quota reset is never a restart blocker. Like a card at the turn gate, it runs
no agent turn, and its wake-up is stored (HEART-23). The restart checkpoints it (ADR 0071), and the next heart resumes
it from that checkpoint once the wake-up is due. Until then the stored wake-up holds it in place, as it holds any card
paused for quota. `quotaPausedCards` (in `pipeline/runner/parking.ts`) lists these cards, and `inReview` leaves them
out.

A drain past its deadline no longer shows that deadline as a time to come. The board's `FeastUpdate` carries
`waitsFor` (what the update waits for, and since when the drain started), and `boros status` gives the same.

## Consequences

A quota pause no longer delays an update or the cards after it. Ready cards start as soon as the window resets. A
paused card restarts its round from the checkpoint rather than in the same live process. This costs nothing: the
pause had no turn in flight.
