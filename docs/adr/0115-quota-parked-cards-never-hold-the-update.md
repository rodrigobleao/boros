# 0115. A card paused for quota never holds the self-update

- Status: accepted
- Date: 2026-12-21
- Refines: [0084](0084-update-wait-limit-checkpoints-reviews-between-rounds.md) (which cards in review a restart
  checkpoints)
- Supersedes in part: [0060](0060-batched-self-updates-and-drain-backfill.md) (a drain backfills small cards whose
  estimated duration fits before its deadline, and the restart waits for running cards expected to end in time)

## Context

Under ADR 0084 a card in review holds the restart unless it waits at the turn gate between rounds. A review, fix or
rescue turn refused for quota waits for its window's reset inside its round (`RunnerParking.holdForQuota`), not at
the gate. The card stays in review, so the drain counted it as a restart blocker. The update gave way, then held every
new card once `scheduler.updateMaxWaitMinutes` passed, and it still waited for the card. Until the quota reset, often
hours away, boros neither updated nor started a card (boros#1704).

ADR 0060's backfill (free slots take small Ready cards whose p80 duration fits before the deadline) and its wait for
running cards expected to end in time are gone since HEART-118: a drain waits only for the turns under way, and
`fitsBefore` is always false. ADR 0084 kept the rest of ADR 0060 in force; this ADR retires those two rules.

## Decision

A card waiting in this process for a quota reset is never a restart blocker. Like a card at the turn gate, it runs no
agent turn, and its wake-up is stored (HEART-23). It stays exempt once woken until the turn gate lets its next turn
go: a reviewer's resend does not pass the gate by itself, so the pause waits there first. The restart checkpoints the
card (ADR 0071) in the session that was paused. A paused rescue session is recorded as the card's resumable fang
while it waits, so the next run resumes it, not the fang it replaced, and the rescue level stays spent (ADR 0107).
`quotaPausedCards` (in `pipeline/runner/parking.ts`) lists these cards, and `inReview` leaves them out.

No card starts as a backfill during a drain, small or not. Once the update is past its drain deadline, the board's
`FeastUpdate.waitsFor` and `boros status` name what it waits for, since when it was due, and whether new cards start
meanwhile. That holds both while it gives way and once it holds new cards past the wait limit.

### State rules

| State of the card | Update due / draining | Wake-up due | Duplicate wake (tick and the pause's own timer) | Late wake (after a restart) | Restart fails after the gate closed |
| --- | --- | --- | --- | --- | --- |
| Paused for quota, in this process | Not a blocker; checkpointed at the restart, wake-up kept | Taken by compare-and-set (`consume`), then waits at the gate | Only one `consume` succeeds; the other wake is a no-op | n/a | Gate opens; the pause goes on until its wake-up |
| Woken, waiting at the turn gate | Not a blocker; checkpointed; wake-up already consumed | n/a | No-op: no pause is registered any more | n/a | Gate opens; its turn is sent |
| Turn under way (review, fix or rescue) | Blocker while in review (ADR 0084) | n/a | n/a | n/a | Unchanged |
| Checkpointed, next heart, wake-up pending | Not running | Resumed by `wakeDueQuota` ahead of new cards, from its checkpoint | Only one heart's `consume` succeeds | Held by `wakeups.holding` until due; resumed then | n/a |
| Checkpointed, wake-up already consumed | Not running | n/a | n/a | Resumed on the first tick, from its checkpoint | n/a |

A refused resume pauses the card again with a new stored wake-up (ADR 0086). Refusals in a row become `quota_loop`.

## Consequences

A quota pause no longer delays an update or the cards after it. Ready cards start on the tick that sees the window
reset. A paused card resumes its own session from the checkpoint, not in the same live process. This costs nothing:
the pause had no turn in flight. The board never shows a drain deadline that has passed as a time to come.
