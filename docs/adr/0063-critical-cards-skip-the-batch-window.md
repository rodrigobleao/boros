# 0063. A critical card of any type skips the batch window

- Status: accepted
- Date: 2026-12-10
- Supersedes in part: [0060](0060-batched-self-updates-and-drain-backfill.md) (only a critical fix, among critical
  cards, skips the batch window)

## Context

ADR 0060 batches merges into boros and lets a `priority:critical` fix skip the window. Critical priority applies to
every card type (ADR 0052), so a critical feat or chore still waited for the window (FIX-128).

## Decision

A merged `priority:critical` card of **any type** does not wait for the batch window.

- The other exceptions of ADR 0060 stand: a rescue, a change to the update or recovery code and a release tag.
- The urgency is stored, so a restart of the heart before the update applies does not put it back into the window.

Everything else in ADR 0060 stands.

## Consequences

A critical change reaches a heart that follows `main` at the next safe point, whatever its type. Marking many cards
critical costs more restarts.
