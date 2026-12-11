# 0070. Ready cards are ordered by priority level and rank

- Status: accepted
- Date: 2026-12-10
- Supersedes: the ordering part of [0052](0052-critical-priority-any-type.md)

## Context

[ADR 0052](0052-critical-priority-any-type.md) ordered Ready cards critical fixes → other critical cards → critical
path → lowest version → oldest. A yes/no critical flag cannot say "this matters more than the usual work, but is not
an emergency", nor put two cards of equal urgency in the user's order. HEART-82 gave every card a priority level
(`critical`, `high`, `normal`, `low`) and an optional rank (1 first) in the shared schema and the GitHub storage; the
scheduler has to honour them (HEART-120).

## Decision

`orderReady` (`apps/heart/src/scheduler/select.ts`) sorts Ready, unblocked cards by:

1. priority level: critical → high → normal → low, whatever the card's type;
2. rank: ranked cards before unranked ones, the lower rank first;
3. among critical cards only, a fix before the other types (it repairs a bug, the others add work);
4. the critical path: cards that unblock more open cards first;
5. the lowest version;
6. the oldest card.

What ADR 0052 decided besides the ordering still holds. A card that waited for its files more than two rounds still
goes ahead and holds them (FIX-99). The express slot and the protection from being paused stay for critical fixes only
(`isCriticalFix`). A feat marked critical is picked before every normal card of any type, but waits for a normal slot.

The queue is visible: `GET /api/projects/:slug/queue` returns the order as `QueueEntry` items
(`{card, position, priority, rank, reason}`, with a one-line reason such as `critical · rank 2` or
`normal · unblocks 3 cards`), and rattle (`boros status <project>`) prints the next five.

## Consequences

- The user and the head can say "high, but not now-or-never" and order cards of one level by rank, without marking
  everything critical.
- A low card waits behind every normal card, so it can wait a long time; the aged-card rule only applies once it
  waits for files.
- Rank is per level: a rank compares only cards of the same level, and the type only breaks ties among critical cards.
