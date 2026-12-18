# 0038. A due self-update drains new work and checkpoints what still runs

- Status: accepted
- Superseded in part by: [0071](0071-durable-resume-after-restart.md) (a checkpointed card resumes its own session in
  its worktree instead of going back to Ready with a new fang), [0058](0058-session-supervisor.md) (the drain for heart-only updates) and
  [0060](0060-batched-self-updates-and-drain-backfill.md) (a due update drains at once; no new card starts while it
  drains)
- Supersedes in part: [0014](0014-boros-repairs-itself.md) and [0017](0017-update-when-the-checkout-moves.md) (the
  update waiting until no card, rescue or adoption is running)
- Date: 2026-12-08

## Context

ADR 0014 and ADR 0017 restart the heart onto new code only once nothing runs. During a continuous eat something always
runs: each card that ends frees a slot and the scheduler starts the next one before the updater looks, so the heart
never updated itself (FIX-46). A card waiting for the user can also hold the update for hours.

## Decision

Once an update is due (a merge into boros, or its checkout moved on the default branch), the heart **drains**: no new
card or interview starts, and the update runs as soon as the running cards end. Past `scheduler.updateDrainMinutes`
(default 30), the cards still running are **checkpointed**: their work is committed on their branch and recorded as a
retry, so after the restart they are back in Ready and continue on that branch. A merge, a rescue or an adoption is
never checkpointed: the restart waits for them, and the checkpoint holds the merge lock. Eat resumes by itself after
the restart. `boros status` shows the pending update and the drain.

Everything else in ADR 0014 and ADR 0017 stands: proving the new code loads, never retrying a version that failed,
the deploy guard's rollback, and leaving a checkout moved by someone else where it is.

## Consequences

The heart reaches the latest commit within a bounded time, whatever eat is doing. A checkpointed card loses its fang's
conversation (a new fang continues from the branch with a retry brief) and any question it was waiting on is asked
again. Long-running work in progress is briefly paused at every self-update.
