# 0066. Delivery order in waves: milestones v0.N, wide cards parked

- Status: accepted
- Superseded in part by: [0073](0073-automatic-backlog-promotion.md) (promoting a parked wave is automatic)
- Date: 2026-12-10

## Context

On 2026-12-10 boros had 96 ready cards and finished them slowly: a third of the cards needed 2 to 12 fang sessions,
and 127 blocks hit 61 cards in a week (34% merge conflicts, 24% red CI, 17% review exhausted). Half the pairs of ready
cards overlapped in write scope, mostly because the scope refresh had expanded the split of `heart.ts` and
`runner.ts` into every successor module. The scheduler already orders cards by critical, then critical path, then
**lowest version**, then oldest, and a card's version is its GitHub milestone (ADR 0037), so the order can be set
without code.

## Decision

The backlog is delivered in waves, one milestone each, and boros stays on v0 until the user declares it stable
(no milestone or release is called v1 before that):

| Milestone | Wave | What goes in |
| --- | --- | --- |
| v0.1 | Stabilise | Bugs that block the flow: merges, recovery, CI, updates, the heart's own crashes |
| v0.2 | Process | Changes that make every card faster: early integration, scope hygiene, fang self-check, CI quarantine, supervision, GitHub client |
| v0.3 | Small fixes | Low-risk fixes of a few files, which fill slots outside the core |
| v0.4 | Observability and recovery | Event log, timeline, incidents, watchdog |
| v0.5 | Operator head and UI | Head actions and narration, digest, AI list, evals |
| v0.6 | Rename and platform | Issue numbers instead of card ids, containers, other providers |

- A card that speeds up every other card (fewer conflicts, shorter CI, fewer blocks) is marked critical whatever its
  wave, so it runs first.
- Wide cards of a later wave (many files, or a scope that overlaps most of the core) wait in the backlog lane
  `near-term` and are promoted to ready when the wave before theirs is nearly done (a handful of cards left), so they
  do not hold reservations against the wave that runs.
- A bug found while a wave runs goes to v0.1 when it blocks the flow, otherwise to its natural wave.
- Waves change by moving milestones (`gh issue edit --milestone`); nothing in the heart knows their names.

## Consequences

- The order is visible on the board and in each issue, and anyone can change it without touching code.
- Later waves wait even when slots are free if their cards were parked; promoting them is a manual step until
  HEART-82 (explicit priority) and HEART-114 (scope cap and split) let the scheduler handle wide cards by itself.
- Milestones are versions to the release process only by name; a release tag (ADR 0042, 0061) does not close a wave.
