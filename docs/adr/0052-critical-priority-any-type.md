# 0052. Critical priority applies to every card type

- Status: accepted; its ordering is superseded by [0070](0070-priority-levels.md) (priority levels and rank)
- Date: 2026-12-09

## Context

Decision 22 of the specification ordered cards "critical bugs → critical path → lowest version → oldest", and the
scheduler only honoured `priorityCritical` on cards of type `fix`. The board, the head and the issue fields let the
user mark any card critical, so a critical feat or chore silently queued like a normal card (FIX-111).

## Decision

Critical priority puts a card of any type at the head of the queue. Among critical cards a fix goes first, because it
repairs a bug while the others add work. The order is: critical fixes → other critical cards → critical path → lowest
version → oldest. A card that waited for its files more than two rounds still goes ahead and holds them (FIX-99).

The express slot and the protection from being paused stay for critical fixes only: they exist to repair a bug
without waiting for a slot. A critical card of another type waits for a normal slot, and is paused for an urgent fix
only after every non-critical running card.

## Consequences

- The board, the status file and the head describe critical the same way for every type.
- Marking many feats critical can delay ordinary cards; the head should keep the flag for what is truly urgent.
- `isCriticalFix` (`scheduler/express.ts`) remains the single place that limits a behaviour to fixes.
