# 0060. Self-updates are batched, and a drain backfills small cards

- Status: accepted
- Date: 2026-12-10
- Superseded in part by: [0063](0063-critical-cards-skip-the-batch-window.md) (only a critical fix, among critical
  cards, skips the batch window)
- Supersedes in part: [0038](0038-self-update-drains-and-checkpoints.md) (a due update drains at once; no new card
  starts while it drains) and [0058](0058-session-supervisor.md) (no new card starts while a supervisor update drains)

## Context

Under ADR 0038 every merge into boros made an update due at once. Merges every few minutes kept the heart draining or
restarting: running cards were interrupted again and again and free slots stayed empty (FIX-75).

## Decision

Merges into boros are **batched**, and the free slots of a drain are **backfilled** with cards expected to end in time.

- **Batch window.** While the heart follows `main`, changes are collected for `scheduler.updateBatchMinutes` (default
  45, from the first change; 0 turns it off). Cards and interviews keep starting meanwhile. A `priority:critical` fix,
  a rescue, a change to the update or recovery code (`apps/heart/src/update/**`, `apps/heart/src/pipeline/recovery.ts`)
  and a release tag (ADR 0042) do not wait for the window.
- **After the window,** ADR 0058 stands: a heart-only update restarts at once, and only one that replaces the
  supervisor drains.
- **Backfill.** During that drain, free slots take Ready cards of eating projects whose estimated run (p80 of past
  runs) ends before the drain deadline and whose write scope overlaps no running card's. Each says why on its issue.
  Nothing else new starts, interviews included. Low disk or no connection turns backfill off.
- **What the restart waits for.** The drain lasts only while some running card is expected to end before the deadline
  (or lessons are being published); then the cards still running are checkpointed. A card in review is never
  checkpointed: like a merge, a rescue or an adoption, it holds the restart, even past the deadline.

Checkpointing otherwise stays as in ADR 0038 and ADR 0058.

## Consequences

Frequent merges cost one restart per window, and eat keeps working through it. A merged change reaches a heart that
follows `main` up to one window later. Estimates can be wrong: a backfilled card that runs long is checkpointed like
any other. A card in review can hold the restart past the drain deadline.
