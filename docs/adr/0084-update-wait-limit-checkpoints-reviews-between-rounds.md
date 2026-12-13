# 0084. A due update waits a bounded time, and reviews between rounds are checkpointed

- Status: accepted
- Date: 2026-12-12
- Supersedes in part: [0060](0060-batched-self-updates-and-drain-backfill.md) and
  [0038](0038-self-update-drains-and-checkpoints.md) (a card in review always holds the restart, even past the
  deadline)

## Context

Under ADR 0060 a card in review is never checkpointed: like a merge, it holds the restart. FIX-160 let new cards start
again once that wait passed the drain deadline. With cards reaching review one after another, some card was always
in review, so a pending update never applied and boros stayed on old code (FIX-256).

## Decision

A due update waits a bounded time for work a restart cannot checkpoint, and a card in review counts as such work only
while a review round runs.

- **Wait limit.** From the moment the update is due (its drain starts), it waits at most
  `scheduler.updateMaxWaitMinutes` (default 60, never less than the drain deadline). Past it no new card starts and
  the turn gate (HEART-118) stays closed, so no new review round or fix turn starts until the update applies.
- **Reviews between rounds.** A card in review that waits at the turn gate, before a review round or before the fix
  turn that answers one, runs nothing. It no longer holds the restart: it is checkpointed like any running card and
  resumes after the restart. A review round in progress, a merge, a rescue and an adoption still hold the restart.

Everything else in ADR 0060 and ADR 0038 stands.

## Consequences

A pending update applies within about the wait limit plus the longest review round under way, however many cards
enter review. A review cut at the gate resumes its fang after the restart, which reports again and gets a fresh
review round, so findings not yet sent are found again. Past the limit new work waits until the update applies.
