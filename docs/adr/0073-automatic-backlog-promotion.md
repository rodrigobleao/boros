# 0073. boros promotes backlog cards by itself: what Ready cards need, and the next wave

- Status: accepted
- Date: 2026-12-11
- Supersedes in part: [0066](0066-delivery-waves.md) (the consequence that promoting a parked wave is a manual step)

## Context

ADR 0066 parks the wide cards of a later wave in the backlog lane `near-term` and promotes them "when the wave before
theirs is nearly done", by hand. Two things went wrong with that: a Ready card whose dependency sat in the backlog
never started (the scheduler never starts a backlog card), so an eat with only such cards finished with nothing done;
and the next wave waited for someone to notice the current one was nearly over. Both made the user the bottleneck
(principles: never stop, audit instead of approval).

## Decision

On every tick of an eating project, the heart promotes backlog cards itself (`scheduler/promotion.ts`,
`heart/scheduling.ts` `promoteBacklog`):

- **Dependencies.** Each backlog card a Ready card depends on, directly or through other backlog cards, is promoted.
  A cancelled or done dependency is never promoted, nor followed. Backlog cards that depend on one another in a cycle
  are not promoted; the cycle is told to the head (and logged) once.
- **Waves.** When the lowest milestone with open work (Ready, running, in review, waiting or blocked cards) has fewer
  open cards than `scheduler.wavePromoteAt` (default 3, 0 turns it off), the near-term backlog cards of the next
  milestone are promoted, lowest milestone first, one wave at a time. Long-term backlog cards never hold or start a
  wave. With no open work at all, the lowest milestone with near-term backlog cards starts.

Each promotion goes through the head's `promote_card` path with the card's own fields: the scope cap, the effective
risk, the dead-dependency and contract checks, its issue comment and its undo log entry in the digest. A second
comment says why boros promoted it (the Ready card that needed it, or the wave). A card that cannot be promoted (no
write scope or criteria yet, over the scope cap) stays in the backlog and the head is told once.

## Consequences

- An eat no longer ends while a Ready card waits on a backlog card, and waves follow each other without a person.
- Parking a card in `near-term` now means "start with its wave"; a card that must wait longer goes to `long-term` or a
  later milestone.
- A backlog card without a write scope or criteria cannot be promoted automatically: the head plans it with
  `promote_card`, as before.
- The user audits promotions in the digest and undoes them there, like any head action.
